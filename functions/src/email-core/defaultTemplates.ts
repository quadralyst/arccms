import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import type { EmailCategory, EmailSettings } from '../types.js';

/**
 * Phase 2 default transactional/marketing templates.
 *
 * Seeded idempotently by {@link ensureDefaultTemplates}. Each type gets a
 * deterministic doc id (= the type key) so re-seeding never duplicates and the
 * `where('type','==',…)` lookups used by senders resolve unambiguously.
 *
 * Templates are intentionally simple HTML with ##TAG## merge fields; Phase 4
 * (brand kit + block editor) re-authors them as block designs.
 */

export interface DefaultTemplateDef {
  type: string;
  category: EmailCategory;
  subject: string;
  title: string;
  previewText: string;
  /** Builder so sender identity from settings is baked in at seed time. */
  body: string;
}

/** Minimal branded shell shared by all default templates. */
function shell(inner: string, opts: { marketing?: boolean } = {}): string {
  const unsubscribe = opts.marketing
    ? `<p style="margin:24px 0 0;font-size:12px;color:#9ca3af;">
         You are receiving this email because you signed up.
         <a href="##UNSUBSCRIBE_LINK##" style="color:#9ca3af;">Unsubscribe</a>.
       </p>`
    : '';
  return `<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="padding:40px;color:#374151;line-height:1.6;">
    ${inner}
    ${unsubscribe}
  </div>
  <div style="text-align:center;padding:20px;font-size:12px;color:#9ca3af;border-top:1px solid #e5e7eb;">
    © ${new Date().getFullYear()} ##COMPANY_NAME##. All rights reserved.
  </div>
</div>`;
}

