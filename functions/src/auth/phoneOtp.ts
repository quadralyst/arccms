/**
 * One-time codes sent by SMS, the phone twin of `signupOtp.ts`.
 *
 * One code per number at a time, in `phone_otps/{phoneHash}`, stored hashed with
 * a 10-minute expiry, a 60-second resend gap and 5 tries. Asking again while it
 * still works sends the same code (codeSeal.ts). A code is for one
 * purpose: `signup` (a new number), `reset` (a new PIN for a number that has an
 * account), `link` (adding the number to the signed-in account, which also
 * records whose request it was), `device` (the first PIN sign-in on a device,
 * with "Ask for a code on a new device" on) or `fresh` (a fresh code before a
 * sensitive action, freshCode.ts, also the signed-in account's). Verifying marks it verified and hands the
 * browser a ticket (otpTicket.ts); the step that acts on it (create the
 * account, set the PIN, link the number) consumes it within 30 minutes, with
 * that ticket, or for `link` by the same signed-in account.
 *
 * Tries are counted in a transaction, so guesses sent in parallel cannot all
 * read the same count (review F).
 */
import { Timestamp } from 'firebase-admin/firestore';
import { createHash, randomInt } from 'node:crypto';
import { db } from '../init.js';
import { phoneHash } from './phoneNumber.js';
import { sendSms } from '../sms/sendSms.js';
import { newOtpTicket, ticketMatches } from './otpTicket.js';
import type { SmsSettings } from '../sms/smsSettings.js';
import { refuse } from './refusal.js';
import { codeAskedAgain, codeSealKey, refuseWithinWait, reusableCode, sealCode } from './codeSeal.js';
import { beforeCodeCheck, countWrongCode } from './codeGuesses.js';
import type { CallableRequest } from 'firebase-functions/v2/https';

export const PHONE_OTPS = 'phone_otps';
/** The purposes the public phone callables accept; `device` is a PIN account's first sign-in on a device. */
export const PHONE_OTP_PURPOSES = ['signup', 'reset', 'link', 'device'] as const;
/** Every purpose, with `fresh`, which only freshCode.ts asks for. */
export type PhoneOtpPurpose = (typeof PHONE_OTP_PURPOSES)[number] | 'fresh';

/** Purposes whose code belongs to the signed-in account that asked, not to a ticket. */
export function forSignedInAccount(purpose: string): boolean {
    return purpose === 'link' || purpose === 'fresh';
}

export const OTP_TTL_MS = 10 * 60 * 1000;
export const RESEND_THROTTLE_MS = 60 * 1000;
export const MAX_OTP_ATTEMPTS = 5;
/** How long a verified code stays usable for the step that follows it. */
export const VERIFIED_WINDOW_MS = 30 * 60 * 1000;

/** Whether the browser may ask a public phone callable for this purpose. */
export function isPhoneOtpPurpose(value: unknown): value is PhoneOtpPurpose {
    return (PHONE_OTP_PURPOSES as readonly unknown[]).includes(value);
}

function hashCode(code: string, key: string): string {
    return createHash('sha256').update(`${key}:${code}`).digest('hex');
}

export function otpSmsText(code: string): string {
    return `${code} is your verification code. It expires in 10 minutes. Do not share it with anyone.`;
}

/**
 * The stored code is for this same request: the purpose, for `link` and `fresh` the same
 * account, and for a fresh code the same `scope` (what it is for), so a code sent for one
 * action never confirms another.
 */
function sameRequest(data: Record<string, unknown> | undefined, purpose: PhoneOtpPurpose, uid?: string, scope?: string): boolean {
    return !!data && data['purpose'] === purpose && (!forSignedInAccount(purpose) || data['uid'] === (uid ?? null))
        && (data['scope'] ?? null) === (scope ?? null);
}

/**
 * This number's code for this purpose, asked for again under a minute after it
 * went: the code and the seconds left, and nothing is sent (codeAskedAgain).
 * Null when a code may go. Callers check it before counting the hourly limits,
 * so an answer that sends nothing never uses one up (specs/sign-in-codes-spec.md, SC-D3).
 */
export async function phoneCodeAskedAgain(
    e164: string,
    purpose: PhoneOtpPurpose,
    uid?: string,
    now = Date.now(),
    scope?: string,
): Promise<{ wait: number; code: string } | null> {
    const key = phoneHash(e164);
    const data = (await db.collection(PHONE_OTPS).doc(key).get()).data();
    if (!sameRequest(data, purpose, uid, scope)) return null;
    return codeAskedAgain(data, {
        samePurpose: true, docId: key, key: await codeSealKey(), now, maxAttempts: MAX_OTP_ATTEMPTS,
        hash: (code) => hashCode(code, key), gapMs: RESEND_THROTTLE_MS,
    });
}

/**
 * Send this number its code: the one it already has while that still works
 * (`sameCode`, specs/sign-in-codes-spec.md SC-D9), else a new one. Throws when
 * throttled or when the SMS fails. Returns the code only with the Test (log)
 * provider, where nothing is sent and the sign-in page shows it instead.
 */
