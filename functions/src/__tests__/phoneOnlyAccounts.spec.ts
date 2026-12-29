/**
 * New accounts by mobile number only (src/custom/sign-in.ts, `newAccounts: 'phone'`;
 * auth/phoneOnlyAccounts.ts): no callable makes an account for an email or a Google
 * sign-in, or emails a sign-up code, whatever the browser sends; accounts there already,
 * the ones an admin or the app makes, and the setup wizard's first admin are unaffected.
 * On an in-memory Firestore: only Firebase Auth and the email send are replaced.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

type Account = { uid: string; email?: string; emailVerified?: boolean; providerData: Array<{ providerId: string }>; metadata: { creationTime: string } };
const accounts = vi.hoisted(() => ({} as Record<string, Account>));
const claims = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));
const choice = vi.hoisted(() => ({ newAccounts: 'phone' as 'any' | 'phone' }));
const sent = vi.hoisted(() => ({ emails: [] as Array<Record<string, any>> }));
const owner = vi.hoisted(() => ({
    createUser: vi.fn(async (input: { email?: string; password?: string; uid?: string }) => {
        const uid = input.uid ?? `uid-${Object.keys(accounts).length + 1}`;
        accounts[uid] = {
            uid, email: input.email, emailVerified: false, providerData: input.password ? [{ providerId: 'password' }] : [],
            metadata: { creationTime: new Date().toUTCString() },
        };
        return accounts[uid];
    }),
    deleteUser: vi.fn(),
    createCustomToken: vi.fn(async (uid: string) => `token-${uid}`),
    getUser: vi.fn(async (uid: string) => ({ ...(accounts[uid] ?? { uid, providerData: [], metadata: { creationTime: new Date().toUTCString() } }), customClaims: claims[uid] ?? {} })),
    getUserByEmail: vi.fn(async (email: string) => {
        const found = Object.values(accounts).find((a) => a.email === email);
        if (!found) throw Object.assign(new Error('nope'), { code: 'auth/user-not-found' });
        return found;
    }),
    updateUser: vi.fn(),
    setCustomUserClaims: vi.fn(async (uid: string, next: Record<string, unknown>) => { claims[uid] = next; }),
    revokeRefreshTokens: vi.fn(),
}));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }), serverTimestamp: () => FakeTimestamp.now() } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((...args: unknown[]) => args[args.length - 1]),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) { super(message); }
    },
}));
vi.mock('../sign-in-choice', async (actual) => ({ ...(await actual<object>()), newAccounts: () => choice.newAccounts }));
vi.mock('../search/auth', () => ({ requireAdmin: vi.fn(async () => undefined) }));
vi.mock('../users/claimLock.js', () => ({ withClaimLock: (_uid: string, work: () => Promise<unknown>) => work() }));
vi.mock('../email-core/queueEmail', () => ({
    queueEmail: vi.fn(async (input: Record<string, unknown>) => { sent.emails.push(input); return { id: 'log', status: 'pending' }; }),
}));
vi.mock('../email-core/defaultTemplates', () => ({ ensureDefaultTemplates: vi.fn(async () => ({ created: [], skipped: [] })) }));
vi.mock('../email-core/appEmailTemplates', () => ({ accountEmailInLanguage: vi.fn(async () => null) }));

import { db } from '../init.js';
import { checkEmailAccount, createAccountRecord } from '../auth/emailAccount.js';
import { completeEmailSignup, resetEmailPin, signInWithEmailPin } from '../auth/emailPin.js';
import { ensureGoogleAccount } from '../auth/googleAccount.js';
import { checkPhoneAccount, completePhoneSignup, verifyPhoneOtp } from '../auth/phoneAuth.js';
import { requestPasswordReset, resetPassword } from '../auth/passwordReset.js';
import { requestSignupOtp, verifySignupOtp } from '../auth/signupOtp.js';
import { setPin } from '../auth/accounts.js';
import { adminCreateUser } from '../users/adminCreateUser.js';
import { FIRST_ADMIN_SENTINEL } from '../users/firstAdmin.js';
import { createAppAccount } from '../app-kit/accounts.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const EMAIL = 'asha@example.com';
const PHONE_ONLY = { code: 'failed-precondition', details: { reason: 'signup-phone-only' } };
const call = (fn: unknown, data: Record<string, unknown>, auth?: { uid: string; token: Record<string, unknown> }) =>
    (fn as (request: unknown) => Promise<any>)({ data, auth, rawRequest: { ip: '10.0.0.1', headers: {} } });
const byPassword = (uid: string, email = EMAIL) => ({ uid, token: { email, firebase: { sign_in_provider: 'password' } } });
const byGoogle = (uid: string, email = EMAIL) => ({ uid, token: { email, email_verified: true, name: 'Asha', firebase: { sign_in_provider: 'google.com' } } });
const lastCode = () => String(sent.emails.at(-1)?.data?.otp);
/** A sign-in account made straight through Firebase's own sign-up, or by the Google window. */
const signIn = (uid: string, providerId = 'password', email = EMAIL) => {
    accounts[uid] = { uid, email, emailVerified: false, providerData: [{ providerId }], metadata: { creationTime: new Date().toUTCString() } };
};
const person = (uid: string, extra: Record<string, unknown> = {}) =>
    mem.seed('users', `rec-${uid}`, { uid, email: EMAIL, name: 'Asha', role: 'user', isActive: true, status: 'Active', by: 'email', ...extra });