/** The canonical default template set. */
export const DEFAULT_TEMPLATES: DefaultTemplateDef[] = [
  {
    type: 'signup_otp_email',
    category: 'transactional',
    subject: 'Your verification code',
    title: 'Signup OTP Email',
    previewText: 'Your one-time verification code',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Verify your email</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Use this one-time code to verify your email address. It is valid for 10 minutes.</p>
      <div style="text-align:center;margin:0 0 20px;">
        <span style="display:inline-block;background:#e0f2fe;color:#0369a1;font-size:32px;font-weight:700;letter-spacing:6px;padding:14px 28px;border-radius:8px;border:2px dashed #93c5fd;">##OTP##</span>
      </div>
      <p style="margin:0;font-size:14px;color:#6b7280;">If you didn't request this, you can safely ignore this email.</p>`),
  },
  {
    // Forgot password (auth/passwordReset.ts): the code the sign-in page asks for.
    type: 'password_reset_otp_email',
    category: 'transactional',
    subject: 'Your password reset code',
    title: 'Password Reset Code Email',
    previewText: 'Your code to choose a new password',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Reset your password</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Use this code on the sign-in page to choose a new password. It is valid for 10 minutes.</p>
      <div style="text-align:center;margin:0 0 20px;">
        <span style="display:inline-block;background:#e0f2fe;color:#0369a1;font-size:32px;font-weight:700;letter-spacing:6px;padding:14px 28px;border-radius:8px;border:2px dashed #93c5fd;">##OTP##</span>
      </div>
      <p style="margin:0;font-size:14px;color:#6b7280;">If you didn't ask for this, you can ignore this email: your password stays as it is.</p>`),
  },
  {
    // A code before a sensitive action (auth/freshCode.ts) or on a new device: ##CODE_FOR##
    // says what for, such as "delete your account" (auth/freshCodeWords.ts).
    type: 'fresh_code_email',
    category: 'transactional',
    subject: 'Your code to ##CODE_FOR##',
    title: 'Confirm Code Email',
    previewText: "Your code to confirm it's you",
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Confirm it's you</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Use this code to ##CODE_FOR##. It is valid for 10 minutes.</p>
      <div style="text-align:center;margin:0 0 20px;">
        <span style="display:inline-block;background:#e0f2fe;color:#0369a1;font-size:32px;font-weight:700;letter-spacing:6px;padding:14px 28px;border-radius:8px;border:2px dashed #93c5fd;">##OTP##</span>
      </div>
      <p style="margin:0;font-size:14px;color:#6b7280;">If you didn't ask for this, you can ignore this email: nothing changes without the code.</p>`),
  },
  {
    // Forgot PIN, or a first PIN, for an email account (auth/emailPin.ts).
    type: 'pin_reset_otp_email',
    category: 'transactional',
    subject: 'Your PIN reset code',
    title: 'PIN Reset Code Email',
    previewText: 'Your code to choose a new PIN',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Choose a new PIN</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Use this code on the sign-in page to choose your 6-digit PIN. It is valid for 10 minutes.</p>
      <div style="text-align:center;margin:0 0 20px;">
        <span style="display:inline-block;background:#e0f2fe;color:#0369a1;font-size:32px;font-weight:700;letter-spacing:6px;padding:14px 28px;border-radius:8px;border:2px dashed #93c5fd;">##OTP##</span>
      </div>
      <p style="margin:0;font-size:14px;color:#6b7280;">If you didn't ask for this, you can ignore this email: your PIN stays as it is.</p>`),
  },
  {
    type: 'signup_welcome_email',
    category: 'marketing',
    subject: 'Welcome aboard!',
    title: 'Signup Welcome Email',
    previewText: 'Welcome, your account is ready',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Welcome, ##NAME##!</h1>
      <p style="margin:0 0 20px;">Your account is ready. We're glad to have you with us.</p>
      <p style="margin:0 0 20px;">If you have any questions, just reply to this email. We're happy to help.</p>`, { marketing: true }),
  },
  {
    type: 'updates_ending_email',
    category: 'transactional',
    subject: 'Your free updates are ending soon',
    title: 'Updates Ending Reminder',
    previewText: 'Your included updates window is ending soon',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Your updates window is ending</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Your included free updates end on <strong>##UPDATES_END_DATE##</strong>. After that date you'll keep everything you have today, but won't receive new updates unless you renew.</p>
      <p style="margin:0;">Thank you for your support!</p>`),
  },
  {
    type: 'payment_succeeded_email',
    category: 'transactional',
    subject: 'Payment received, thank you',
    title: 'Payment Succeeded',
    previewText: 'We received your payment',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Payment received</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Thank you! We've received your payment of <strong>##PAYMENT_AMOUNT##</strong> for <strong>##SUBSCRIPTION_PLAN##</strong>.</p>
      <p style="margin:0;">Your next renewal date is <strong>##RENEWAL_DATE##</strong>.</p>`),
  },
  {
    type: 'payment_failed_email',
    category: 'transactional',
    subject: 'Your payment could not be processed',
    title: 'Payment Failed',
    previewText: 'Action needed: payment failed',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Payment failed</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">We were unable to process your payment of <strong>##PAYMENT_AMOUNT##</strong> for <strong>##SUBSCRIPTION_PLAN##</strong>.</p>
      <p style="margin:0;">Please update your payment method to keep your access active.</p>`),
  },
  {
    type: 'subscription_lifecycle_email',
    category: 'transactional',
    subject: 'An update about your subscription',
    title: 'Subscription Update',
    previewText: 'Your subscription status changed',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Subscription update</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">The status of your <strong>##SUBSCRIPTION_PLAN##</strong> subscription is now: <strong>##PAYMENT_STATUS##</strong>.</p>
      <p style="margin:0;">If you have any questions about this change, just reply to this email.</p>`),
  },
  {
    type: 'notification_generic_email',
    category: 'transactional',
    subject: '##TITLE##',
    title: 'Generic Notification',
    previewText: 'You have a new notification',
    body: shell(`
      <h1 style="font-size:20px;color:#111827;margin:0 0 16px;">##TITLE##</h1>
      <p style="margin:0 0 20px;">##BODY##</p>
      <p style="margin:0;"><a href="##LINK##" style="color:#3b82f6;">View details</a></p>`),
  },
  {
    type: 'admin_digest_email',
    category: 'transactional',
    subject: 'Your daily summary',
    title: 'Admin Daily Digest',
    previewText: 'Your last 24 hours at a glance',
    body: shell(`
      <h1 style="font-size:20px;color:#111827;margin:0 0 16px;">Daily summary</h1>
      <p style="margin:0 0 20px;">Here's what happened in the last 24 hours:</p>
      <div style="margin:0 0 20px;">##BODY##</div>`),
  },
  {
    type: 'trial_ending_email',
    category: 'transactional',
    subject: 'Your free trial ends soon',
    title: 'Trial Ending',
    previewText: 'Your trial is ending soon',
    body: shell(`
      <h1 style="font-size:22px;color:#111827;margin:0 0 20px;">Your trial is ending</h1>
      <p style="margin:0 0 20px;">Hello ##NAME##,</p>
      <p style="margin:0 0 20px;">Your free trial of <strong>##SUBSCRIPTION_PLAN##</strong> ends on <strong>##TRIAL_ENDS_AT##</strong>.</p>
      <p style="margin:0;">Upgrade now to keep uninterrupted access.</p>`),
  },
];

