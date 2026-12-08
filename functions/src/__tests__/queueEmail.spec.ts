/**
 * Tests for the queueEmail() chokepoint (functions/src/email-core/queueEmail.ts).
 *
 * Verifies the gating order and that every blocked send writes an auditable
 * EmailLogs doc with the correct status + skipReason (never silently dropped).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockAdd, mockCreate, mockDoc, mockSettingsGet, mockSuppressionGet, mockGetContactConsent, mockDisabled } = vi.hoisted(() => ({
  mockAdd: vi.fn().mockResolvedValue({ id: 'log-1' }),
  mockCreate: vi.fn(),
  mockDoc: vi.fn(),
  mockSettingsGet: vi.fn(),
  mockSuppressionGet: vi.fn(),
  mockGetContactConsent: vi.fn().mockResolvedValue(null),
  // Box so tests can flip the admin disable flag (U4) without re-mocking.
  mockDisabled: { value: false },
}));

// Phase 3: the marketing gate consults Contacts consent (fallback to isSubscribed).
// U4: consent + the admin `disabled` flag are read together in getContactGateState,
// derived here from the same consent mock so existing consent tests are unchanged.
vi.mock('../email-core/contacts', () => ({
  getContactConsent: mockGetContactConsent,
  getContactGateState: async (emailHash: string) => {
    const consent = await mockGetContactConsent(emailHash);
    return { exists: consent !== null, consent, disabled: mockDisabled.value };
  },
}));

// sendNow: the call that queued the email sends it once it claims it.
const { mockSendMail, mockClaim } = vi.hoisted(() => ({
  mockSendMail: vi.fn().mockResolvedValue(undefined),
  mockClaim: vi.fn().mockResolvedValue(true),
}));
vi.mock('../mail-config/mailConfig', async (actual) => ({ ...(await actual<typeof import('../mail-config/mailConfig.js')>()), sendMail: mockSendMail }));
vi.mock('../email-core/claimEmailSend', () => ({ claimEmailSend: mockClaim }));

// Every feature on unless a test turns some off (specs/feature-flags-spec.md).
const featuresOff = vi.hoisted(() => new Set<string>());
vi.mock('../feature-flags.js', () => ({ isFeatureOn: (id: string) => !featuresOff.has(id) }));

vi.mock('../init', () => ({
  db: {
    collection: vi.fn((name: string) => {
      if (name === 'Settings') {
        return { doc: vi.fn().mockReturnValue({ get: mockSettingsGet }) };
      }
      if (name === 'Suppression') {
        return { doc: vi.fn().mockReturnValue({ get: mockSuppressionGet }) };
      }
      if (name === 'EmailLogs') {
        return { add: mockAdd, doc: mockDoc };
      }
      return {};
    }),
  },
}));

vi.mock('firebase-admin/firestore', () => ({
  Timestamp: {
    now: vi.fn(() => ({ seconds: 0, nanoseconds: 0 })),
    fromMillis: vi.fn((ms: number) => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0 })),
  },
}));

import { queueEmail } from '../email-core/queueEmail.js';
import type { EmailSettings } from '../types.js';

/** Fully-enabled settings with all feature toggles on. */
function enabledSettings(overrides: Record<string, any> = {}) {
  return {
    isEnabled: true,
    activeProvider: 'smtp',
    features: {
      waitlistEmails: true,
      authEmails: true,
      paymentEmails: true,
      notificationEmails: true,
      broadcasts: true,
      drips: true,
      adminAlerts: true,
    },
    ...overrides,
  };
}

const baseParams = {
  source: 'waitlist' as const,
  category: 'transactional' as const,
  toEmail: 'user@example.com',
  toName: 'User',
  senderEmail: 's@site.com',
  senderName: 'Site',
  subject: 'Hi',
  template: '<p>hi</p>',
  type: 'waitlist_verify_otp_email',
};

function lastAddArg() {
  return mockAdd.mock.calls[mockAdd.mock.calls.length - 1][0];
}