beforeEach(() => {
    mem.store.clear();
    vi.clearAllMocks();
    sent.emails = [];
    choice.newAccounts = 'phone';
    for (const k of Object.keys(accounts)) delete accounts[k];
    for (const k of Object.keys(claims)) delete claims[k];
    mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true, googleSignIn: true, emailSignIn: 'pin' });
    mem.seed('Settings', 'sms', { isEnabled: true, provider: 'log' });
    mem.seed(FIRST_ADMIN_SENTINEL.collection, FIRST_ADMIN_SENTINEL.doc, { uid: 'boss' });
    for (const [i, type] of ['signup_otp_email', 'password_reset_otp_email', 'pin_reset_otp_email', 'fresh_code_email'].entries()) {
        mem.seed('EmailTemplate', `t${i}`, { type, subject: 'Code', template: '##OTP##', isActive: true });
    }
});

describe('a new account by email or Google is refused on every path', () => {
    it('no sign-up code is emailed, and the refusal is the same for an address with an account', async () => {
        await expect(call(requestSignupOtp, { email: EMAIL })).rejects.toMatchObject(PHONE_ONLY);
        person('u1');
        await expect(call(requestSignupOtp, { email: EMAIL })).rejects.toMatchObject(PHONE_ONLY);
        expect(sent.emails).toHaveLength(0);
        expect(mem.all('signup_otps')).toHaveLength(0);
    });

    it('the check says new accounts use a phone, sends nothing, and tells a login with no record the same', async () => {
        const answer = { status: 'new', signupOpen: true, newAccounts: 'phone' };
        await expect(call(checkEmailAccount, { email: EMAIL, sendCode: true })).resolves.toEqual(answer);
        signIn('half'); // an unfinished sign-up, or another app's user
        await expect(call(checkEmailAccount, { email: EMAIL, sendCode: true })).resolves.toEqual(answer);
        expect(sent.emails).toHaveLength(0);
    });

    it('email and a password: a sign-in made straight through Firebase gets no record', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true });
        signIn('direct');
        for (const data of [{ name: 'Asha' }, { name: 'Asha', finish: true }, { name: 'Asha', firstAdmin: true }, { name: 'Asha', firstAdmin: true, finish: true }]) {
            await expect(call(createAccountRecord, data, byPassword('direct'))).rejects.toMatchObject(PHONE_ONLY);
        }
        expect(mem.all('users')).toHaveLength(0);
        expect(claims['direct']).toBeUndefined();
    });

    it('email and a PIN, even with a ticket from a code sent before the choice was made', async () => {
        choice.newAccounts = 'any';
        await call(requestSignupOtp, { email: EMAIL });
        const { ticket } = await call(verifySignupOtp, { email: EMAIL, code: lastCode() });
        choice.newAccounts = 'phone';
        await expect(call(completeEmailSignup, { email: EMAIL, name: 'Asha Rao', pin: '604175', ticket })).rejects.toMatchObject(PHONE_ONLY);
        expect(owner.createUser).not.toHaveBeenCalled();
        expect(mem.all('users')).toHaveLength(0);
    });

    it('a first Google sign-in', async () => {
        signIn('g1', 'google.com');
        await expect(call(ensureGoogleAccount, {}, byGoogle('g1'))).rejects.toMatchObject(PHONE_ONLY);
        expect(mem.all('users')).toHaveLength(0);
    });

    it('closed sign-ups still say they are closed', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: false, phoneSignIn: true, googleSignIn: true, emailSignIn: 'pin' });
        const closed = { details: { reason: 'signup-closed' } };
        await expect(call(createAccountRecord, { name: 'Asha' }, byPassword('d'))).rejects.toMatchObject(closed);
        await expect(call(ensureGoogleAccount, {}, byGoogle('g'))).rejects.toMatchObject(closed);
        await expect(call(completeEmailSignup, { email: EMAIL, name: 'Asha Rao', pin: '604175' })).rejects.toMatchObject(closed);
    });
});