/* ------------------------------------------------------------------ *
 * Per-form (waitlist) templates
 *
 * Seeded per signup form by `onWaitlistsCreate`, not globally: each form owns
 * its double-opt-in (OTP) and welcome email so admins can give every form its
 * own content and layout (audience-unification spec U-D5). The bodies live here
 * so the functions side has ONE default-template source.
 * ------------------------------------------------------------------ */

export const WAITLIST_TEMPLATE_TYPES = ['waitlist_welcome_email', 'waitlist_verify_otp_email'] as const;
export type WaitlistTemplateType = (typeof WAITLIST_TEMPLATE_TYPES)[number];

/**
 * Canonical per-form template doc id.
 *
 * `${formId}_${type}` — the scheme the admin templates page already writes.
 * Before U1 the create trigger used `${type}_${formId}`, so the same logical
 * template could exist twice; `normalizeWaitlistTemplateIds` merges those onto
 * this id.
 */
export function waitlistTemplateDocId(formId: string, type: string): string {
  return `${formId}_${type}`;
}

export interface WaitlistTemplateDef {
  type: WaitlistTemplateType;
  category: EmailCategory;
  subject: string;
  title: string;
  previewText: string;
  body: string;
}

/** The card around a welcome email's words, with the unsubscribe line and footer. */
function welcomeCard(heading: string, middle: string, year: number | string): string {
  return `<div class="container" style="width: 100%; max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);">
  <div class="header" style="background-color: #2c3e50; color: #ffffff; text-align: center; padding: 40px 20px;">
    <h1 style="margin: 0; font-size: 28px; font-weight: 700;">
      ${heading}
    </h1>
  </div>
  <div class="content" style="padding: 40px; text-align: center; color: #34495e; line-height: 1.6;">
    <p style="margin: 0 0 20px; font-size: 16px;">
      Hello,
    </p>
${middle}    <p style="margin: 0 0 20px; font-size: 16px;">
      Best regards,
      <br>
      The Team
    </p>
<br>
---
<br>
<span style="font-size: 10px; color: #777777;">
  You are receiving this email because you signed up.
  <br>
  If you no longer wish to receive these emails, please
  <a href="##UNSUBSCRIBE_LINK##" style="color: #777777;">
    unsubscribe here
  </a>
  .
</span>
  </div>
  <div class="footer" style="text-align: center; padding: 20px; font-size: 12px; color: #9baec8; border-top: 1px solid #e2e8f0;">
    <p style="margin: 0; font-size: 12px; color: #9baec8;">
      © ${year}. All rights reserved.
    </p>
  </div>
</div>
`;
}

/** The default welcome: a plain confirmation (specs/form-gamification-spec.md). */
export function welcomeBody(year: number | string): string {
  return welcomeCard("You're on the list!", `    <p style="margin: 0 0 20px; font-size: 16px;">
      Thanks for signing up for ##WAITLIST##. We're glad to have you.
    </p>
    <p style="margin: 0 0 20px; font-size: 16px;">
      We'll be in touch soon.
    </p>
`, year);
}

/**
 * The welcome bodies earlier versions seeded, with a referral link and a
 * leaderboard button. Signup forms have neither any more, so an untouched copy
 * is replaced by {@link welcomeBody} (see {@link isOldDefaultWelcomeBody}).
 */