export async function issuePhoneOtp(
    e164: string,
    purpose: PhoneOtpPurpose,
    settings: SmsSettings,
    uid?: string,
    scope?: string,
): Promise<{ testCode?: string; sameCode?: boolean }> {
    const key = phoneHash(e164);
    const ref = db.collection(PHONE_OTPS).doc(key);
    const now = Date.now();
    const sealKey = await codeSealKey(); // read before the transaction, not inside it

    // The wait, the choice of code and the write in one go, for two requests at once (SC-D11).
    const issued = await db.runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        const samePurpose = sameRequest(data, purpose, uid, scope);
        // A code for another purpose never holds this one back: the new one replaces it (F22).
        if (samePurpose) refuseWithinWait(data, now, RESEND_THROTTLE_MS);
        const again = reusableCode(data, {
            samePurpose, docId: key, key: sealKey, now, maxAttempts: MAX_OTP_ATTEMPTS, hash: (code) => hashCode(code, key),
        });
        const times = { expiresAt: Timestamp.fromMillis(now + OTP_TTL_MS), lastSentAt: Timestamp.fromMillis(now) };
        if (again) {
            // The same code, its wrong tries kept, for another 10 minutes.
            tx.update(ref, times);
            return { code: again, before: { expiresAt: data!['expiresAt'], lastSentAt: data!['lastSentAt'] } };
        }
        const code = String(randomInt(100000, 1000000));
        tx.set(ref, {
            purpose,
            uid: uid ?? null,
            ...(scope ? { scope } : {}),
            codeHash: hashCode(code, key),
            codeSealed: sealCode(code, key, sealKey),
            issuedAt: Timestamp.fromMillis(now),
            attempts: 0,
            verified: false,
            ...times,
        });
        return { code, before: null };
    });
    const { code, before } = issued;

    const result = await sendSms({ to: e164, purpose: 'otp', code, text: otpSmsText(code) }, settings);
    if (result.status === 'failed' || result.status === 'limited') {
        // Let them try again straight away rather than wait out the resend gap:
        // a code sent before keeps its old times, a new one goes.
        if (before) await ref.update(before);
        else await ref.delete();
        // The site's texts for today are used up (Settings, SMS): nothing goes until tomorrow.
        if (result.status === 'limited') throw refuse('resource-exhausted', 'sms-limit', "We can't send more text messages today. Please try again later.");
        throw refuse('unavailable', 'sms-failed', "We couldn't send the SMS. Please try again in a moment.");
    }
    return { ...(result.status === 'logged' ? { testCode: code } : {}), ...(before ? { sameCode: true } : {}) };
}

/**
 * Check a code and mark it verified. Returns the ticket the next step needs. The
 * caller's checks an hour and the number's wrong codes a day are limited too
 * (codeGuesses.ts).
 */
export async function verifyPhoneOtp(
    e164: string,
    code: string,
    purpose: PhoneOtpPurpose,
    uid: string | undefined,
    caller: CallableRequest,
    scope?: string,
): Promise<string> {
    const key = phoneHash(e164);
    const ref = db.collection(PHONE_OTPS).doc(key);
    const target = { via: 'phone', hash: key } as const;
    await beforeCodeCheck(target, caller);
    const { ticket, ticketHash } = newOtpTicket();
    const outcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.data();
        if (!snap.exists || !data || data['purpose'] !== purpose || (forSignedInAccount(purpose) && data['uid'] !== uid)
            || (data['scope'] ?? null) !== (scope ?? null)) return 'missing';
        const expiresAt = (data['expiresAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
        if (expiresAt < Date.now()) return 'expired';
        const attempts = Number(data['attempts'] ?? 0);
        if (attempts >= MAX_OTP_ATTEMPTS) return 'locked';
        if (data['codeHash'] !== hashCode(String(code), key)) {
            tx.update(ref, { attempts: attempts + 1 });
            return 'wrong';
        }
        tx.update(ref, { attempts: attempts + 1, verified: true, verifiedAt: Timestamp.now(), ticketHash });
        return 'ok';
    });
    if (outcome === 'ok') return ticket;
    if (outcome === 'missing') throw refuse('not-found', 'code-expired', 'That code has expired. Please ask for a new one.');
    if (outcome === 'expired') throw refuse('deadline-exceeded', 'code-expired', 'That code has expired. Please ask for a new one.');
    if (outcome === 'locked') throw refuse('resource-exhausted', 'code-tries', 'Too many tries. Please ask for a new code.');
    await countWrongCode(target);
    throw refuse('invalid-argument', 'code-wrong', "That code didn't work.");
}

/**
 * Use up a verified code. Returns false when there is none for this purpose,
 * or the caller is not the one who verified it: `link` and `fresh` codes belong to
 * the signed-in account that asked, the others to the browser holding the ticket.
 */
export async function consumeVerifiedPhoneOtp(
    e164: string,
    purpose: PhoneOtpPurpose,
    proof: { uid?: string; ticket?: unknown; scope?: string },
): Promise<boolean> {
    const ref = db.collection(PHONE_OTPS).doc(phoneHash(e164));
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.data();
        if (!snap.exists || !data || data['verified'] !== true || data['purpose'] !== purpose
            || (data['scope'] ?? null) !== (proof.scope ?? null)) return false;
        if (forSignedInAccount(purpose) ? !proof.uid || data['uid'] !== proof.uid : !ticketMatches(proof.ticket, data['ticketHash'])) return false;
        const verifiedAt = (data['verifiedAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
        if (Date.now() - verifiedAt > VERIFIED_WINDOW_MS) return false;
        tx.delete(ref);
        return true;
    });
}

/**
 * Whether this number has a verified code for `purpose` and `ticket` is the one its
 * verification handed out, within 30 minutes, without using it up unless `consume`:
 * a device code stays good while the person gets their PIN right.
 */
export async function verifiedPhoneCode(e164: string, purpose: 'device', ticket: unknown, consume: boolean): Promise<boolean> {
    const ref = db.collection(PHONE_OTPS).doc(phoneHash(e164));
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.data();
        if (!snap.exists || !data || data['verified'] !== true || data['purpose'] !== purpose) return false;
        if (!ticketMatches(ticket, data['ticketHash'])) return false;
        const verifiedAt = (data['verifiedAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;
        if (Date.now() - verifiedAt > VERIFIED_WINDOW_MS) return false;
        if (consume) tx.delete(ref);
        return true;
    });
}
