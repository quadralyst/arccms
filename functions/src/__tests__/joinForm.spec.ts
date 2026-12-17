/**
 * Server-side find-or-create for form membership (#51 part 2).
 *
 * The browser used to query `where('email','==',…)` on member documents to avoid
 * creating a duplicate, which is why the rules had to allow public reads on a
 * collection holding raw email addresses. No rule can permit that query without also
 * permitting "list everyone", so the read moved here.
 *
 * The two properties worth pinning: it never creates a duplicate, and it reveals
 * nothing about whether the address was already known — the response shape is
 * identical either way, so it cannot be used to enumerate a list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { store, added } = vi.hoisted(() => ({
  store: new Map<string, any>(),
  added: [] as { path: string; data: any }[],
}));

let autoId = 0;

function childrenOf(col: string): [string, any][] {
  return [...store.entries()].filter(
    ([path]) => path.startsWith(`${col}/`) && !path.slice(col.length + 1).includes('/'),
  );
}

function docRef(path: string): any {
  const self: any = {
    id: path.split('/').pop(),
    path,
    get: vi.fn(async () => ({ exists: store.has(path), id: self.id, data: () => store.get(path), ref: self })),
    set: vi.fn(async (data: any) => { store.set(path, data); }),
    update: vi.fn(async (data: any) => { store.set(path, { ...(store.get(path) || {}), ...data }); }),
    collection: (sub: string) => collectionApi(`${path}/${sub}`),
  };
  return self;
}

function collectionApi(col: string): any {
  const build = (filters: [string, any][]): any => ({
    where: (field: string, _op: string, value: any) => build([...filters, [field, value]]),
    limit: () => build(filters),
    get: async () => {
      const docs = childrenOf(col)
        .filter(([, d]) => filters.every(([f, v]) => d?.[f] === v))
        .map(([p]) => {
          const ref = docRef(p);
          return { id: ref.id, ref, data: () => store.get(p) };
        });
      return { empty: docs.length === 0, docs, size: docs.length };
    },
  });
  return {
    doc: (id?: string) => docRef(`${col}/${id ?? `auto-${++autoId}`}`),
    add: async (data: any) => {
      const path = `${col}/auto-${++autoId}`;
      store.set(path, data);
      added.push({ path, data });
      return docRef(path);
    },
    ...build([]),
  };
}

vi.mock('../init', () => ({ db: { collection: vi.fn((col: string) => collectionApi(col)) } }));
vi.mock('firebase-admin/firestore', () => ({ Timestamp: { now: () => ({ __ts: true }) } }));
vi.mock('firebase-functions/v2', () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: any) => handler,
  HttpsError: class HttpsError extends Error {
    constructor(public code: string, message: string) { super(message); }
  },
}));

const { mockConsume } = vi.hoisted(() => ({ mockConsume: vi.fn() }));
vi.mock('../auth/accounts', () => ({
  callerKey: () => 'ip-hash',
  consumeRateLimits: mockConsume,
}));
vi.mock('../email-core/unsubscribeSecret', () => ({ getUnsubscribeSecret: async () => 's'.repeat(64) }));

const { joinForm } = await import('../waitlists/joinForm.js');
const { openFormTicket } = await import('../waitlists/formTicket.js');
const { computeEmailHash } = await import('../email-core/unsubscribeToken.js');

const FORM = 'f1';
/** The member id inside the ticket joinForm returned, as the later steps will find it. */
async function call(data: any): Promise<any> {
  const res = await (joinForm as any)({ data, rawRequest: { headers: {}, ip: '1.2.3.4' } });
  return { ...res, memberId: await openFormTicket(res.ticket, data.waitlistId) };
}
const memberCount = () => childrenOf(`Waitlists/${FORM}/users`).length;

