import { emailOfUsername } from './usernames.js';
import { onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { createHash, randomInt } from 'node:crypto';
import { db } from '../init.js';
import { queueEmail } from '../email-core/queueEmail.js';
import { computeEmailHash } from '../email-core/unsubscribeToken.js';
import { ensureDefaultTemplates } from '../email-core/defaultTemplates.js';
import type { EmailSettings, EmailTemplateData } from '../types.js';
import { accountEmailInLanguage } from '../email-core/appEmailTemplates.js';
import { codeForWords, NEW_DEVICE_PURPOSE } from './freshCodeWords.js';
import { normalizeLanguage } from '../email-core/emailLanguages.js';
import { callerKey, consumeRateLimits, releaseRateLimit, requireOwnRecord } from './accounts.js';
import { newOtpTicket, ticketMatches } from './otpTicket.js';
import { isWarmUp, WARM } from './warmUp.js';
import { refuse } from './refusal.js';
import { phoneOnlyAccounts, phoneOnlyRefusal } from './phoneOnlyAccounts.js';
import { codeAskedAgain, codeSealKey, refuseWithinWait, reusableCode, sealCode } from './codeSeal.js';
import { beforeCodeCheck, countWrongCode } from './codeGuesses.js';
import { emailForLog } from './logSafe.js';

const HOUR = 60 * 60 * 1000;

/** OTP lifetime. */
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
/** Minimum gap between resends for the same address. */
const RESEND_THROTTLE_MS = 60 * 1000; // 60 seconds
/** Max verify attempts before a fresh code is required. */
const MAX_ATTEMPTS = 5;

const SIGNUP_OTP_COLLECTION = 'signup_otps';

function normalizeEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase();
}

/**
 * The language a code email is asked for in: the member's, which the sign-in page
 * sends (specs/app-email-spec.md, AE-D5). Undefined when it sent none.
 */
export function requestedLanguage(data: unknown): string | undefined {
  const lang = normalizeLanguage((data as { language?: unknown } | undefined)?.language);
  return lang && lang.length <= 20 ? lang : undefined;
}

function generateCode(): string {
  return String(randomInt(100000, 1000000));
}

/**
 * What a code is for: `signup` (the sign-up page), `link` (adding or changing
 * the email of the signed-in account, which records whose request it was) or
 * `reset` (Forgot password, passwordReset.ts), `fresh` (a fresh code before a
 * sensitive action, freshCode.ts, which like `link` records whose request it was),
 * `device` (a PIN account's first sign-in on a device) or `pin-reset` (Forgot PIN,
 * or a first PIN, for an email account; emailPin.ts). Records written before this
 * existed have no purpose and are sign-up codes.
 */
export type EmailOtpPurpose = 'signup' | 'link' | 'reset' | 'fresh' | 'device' | 'pin-reset';

/** The template each purpose's email uses: a reset code has its own words. */
export const EMAIL_OTP_TEMPLATE: Record<EmailOtpPurpose, string> = {
  signup: 'signup_otp_email',
  link: 'signup_otp_email',
  reset: 'password_reset_otp_email',
  // A fresh code and a new device's code say what they are for (##CODE_FOR##).
  fresh: 'fresh_code_email',
  device: 'fresh_code_email',
  'pin-reset': 'pin_reset_otp_email',
};

/** How long a verified code stays usable for the step that follows it. */
export const EMAIL_VERIFIED_WINDOW_MS = 30 * 60 * 1000;

/** Codes are stored hashed (salted by emailHash) — never in plaintext. */
function hashCode(code: string, emailHash: string): string {
  return createHash('sha256').update(`${emailHash}:${code}`).digest('hex');
}