function oldWelcomeBodies(year: string): string[] {
  const middle = `    <p style="margin: 0 0 20px; font-size: 16px;">
      Thank you for joining our waitlist! We're excited to have you. You can check your progress and see your rank on the leaderboard by clicking the links below.
    </p>
    <a href=##REFERRAL_LINK## style="display: inline-block; text-decoration: none; color: #ffffff; font-weight: 600; font-size: 16px; padding: 12px 24px; border-radius: 8px; margin: 10px; background-color: #3498db;">
      Your Referral Link
    </a>
    <a href=##LEADERBOARD_LINK## style="display: inline-block; text-decoration: none; color: #ffffff; font-weight: 600; font-size: 16px; padding: 12px 24px; border-radius: 8px; margin: 10px; background-color: #3498db;">
      Waitlist Leaderboard
    </a>
    <p style="margin: 0 0 20px; font-size: 16px; margin-top: 32px;">
      We'll notify you as soon as your spot is ready.
    </p>
`;
  return ["You're on the ##WAITLIST## Waitlist!", "You're on the Waitlist!"].map((heading) => welcomeCard(heading, middle, year));
}

/** Whitespace and the footer year never count, so a body seeded in any year matches. */
function comparable(body: string): string {
  return body.replace(/©\s*\d{4}/g, '© YEAR').replace(/\s+/g, ' ').trim();
}

/** Is this welcome body exactly an old default, which nobody has edited? */
export function isOldDefaultWelcomeBody(body: unknown): boolean {
  if (typeof body !== 'string' || !body.includes('##LEADERBOARD_LINK##')) return false;
  const text = comparable(body);
  return oldWelcomeBodies('YEAR').some((old) => comparable(old) === text);
}

/** Default per-form template set. Built per call so the footer year is current. */
export function buildWaitlistTemplateDefs(): WaitlistTemplateDef[] {
  const currentYear = new Date().getFullYear();

  return [
    {
      type: 'waitlist_welcome_email',
      category: 'marketing',
      // Subjects go through the same ##TAG## pass as the body (mailConfig.ts), so
      // this resolves to the form's own name. It used to be the literal string
      // "Waitlist welcome email", which is what recipients actually saw.
      subject: WELCOME_SUBJECT_DEFAULT,
      title: 'Waitlist welcome email',
      previewText: '',
      body: welcomeBody(currentYear),
    },
    {
      type: 'waitlist_verify_otp_email',
      category: 'transactional',
      subject: 'Verify Your Email to Join the Waitlist',
      title: 'Waitlist verify OTP Email',
      previewText: '',
      body: `<div class="container" style="max-width: 600px; margin: 20px auto; background-color: #ffffff; border-radius: 12px; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1); overflow: hidden; padding: 40px; box-sizing: border-box;">
  <div class="header" style="text-align: center; padding-bottom: 20px; border-bottom: 1px solid #e5e7eb;">
    <h1 style="font-size: 24px; font-weight: 600; color: #1f2937; margin: 0;">
      Verification Code
    </h1>
  </div>
  <div class="content" style="padding: 30px 0; text-align: center;">
    <p style="font-size: 16px; line-height: 1.6; color: #4b5563; margin: 0 0 20px;">
      Hello,
    </p>
    <p style="font-size: 16px; line-height: 1.6; color: #4b5563; margin: 0 0 20px;">
      You have requested to join our waitlist. Please use the following One-Time Password (OTP) to verify your email address. This code is valid for 15 minutes.
    </p>
    <div class="otp-code" style="display: inline-block; background-color: #e0f2fe; color: #0369a1; font-size: 32px; font-weight: 600; letter-spacing: 4px; padding: 15px 30px; border-radius: 8px; margin-bottom: 20px; border: 2px dashed #93c5fd;">##OTP##

    </div>
    <p class="otp-note" style="font-size: 14px; color: #6b7280; margin-bottom: 30px;">
      If you did not request this, please ignore this email.
    </p>
    <p style="font-size: 16px; line-height: 1.6; color: #4b5563; margin: 0 0 20px;">
      Thank you!</p>
  </div>
  <div class="footer" style="text-align: center; padding-top: 20px; border-top: 1px solid #e5e7eb;">
    <p style="font-size: 12px; color: #9ca3af; margin: 0;">
      © ${currentYear} Arc CMS. All rights reserved.</p>
  </div>
</div>
`,
    },
  ];
}

export interface SeedResult {
  created: string[];
  skipped: string[];
}

/**
 * Idempotently ensure a default template exists for every type.
 *
 * A type is considered present if ANY EmailTemplate doc already has that `type`
 * (so admin-created or previously-seeded docs are never duplicated). Missing
 * types are created with a deterministic doc id (= the type) and marked active.
 */
