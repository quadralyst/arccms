/**
 * Usernames (specs/usernames-terms-dark-spec.md, docs/app/sign-in.html#usernames):
 * an app turns them on in src/custom/sign-in.ts (`usernames: 'optional' | 'required'`).
 *
 * A username is on the record (`username` as typed, `usernameLower`) and in the lookup
 * `usernames/{lower}` = `{ userDocId, uid, at }`, which no browser can read. Every claim
 * creates the lookup doc in a transaction, so two people never get the same name.
 *
 * No reply here ever carries an email, a uid or a name: the browser asks whether a
 * username is free, whether it signs in, and signs in with it. The password is checked
 * on the server (Firebase's own password check with the project's web API key) and the
 * browser gets a custom token, so it never learns the address behind a username.
 */
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { createHash } from 'node:crypto';
import { Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { db, owner } from '../init.js';
import { arcHostingOrigin, arcWebApiKey } from '../arc-config.js';
import { usernameChoice } from '../sign-in-choice.js';
import { cleanUsername, isReservedUsername, maskEmail, USERNAME_MAX, usernameKey, usernameProblem } from '../shared/username-rule.js';
import {
    callerKey, canSignIn, consumeRateLimit, countFailure, issueSignInToken, rateLimitWait, requireOwnRecord, type UserRecord,
} from './accounts.js';
import { refuse } from './refusal.js';
import { isWarmUp, WARM } from './warmUp.js';
import { APP_MANAGED, isLockedAppAccount } from '../users/lockedAppAccount.js';
import { requireAdmin } from '../search/auth.js';
import { SIGN_IN_NOT_READY } from './signInSetup.js';

import { USERNAMES } from './usernameLookup.js';

export { USERNAMES };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Live checks one caller may make in an hour (the page asks after each pause in typing). */
export const USERNAME_CHECKS_PER_HOUR = 200;
/** First-step checks one caller may make in an hour, as for an email (checkEmailAccount). */
export const ACCOUNT_CHECKS_PER_HOUR = 100;
/** Password tries one caller may make in an hour. */
export const PASSWORD_TRIES_PER_HOUR = 30;
/** Wrong passwords one username may get in an hour before it waits. */
export const WRONG_PASSWORDS_PER_HOUR = 10;
/** Times a person may change their own username in a day. */
export const USERNAME_CHANGES_PER_DAY = 3;

/** What a wrong password, an unknown name or a refused account is told at the password step. */
export const WRONG_PASSWORD = "That password didn't work. Try again, or reset it.";

/** The lookup doc of a username (its lower-case key). */
export function usernameRef(key: string): DocumentReference {
    return db.collection(USERNAMES).doc(key);
}

/** Whether usernames are on for this app. */
export function usernamesOn(): boolean {
    return usernameChoice().mode !== 'off';
}

/** Whether everyone must have a username. */
export function usernamesRequired(): boolean {
    return usernameChoice().mode === 'required';
}

export function requireUsernames(): void {
    if (!usernamesOn()) throw refuse('failed-precondition', 'usernames-off', 'Usernames are not used on this site.');
}

/**
 * The name to claim, checked: refused with `username-invalid` (and the `problem`) when its
 * form is wrong, or `username-taken` when it is reserved. Returns the name as typed.
 */
export function checkedUsername(raw: unknown): string {
    const name = cleanUsername(raw);
    const problem = usernameProblem(name);
    if (problem) throw refuse('invalid-argument', 'username-invalid', 'Use 3 to 20 letters, numbers or underscores.', { problem });
    if (isReservedUsername(name, usernameChoice().reserved)) throw takenRefusal();
    return name;
}

function takenRefusal(): HttpsError {
    return refuse('already-exists', 'username-taken', 'That username is taken. Try another.');
}

/**
 * Claim `name` for a record inside a transaction the caller runs, with the record's own
 * write. Reads first (a transaction's reads come before its writes), so call it before any
 * `tx.set`. Refuses with `username-taken` when someone else has it.
 */
export async function claimUsernameInTx(tx: Transaction, name: string, userDocId: string, uid: string): Promise<{ username: string; usernameLower: string }> {
    const key = usernameKey(name);
    const ref = usernameRef(key);
    const snap = await tx.get(ref);
    const holder = snap.data()?.['userDocId'];
    if (snap.exists && holder !== userDocId) throw takenRefusal();
    if (!snap.exists) tx.create(ref, { userDocId, uid, at: Timestamp.now() });
    return { username: name, usernameLower: key };
}

/** The record a username belongs to, or null. A lookup that no longer matches its record counts as none. */
export async function findUserByUsername(raw: unknown): Promise<UserRecord | null> {
    const name = cleanUsername(raw);
    if (usernameProblem(name)) return null;
    const key = usernameKey(name);
    const entry = (await usernameRef(key).get()).data();
    const userDocId = typeof entry?.['userDocId'] === 'string' ? entry['userDocId'] : '';
    if (!userDocId) return null;
    const snap = await db.collection('users').doc(userDocId).get();
    const data = snap.data();
    if (!snap.exists || !data || data['usernameLower'] !== key) return null;
    return { ref: snap.ref, data };
}

/**
 * Names to offer when `name` is taken: the name with this year, then with two and three
 * digits, cut to fit, each one free and not reserved. The first free one, or ''.
 */
export async function suggestUsername(name: string, now = new Date()): Promise<string> {
    const base = cleanUsername(name).replace(/[^A-Za-z0-9_]/g, '').slice(0, USERNAME_MAX - 5) || 'member';
    const random = (digits: number) => String(Math.floor(10 ** (digits - 1) + Math.random() * 9 * 10 ** (digits - 1)));
    const candidates = [...new Set([`${base}_${now.getUTCFullYear()}`, `${base}${random(2)}`, `${base}_${random(3)}`, `${base}${random(3)}`, `${base}_${random(4)}`])]
        .filter((c) => !usernameProblem(c) && !isReservedUsername(c, usernameChoice().reserved));
    if (!candidates.length) return '';
    const snaps = await Promise.all(candidates.map((c) => usernameRef(usernameKey(c)).get()));
    return candidates.find((_, i) => !snaps[i].exists) ?? '';
}

/** The record a signed-in caller has, or null (a signed-out caller, at sign-up). */
async function callerRecord(request: CallableRequest): Promise<UserRecord | null> {
    if (!request.auth?.uid) return null;
    const snap = await db.collection('users').where('uid', '==', request.auth.uid).limit(1).get();
    return snap.empty ? null : { ref: snap.docs[0].ref, data: snap.docs[0].data() };
}

/**
 * The live check while someone types a username (sign-up, Choose a username, the profile):
 * `available`, `taken` (with a free `suggestion`) or `invalid` (with the `problem`). The
 * caller's own name is `available` with `own: true`. Never says whose a name is.
 */
export const checkUsername = onCall(async (request) => {
    if (isWarmUp(request)) return WARM;
    requireUsernames();
    await consumeRateLimit(`username-check-ip-${callerKey(request)}`, USERNAME_CHECKS_PER_HOUR, HOUR, 'Too many attempts. Please try again later.');
    const name = cleanUsername(request.data?.username);
    const problem = usernameProblem(name);
    if (problem) return { state: 'invalid', problem };
    const key = usernameKey(name);
    const [entry, mine] = await Promise.all([usernameRef(key).get(), callerRecord(request)]);
    if (mine && mine.data['usernameLower'] === key) return { state: 'available', own: true };
    // A reserved name gets no suggestion: one built on it (admin_2026) could pass for the site.
    if (isReservedUsername(name, usernameChoice().reserved)) return { state: 'taken' };
    if (entry.exists) return { state: 'taken', suggestion: await suggestUsername(name) };
    return { state: 'available' };
});

/** Whether this sign-in account has a password. */
async function hasPassword(uid: string): Promise<boolean> {
    const account = await owner.getUser(uid).catch(() => null);
    return !!account?.providerData?.some((p) => p.providerId === 'password');
}

/**
 * The sign-in page's first step for text without an @: `registered` with what it signs in
 * with (`password`; `other` for an account with no password, which signs in with its email,
 * number or Google; `blocked`), or `unknown`. A locked app account reads as unknown.
 */
export const checkUsernameAccount = onCall(async (request) => {
    if (isWarmUp(request)) return WARM;
    requireUsernames();
    const [, record] = await Promise.all([
        consumeRateLimit(`username-account-ip-${callerKey(request)}`, ACCOUNT_CHECKS_PER_HOUR, HOUR, 'Too many attempts. Please try again later.'),
        findUserByUsername(request.data?.username),
    ]);
    if (!record || isLockedAppAccount(record.data)) return { status: 'unknown' };
    if (!canSignIn(record.data)) return { status: 'registered', signInWith: 'blocked' };
    const uid = typeof record.data['uid'] === 'string' ? record.data['uid'] : '';
    const email = typeof record.data['email'] === 'string' ? record.data['email'] : '';
    const password = !!uid && !!email && (await hasPassword(uid));
    return { status: 'registered', signInWith: password ? 'password' : 'other' };
});

/** How Firebase answered a password check. */
export type PasswordCheck = { ok: true; uid: string } | { ok: false; reason: 'wrong' | 'disabled' | 'throttled' | 'not-ready' };

/**
 * Check an email and password with Firebase Auth's own password sign-in (Identity Toolkit
 * `accounts:signInWithPassword`, with the project's web API key). The session it makes is
 * thrown away; only the answer is used.
 */
export async function checkPassword(email: string, password: string, apiKey = arcWebApiKey(), fetcher: typeof fetch = fetch): Promise<PasswordCheck> {
    if (!apiKey) return { ok: false, reason: 'not-ready' };
    const response = await fetcher(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        // A key limited to the site's own addresses accepts a call that names the site.
        headers: { 'Content-Type': 'application/json', ...(arcHostingOrigin() ? { Referer: `${arcHostingOrigin()}/` } : {}) },
        body: JSON.stringify({ email, password, returnSecureToken: false }),
    });
    const body = (await response.json().catch(() => ({}))) as { localId?: string; error?: { message?: string } };
    if (response.ok && body.localId) return { ok: true, uid: body.localId };
    const message = String(body.error?.message ?? '');
    if (message.startsWith('USER_DISABLED')) return { ok: false, reason: 'disabled' };
    if (message.startsWith('TOO_MANY_ATTEMPTS_TRY_LATER')) return { ok: false, reason: 'throttled' };
    if (/API_KEY|API key|PERMISSION_DENIED|CONFIGURATION_NOT_FOUND|OPERATION_NOT_ALLOWED/i.test(message) || response.status === 403) {
        logger.error(`Username sign-in cannot check passwords: ${message || response.status}. Run npm run arc:configure and deploy the functions.`);
        return { ok: false, reason: 'not-ready' };
    }
    return { ok: false, reason: 'wrong' };
}