async function loadOtpTemplate(type: string): Promise<(EmailTemplateData & { isActive?: boolean }) | null> {
  const read = async () =>
    db.collection('EmailTemplate').where('type', '==', type).limit(1).get();

  let snap = await read();
  if (snap.empty) {
    // Lazily seed defaults so a first-ever code isn't blocked by an unseeded template
    // (ensureDefaultTemplates adds only the ones missing, so an older install gets the reset one here).
    await ensureDefaultTemplates();
    snap = await read();
  }
  return snap.empty ? null : (snap.docs[0].data() as EmailTemplateData & { isActive?: boolean });
}

/**
 * Callable: request a signup verification code (E3).
 *
 * Public (pre-auth) but rate-limited: one code per address per 60s and 5 an
 * hour, 20 an hour per caller, stored hashed with a 10-minute expiry and a
 * 5-attempt cap in `signup_otps/{emailHash}`. Delivery goes through queueEmail (source `auth`,
 * transactional) so the kill-switch / authEmails toggle / suppression all apply.
 */
export const requestSignupOtp = onCall(async (request) => {
  if (isWarmUp(request)) return WARM;
  const email = normalizeEmail(request.data?.email);
  if (!email || !email.includes('@')) {
    throw refuse('invalid-argument', 'invalid-email', 'Enter a valid email address.');
  }
  // Whether or not the address has an account: the answer says nothing about it.
  if (phoneOnlyAccounts()) throw phoneOnlyRefusal();
  return sendSignupCode(request, email, { name: requestedName(request.data), language: requestedLanguage(request.data) });
});

/** The longest name a code email greets; a longer one is cut to it. */
export const MAX_REQUESTED_NAME = 100;

/** The name a sign-up code email greets, when the page sent one. */
export function requestedName(data: unknown): string | undefined {
  const name = (data as { name?: unknown } | undefined)?.name;
  const trimmed = typeof name === 'string' ? name.trim().slice(0, MAX_REQUESTED_NAME).trim() : '';
  return trimmed || undefined;
}

/**
 * Email this address its sign-up code, for requestSignupOtp and checkEmailAccount
 * (`sendCode`, specs/sign-in-speed-spec.md SP-D6). Asked again within the minute
 * (a reload, another tab): the code already sent, nothing new (F22). Checked
 * first: only codes really sent count towards the hourly limits, and one that
 * could not be queued is given back (specs/sign-in-codes-spec.md, SC-D3, SC-D4).
 */
export async function sendSignupCode(
  request: CallableRequest,
  email: string,
  options: { name?: string; language?: string },
): ReturnType<typeof issueEmailOtp> {
  const asked = await emailCodeAskedAgain(email, 'signup');
  if (asked) {
    const test = (await isSimulatedEmail()) ? { testMode: true, testCode: asked.code } : {};
    return { sent: true, status: 'pending', ...test, alreadySent: true, wait: asked.wait };
  }
  // Both limits at once; a refusal gives back the other's count (SP-D3).
  const counted = await consumeRateLimits([
    { key: `email-otp-ip-${callerKey(request)}`, max: 20, windowMs: HOUR, message: 'Too many attempts. Please try again later.' },
    {
      key: `email-otp-${computeEmailHash(email)}`, max: 5, windowMs: HOUR,
      message: 'Too many codes for this address. Please try again later.', reason: 'too-many-codes',
    },
  ]);
  try {
    return await issueEmailOtp(email, 'signup', options);
  } catch (err) {
    // Counted but not sent (a refusal from the provider, or a second request at once).
    await Promise.all(counted.map((key) => releaseRateLimit(key)));
    throw err;
  }
}

/**
 * This address's code for this purpose (and for `link` this account), asked for
 * again under a minute after it went: the code and the seconds left, and nothing
 * is sent (codeAskedAgain). Null when a code may go. Callers check it before
 * counting the hourly limits, so an answer that sends nothing never uses one up
 * (specs/sign-in-codes-spec.md, SC-D3).
 */