describe('what still works', () => {
    it('a mobile number makes a new account', async () => {
        const phone = '+919876543210';
        const { code } = await call(checkPhoneAccount, { phone, sendCode: true });
        const { ticket } = await call(verifyPhoneOtp, { phone, code: code.testCode, purpose: 'signup' });
        await expect(call(completePhoneSignup, { phone, name: 'Asha Rao', pin: '604175', ticket })).resolves.toMatchObject({ token: expect.any(String) });
        expect(mem.all('users')[0].data).toMatchObject({ phone, by: 'phone' });
    });

    it('an account with an email, an admin too, is asked for its password as before, and can reset it', async () => {
        signIn('boss');
        person('boss', { role: 'admin' });
        await expect(call(checkEmailAccount, { email: EMAIL })).resolves.toMatchObject({ status: 'registered', signInWith: 'password' });
        await expect(call(createAccountRecord, { name: 'Asha', finish: true }, byPassword('boss'))).resolves.toEqual({ id: 'rec-boss', created: false });
        await expect(call(requestPasswordReset, { email: EMAIL })).resolves.toMatchObject({ sent: true });
        const { ticket } = await call(verifySignupOtp, { email: EMAIL, code: lastCode(), purpose: 'reset' });
        await call(resetPassword, { email: EMAIL, password: 'a-long-new-pass', ticket });
        expect(owner.updateUser).toHaveBeenCalledWith('boss', expect.objectContaining({ password: 'a-long-new-pass' }));
    });

    it('an account with an email and a PIN signs in, and chooses a new PIN with an emailed code', async () => {
        person('u1');
        accounts['u1'] = { uid: 'u1', email: EMAIL, providerData: [], metadata: { creationTime: new Date(0).toUTCString() } };
        await setPin('u1', '604175');
        await expect(call(signInWithEmailPin, { email: EMAIL, pin: '604175' })).resolves.toEqual({ token: 'token-u1' });
        const { requestEmailPinCode } = await import('../auth/emailPin.js');
        await call(requestEmailPinCode, { email: EMAIL, purpose: 'pin-reset' });
        const { ticket } = await call(verifySignupOtp, { email: EMAIL, code: lastCode(), purpose: 'pin-reset' });
        await expect(call(resetEmailPin, { email: EMAIL, pin: '918273', ticket })).resolves.toEqual({ token: 'token-u1' });
    });

    it('a Google sign-in of an account there already', async () => {
        person('g1', { by: 'google' });
        await expect(call(ensureGoogleAccount, {}, byGoogle('g1'))).resolves.toEqual({ created: false });
    });

    it("the setup wizard's first admin, only while the site has no admin", async () => {
        mem.store.clear();
        signIn('first');
        await expect(call(createAccountRecord, { name: 'Site Owner', firstAdmin: true }, byPassword('first'))).resolves.toMatchObject({ created: true });
    });

    it('an account an admin adds by email, and one the app makes', async () => {
        await expect(call(adminCreateUser, { name: 'Ravi', email: 'ravi@example.com', password: 'a-long-first-pass', role: 'user' }, byPassword('boss')))
            .resolves.toMatchObject({ passwordSet: true });
        await expect(createAppAccount({ displayName: 'Front desk' })).resolves.toMatchObject({ uid: expect.any(String) });
        expect(mem.all('users')).toHaveLength(2);
    });

    it('everything, when the app did not choose it', async () => {
        choice.newAccounts = 'any';
        await expect(call(checkEmailAccount, { email: EMAIL })).resolves.toEqual({ status: 'new', signupOpen: true });
        await expect(call(requestSignupOtp, { email: EMAIL })).resolves.toMatchObject({ sent: true });
        await expect(call(ensureGoogleAccount, {}, byGoogle('g1'))).resolves.toEqual({ created: true });
    });
});

describe('every file that makes a `users` record', () => {
    it('is listed here, so a new way to sign up cannot miss the choice', () => {
        const root = resolve(__dirname, '..');
        const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
            const path = join(dir, entry.name);
            if (entry.isDirectory()) return entry.name === '__tests__' || path === join(root, 'custom') ? [] : files(path);
            return entry.name.endsWith('.ts') ? [path] : [];
        });
        const makers = files(root).filter((path) => /collection\('users'\)\.doc\(\)/.test(readFileSync(path, 'utf8')));
        expect(makers.map((path) => relative(root, path)).sort()).toEqual([
            'app-kit/accounts.ts', // the app's own accounts: allowed
            'auth/emailAccount.ts', // refused, but for the first admin
            'auth/emailPin.ts', // refused
            'auth/googleAccount.ts', // refused
            'auth/phoneAuth.ts', // the way in
            'users/adminCreateUser.ts', // an admin: allowed
        ]);
    });
});
