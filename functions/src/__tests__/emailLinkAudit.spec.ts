/**
 * Every email Arc CMS sends by default, filled in with sample data the way it is sent,
 * has only links and images a mail client can open: full https addresses (or mailto:
 * and tel: links), no path such as /admin/users, nothing empty, no tag left over.
 * A new default email, or a link added to one, is checked here without a change.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../init', () => ({ db: { collection: vi.fn() } }));
vi.mock('../constant', () => ({ constant: { isProduction: true, live_url: '', local_url: 'http://localhost:4200' } }));

import { processEmailTemplate } from '../mail-config/mailConfig.js';
import { DEFAULT_TEMPLATES, buildWaitlistTemplateDefs } from '../email-core/defaultTemplates.js';
import { DEFAULT_EMAIL_BRAND, wrapInEmailLayout } from '../email-core/emailLayout.js';
import { UNSUBSCRIBE_LINK_BODY } from '../email-core/unsubscribeLegacyLink.js';
import { emailLink, emailLinkProblems, notificationsPage } from '../email-core/emailLinks.js';
import { getPublicBaseUrl } from '../email-core/unsubscribeToken.js';
import { POWERED_BY_EMAIL_HTML } from '../shared/html-document.js';

const SETTINGS = {
  liveUrl: 'https://site.example.com',
  unsubscribeSecret: 'sample-secret',
  companyName: 'Sample Co',
  senderName: 'Sample Co',
  senderEmail: 'hello@site.example.com',
} as const;
const BASE = getPublicBaseUrl(SETTINGS.liveUrl);

/** Sample values for every tag the default emails use, as the senders put them on the log. */
const SAMPLE = {
  toEmail: 'reader@example.com',
  toName: 'Asha',
  otp: '123456',
  waitlistName: 'Early access',
  title: 'New sign-up',
  body: 'Someone signed up.',
  currency: 'USD',
  price: '10.00',
  paymentStatus: 'paid',
  subscriptionPlan: 'Pro',
  renewalDate: '1 January 2027',
  trialEndsAt: '1 January 2027',
  updatesEndDate: '1 January 2027',
};

/** The email as it goes out: tags filled in, and the "Built with" line it may carry. */
async function sent(template: string, extra: Record<string, unknown> = {}) {
  const result = await processEmailTemplate({ ...SAMPLE, subject: 'x', template, ...extra } as never, SETTINGS as never);
  return { html: result.template + POWERED_BY_EMAIL_HTML, unmapped: result.unmappedTags };
}

/** Each default email by name, with its words and the log fields its sender adds. */
const EMAILS: { name: string; body: string; extra?: Record<string, unknown> }[] = [
  ...DEFAULT_TEMPLATES.map((t) => ({
    name: t.type,
    body: t.body,
    // A notification email carries the link onNotificationCreate gives it: an admin alert's path.
    extra: t.type === 'notification_generic_email' ? { link: emailLink('/admin/users', BASE, notificationsPage('admin')) } : undefined,
  })),
  ...buildWaitlistTemplateDefs().map((t) => ({ name: t.type, body: t.body })),
  { name: 'unsubscribe_link_email', body: wrapInEmailLayout(UNSUBSCRIBE_LINK_BODY, { ...DEFAULT_EMAIL_BRAND, logoUrl: 'https://site.example.com/logo.png' }) },
];

describe('default email links', () => {
  it('covers every default email', () => {
    expect(EMAILS.map((e) => e.name)).toEqual(expect.arrayContaining([
      'signup_otp_email', 'password_reset_otp_email', 'pin_reset_otp_email', 'signup_welcome_email',
      'notification_generic_email', 'admin_digest_email', 'waitlist_welcome_email', 'waitlist_verify_otp_email', 'unsubscribe_link_email',
    ]));
  });

  for (const email of EMAILS) {
    it(`${email.name} has only full https links and images, with every tag filled`, async () => {
      const { html, unmapped } = await sent(email.body, email.extra);
      expect(emailLinkProblems(html), email.name).toEqual([]);
      expect(unmapped, email.name).toEqual([]);
    });
  }

  it('would catch the bug it was written for: an alert sent with its in-app path', async () => {
    const generic = DEFAULT_TEMPLATES.find((t) => t.type === 'notification_generic_email')!;
    const { html } = await sent(generic.body, { link: '/admin/users' });
    expect(emailLinkProblems(html)).toEqual(['href="/admin/users" is not a full https address']);
  });

  it('a notification with no link, or an unsafe one, still links to the reader\'s notifications', async () => {
    const generic = DEFAULT_TEMPLATES.find((t) => t.type === 'notification_generic_email')!;
    for (const link of [undefined, '', 'javascript:alert(1)']) {
      const { html } = await sent(generic.body, { link: emailLink(link, BASE, notificationsPage('user')) });
      expect(html).toContain('href="https://site.example.com/notifications"');
      expect(emailLinkProblems(html)).toEqual([]);
    }
  });

  it('a notification link that is already a full address goes out as written', async () => {
    const generic = DEFAULT_TEMPLATES.find((t) => t.type === 'notification_generic_email')!;
    const { html } = await sent(generic.body, { link: emailLink('https://elsewhere.example.org/a?b=1', BASE, '/notifications') });
    expect(html).toContain('href="https://elsewhere.example.org/a?b=1"');
  });
});

describe('emailLinkProblems', () => {
  it('names a path, an empty address, http, a leftover tag, and a relative image', () => {
    expect(emailLinkProblems([
      '<a href="/admin/users">a</a>', '<a href="">b</a>', '<a href>c</a>', '<a href="http://x.example.com">d</a>',
      '<a href="##LINK##">e</a>', '<img src="/logo.png">', '<a href="javascript:alert(1)">f</a>',
    ].join(''))).toHaveLength(7);
  });

  it('accepts full https addresses, mailto and tel links, and a named anchor', () => {
    expect(emailLinkProblems([
      '<a style="x" href="https://x.example.com/p?q=1">a</a>', "<a href='mailto:a@example.com'>b</a>", '<a href=tel:+15550100>c</a>',
      '<img alt="" src="https://x.example.com/i.png">', '<a name="top">d</a>', '<a data-href="/x" href="https://x.example.com">e</a>',
    ].join(''))).toEqual([]);
  });
});