export async function emailCodeAskedAgain(
  email: string,
  purpose: EmailOtpPurpose,
  uid?: string,
  now = Date.now(),
  scope?: string,
): Promise<{ wait: number; code: string } | null> {
  const emailHash = computeEmailHash(email);
  const existing = await db.collection(SIGNUP_OTP_COLLECTION).doc(emailHash).get();
  const data = existing.exists ? existing.data() : undefined;
  if (!data || !matchesPurpose(data, purpose, uid, scope)) return null;
  return codeAskedAgain(data, {
    samePurpose: true, docId: emailHash, key: await codeSealKey(), now, maxAttempts: MAX_ATTEMPTS,
    hash: (c) => hashCode(c, emailHash), gapMs: RESEND_THROTTLE_MS,
  });
}

/**
 * Email this address its code: the one it already has while that still works
 * (`sameCode`, specs/sign-in-codes-spec.md SC-D9), else a new one. Shared by
 * the sign-up page and by adding an email to an account (`requestEmailLinkOtp`).
 * With the Simulated provider the reply says `testMode`, and carries a sign-up
 * code as `testCode`. The email is in `language` when the app worded it in that
 * language (functions/src/custom/email-templates.ts), else the template in Settings.
 */
export async function issueEmailOtp(
  email: string,
  purpose: EmailOtpPurpose,
  options: { name?: string; uid?: string; language?: string; codeFor?: string; scope?: string } = {},
): Promise<{
  sent: boolean; status: string; testMode?: boolean; testCode?: string; testCodeInLogs?: boolean; sameCode?: boolean;
  alreadySent?: boolean; wait?: number;
}> {
  const emailHash = computeEmailHash(email);
  const ref = db.collection(SIGNUP_OTP_COLLECTION).doc(emailHash);
  const now = Date.now();

  const type = EMAIL_OTP_TEMPLATE[purpose];
  // What the code is for, in its email (fresh_code_email): the caller's words, else a new device's.
  const codeFor = options.codeFor ?? (purpose === 'device' ? codeForWords(NEW_DEVICE_PURPOSE, options.language) : undefined);
  // The template, the app's wording, the seal key (before the transaction, not inside it)
  // and the email settings together, the settings read once for the whole send
  // (specs/sign-in-speed-spec.md, SP-D11). Unreadable settings: queueEmail reads them itself.
  const [template, worded, sealKey, emailSettings] = await Promise.all([
    loadOtpTemplate(type),
    accountEmailInLanguage(type, options.language),
    codeSealKey(),
    readEmailSettings().catch((err) => {
      logger.warn('issueEmailOtp: Settings/email could not be read; queueEmail reads it again.', err);
      return undefined;
    }),
  ]);
  if (!template) {
    throw refuse('failed-precondition', 'email-failed', "We couldn't send the email. Please try again later.");
  }

  // The wait, the choice of code and the write in one go (SC-D11).
  const { code, sameCode, before } = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : undefined;
    const samePurpose = !!data && matchesPurpose(data, purpose, options.uid, options.scope);
    // A code for another purpose never holds this one back: the new one replaces it (F22).
    if (samePurpose) refuseWithinWait(data, now, RESEND_THROTTLE_MS);
    const again = reusableCode(data, {
      samePurpose,
      docId: emailHash, key: sealKey, now, maxAttempts: MAX_ATTEMPTS, hash: (c) => hashCode(c, emailHash),
    });
    const times = { expiresAt: Timestamp.fromMillis(now + OTP_TTL_MS), lastSentAt: Timestamp.fromMillis(now) };
    if (again) {
      // The same code, its wrong tries kept, for another 10 minutes.
      tx.update(ref, times);
      return { code: again, sameCode: true, before: { expiresAt: data!['expiresAt'], lastSentAt: data!['lastSentAt'] } };
    }
    const fresh = generateCode();
    tx.set(ref, {
      email,
      emailHash,
      purpose,
      uid: options.uid ?? null,
      ...(options.scope ? { scope: options.scope } : {}),
      codeHash: hashCode(fresh, emailHash),
      codeSealed: sealCode(fresh, emailHash, sealKey),
      issuedAt: Timestamp.fromMillis(now),
      attempts: 0,
      verified: false,
      createdAt: Timestamp.fromMillis(now),
      ...times,
    });
    return { code: fresh, sameCode: false, before: null };
  });
  const again = sameCode ? { sameCode: true } : {};

  const toName = options.name || email.split('@')[0];

  const result = await queueEmail({
    source: 'auth',
    category: 'transactional',
    toEmail: email,
    toName,
    senderEmail: template.senderEmail,
    senderName: template.senderName,
    subject: worded?.subject ?? template.subject,
    template: worded?.template ?? template.template,
    text: worded ? worded.previewText : template.previewText || '',
    ...(worded ? { language: worded.language } : {}),
    type,
    templateIsActive: template.isActive !== false,
    data: { otp: code, ...(codeFor ? { codeFor } : {}) },
    // The person is waiting for this code: send it now, not from the trigger.
    sendNow: true,
    ...(emailSettings ? { emailSettings: emailSettings as EmailSettings } : {}),
  });

  logger.info(`issueEmailOtp: queued ${purpose} OTP for ${emailForLog(email)} (status=${result.status}).`);
  const sent = result.status === 'pending';
  if (!sent) {
    // Not sent (email off, the address suppressed): the code never went, so asking
    // again must not be told it did (F22). A code sent before keeps its old times,
    // a new one goes, as for SMS (phoneOtp.ts).
    if (before) await ref.update(before);
    else await ref.delete();
    return { sent, status: result.status, ...again };
  }
  if (!simulatedIn(emailSettings)) return { sent, status: result.status, ...again };
  // Simulated provider: no email goes out, the code is only in Email Logs. The
  // page shows a sign-up code, which only makes a new account, like the Test SMS
  // provider. A link code would let anyone add an address to their account:
  // Email Logs only. A reset code would let anyone take over an account: on the
  // page only when an admin turned that on (resetCodesShown), else Email Logs.
  return { sent, status: result.status, testMode: true, ...testCodeFor(purpose, code, emailSettings), ...again };
}