/**
 * Sign in with a username and password. The server finds the account, checks the password
 * with Firebase, and returns a custom token (`{ token }`) for signInWithCustomToken. A
 * wrong password, an unknown name and an account that may not sign in here all get the
 * same answer (`wrong-password`), so this step says nothing the first step did not.
 * Limits: 30 tries an hour per caller, and 10 wrong passwords an hour per username.
 */
export const signInWithUsername = onCall(async (request) => {
    if (isWarmUp(request)) return WARM;
    requireUsernames();
    const password = typeof request.data?.password === 'string' ? request.data.password : '';
    if (!password) throw refuse('invalid-argument', 'password-required', 'Please enter your password.');
    const key = usernameKey(cleanUsername(request.data?.username));
    // Rate limit keys are hashes, never the name itself (accounts.ts consumeRateLimit).
    const wrongKey = `username-wrong-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
    const [, wait, record] = await Promise.all([
        consumeRateLimit(`username-sign-in-ip-${callerKey(request)}`, PASSWORD_TRIES_PER_HOUR, HOUR, 'Too many attempts. Please try again later.'),
        rateLimitWait(wrongKey, WRONG_PASSWORDS_PER_HOUR, HOUR),
        findUserByUsername(key),
    ]);
    if (wait) throw refuse('resource-exhausted', 'too-many-attempts', 'Too many tries. Please try again later.', { retryAfter: wait });
    const wrong = async () => {
        await countFailure(wrongKey, WRONG_PASSWORDS_PER_HOUR, HOUR);
        return refuse('permission-denied', 'wrong-password', WRONG_PASSWORD);
    };
    if (!record) throw await wrong();
    if (isLockedAppAccount(record.data)) throw refuse('permission-denied', 'app-managed', APP_MANAGED);
    if (!canSignIn(record.data)) throw refuse('permission-denied', 'account-blocked', 'This account is blocked. Please contact the site administrator.');
    const uid = typeof record.data['uid'] === 'string' ? record.data['uid'] : '';
    const email = typeof record.data['email'] === 'string' ? record.data['email'] : '';
    if (!uid || !email) throw await wrong();
    const check = await checkPassword(email, password);
    if (check.ok && check.uid === uid) return { token: await issueSignInToken(uid) };
    if (!check.ok && check.reason === 'not-ready') {
        throw new HttpsError('failed-precondition', SIGN_IN_NOT_READY, { reason: 'sign-in-not-ready' });
    }
    if (!check.ok && check.reason === 'disabled') throw refuse('permission-denied', 'account-blocked', 'This account is blocked. Please contact the site administrator.');
    if (!check.ok && check.reason === 'throttled') throw refuse('resource-exhausted', 'too-many-attempts', 'Too many tries. Please try again later.', { retryAfter: 300 });
    throw await wrong();
});

/**
 * Put `raw` on the record as its username, or take it off (`''`, only while usernames are
 * optional), in one transaction: the new lookup created, the old one deleted when it still
 * points here, the record updated. Returns the name now on the record ('' for none).
 */
export async function changeUsername(recordRef: DocumentReference, raw: unknown, by: string): Promise<string> {
    const clearing = cleanUsername(raw) === '';
    if (clearing && usernamesRequired()) throw refuse('invalid-argument', 'username-required', 'Choose a username.');
    const name = clearing ? '' : checkedUsername(raw);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(recordRef);
        const data = snap.data();
        if (!snap.exists || !data) throw refuse('not-found', 'no-account', 'That user no longer exists.');
        const oldKey = typeof data['usernameLower'] === 'string' ? data['usernameLower'] : '';
        const oldRef = oldKey ? usernameRef(oldKey) : null;
        const oldEntry = oldRef ? await tx.get(oldRef) : null;
        const uid = typeof data['uid'] === 'string' ? data['uid'] : '';
        const claimed = name ? await claimUsernameInTx(tx, name, recordRef.id, uid) : { username: '', usernameLower: '' };
        if (oldRef && oldKey !== claimed.usernameLower && oldEntry?.data()?.['userDocId'] === recordRef.id) tx.delete(oldRef);
        tx.update(recordRef, { ...claimed, modifiedAt: Timestamp.now(), modifiedBy: by });
        return claimed.username;
    });
}

/**
 * Choose or change your own username (Choose a username, the profile). 3 changes a day;
 * choosing the first one, or the same name in another case, is not counted.
 */
export const setUsername = onCall(async (request) => {
    if (isWarmUp(request)) return WARM;
    requireUsernames();
    const record = await requireOwnRecord(request);
    if (!canSignIn(record.data)) throw refuse('permission-denied', 'account-blocked', 'This account is blocked. Please contact the site administrator.');
    const current = typeof record.data['usernameLower'] === 'string' ? record.data['usernameLower'] : '';
    const wanted = usernameKey(cleanUsername(request.data?.username));
    if (current && current !== wanted) {
        await consumeRateLimit(`username-change-${record.ref.id}`, USERNAME_CHANGES_PER_DAY, DAY, 'You changed your username too often today. Please try again tomorrow.', 'too-many-changes');
    }
    return { username: await changeUsername(record.ref, request.data?.username, request.auth!.uid) };
});

/** Users, Edit user: set or change someone's username, with the same checks. */
export const adminSetUsername = onCall(async (request) => {
    await requireAdmin(request);
    requireUsernames();
    const id = typeof request.data?.id === 'string' ? request.data.id.trim() : '';
    if (!id || id.includes('/')) throw refuse('invalid-argument', 'no-account', 'Which user? The record id is missing.');
    return { username: await changeUsername(db.collection('users').doc(id), request.data?.username, request.auth!.uid) };
});

/** Where a username's codes go, said without giving the address away (`a•••@example.com`). */
export function maskedAddressOf(record: UserRecord): string {
    const email = typeof record.data['email'] === 'string' ? record.data['email'] : '';
    return email ? maskEmail(email) : '';
}

/**
 * Forgot password after a username sign-in: the address the reset code goes to, read on
 * the server and never sent to the browser. '' when usernames are off, the name is
 * unknown, or its record has no email: the reset then says no account uses it.
 */
export async function emailOfUsername(raw: unknown): Promise<string> {
    if (!usernamesOn()) return '';
    const record = await findUserByUsername(raw);
    const email = typeof record?.data['email'] === 'string' ? record.data['email'].trim().toLowerCase() : '';
    return email;
}