export async function ensureDefaultTemplates(): Promise<SeedResult> {
  let settings: EmailSettings | undefined;
  try {
    const snap = await db.collection('Settings').doc('email').get();
    settings = snap.data() as EmailSettings | undefined;
  } catch {
    /* fall back to blank sender identity */
  }

  // Blank when nothing names a sender yet: sendMail fills it in (sender.ts).
  const senderName = settings?.senderName || '';
  const senderEmail = settings?.senderEmail || '';

  const created: string[] = [];
  const skipped: string[] = [];

  for (const def of DEFAULT_TEMPLATES) {
    const existing = await db
      .collection('EmailTemplate')
      .where('type', '==', def.type)
      .limit(1)
      .get();

    if (!existing.empty) {
      skipped.push(def.type);
      continue;
    }

    const now = Timestamp.now();
    await db.collection('EmailTemplate').doc(def.type).set({
      id: def.type,
      type: def.type,
      category: def.category,
      subject: def.subject,
      title: def.title,
      previewText: def.previewText,
      template: def.body,
      senderName,
      senderEmail,
      isActive: true,
      editorVersion: 'html',
      scope: 'global',
      createdBy: 'system',
      createdAt: now,
      modifiedBy: 'system',
      modifiedAt: now,
    });
    created.push(def.type);
  }

  return { created, skipped };
}

/**
 * Subjects that earlier versions shipped as the welcome default.
 *
 * The default is now `Welcome to ##WAITLIST##`, but `ensureWaitlistTemplates` never
 * overwrites an existing doc — so on an upgraded install every form would keep the
 * literal subject "Waitlist welcome email", which is what recipients were actually
 * seeing. These are the values safe to replace, and only on a template no human has
 * touched (see {@link isUntouchedSystemTemplate}).
 */
export const WELCOME_SUBJECT_DEFAULT = 'Welcome to ##WAITLIST##';

export const SUPERSEDED_WELCOME_SUBJECTS = [
  'Waitlist welcome email',
  'Welcome to the waitlist!',
];

/**
 * Did *we* seed this template, rather than a human creating it from scratch?
 *
 * Guards the subject upgrade. Note what this deliberately does **not** check:
 * `modifiedBy`. Requiring the template to be wholly untouched sounded safer, but on
 * real data it blocked the very case the upgrade exists for — an admin had edited
 * the body in the block editor (`modifiedBy: 'admin'`, plus a `design` field) while
 * never touching the subject, which was still byte-identical to the old default
 * `'Waitlist welcome email'`. That is what recipients saw.
 *
 * A subject that exactly matches a superseded default is strong evidence nobody
 * chose it, so the upgrade is scoped to that exact-match case (see
 * {@link SUPERSEDED_WELCOME_SUBJECTS}) and never rewrites a body. A template a human
 * created outright is still left alone entirely.
 */
export function isUntouchedSystemTemplate(data: Record<string, unknown>): boolean {
  const createdBy = data['createdBy'];
  return createdBy === undefined || createdBy === null || createdBy === 'system';
}

/**
 * A form's display name, never blank.
 *
 * `##WAITLIST##` resolves to '' when unmapped, so a welcome subject of
 * `Welcome to ##WAITLIST##` would ship reading "Welcome to ". Every path that
 * feeds a form name into an email goes through here.
 */
export function waitlistDisplayName(name?: string | null): string {
  return (name || '').trim() || 'our waitlist';
}

/**
 * Does this form already have a template of this type, under **any** doc id?
 *
 * Deliberately the same query the senders run, because the collection holds three
 * historical id schemes — random auto-ids (the admin page's early `addDoc` path),
 * legacy `${type}_${formId}`, and canonical `${formId}_${type}`. Anything that
 * decides presence by doc id alone will duplicate templates for the older forms.
 *
 * Exported so the backfill's dry run reports exactly what the real run would do.
 */
export async function formTemplateExists(formId: string, type: string): Promise<boolean> {
  return (await findFormTemplate(formId, type)) !== null;
}

/** The form's template of this type, by the same query the senders run, or null. */
async function findFormTemplate(formId: string, type: string): Promise<FirebaseFirestore.QueryDocumentSnapshot | null> {
  const snap = await db
    .collection('EmailTemplate')
    .where('waitlistId', '==', formId)
    .where('type', '==', type)
    .limit(1)
    .get();
  return snap.empty ? null : snap.docs[0];
}