/** The code for the page to show while testing, or that it is only in Email Logs. */
function testCodeFor(purpose: EmailOtpPurpose, code: string, settings: EmailSettingsData): { testCode?: string; testCodeInLogs?: boolean } {
  if (purpose === 'signup') return { testCode: code };
  // A fresh, device or PIN reset code lets its holder past a check, as a reset code does.
  if (purpose !== 'link') return resetCodesShownIn(settings) ? { testCode: code } : { testCodeInLogs: true };
  return {};
}

type EmailSettingsData = Record<string, unknown> | undefined;

/** `Settings/email` as stored. */
async function readEmailSettings(): Promise<EmailSettingsData> {
  return (await db.collection('Settings').doc('email').get()).data();
}

/** Whether these email settings send to the Simulated provider, which records email in Email Logs and sends nothing. */
function simulatedIn(settings: EmailSettingsData): boolean {
  return settings?.['isEnabled'] === true && settings?.['activeProvider'] === 'debug_log';
}

/** Whether these email settings let the page show a password reset code (resetCodesShown). */
function resetCodesShownIn(settings: EmailSettingsData): boolean {
  return simulatedIn(settings) && settings?.['showResetLinks'] === true;
}

/**
 * Whether the sign-in page may show a password reset code instead of emailing it:
 * only while email goes to the Simulated provider, which sends nothing, and only
 * when an admin turned on "Show password reset codes on screen" (Settings, Email,
 * stored as `showResetLinks` since F22), which warns that anyone could then reset
 * any account's password.
 */
export async function resetCodesShown(): Promise<boolean> {
  return resetCodesShownIn(await readEmailSettings());
}