describe('joinForm', () => {
  beforeEach(() => {
    store.clear();
    added.length = 0;
    autoId = 0;
    vi.clearAllMocks();
    mockConsume.mockResolvedValue([]);
    store.set(`Waitlists/${FORM}`, { name: 'Founding Circle' });
  });

  describe('validation', () => {
    it('requires a waitlistId', async () => {
      await expect(call({ email: 'a@b.com' })).rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('requires a plausible email', async () => {
      for (const email of ['', 'nope', 'a'.repeat(250) + '@b.com']) {
        await expect(call({ waitlistId: FORM, email })).rejects.toMatchObject({ code: 'invalid-argument' });
      }
    });

    it('refuses a closed form', async () => {
      store.set(`Waitlists/${FORM}`, { name: 'Founding Circle', isActive: false });
      await expect(call({ waitlistId: FORM, email: 'a@b.com' })).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(memberCount()).toBe(0);
    });

    it('refuses a form id with a slash', async () => {
      await expect(call({ waitlistId: `${FORM}/users/x`, email: 'a@b.com' })).rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('refuses a name over 100 characters, or one that is not text', async () => {
      await expect(call({ waitlistId: FORM, email: 'a@b.com', firstName: 'x'.repeat(101) })).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(call({ waitlistId: FORM, email: 'a@b.com', firstName: { a: 1 } })).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(call({ waitlistId: FORM, email: ['a@b.com'] })).rejects.toMatchObject({ code: 'invalid-argument' });
      expect(memberCount()).toBe(0);
    });

    it('refuses form data that is too big, and trims the signup metadata instead', async () => {
      await expect(call({ waitlistId: FORM, email: 'a@b.com', formData: { note: 'x'.repeat(5001) } }))
        .rejects.toMatchObject({ code: 'invalid-argument' });

      const res = await call({
        waitlistId: FORM, email: 'a@b.com', formData: { company: 'Acme' },
        signupMetadata: { referrerUrl: 'r'.repeat(900), junk: [1, 2] },
      });
      const member = store.get(`Waitlists/${FORM}/users/${res.memberId}`);
      expect(member.formData).toEqual({ company: 'Acme' });
      expect(member.signupMetadata).toEqual({ referrerUrl: 'r'.repeat(500), signupMethod: 'form' });
    });

    it('says how they signed up itself: a page cannot claim another way', async () => {
      const res = await call({ waitlistId: FORM, email: 'a@b.com', signupMetadata: { signupMethod: 'google', country: 'India' } });
      const member = store.get(`Waitlists/${FORM}/users/${res.memberId}`);
      expect(member.signupMetadata).toEqual({ country: 'India', signupMethod: 'form' });
    });

    it('keeps only the support fields when the site chose the support scope (docs/features/visit-details.html#scope)', async () => {
      store.set('Settings/site-usage', { visitScope: 'support', visitGroups: ['device'], location: { precision: 'country' } });
      const res = await call({
        waitlistId: FORM, email: 'a@b.com',
        signupMetadata: { utmSource: 'news', pagesViewed: 3, deviceType: 'mobile', browser: 'Safari', country: 'India', isDisposableEmail: false },
      });
      const member = store.get(`Waitlists/${FORM}/users/${res.memberId}`);
      expect(member.signupMetadata).toEqual({ isDisposableEmail: false, deviceType: 'mobile', browser: 'Safari', visitScope: 'support', signupMethod: 'form' });
      store.delete('Settings/site-usage');
    });

    it('counts each join against the caller and the address, before anything is written', async () => {
      await call({ waitlistId: FORM, email: 'A@b.com' });
      expect(mockConsume).toHaveBeenCalledWith([
        expect.objectContaining({ key: 'form-join-ip-ip-hash', max: 60, windowMs: 3600000 }),
        expect.objectContaining({ key: `form-join-${computeEmailHash('a@b.com')}`, max: 10, windowMs: 3600000 }),
      ]);

      mockConsume.mockRejectedValueOnce(Object.assign(new Error('Too many attempts. Please try again later.'), { code: 'resource-exhausted' }));
      await expect(call({ waitlistId: FORM, email: 'other@b.com' })).rejects.toMatchObject({ code: 'resource-exhausted' });
      expect(memberCount()).toBe(1);
    });

    it('refuses a form that does not exist, rather than creating orphan records', async () => {
      await expect(call({ waitlistId: 'ghost', email: 'a@b.com' }))
        .rejects.toMatchObject({ code: 'not-found' });
      expect(added).toHaveLength(0);
    });
  });

  describe('a new member', () => {
    it('creates the member and returns a ticket for it, never its id', async () => {
      const raw = await (joinForm as any)({ data: { waitlistId: FORM, email: 'new@example.com', firstName: 'New' } });

      expect(memberCount()).toBe(1);
      expect(raw).toEqual({ ticket: expect.any(String) });
      const [path] = childrenOf(`Waitlists/${FORM}/users`)[0];
      const id = path.split('/').pop()!;
      expect(raw.ticket).not.toContain(id);
      expect(await openFormTicket(raw.ticket, FORM)).toBe(id);
    });

    // specs/form-gamification-spec.md: signup forms are plain.
    it('writes no referral code, links, position, masked address or referrer', async () => {
      const res = await call({
        waitlistId: FORM, email: 'someone@example.com', origin: 'https://site.example', referredBy: 'CODE1',
      });

      const member = store.get(`Waitlists/${FORM}/users/${res.memberId}`);
      for (const field of ['referralCode', 'referralLink', 'leaderboardLink', 'queuePosition', 'totalReferrals',
        'maskedEmail', 'referredBy', 'waitlistedUserId']) {
        expect(member, field).not.toHaveProperty(field);
      }
      expect(member.waitlistId).toBe(FORM);
    });

    it('starts unconfirmed and unverified', async () => {
      const res = await call({ waitlistId: FORM, email: 'new@example.com' });

      const member = store.get(`Waitlists/${FORM}/users/${res.memberId}`);
      expect(member.isConfirmed).toBe(false);
      expect(member.emailVerified).toBe(false);
    });

    it('lower-cases the address so casing cannot create a second member', async () => {
      const first = await call({ waitlistId: FORM, email: 'Mixed@Example.com' });
      const second = await call({ waitlistId: FORM, email: 'mixed@example.com' });

      expect(second.memberId).toBe(first.memberId);
      expect(memberCount()).toBe(1);
    });

    it("applies the form's default tag server-side", async () => {
      store.set(`Waitlists/${FORM}`, { name: 'Founding Circle', defaultTagId: 'tag-vip' });

      const res = await call({ waitlistId: FORM, email: 'new@example.com' });

      expect(store.get(`Waitlists/${FORM}/users/${res.memberId}`).tags).toEqual(['tag-vip']);
    });

  });

  describe('a returning member', () => {
    it('never creates a duplicate — this is what the client-side read used to prevent', async () => {
      const first = await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'A' });
      const second = await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'A' });

      expect(second.memberId).toBe(first.memberId);
      expect(memberCount()).toBe(1);
    });

    it('returns the same shape as a new join, so it cannot be used to probe for members', async () => {
      // The reason this is find-or-create rather than a lookup: a caller must not be
      // able to tell whether an address is already on the list.
      const fresh = await call({ waitlistId: FORM, email: 'a@example.com' });
      const repeat = await call({ waitlistId: FORM, email: 'a@example.com' });

      expect(Object.keys(repeat).sort()).toEqual(Object.keys(fresh).sort());
      expect(Object.keys(repeat).sort()).toEqual(['memberId', 'ticket']);
      expect(repeat).not.toHaveProperty('exists');
      expect(repeat).not.toHaveProperty('isExisting');
      expect(repeat).not.toHaveProperty('verified');
    });

    it('updates the name while still unconfirmed', async () => {
      const first = await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'Old' });
      await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'New' });

      expect(store.get(`Waitlists/${FORM}/users/${first.memberId}`).firstName).toBe('New');
    });

    it('keeps the confirmed name, ignoring whatever a later form fill says', async () => {
      const first = await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'Verified' });
      store.set(`Waitlists/${FORM}/users/${first.memberId}`, {
        ...store.get(`Waitlists/${FORM}/users/${first.memberId}`), isConfirmed: true,
      });

      await call({ waitlistId: FORM, email: 'dup@example.com', firstName: 'Impostor' });

      expect(store.get(`Waitlists/${FORM}/users/${first.memberId}`).firstName).toBe('Verified');
    });

    it('creates no registry record at all (U6)', async () => {
      await call({ waitlistId: FORM, email: 'dup@example.com' });
      await call({ waitlistId: FORM, email: 'dup@example.com' });

      expect(childrenOf('WaitlistedUsers')).toHaveLength(0);
    });
  });

  // RF6 6.2: the sign-up form's hidden field, as the contact form has.
  describe('the hidden field', () => {
    it('answers a filled one like a join, with a ticket, and stores and counts nothing', async () => {
      const raw = await (joinForm as any)({ data: { waitlistId: FORM, email: 'bot@example.com', arc_website: 'http://spam.example' } });

      expect(raw).toEqual({ ticket: expect.any(String) });
      expect(raw.ticket.split('.')).toHaveLength(4);
      expect(memberCount()).toBe(0);
      expect(added).toHaveLength(0);
      expect(mockConsume).not.toHaveBeenCalled();
      // The ticket opens, so it looks like any other, but names nobody on the list.
      const memberId = await openFormTicket(raw.ticket, FORM);
      expect(memberId).toBeTruthy();
      expect(store.has(`Waitlists/${FORM}/users/${memberId}`)).toBe(false);
    });

    it('lets an empty or blank one through as a person', async () => {
      await call({ waitlistId: FORM, email: 'one@example.com', arc_website: '' });
      await call({ waitlistId: FORM, email: 'two@example.com', arc_website: '   ' });
      expect(memberCount()).toBe(2);
    });

    it('still refuses a request with no form id or address', async () => {
      await expect(call({ email: 'a@b.com', arc_website: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(call({ waitlistId: FORM, arc_website: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' });
    });
  });

  it('does not send the code — the caller asks for that separately', async () => {
    // Keeping the send in requestFormOtp means one throttle and one place that decides
    // whether a form verifies at all.
    const res = await call({ waitlistId: FORM, email: 'new@example.com' });

    expect(res).not.toHaveProperty('sent');
    expect(store.has(`form_otps/${FORM}_new@example.com`)).toBe(false);
  });
});