/**
 * Replace a welcome body that is still exactly an old default, with its referral
 * link and leaderboard buttons, by today's plain one (specs/form-gamification-spec.md).
 * A body anyone edited, or one built in the block editor, is left alone.
 */
async function upgradeOldWelcomeBody(doc: FirebaseFirestore.QueryDocumentSnapshot, body: string): Promise<boolean> {
  const data = doc.data() || {};
  if (data['design'] || !isUntouchedSystemTemplate(data) || !isOldDefaultWelcomeBody(data['template'])) return false;
  await doc.ref.update({ template: body, modifiedAt: Timestamp.now() });
  return true;
}

/**
 * Idempotently ensure a signup form has its own OTP + welcome templates.
 *
 * Previously these were created *only* by the `onWaitlistsCreate` trigger, so a
 * form that missed it — created before the trigger existed, imported, restored,
 * or written by a migration where the trigger did not fire — had none, forever.
 * `getEmailTemplate` then fell through to a global lookup that (until this
 * change) could return a *different* form's customised template. Calling this at
 * every point of use is what makes the defaults self-healing.
 *
 * Deliberately unconditional: a deleted template comes back. `isActive: false` is
 * the off switch for a form's email, not deletion — `queueEmail` already gates on
 * it, and a missing template is indistinguishable from a never-seeded one.
 *
 * Existing docs are never overwritten, so admin edits survive. The one exception
 * is a welcome body still exactly an old default with referral and leaderboard
 * buttons, which becomes the plain one (see upgradeOldWelcomeBody).
 */
export async function ensureWaitlistTemplates(formId: string): Promise<SeedResult> {
  const created: string[] = [];
  const skipped: string[] = [];
  if (!formId) return { created, skipped };

  // The form must exist. This runs from `requestFormOtp`, which is public by
  // necessity (a visitor has no account), so without this check anyone could post
  // arbitrary waitlistIds and have us write two EmailTemplate docs per id —
  // unbounded orphan documents from an unauthenticated endpoint.
  if (!(await db.collection('Waitlists').doc(formId).get()).exists) {
    return { created, skipped };
  }

  let settings: EmailSettings | undefined;
  try {
    settings = (await db.collection('Settings').doc('email').get()).data() as EmailSettings | undefined;
  } catch {
    /* fall back to a blank sender identity */
  }
  const senderName = settings?.senderName || '';
  const senderEmail = settings?.senderEmail || '';

  const batch = db.batch();
  for (const def of buildWaitlistTemplateDefs()) {
    const docId = waitlistTemplateDocId(formId, def.type);
    const docRef = db.collection('EmailTemplate').doc(docId);

    // Presence is decided by the same (waitlistId, type) query the senders use —
    // NOT by whether the canonical doc id exists.
    //
    // Live data carries three id schemes: random auto-ids from the admin page's
    // early `addDoc` path, the legacy `${type}_${formId}` the old create trigger
    // wrote, and today's canonical `${formId}_${type}`. Keying the check on the
    // canonical id alone would declare a form "missing" while it in fact has a
    // customised template under one of the other ids, and then write a second one.
    // The senders' `limit(1)` would pick between them by document key, and the
    // admin page — which saves to the canonical id — would end up editing a
    // different doc than the one actually being sent.
    const existing = await findFormTemplate(formId, def.type);
    if (existing) {
      if (def.type === 'waitlist_welcome_email' && await upgradeOldWelcomeBody(existing, def.body)) {
        logger.info(`ensureWaitlistTemplates: ${formId}'s welcome had the old default body; now the plain one.`);
      }
      skipped.push(def.type);
      continue;
    }
    const now = Timestamp.now();
    batch.set(docRef, {
      id: docId,
      waitlistId: formId,
      type: def.type,
      category: def.category,
      subject: def.subject,
      title: def.title,
      previewText: def.previewText,
      template: def.body,
      senderName,
      senderEmail,
      isActive: true,
      editorVersion: 'html',
      scope: 'form',
      createdBy: 'system',
      createdAt: now,
      modifiedBy: 'system',
      modifiedAt: now,
    });
    created.push(def.type);
  }

  if (created.length > 0) await batch.commit();
  return { created, skipped };
}