/** Whether email goes to the Simulated provider, which records it in Email Logs and sends nothing. */
export async function isSimulatedEmail(): Promise<boolean> {
  return simulatedIn(await readEmailSettings());
}

/**
 * Whether the site asks a new email account for a sign-up code: email is on and an
 * admin turned on "Require sign-up verification" (Settings, Email). The sign-in page
 * reads the same switch from `Settings/email_status`; the server reads it here.
 */
export async function signupCodeRequired(): Promise<boolean> {
  const settings = await readEmailSettings();
  return settings?.['isEnabled'] === true && settings?.['requireSignupVerification'] === true;
}

/**
 * Callable: verify a signup code (E3). Server-authoritative: checks expiry,
 * the attempt cap and the hashed code, counting tries in a transaction so
 * guesses sent in parallel cannot all read the same count. On success marks
 * the record verified and returns a ticket: creating the account with
 * `emailVerified:true` needs it back, so only the browser that entered the code
 * can (review F).
 */
export const verifySignupOtp = onCall(async (request) => {
  if (isWarmUp(request)) return WARM;
  const asked = request.data?.purpose;
  const purpose: EmailOtpPurpose = asked === 'link' || asked === 'reset' || asked === 'device' || asked === 'pin-reset' ? asked : 'signup';
  // Forgot password after a username sign-in: the code went to the address on file,
  // which the browser never had (specs/usernames-terms-dark-spec.md, U-D11).
  const email = purpose === 'reset' && request.data?.username ? await emailOfUsername(request.data.username) : normalizeEmail(request.data?.email);
  const code = String(request.data?.code || '');
  if (!email || !code) {
    throw refuse('invalid-argument', 'code-wrong', "That code didn't work.");
  }
  // A link code is for the signed-in account's own record (never a locked app account).
  if (purpose === 'link') await requireOwnRecord(request);

  const ticket = await verifyEmailCode(email, code, purpose, request.auth?.uid, request);
  logger.info(`verifySignupOtp: verified a ${purpose} code.`);
  return { verified: true, ticket };
});

/**
 * Check an emailed code and mark it verified, counting the try: the ticket the next
 * step needs, or the refusal the page shows. `uid` is the signed-in account, for the
 * purposes whose code is that account's (`link`, `fresh`). The caller's checks an
 * hour and the address's wrong codes a day are limited too (codeGuesses.ts).
 */
export async function verifyEmailCode(
  email: string,
  code: string,
  purpose: EmailOtpPurpose,
  uid: string | undefined,
  caller: CallableRequest,
  scope?: string,
): Promise<string> {
  const emailHash = computeEmailHash(email);
  const ref = db.collection(SIGNUP_OTP_COLLECTION).doc(emailHash);
  const target = { via: 'email', hash: emailHash } as const;
  await beforeCodeCheck(target, caller);
  const { ticket, ticketHash } = newOtpTicket();
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!snap.exists || !data || !matchesPurpose(data, purpose, uid, scope)) return 'missing';
    const expiresAt = (data['expiresAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
    if (expiresAt < Date.now()) return 'expired';
    const attempts = (data['attempts'] as number) || 0;
    if (attempts >= MAX_ATTEMPTS) return 'locked';
    if (data['codeHash'] !== hashCode(code, emailHash)) {
      tx.update(ref, { attempts: attempts + 1 });
      return 'wrong';
    }
    tx.update(ref, { attempts: attempts + 1, verified: true, verifiedAt: Timestamp.now(), ticketHash });
    return 'ok';
  });

  if (outcome === 'missing') throw refuse('not-found', 'code-expired', 'That code has expired. Please ask for a new one.');
  if (outcome === 'expired') throw refuse('deadline-exceeded', 'code-expired', 'That code has expired. Please ask for a new one.');
  if (outcome === 'locked') throw refuse('resource-exhausted', 'code-tries', 'Too many tries. Please ask for a new code.');
  if (outcome === 'wrong') {
    await countWrongCode(target);
    throw refuse('invalid-argument', 'code-wrong', "That code didn't work.");
  }
  return ticket;
}