describe('queueEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdd.mockResolvedValue({ id: 'log-1' });
    mockDoc.mockReturnValue({ create: mockCreate });
    mockCreate.mockResolvedValue(undefined);
    mockSuppressionGet.mockResolvedValue({ exists: false, data: () => undefined });
    mockGetContactConsent.mockResolvedValue(null); // no contact → fall back to isSubscribed
    mockDisabled.value = false;
    featuresOff.clear();
    mockClaim.mockResolvedValue(true);
    mockSendMail.mockResolvedValue(undefined);
  });

  describe('sendNow (a code the person is waiting for)', () => {
    beforeEach(() => mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() }));

    it('sends from the call, writing the log already claimed so the trigger leaves it (specs/sign-in-speed-spec.md, SP-D13)', async () => {
      const res = await queueEmail({ ...baseParams, sendNow: true });

      expect(res).toEqual({ id: 'log-1', status: 'pending' });
      expect(lastAddArg()).toMatchObject({ status: 'pending', sendNow: true, sendClaimedAt: expect.anything() });
      expect(mockClaim).not.toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({ toEmail: 'user@example.com', sendNow: true }),
        'log-1',
        expect.objectContaining({ isEnabled: true }),
      );
    });

    it('sends with the settings it was handed, reading none itself', async () => {
      const settings = enabledSettings() as EmailSettings;
      await queueEmail({ ...baseParams, sendNow: true, emailSettings: settings });

      expect(mockSettingsGet).not.toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalledWith(expect.anything(), 'log-1', settings);
    });

    it('leaves the email to the trigger without sendNow', async () => {
      await queueEmail(baseParams);

      expect(lastAddArg().sendNow).toBeUndefined();
      expect(lastAddArg().sendClaimedAt).toBeUndefined();
      expect(mockClaim).not.toHaveBeenCalled();
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('never sends a blocked email', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ isEnabled: false }) });

      const res = await queueEmail({ ...baseParams, sendNow: true });

      expect(res.status).toBe('skipped');
      expect(mockClaim).not.toHaveBeenCalled();
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it('still reports the email queued when sending fails, since the log keeps it', async () => {
      mockSendMail.mockRejectedValue(new Error('provider down'));
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(queueEmail({ ...baseParams, sendNow: true })).resolves.toEqual({ id: 'log-1', status: 'pending' });
      error.mockRestore();
    });

    it('sends a deduplicated email once, and not again for a duplicate', async () => {
      await queueEmail({ ...baseParams, sendNow: true, dedupeKey: 'k1' });
      expect(mockSendMail).toHaveBeenCalledTimes(1);

      mockCreate.mockRejectedValue({ code: 6 });
      const res = await queueEmail({ ...baseParams, sendNow: true, dedupeKey: 'k1' });
      expect(res.duplicate).toBe(true);
      expect(mockSendMail).toHaveBeenCalledTimes(1);
    });
  });

  describe('without the audience feature', () => {
    it('ignores a contact left from before: no contact gate nobody can unblock', async () => {
      featuresOff.add('audience');
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('unsubscribed');
      mockDisabled.value = true;

      const res = await queueEmail({ ...baseParams, category: 'marketing' });

      expect(res.status).toBe('pending');
      expect(mockGetContactConsent).not.toHaveBeenCalled();
    });

    it('still stops marketing to an address that unsubscribed, through Suppression', async () => {
      featuresOff.add('audience');
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockSuppressionGet.mockResolvedValue({ exists: true, data: () => ({ reason: 'unsubscribe' }) });

      const res = await queueEmail({ ...baseParams, category: 'marketing' });

      expect(res.status).toBe('suppressed');
    });
  });

  describe('admin-disabled contacts (U4 / U-D12)', () => {
    it('blocks a marketing email with skipReason contact_disabled', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('subscribed');
      mockDisabled.value = true;

      const res = await queueEmail({ ...baseParams, category: 'marketing' });

      expect(res.status).toBe('skipped');
      expect(res.skipReason).toBe('contact_disabled');
    });

    it('blocks transactional email too — the switch is absolute', async () => {
      // Stronger than consent by design: an admin-disabled contact receives
      // nothing, including a signup OTP, until they are re-enabled.
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('subscribed');
      mockDisabled.value = true;

      const res = await queueEmail({ ...baseParams, category: 'transactional' });

      expect(res.status).toBe('skipped');
      expect(res.skipReason).toBe('contact_disabled');
    });

    it('writes an auditable log rather than dropping the send silently', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockDisabled.value = true;

      await queueEmail({ ...baseParams, category: 'marketing' });

      expect(lastAddArg()).toMatchObject({ status: 'skipped', skipReason: 'contact_disabled' });
    });

    it('re-enabling restores delivery', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('subscribed');
      mockDisabled.value = false;

      const res = await queueEmail({ ...baseParams, category: 'marketing' });

      expect(res.status).toBe('pending');
    });

    it('takes precedence over the consent gate', async () => {
      // Both would block; the reason must be the admin action, so the audit
      // trail shows why it was really stopped.
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('unsubscribed');
      mockDisabled.value = true;

      const res = await queueEmail({ ...baseParams, category: 'marketing' });

      expect(res.skipReason).toBe('contact_disabled');
    });
  });

  it('writes a pending log when all gates pass', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });

    const res = await queueEmail(baseParams);

    expect(res.status).toBe('pending');
    expect(res.id).toBe('log-1');
    const doc = lastAddArg();
    expect(doc.status).toBe('pending');
    expect(doc.category).toBe('transactional');
    expect(doc.source).toBe('waitlist');
    expect(doc.attempts).toBe(0);
    expect(doc.maxAttempts).toBe(3);
    expect(doc.emailHash).toMatch(/^[a-f0-9]{64}$/);
    expect(doc.skipReason).toBeUndefined();
  });

  it('gate 1: master kill-switch off ⇒ skipped/email_disabled', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ isEnabled: false }) });

    const res = await queueEmail(baseParams);

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('email_disabled');
    expect(lastAddArg().status).toBe('skipped');
    expect(lastAddArg().skipReason).toBe('email_disabled');
  });

  it('a blocked email keeps no one-time code: it is never sent or retried (pending keeps it to send)', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ isEnabled: false }) });
    await queueEmail({ ...baseParams, data: { otp: '482913' } });
    expect(lastAddArg()).toMatchObject({ status: 'skipped', otp: '••••••' });
    expect(JSON.stringify(lastAddArg())).not.toContain('482913');

    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ features: { waitlistEmails: false } }) });
    await queueEmail({ ...baseParams, data: { otp: '482913' } });
    expect(lastAddArg()).toMatchObject({ skipReason: 'feature_disabled', otp: '••••••' });

    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    await queueEmail({ ...baseParams, data: { otp: '482913' } });
    expect(lastAddArg()).toMatchObject({ status: 'pending', otp: '482913' });
  });

  it('a blocked email is logged with its tags filled in, as it would have read, the code hidden', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ isEnabled: false }) });
    await queueEmail({ ...baseParams, subject: 'Your code for ##NAME##', template: '<p>Hello ##NAME##, your code is ##OTP##</p>', data: { otp: '482913' } });
    expect(lastAddArg()).toMatchObject({
      status: 'skipped',
      subject: 'Your code for ##NAME##',
      processedSubject: 'Your code for User',
      processedTemplate: '<p>Hello User, your code is ••••••</p>',
      otp: '••••••',
    });
    expect(JSON.stringify(lastAddArg())).not.toContain('482913');
    expect(lastAddArg().usedTags).toEqual(expect.arrayContaining(['NAME', 'OTP']));
  });

  it('gate 1: missing provider ⇒ skipped/email_disabled', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ activeProvider: undefined }) });

    const res = await queueEmail(baseParams);

    expect(res.skipReason).toBe('email_disabled');
  });

  it('gate 2: feature toggle off ⇒ skipped/feature_disabled', async () => {
    mockSettingsGet.mockResolvedValue({
      data: () => enabledSettings({ features: { waitlistEmails: false } }),
    });

    const res = await queueEmail(baseParams);

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('feature_disabled');
  });

  it('gate 2: each source maps to its own feature key', async () => {
    mockSettingsGet.mockResolvedValue({
      data: () => enabledSettings({ features: { paymentEmails: false, waitlistEmails: true } }),
    });

    // payment source is gated by paymentEmails=false
    const blocked = await queueEmail({ ...baseParams, source: 'payment', type: 'payment_succeeded_email' });
    expect(blocked.skipReason).toBe('feature_disabled');

    // waitlist source still passes (waitlistEmails=true)
    const ok = await queueEmail(baseParams);
    expect(ok.status).toBe('pending');
  });

  it('gate 2: event/test sources have no feature gate', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ features: {} }) });

    const res = await queueEmail({ ...baseParams, source: 'test', type: 'test' });
    expect(res.status).toBe('pending');
  });

  it('gate 3: templateIsActive=false ⇒ skipped/template_inactive', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });

    const res = await queueEmail({ ...baseParams, templateIsActive: false });

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('template_inactive');
  });

  it('gate 4: marketing + isSubscribed=false ⇒ skipped/unsubscribed', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });

    const res = await queueEmail({
      ...baseParams,
      category: 'marketing',
      type: 'waitlist_welcome_email',
      isSubscribed: false,
    });

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('unsubscribed');
  });

  it('gate 4: Contacts consent overrides the isSubscribed fallback (unsubscribed)', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    mockGetContactConsent.mockResolvedValue('unsubscribed');

    const res = await queueEmail({
      ...baseParams,
      category: 'marketing',
      type: 'waitlist_welcome_email',
      isSubscribed: true, // legacy says subscribed, but the Contact says otherwise
    });

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('unsubscribed');
  });

  it('gate 4: Contacts consent subscribed passes even when isSubscribed is unset', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    mockGetContactConsent.mockResolvedValue('subscribed');

    const res = await queueEmail({ ...baseParams, category: 'marketing', type: 'waitlist_welcome_email' });
    expect(res.status).toBe('pending');
  });

  it('gate 4: pending consent blocks marketing even when isSubscribed says true (U2)', async () => {
    // A pending contact signed up but never confirmed their address. U2 makes
    // this the normal state between signup and verification, so the marketing
    // gate must treat it as not-mailable rather than trusting the legacy
    // isSubscribed flag the signup wrote.
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    mockGetContactConsent.mockResolvedValue('pending');

    const res = await queueEmail({
      ...baseParams,
      category: 'marketing',
      type: 'waitlist_welcome_email',
      isSubscribed: true,
    });

    expect(res.status).toBe('skipped');
    expect(res.skipReason).toBe('unsubscribed');
  });

  it('gate 4: pending consent still lets transactional mail through (U2)', async () => {
    // Verification OTPs are transactional — a pending contact must still be able
    // to receive the very email that lets them verify.
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    mockGetContactConsent.mockResolvedValue('pending');

    const res = await queueEmail({ ...baseParams, category: 'transactional' });

    expect(res.status).toBe('pending');
  });

  it('gate 4: transactional ignores consent', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });

    const res = await queueEmail({ ...baseParams, category: 'transactional', isSubscribed: false });

    expect(res.status).toBe('pending');
  });

  it('gate 5: marketing blocked by ANY suppression reason ⇒ suppressed', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
    mockSuppressionGet.mockResolvedValue({ exists: true, data: () => ({ reason: 'unsubscribe' }) });

    const res = await queueEmail({
      ...baseParams,
      category: 'marketing',
      type: 'waitlist_welcome_email',
      isSubscribed: true,
    });

    expect(res.status).toBe('suppressed');
    expect(res.skipReason).toBe('suppressed');
  });

  it('gate 5: transactional blocked only by bounce/complaint', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });

    // soft reason (unsubscribe) does NOT block transactional
    mockSuppressionGet.mockResolvedValue({ exists: true, data: () => ({ reason: 'unsubscribe' }) });
    const ok = await queueEmail({ ...baseParams, category: 'transactional' });
    expect(ok.status).toBe('pending');

    // hard bounce DOES block transactional
    mockSuppressionGet.mockResolvedValue({ exists: true, data: () => ({ reason: 'bounce' }) });
    const blocked = await queueEmail({ ...baseParams, category: 'transactional' });
    expect(blocked.status).toBe('suppressed');
  });

  it('uses provided emailSettings without reading Settings', async () => {
    const res = await queueEmail({ ...baseParams, emailSettings: enabledSettings() as any });

    expect(res.status).toBe('pending');
    expect(mockSettingsGet).not.toHaveBeenCalled();
  });

  it('resolves bcc from settings when not provided', async () => {
    mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ bccEmail: 'admin@site.com' }) });

    await queueEmail(baseParams);

    expect(lastAddArg().bcc).toBe('admin@site.com');
  });

  /**
   * A trigger that retries on failure must never enqueue the same email twice.
   * With a dedupe key the pending log gets a deterministic id and is created,
   * not added; a second attempt is a no-op.
   */
  describe('dedupeKey', () => {
    beforeEach(() => {
      mockSettingsGet.mockResolvedValue({ exists: true, data: () => enabledSettings() });
    });

    it('creates the pending log at an id derived from type + key', async () => {
      const res = await queueEmail({ ...baseParams, type: 'payment_succeeded_email', dedupeKey: 'pay:1' });

      expect(mockDoc).toHaveBeenCalledWith('payment_succeeded_email__pay:1');
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockAdd).not.toHaveBeenCalled();
      expect(res).toEqual({ id: 'payment_succeeded_email__pay:1', status: 'pending' });
    });

    it('strips slashes, which a doc id cannot contain', async () => {
      await queueEmail({ ...baseParams, dedupeKey: 'evt/a/b' });
      expect(mockDoc.mock.calls[0][0]).not.toContain('/');
    });

    it('reports a duplicate instead of writing when the id already exists', async () => {
      mockCreate.mockRejectedValue(Object.assign(new Error('ALREADY_EXISTS'), { code: 6 }));

      const res = await queueEmail({ ...baseParams, dedupeKey: 'pay:1' });
      expect(res.status).toBe('pending');
      expect(res.duplicate).toBe(true);
    });

    it('rethrows any other write failure', async () => {
      mockCreate.mockRejectedValue(Object.assign(new Error('UNAVAILABLE'), { code: 14 }));
      await expect(queueEmail({ ...baseParams, dedupeKey: 'pay:1' })).rejects.toThrow('UNAVAILABLE');
    });

    it('logs a blocked send on an auto-id, so a later retry can still send', async () => {
      mockSettingsGet.mockResolvedValue({ exists: true, data: () => enabledSettings({ isEnabled: false }) });

      const res = await queueEmail({ ...baseParams, dedupeKey: 'pay:1' });
      expect(res.status).toBe('skipped');
      expect(mockAdd).toHaveBeenCalledTimes(1);
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });

  describe('app users (CO6.5a)', () => {
    const appUser = { id: 'h1', fields: { isPro: 'true', 'plan.tier': 'pro' } };

    it('puts the app user id and their merge fields on a pending log', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      await queueEmail({ ...baseParams, subject: 'Your ##APP.plan.tier## plan', template: '<p>Pro: ##APP.isPro|no##</p>', appUser });
      expect(lastAddArg()).toMatchObject({ status: 'pending', appUserId: 'h1', appFields: appUser.fields });
    });

    it('keeps only the fields the email uses, never the whole host document (review S6)', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      const person = { id: 'h1', fields: { isPro: 'true', 'plan.tier': 'pro', phone: '+91 98', city: 'Pune' } };
      await queueEmail({ ...baseParams, subject: 'Hi', template: '<p>##APP.plan.tier## ##APP.missing|x##</p>', appUser: person });
      expect(lastAddArg().appFields).toEqual({ 'plan.tier': 'pro' });
    });

    it('keeps the id on a skipped log, so an unsubscribe still reaches the person, but not the fields', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings({ isEnabled: false }) });
      await queueEmail({ ...baseParams, appUser });
      expect(lastAddArg().appUserId).toBe('h1');
      expect(lastAddArg().appFields).toBeUndefined();
    });

    it('a contact still pending does not block an app user, but a contact who unsubscribed does (review C4)', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      mockGetContactConsent.mockResolvedValue('pending');
      expect((await queueEmail({ ...baseParams, category: 'marketing', isSubscribed: true, appUser })).status).toBe('pending');
      expect((await queueEmail({ ...baseParams, category: 'marketing', isSubscribed: false, appUser })).skipReason).toBe('unsubscribed');
      // A contact's own email is unchanged: pending is not yet mailable.
      expect((await queueEmail({ ...baseParams, category: 'marketing', isSubscribed: true })).skipReason).toBe('unsubscribed');
      mockGetContactConsent.mockResolvedValue('unsubscribed');
      expect((await queueEmail({ ...baseParams, category: 'marketing', isSubscribed: true, appUser })).skipReason).toBe('unsubscribed');
    });

    it('adds nothing for anyone else', async () => {
      mockSettingsGet.mockResolvedValue({ data: () => enabledSettings() });
      await queueEmail(baseParams);
      expect(lastAddArg().appUserId).toBeUndefined();
      expect(lastAddArg().appFields).toBeUndefined();
    });
  });
});