/**
 * The stored code is for this request: the purpose, for `link` and `fresh` the same account,
 * and for a fresh code the same `scope` (what it is for, which its email names), so a code
 * sent for one action never confirms another.
 */
function matchesPurpose(data: Record<string, unknown>, purpose: EmailOtpPurpose, uid: string | undefined, scope?: string): boolean {
  const stored = (data['purpose'] as EmailOtpPurpose | undefined) ?? 'signup';
  if (stored !== purpose) return false;
  if ((data['scope'] ?? null) !== (scope ?? null)) return false;
  return (purpose !== 'link' && purpose !== 'fresh') || (!!uid && data['uid'] === uid);
}

/**
 * Use up a verified sign-up code for this address, when `ticket` is the one
 * its verification handed out: the proof the new account's email is verified.
 * A recent verification by someone else, or an old one, proves nothing.
 */
export async function consumeVerifiedSignupCode(email: string, ticket: unknown): Promise<boolean> {
  return verifiedEmailCode(email, 'signup', ticket, true);
}

/**
 * Whether this address has a verified reset code and `ticket` is the one its
 * verification handed out, as for a sign-up code: only the browser that entered
 * the code can set the new password. `consume` uses it up.
 */
export async function verifiedResetCode(email: string, ticket: unknown, consume: boolean): Promise<boolean> {
  return verifiedEmailCode(email, 'reset', ticket, consume);
}

/**
 * Whether this address has a verified code for `purpose` (one whose code is a ticket's,
 * not an account's) and `ticket` is the one its verification handed out, within 30
 * minutes. `consume` uses it up.
 */
export async function verifiedEmailCode(
  email: string,
  purpose: 'signup' | 'reset' | 'device' | 'pin-reset',
  ticket: unknown,
  consume: boolean,
): Promise<boolean> {
  const ref = db.collection(SIGNUP_OTP_COLLECTION).doc(computeEmailHash(normalizeEmail(email)));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!snap.exists || !data || data['verified'] !== true || !matchesPurpose(data, purpose, undefined)) return false;
    if (!ticketMatches(ticket, data['ticketHash'])) return false;
    const verifiedAt = (data['verifiedAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
    if (Date.now() - verifiedAt > EMAIL_VERIFIED_WINDOW_MS) return false;
    if (consume) tx.delete(ref);
    return true;
  });
}

/**
 * When this address last passed a sign-up code check (its record verified for
 * `signup`), in milliseconds, or null when it has no such record. Not a proof for
 * the caller (that is the ticket): only that this site's own sign-up got that far.
 */
export async function signupCodeVerifiedAt(email: string): Promise<number | null> {
  const snap = await db.collection(SIGNUP_OTP_COLLECTION).doc(computeEmailHash(normalizeEmail(email))).get();
  const data = snap.exists ? snap.data() : undefined;
  if (!data || data['verified'] !== true || !matchesPurpose(data, 'signup', undefined)) return null;
  const at = (data['verifiedAt'] as Timestamp | undefined)?.toMillis?.();
  return typeof at === 'number' && Number.isFinite(at) ? at : null;
}

/** Use up a verified link (or fresh) code. Returns false when there is none for this caller. */
export async function consumeVerifiedEmailLinkOtp(email: string, uid: string, purpose: 'link' | 'fresh' = 'link', scope?: string): Promise<boolean> {
  const ref = db.collection(SIGNUP_OTP_COLLECTION).doc(computeEmailHash(normalizeEmail(email)));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!snap.exists || !data || data['verified'] !== true || !matchesPurpose(data, purpose, uid, scope)) return false;
    const verifiedAt = (data['verifiedAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
    if (Date.now() - verifiedAt > EMAIL_VERIFIED_WINDOW_MS) return false;
    tx.delete(ref);
    return true;
  });
}
