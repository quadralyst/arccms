/**
 * Phone sign-in end to end through the callables, on an in-memory Firestore
 * with the log SMS provider (the code is read back from SmsLogs, as an admin
 * would while testing).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Claims as Firebase keeps them: what setCustomUserClaims writes, getUser reads back
// (mergeUserClaims reads its write back, specs/app-accounts-spec.md C-D6).
const claims = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));
const owner = vi.hoisted(() => ({
    createUser: vi.fn(),
    deleteUser: vi.fn(),
    createCustomToken: vi.fn(async (uid: string) => `token-${uid}`),
    getUser: vi.fn(async (uid: string) => ({ uid, customClaims: claims[uid] ?? {} })),
    setCustomUserClaims: vi.fn(async (uid: string, next: Record<string, unknown>) => { claims[uid] = next; }),
    revokeRefreshTokens: vi.fn(),
}));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
// The app's password and PIN strength (src/custom/sign-in.ts): strict unless a test says simple.
// The rule for new PINs follows it unless a test sets `pins` (weakPins: 'refuse').
const strength = vi.hoisted(() => ({ value: 'strict' as 'strict' | 'simple' }));
const pins = vi.hoisted(() => ({ value: null as 'strict' | 'simple' | null }));
vi.mock('../sign-in-choice', () => ({ signInStrength: () => strength.value, pinStrength: () => pins.value ?? strength.value, pinHash: () => 'full', fixedSignIn: () => ({ emailSignIn: null, newDeviceCode: null }), usernameChoice: () => ({ mode: 'off', reserved: [] }) }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((...args: unknown[]) => args[args.length - 1]),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) {
            super(message);
        }
    },
}));

import { db } from '../init.js';
import * as phoneAuth from '../auth/phoneAuth.js';
import { setPin } from '../auth/setPin.js';

/** The phone sign-in callables, and changing the PIN (setPin.ts, shared with email PIN sign-in). */
const phone = { ...phoneAuth, setPin };
import { oldZeroReading, phoneHash } from '../auth/phoneNumber.js';
import { setPin as storePin } from '../auth/accounts.js';
import { siteDate } from '../sms/smsDailyLimit.js';
import { createHash } from 'node:crypto';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
type Handler = (request: unknown) => Promise<any>;
const call = (fn: unknown, data: Record<string, unknown>, uid?: string) =>
    (fn as Handler)({ data, auth: uid ? { uid, token: {} } : undefined, rawRequest: { ip: '10.0.0.1', headers: {} } });

const NUMBER = '98765 43210';
const E164 = '+919876543210';

/** The code in the most recent SMS (log provider keeps the text). */
function lastCode(): string {
    const logs = mem.all('SmsLogs');
    return String(logs[logs.length - 1].data['text']).slice(0, 6);
}

/** Pretend the last code went out over a minute ago, so another may be sent. */
function ageLastCode(): void {
    const ref = mem.read('phone_otps', phoneHash(E164));
    if (ref) mem.seed('phone_otps', phoneHash(E164), { ...ref, lastSentAt: { toMillis: () => Date.now() - 120_000 } });
}

async function signUp(pin = '246810', extra: Record<string, unknown> = {}): Promise<string> {
    await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
    const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
    const { token } = await call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin, ticket, ...extra });
    return token;
}

beforeEach(() => {
    mem.store.clear();
    vi.clearAllMocks();
    strength.value = 'strict';
    pins.value = null;
    for (const uid of Object.keys(claims)) delete claims[uid];
    owner.createUser.mockResolvedValue({ uid: 'uid-asha' });
    mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true });
});

describe('completePhoneSignup: visit details', () => {
    it('keeps the visit details the page sent, as a phone sign-up', async () => {
        await signUp('246810', { visit: { utmSource: 'news', country: 'India', pagesViewed: 4, signupMethod: 'google', at: 'forged' } });
        const [record] = mem.all('users');
        expect(mem.read(`users/${record.id}/visit_details`, 'signup')).toMatchObject({ utmSource: 'news', country: 'India', pagesViewed: 4, signupMethod: 'phone' });
    });

    it('signs up all the same when the page sent nothing or rubbish', async () => {
        await expect(signUp('246810', { visit: 'rubbish' })).resolves.toEqual(expect.any(String));
        const [record] = mem.all('users');
        expect(mem.read(`users/${record.id}/visit_details`, 'signup')).toMatchObject({ signupMethod: 'phone' });
    });
});

describe('checkPhoneAccount', () => {
    it('cleans up the number and reports a new one', async () => {
        await expect(call(phone.checkPhoneAccount, { phone: '+91 (98765) 43210' })).resolves.toEqual({
            phone: E164, exists: false, hasPin: false, signupOpen: true,
        });
    });

    it('refuses when phone sign-in is off', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true });
        await expect(call(phone.checkPhoneAccount, { phone: NUMBER })).rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('refuses numbers outside the allowed countries', async () => {
        await expect(call(phone.checkPhoneAccount, { phone: '+44 7700 900123' })).rejects.toMatchObject({
            code: 'invalid-argument', message: expect.stringContaining('+91'),
        });
    });
});

describe('test mode', () => {
    it('returns the code with the Test provider, since no SMS is sent', async () => {
        const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        expect(reply.testCode).toMatch(/^\d{6}$/);
        expect(reply.testCode).toBe(lastCode());
    });

    it('keeps reset codes off the page: they are in SMS Logs only (review F)', async () => {
        await signUp();
        ageLastCode();
        const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        expect(reply).toEqual({ sent: true, phone: E164, testMode: true });
        expect(lastCode()).toMatch(/^\d{6}$/);
    });

    it('shows a reset code only when an admin turned that on (Settings, SMS)', async () => {
        await signUp();
        ageLastCode();
        mem.seed('Settings', 'sms', { provider: 'log', showResetCodes: true });
        const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        expect(reply).toEqual({ sent: true, phone: E164, testMode: true, testCode: lastCode() });

        // The code it shows resets the PIN, as one read from SMS Logs would.
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: reply.testCode, purpose: 'reset' });
        await expect(call(phone.resetPin, { phone: NUMBER, pin: '135792', ticket })).resolves.toMatchObject({ token: 'token-uid-asha' });
    });

    it('never shows a link code, even with reset codes on (review F)', async () => {
        await signUp();
        ageLastCode();
        mem.seed('Settings', 'sms', { provider: 'log', showResetCodes: true });
        const reply = await call(phone.requestPhoneOtp, { phone: '98765 00000', purpose: 'link' }, 'uid-asha');
        expect(reply).toEqual({ sent: true, phone: '+919876500000', testMode: true });
    });

    it('never returns the code with a real provider', async () => {
        mem.seed('Settings', 'sms', { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't', showResetCodes: true });
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ type: 'success', request_id: 'r1' }) });
        vi.stubGlobal('fetch', fetchMock);
        try {
            const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
            expect(reply).toEqual({ sent: true, phone: E164 });
            expect(fetchMock).toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('sign-up with a new number', () => {
    it('creates the login, the record, the index and a hashed PIN, and signs in', async () => {
        const token = await signUp('246810');
        expect(token).toBe('token-uid-asha');

        const [user] = mem.all('users');
        expect(user.data).toMatchObject({ uid: 'uid-asha', name: 'Asha Rao', phone: E164, phoneVerified: true, email: '', role: 'user', isActive: true });
        expect(mem.read('phone_index', phoneHash(E164))).toMatchObject({ userDocId: user.id, uid: 'uid-asha' });
        const pin = mem.read('auth_pins', 'uid-asha')!;
        expect(pin['hash']).toMatch(/^[a-f0-9]{64}$/);
        expect(JSON.stringify(pin)).not.toContain('246810');
        // Claims set before the token is issued, so the first ID token has them.
        expect(owner.setCustomUserClaims).toHaveBeenCalledWith('uid-asha', { arccms_role: 'user', arccms_uid: user.id });
    });

    it("applies the site's default role", async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true, defaultRole: 'propertyOwner' });
        await signUp();
        expect(mem.all('users')[0].data['role']).toBe('propertyOwner');
    });

    it('needs a verified code first', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha', pin: '246810' }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        expect(owner.createUser).not.toHaveBeenCalled();
    });

    it('needs the ticket from verifying: someone else who knows the number cannot use the code (review F)', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
        expect(ticket).toMatch(/^[\w-]{32}$/);
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Mallory', pin: '246810' }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Mallory', pin: '246810', ticket: 'guess' }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '246810', ticket }))
            .resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('refuses a PIN that is easy to guess (review F)', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
        for (const pin of ['123456', '000000', '987654', '121212']) {
            await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin, ticket }))
                .rejects.toMatchObject({ code: 'invalid-argument', details: { reason: 'weak-pin' } });
        }
        expect(owner.createUser).not.toHaveBeenCalled();
    });

    it('rejects a wrong code, and a code sent for another purpose', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const code = lastCode();
        const wrong = code === '111111' ? '222222' : '111111';
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: wrong, purpose: 'signup' }))
            .rejects.toMatchObject({ code: 'invalid-argument' });
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code, purpose: 'reset' }))
            .rejects.toMatchObject({ code: 'not-found' });
    });

    it('counts each wrong code against the number for the day, never a right one', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const code = lastCode();
        const wrong = code === '111111' ? '222222' : '111111';
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: wrong, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'code-wrong' } });
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: wrong, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'code-wrong' } });
        await call(phone.verifyPhoneOtp, { phone: NUMBER, code, purpose: 'signup' });
        expect(mem.read('_rate_limits', `code-wrong-phone-${phoneHash(E164)}`)).toMatchObject({ count: 2 });
    });

    it('after 20 wrong codes in a day refuses every check, a right code too, saying when it lifts', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const startedAt = Date.now() - 60 * 60 * 1000; // the first wrong code an hour ago
        mem.seed('_rate_limits', `code-wrong-phone-${phoneHash(E164)}`, { windowStart: startedAt, count: 20 });
        const refused = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' }).catch((e) => e);
        expect(refused).toMatchObject({ code: 'resource-exhausted', details: { reason: 'too-many-codes' } });
        // About 23 hours left.
        expect(refused.details.retryAfter).toBeGreaterThan(22 * 3600);
        expect(refused.details.retryAfter).toBeLessThanOrEqual(23 * 3600);
        expect(mem.read('phone_otps', phoneHash(E164))).toMatchObject({ attempts: 0, verified: false });
    });

    it('allows 60 code checks an hour from one caller', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const ipKey = createHash('sha256').update('10.0.0.1').digest('hex').slice(0, 32);
        mem.seed('_rate_limits', `code-check-ip-${ipKey}`, { windowStart: Date.now(), count: 60 });
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' }))
            .rejects.toMatchObject({ code: 'resource-exhausted', details: { reason: 'too-many-attempts', retryAfter: expect.any(Number) } });
    });

    it('sends nothing new for 60 seconds', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }))
            .resolves.toMatchObject({ alreadySent: true });
        expect(mem.all('SmsLogs')).toHaveLength(1);
    });

    it('refuses a signup code for a number that has an account', async () => {
        await signUp();
        ageLastCode();
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }))
            .rejects.toMatchObject({ code: 'already-exists' });
    });

    it('refuses when sign-ups are closed', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: false, phoneSignIn: true });
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
    });
});

describe('signing in with the PIN', () => {
    beforeEach(async () => {
        await signUp('246810');
    });

    it('reports the account and its PIN', async () => {
        await expect(call(phone.checkPhoneAccount, { phone: NUMBER })).resolves.toMatchObject({ exists: true, hasPin: true });
    });

    it('signs in with the right PIN', async () => {
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('counts wrong PINs down and locks on the fifth', async () => {
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }))
            .rejects.toMatchObject({ code: 'permission-denied', message: 'Wrong PIN. 4 tries left.' });
        for (let i = 0; i < 3; i++) await call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }).catch(() => undefined);
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }))
            .rejects.toMatchObject({ code: 'resource-exhausted', details: { reason: 'locked' } });
        // Locked: even the right PIN no longer works.
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' }))
            .rejects.toMatchObject({ details: { reason: 'locked' } });
    });

    it('a reset by SMS code sets a new PIN, unlocks, and signs in', async () => {
        for (let i = 0; i < 5; i++) await call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }).catch(() => undefined);
        ageLastCode();
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'reset' });
        // Someone polling resetPin for this number gets nothing without the ticket (review F).
        await expect(call(phone.resetPin, { phone: NUMBER, pin: '135790' })).rejects.toMatchObject({ code: 'failed-precondition' });
        await expect(call(phone.resetPin, { phone: NUMBER, pin: '135790', ticket })).resolves.toEqual({ token: 'token-uid-asha' });
        // Every other session ends: whoever had the old PIN is signed out.
        expect(owner.revokeRefreshTokens).toHaveBeenCalledWith('uid-asha');
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '135790' })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('a blocked account cannot sign in', async () => {
        const [user] = mem.all('users');
        mem.seed('users', user.id, { ...user.data, isActive: false });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).rejects.toMatchObject({ code: 'permission-denied' });
    });

    it('an account with no PIN is told to set one by code', async () => {
        mem.store.get('auth_pins')!.clear();
        await expect(call(phone.checkPhoneAccount, { phone: NUMBER })).resolves.toMatchObject({ exists: true, hasPin: false });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' }))
            .rejects.toMatchObject({ details: { reason: 'no-pin' } });
    });

    it('a signed-in person can change their PIN, with the one they have', async () => {
        await expect(call(phone.setPin, { pin: '112233', currentPin: '246810' }, 'uid-asha')).rejects.toMatchObject({ details: { reason: 'weak-pin' } });
        await expect(call(phone.setPin, { pin: '192837', currentPin: '246810' }, 'uid-asha')).resolves.toEqual({ saved: true });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '192837' })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('refuses the current PIN as the new one, once the current one is right (F49)', async () => {
        await expect(call(phone.setPin, { pin: '246810', currentPin: '246810' }, 'uid-asha'))
            .rejects.toMatchObject({ code: 'invalid-argument', details: { reason: 'same-pin' } });
        // A wrong current PIN is told so, whatever the new one is.
        await expect(call(phone.setPin, { pin: '135790', currentPin: '135790' }, 'uid-asha'))
            .rejects.toMatchObject({ details: { reason: 'wrong' } });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('changing a PIN needs the current one, and a wrong one counts towards the lock', async () => {
        await expect(call(phone.setPin, { pin: '192837' }, 'uid-asha'))
            .rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'current-pin-required' } });
        await expect(call(phone.setPin, { pin: '192837', currentPin: '000000' }, 'uid-asha'))
            .rejects.toMatchObject({ details: { reason: 'wrong', remaining: 4 } });
        for (let i = 0; i < 3; i++) await call(phone.setPin, { pin: '192837', currentPin: '000000' }, 'uid-asha').catch(() => undefined);
        await expect(call(phone.setPin, { pin: '192837', currentPin: '000000' }, 'uid-asha'))
            .rejects.toMatchObject({ code: 'resource-exhausted', details: { reason: 'locked' } });
        // Locked: the right one no longer helps, and sign-in is locked too (Forgot PIN, with a code).
        await expect(call(phone.setPin, { pin: '192837', currentPin: '246810' }, 'uid-asha')).rejects.toMatchObject({ details: { reason: 'locked' } });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).rejects.toMatchObject({ details: { reason: 'locked' } });
    });

    it('a first PIN needs no current one, and the status says whether there is one', async () => {
        await expect(call(phone.setPin, { status: true }, 'uid-asha')).resolves.toEqual({ hasPin: true, locked: false });
        mem.store.get('auth_pins')!.clear();
        await expect(call(phone.setPin, { status: true }, 'uid-asha')).resolves.toEqual({ hasPin: false, locked: false });
        await expect(call(phone.setPin, { pin: '192837' }, 'uid-asha')).resolves.toEqual({ saved: true });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '192837' })).resolves.toEqual({ token: 'token-uid-asha' });
    });
});

describe('the one-minute wait and the hourly limit (specs/sign-in-codes-spec.md)', () => {
    const numberCount = () => Number(mem.read('_rate_limits', `otp-phone-${phoneHash(E164)}`)?.['count'] ?? 0);

    it('answers a request inside the minute with the code already sent and the seconds left, sending and using up nothing (SC-D3, F22)', async () => {
        const first = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        for (let i = 0; i < 6; i++) {
            const again = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
            expect(again).toMatchObject({ sent: true, alreadySent: true, testMode: true, testCode: first.testCode });
            expect(again.wait).toBeGreaterThan(55);
            expect(again.wait).toBeLessThanOrEqual(60);
        }
        expect(mem.all('SmsLogs')).toHaveLength(1);
        expect(numberCount()).toBe(1);
        ageLastCode();
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' })).resolves.toMatchObject({ sent: true, sameCode: true });
        expect(numberCount()).toBe(2);
    });

    it('a code for another purpose never holds back a reset code (F22)', async () => {
        await signUp();
        mem.seed('Settings', 'sms', { provider: 'log', showResetCodes: true });
        // A sign-up code for this number went out a moment ago (another tab, before the account existed).
        mem.seed('phone_otps', phoneHash(E164), {
            purpose: 'signup', uid: null, codeHash: 'x', attempts: 0, verified: false,
            issuedAt: { toMillis: () => Date.now() - 10_000 },
            lastSentAt: { toMillis: () => Date.now() - 10_000 },
            expiresAt: { toMillis: () => Date.now() + 590_000 },
        });
        const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        expect(reply).toEqual({ sent: true, phone: E164, testMode: true, testCode: lastCode() });
        expect(mem.read('phone_otps', phoneHash(E164))?.['purpose']).toBe('reset');
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: reply.testCode, purpose: 'reset' });
        await expect(call(phone.resetPin, { phone: NUMBER, pin: '135792', ticket })).resolves.toMatchObject({ token: 'token-uid-asha' });
    });

    it('a reset code asked for again inside the minute is the same one, shown only where reset codes may be', async () => {
        await signUp();
        const hidden = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        const again = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        expect(hidden).toEqual({ sent: true, phone: E164, testMode: true });
        expect(again).toEqual({ sent: true, phone: E164, testMode: true, alreadySent: true, wait: expect.any(Number) });
        mem.seed('Settings', 'sms', { provider: 'log', showResetCodes: true });
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' })).resolves.toMatchObject({ alreadySent: true, testCode: lastCode() });
    });

    it('refuses with the seconds left inside the minute when the code sent can no longer be used', async () => {
        const { testCode } = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        await call(phone.verifyPhoneOtp, { phone: NUMBER, code: testCode, purpose: 'signup' });
        const refused = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }).catch((e) => e);
        expect(refused).toMatchObject({ code: 'resource-exhausted', details: { reason: 'wait' } });
        expect(numberCount()).toBe(1);
    });

    it('a second request at once for the same code is still held by the minute (SC-D11)', async () => {
        const { issuePhoneOtp } = await import('../auth/phoneOtp.js');
        const { DEFAULT_SMS_SETTINGS } = await import('../sms/smsSettings.js');
        const sms = DEFAULT_SMS_SETTINGS;
        await issuePhoneOtp(E164, 'signup', sms);
        await expect(issuePhoneOtp(E164, 'signup', sms)).rejects.toMatchObject({ details: { reason: 'wait' } });
        await expect(issuePhoneOtp(E164, 'link', sms, 'uid-other')).resolves.toMatchObject({ testCode: expect.any(String) });
    });

    it('says when the hourly limit reopens (SC-D5)', async () => {
        for (let i = 0; i < 5; i++) {
            await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
            ageLastCode();
        }
        const refused = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }).catch((e) => e);
        expect(refused).toMatchObject({ code: 'resource-exhausted', details: { reason: 'too-many-codes' } });
        expect(refused.details.retryAfter).toBeGreaterThan(3500);
        expect(refused.details.retryAfter).toBeLessThanOrEqual(3600);
    });

    it('gives the counts back when the SMS provider refuses the send (SC-D4)', async () => {
        mem.seed('Settings', 'sms', { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't' });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ type: 'error', message: 'down' }) }));
        try {
            await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'sms-failed' } });
            expect(numberCount()).toBe(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('says try again later once the site\'s texts for the day are used up, and gives the counts back', async () => {
        mem.seed('Settings', 'sms', { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't', dailyLimit: 1 });
        mem.seed('_sms_daily', siteDate(new Date(), 'UTC'), { count: 1, alerted: true });
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        try {
            await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' }))
                .rejects.toMatchObject({ code: 'resource-exhausted', details: { reason: 'sms-limit' } });
            expect(fetchMock).not.toHaveBeenCalled();
            expect(numberCount()).toBe(0);
            // No code was sent, so asking again is not held back by the minute's wait.
            expect(mem.read('phone_otps', phoneHash(E164))).toBeUndefined();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('gives every refusal a member sees a reason', async () => {
        await expect(call(phone.checkPhoneAccount, { phone: '123' })).rejects.toMatchObject({ details: { reason: 'invalid-number' } });
        await expect(call(phone.checkPhoneAccount, { phone: '+44 7700 900123' })).rejects.toMatchObject({
            details: { reason: 'country-not-allowed', codes: '+91' },
        });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).rejects.toMatchObject({ details: { reason: 'no-account' } });
    });

    it('a refused request uses up neither limit: the caller\'s count is given back with the number\'s (SP-D3)', async () => {
        const callerCount = () => mem.all('_rate_limits').filter((l) => l.id.startsWith('otp-ip-')).reduce((n, l) => n + Number(l.data['count']), 0);
        for (let i = 0; i < 5; i++) {
            await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
            ageLastCode();
        }
        expect(callerCount()).toBe(5);
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'too-many-codes' } });
        expect(callerCount()).toBe(5);
        expect(numberCount()).toBe(5);
    });
});

describe('consumeRateLimits (specs/sign-in-speed-spec.md, SP-D3)', () => {
    const limit = (key: string, max: number, reason?: string) => ({ key, max, windowMs: 60_000, message: `Too many ${key}`, ...(reason ? { reason } : {}) });
    const count = (key: string) => Number(mem.read('_rate_limits', key)?.['count'] ?? 0);

    it('counts every limit and returns their keys', async () => {
        const { consumeRateLimits } = await import('../auth/accounts.js');
        await expect(consumeRateLimits([limit('a', 2), limit('b', 2)])).resolves.toEqual(['a', 'b']);
        expect([count('a'), count('b')]).toEqual([1, 1]);
    });

    it('when both refuse, throws the first in list order and counts nothing', async () => {
        const { consumeRateLimits } = await import('../auth/accounts.js');
        await consumeRateLimits([limit('a', 1), limit('b', 1)]);
        await expect(consumeRateLimits([limit('a', 1, 'first'), limit('b', 1, 'second')])).rejects.toMatchObject({ details: { reason: 'first' } });
        await expect(consumeRateLimits([limit('b', 1, 'second'), limit('a', 1, 'first')])).rejects.toMatchObject({ details: { reason: 'second' } });
        expect([count('a'), count('b')]).toEqual([1, 1]);
    });

    it('when one refuses, gives back the one that counted', async () => {
        const { consumeRateLimits } = await import('../auth/accounts.js');
        await consumeRateLimits([limit('b', 1)]);
        await expect(consumeRateLimits([limit('a', 5), limit('b', 1, 'full')])).rejects.toMatchObject({ details: { reason: 'full' } });
        expect([count('a'), count('b')]).toEqual([0, 1]);
    });
});

describe('one call before a code (specs/sign-in-speed-spec.md)', () => {
    const check = (data: Record<string, unknown> = {}) => call(phone.checkPhoneAccount, { phone: NUMBER, ...data });

    it('a new number with sendCode: the check sends the sign-up code and answers both (SP-D5)', async () => {
        const reply = await check({ sendCode: true });
        expect(reply).toEqual({
            phone: E164, exists: false, hasPin: false, signupOpen: true,
            code: { sent: true, phone: E164, testMode: true, testCode: lastCode() },
        });
        expect(mem.read('phone_otps', phoneHash(E164))?.['purpose']).toBe('signup');
        // The code it sent signs up, as one from requestPhoneOtp would.
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: reply.code.testCode, purpose: 'signup' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '246810', ticket })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('asked again within the minute, through either call, it is the code already sent (SP-D10)', async () => {
        const first = await check({ sendCode: true });
        await expect(check({ sendCode: true })).resolves.toMatchObject({ code: { alreadySent: true, testCode: first.code.testCode } });
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' })).resolves.toMatchObject({ alreadySent: true });
        expect(mem.all('SmsLogs')).toHaveLength(1);
    });

    it('a caller over the check\'s own limit learns nothing and is sent nothing (SP-D4)', async () => {
        await check();
        const limit = mem.all('_rate_limits').find((l) => l.id.startsWith('check-ip-'))!;
        mem.seed('_rate_limits', limit.id, { ...limit.data, count: 100 });
        await expect(check({ sendCode: true })).rejects.toMatchObject({ code: 'resource-exhausted' });
        expect(mem.all('SmsLogs')).toHaveLength(0);
        expect(mem.read('phone_otps', phoneHash(E164))).toBeUndefined();
    });

    it('sends nothing without sendCode, as before', async () => {
        await expect(check()).resolves.toEqual({ phone: E164, exists: false, hasPin: false, signupOpen: true });
        expect(mem.all('SmsLogs')).toHaveLength(0);
    });

    it('sends nothing for a number with a PIN: the next screen asks for the PIN', async () => {
        await signUp();
        const before = mem.all('SmsLogs').length;
        await expect(check({ sendCode: true })).resolves.toEqual({ phone: E164, exists: true, hasPin: true, signupOpen: true });
        expect(mem.all('SmsLogs')).toHaveLength(before);
    });

    it('sends a reset code for a number with an account and no PIN', async () => {
        await signUp();
        ageLastCode();
        mem.store.get('auth_pins')?.clear();
        const reply = await check({ sendCode: true });
        expect(reply).toEqual({ phone: E164, exists: true, hasPin: false, signupOpen: true, code: { sent: true, phone: E164, testMode: true } });
        expect(mem.read('phone_otps', phoneHash(E164))?.['purpose']).toBe('reset');
    });

    it('sends nothing for a new number while signups are closed', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: false, phoneSignIn: true });
        await expect(check({ sendCode: true })).resolves.toEqual({ phone: E164, exists: false, hasPin: false, signupOpen: false });
        expect(mem.all('SmsLogs')).toHaveLength(0);
    });

    it('a refused send still answers the check, with the refusal as data (SP-D7)', async () => {
        for (let i = 0; i < 5; i++) {
            await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
            ageLastCode();
        }
        const reply = await check({ sendCode: true });
        expect(reply).toMatchObject({
            phone: E164, exists: false, hasPin: false, signupOpen: true,
            codeRefused: { code: 'resource-exhausted', message: expect.any(String), details: { reason: 'too-many-codes', retryAfter: expect.any(Number) } },
        });
        expect(reply.code).toBeUndefined();
    });

    it('a provider that fails comes back as a refusal, with the counts given back', async () => {
        mem.seed('Settings', 'sms', { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't' });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ type: 'error', message: 'down' }) }));
        try {
            await expect(check({ sendCode: true })).resolves.toMatchObject({ exists: false, codeRefused: { code: 'unavailable', details: { reason: 'sms-failed' } } });
            expect(Number(mem.read('_rate_limits', `otp-phone-${phoneHash(E164)}`)?.['count'] ?? 0)).toBe(0);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('one code at a time (specs/sign-in-codes-spec.md, SC4)', () => {
    const stored = () => mem.read('phone_otps', phoneHash(E164))!;
    const change = (fields: Record<string, unknown>) => mem.seed('phone_otps', phoneHash(E164), { ...stored(), ...fields });
    const wrongFor = (code: string) => (code === '111111' ? '222222' : '111111');
    // Fixed when made, not when read: a time read later would be younger than asked, and
    // "30 minutes ago" would fall a few milliseconds inside the 30-minute limit.
    const minutesAgo = (m: number) => { const at = Date.now() - m * 60_000; return { toMillis: () => at }; };

    it('sends the same code again while it still works, and says so (SC-D9, SC-D12)', async () => {
        const first = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        expect(first.sameCode).toBeUndefined();
        ageLastCode();
        const again = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        expect(again).toMatchObject({ sent: true, sameCode: true, testCode: first.testCode });
        const texts = mem.all('SmsLogs').map((log) => String(log.data['text']).slice(0, 6));
        expect(texts).toEqual([first.testCode, first.testCode]);
        // The code from either message works.
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: first.testCode, purpose: 'signup' })).resolves.toHaveProperty('ticket');
    });

    it('keeps the wrong tries and restarts the 10 minutes (SC-D11)', async () => {
        const { testCode } = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        for (let i = 0; i < 2; i++) {
            await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: wrongFor(testCode), purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'code-wrong' } });
        }
        change({ lastSentAt: minutesAgo(8), expiresAt: { toMillis: () => Date.now() + 2 * 60_000 } });
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        expect(stored()['attempts']).toBe(2);
        const expiresIn = (stored()['expiresAt'] as { toMillis: () => number }).toMillis() - Date.now();
        expect(expiresIn).toBeGreaterThan(9 * 60_000);
        for (let i = 0; i < 3; i++) await call(phone.verifyPhoneOtp, { phone: NUMBER, code: wrongFor(testCode), purpose: 'signup' }).catch(() => undefined);
        await expect(call(phone.verifyPhoneOtp, { phone: NUMBER, code: testCode, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'code-tries' } });
    });

    it.each([
        ['expired', { expiresAt: minutesAgo(1) }],
        ['out of tries', { attempts: 5 }],
        ['made 30 minutes ago', { issuedAt: minutesAgo(30) }],
        ['stored before SC4, with no sealed code', { codeSealed: undefined }],
        ['sealed but damaged', { codeSealed: 'v1.AAAA.AAAA.AAAA' }],
    ])('makes a new code when the old one is %s', async (_, fields) => {
        const { testCode } = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        change({ ...fields, lastSentAt: minutesAgo(2) });
        const reply = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        expect(reply.sameCode).toBeUndefined();
        expect(stored()['attempts']).toBe(0);
        // Rarely the new random code is the old one; the stored hash is new either way.
        expect(reply.testCode === testCode ? stored()['codeSealed'] : reply.testCode).not.toBe(testCode);
    });

    it('makes a new code once the old one is verified, or for another purpose', async () => {
        await signUp();
        ageLastCode();
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        expect(stored()['purpose']).toBe('reset');
        const resetCode = lastCode();
        await call(phone.verifyPhoneOtp, { phone: NUMBER, code: resetCode, purpose: 'reset' });
        ageLastCode();
        await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' })).resolves.not.toHaveProperty('sameCode');
        expect(stored()['verified']).toBe(false);
    });

    it('keeps a link code for the account that asked for it', async () => {
        await signUp();
        const key = phoneHash('+919876500000');
        const age = () => mem.seed('phone_otps', key, { ...mem.read('phone_otps', key)!, lastSentAt: minutesAgo(2) });
        await call(phone.requestPhoneOtp, { phone: '98765 00000', purpose: 'link' }, 'uid-asha');
        age();
        await expect(call(phone.requestPhoneOtp, { phone: '98765 00000', purpose: 'link' }, 'uid-asha')).resolves.toMatchObject({ sameCode: true });
        // Another account asking for the same number gets a code of its own.
        mem.seed('users', 'uid-ravi', { uid: 'uid-ravi', name: 'Ravi', role: 'user' });
        age();
        await expect(call(phone.requestPhoneOtp, { phone: '98765 00000', purpose: 'link' }, 'uid-ravi')).resolves.not.toHaveProperty('sameCode');
        expect(mem.read('phone_otps', key)!['uid']).toBe('uid-ravi');
    });

    it('keeps the code sealed, never as it is (SC-D10)', async () => {
        const { testCode } = await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const record = stored();
        expect(String(record['codeSealed'])).toMatch(/^v1\./);
        expect(JSON.stringify(record)).not.toContain(testCode);
    });

    it('puts the old times back when the provider refuses a resend', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const sentAt = minutesAgo(2);
        change({ lastSentAt: sentAt });
        const expiresAt = stored()['expiresAt'];
        mem.seed('Settings', 'sms', { provider: 'msg91', msg91AuthKey: 'k', msg91OtpTemplateId: 't' });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ type: 'error', message: 'down' }) }));
        try {
            await expect(call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'sms-failed' } });
        } finally {
            vi.unstubAllGlobals();
        }
        expect(stored()['lastSentAt']).toBe(sentAt);
        expect(stored()['expiresAt']).toBe(expiresAt);
    });
});

describe('attempt counters and the caller\'s address (review F)', () => {
    it('count tries inside a transaction, so parallel guesses cannot share one count', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const read = (file: string) => readFileSync(resolve(__dirname, '../auth', file), 'utf8');
        const body = (text: string, name: string) => text.slice(text.indexOf(`export async function ${name}`)).split('\n}\n')[0];
        expect(body(read('phoneOtp.ts'), 'verifyPhoneOtp')).toContain('db.runTransaction');
        expect(body(read('accounts.ts'), 'checkPin')).toContain('db.runTransaction');
        // verifySignupOtp and confirmFreshCode both check emailed codes through verifyEmailCode.
        const email = read('signupOtp.ts');
        expect(email.slice(email.indexOf('export const verifySignupOtp')).split('\n});\n')[0]).toContain('verifyEmailCode(');
        expect(email.slice(email.indexOf('export async function verifyEmailCode')).split('\n}\n')[0]).toContain('db.runTransaction');
    });

    it('key per-IP limits on the address Google saw, not one the client wrote', async () => {
        const { callerKey } = await import('../auth/accounts.js');
        const req = (xff: string) => ({ rawRequest: { ip: '10.0.0.1', headers: { 'x-forwarded-for': xff } } }) as never;
        expect(callerKey(req('1.1.1.1, 203.0.113.9'))).toBe(callerKey(req('2.2.2.2, 203.0.113.9')));
        expect(callerKey(req('203.0.113.9'))).toBe(callerKey(req('9.9.9.9,203.0.113.9')));
        expect(callerKey(req('1.1.1.1, 203.0.113.9'))).not.toBe(callerKey(req('1.1.1.1, 203.0.113.10')));
    });

    it('knows the PINs attackers try first', async () => {
        const { isWeakPin } = await import('../auth/accounts.js');
        for (const pin of ['000000', '999999', '123456', '234567', '987654', '890123', '112233', '123123']) expect(isWeakPin(pin)).toBe(true);
        for (const pin of ['246810', '135790', '192837', '604175']) expect(isWeakPin(pin)).toBe(false);
    });

    it('peppers new PIN hashes, and upgrades a PIN set before the pepper when it is used (review F)', async () => {
        const { hashPin, PIN_HASH_VERSION, PIN_PEPPER_DOC, resetPinPepperCache } = await import('../auth/accounts.js');
        resetPinPepperCache(); // the store was cleared since an earlier test read it
        const token = await signUp('246810');
        expect(token).toBe('token-uid-asha');
        const stored = mem.read('auth_pins', 'uid-asha')!;
        expect(stored['version']).toBe(PIN_HASH_VERSION);
        expect(mem.read(PIN_PEPPER_DOC.collection, PIN_PEPPER_DOC.doc)!['value']).toMatch(/^[A-Za-z0-9+/=]{44}$/);
        // Without the pepper, the stored hash cannot be matched by guessing PINs.
        expect(await hashPin('246810', Buffer.from(String(stored['salt']), 'hex'))).not.toBe(stored['hash']);

        const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
        mem.seed('auth_pins', 'uid-asha', { salt: salt.toString('hex'), hash: await hashPin('246810', salt), failedAttempts: 0 });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).resolves.toEqual({ token: 'token-uid-asha' });
        expect(mem.read('auth_pins', 'uid-asha')).toMatchObject({ version: PIN_HASH_VERSION, failedAttempts: 0 });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810' })).resolves.toEqual({ token: 'token-uid-asha' });
    });
});

describe('an app that chose simple PINs (specs/sign-in-strength-spec.md)', () => {
    beforeEach(() => {
        strength.value = 'simple';
    });

    it('takes any 6 digits at sign-up, still not fewer', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '12345', ticket }))
            .rejects.toMatchObject({ details: { reason: 'pin-format' } });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '123456', ticket }))
            .resolves.toEqual({ token: 'token-uid-asha' });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '123456' })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('takes an easy PIN when changing it, and still locks on the fifth wrong one', async () => {
        await signUp('246810');
        await expect(call(phone.setPin, { pin: '111111', currentPin: '246810' }, 'uid-asha')).resolves.toEqual({ saved: true });
        for (let i = 0; i < 4; i++) await call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }).catch(() => undefined);
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '000000' }))
            .rejects.toMatchObject({ code: 'resource-exhausted', details: { reason: 'locked' } });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '111111' })).rejects.toMatchObject({ details: { reason: 'locked' } });
    });

    it('pinTooEasy: the strict rule refuses what isWeakPin finds, the simple rule nothing', async () => {
        const { pinTooEasy } = await import('../auth/accounts.js');
        expect(pinTooEasy('123456')).toBe(false);
        expect(pinTooEasy('123456', 'strict')).toBe(true);
        expect(pinTooEasy('246810', 'strict')).toBe(false);
        strength.value = 'strict';
        expect(pinTooEasy('123456')).toBe(true);
    });
});

describe("an app with simple passwords that refuses easy PINs (weakPins: 'refuse', F44)", () => {
    beforeEach(() => {
        strength.value = 'simple';
        pins.value = 'strict';
    });

    it('refuses an easy PIN at sign-up, when changing it and when resetting it', async () => {
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
        await expect(call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '123456', ticket }))
            .rejects.toMatchObject({ details: { reason: 'weak-pin' } });
        await call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '246810', ticket });
        await expect(call(phone.setPin, { pin: '000000', currentPin: '246810' }, 'uid-asha'))
            .rejects.toMatchObject({ code: 'invalid-argument', details: { reason: 'weak-pin' } });
        await expect(call(phone.setPin, { pin: '192837', currentPin: '246810' }, 'uid-asha')).resolves.toEqual({ saved: true });
    });

    it('pinTooEasy follows the PIN rule, not the password strength', async () => {
        const { pinTooEasy } = await import('../auth/accounts.js');
        expect(pinTooEasy('123456')).toBe(true);
        expect(pinTooEasy('246810')).toBe(false);
    });
});

describe('a code on a new device (specs/sign-in-pin-spec.md)', () => {
    const KEY = 'd'.repeat(43);
    const OTHER = 'e'.repeat(43);

    beforeEach(async () => {
        await signUp('246810');
        ageLastCode();
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true, newDeviceCode: true });
    });

    it('remembers the device a number signed up on: no code there', async () => {
        mem.store.clear();
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true, newDeviceCode: true });
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'signup' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'signup' });
        await call(phone.completePhoneSignup, { phone: NUMBER, name: 'Asha Rao', pin: '246810', ticket, deviceKey: KEY });
        await expect(call(phone.checkPhoneAccount, { phone: NUMBER, deviceKey: KEY })).resolves.toEqual({ phone: E164, exists: true, hasPin: true, signupOpen: true });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: KEY })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('on another device the check says so and sends the code; no PIN try until it is verified', async () => {
        const reply = await call(phone.checkPhoneAccount, { phone: NUMBER, deviceKey: OTHER, sendCode: true });
        expect(reply).toMatchObject({ exists: true, hasPin: true, deviceCode: true, code: { sent: true, testMode: true } });
        // A device code is shown only where reset codes may be: here it is in SMS Logs.
        expect(reply.code.testCode).toBeUndefined();
        expect(mem.read('phone_otps', phoneHash(E164))?.['purpose']).toBe('device');

        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: OTHER })).rejects.toMatchObject({ details: { reason: 'new-device' } });
        expect(mem.read('auth_pins', 'uid-asha')?.['failedAttempts']).toBe(0);
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'device' });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: OTHER, ticket })).resolves.toEqual({ token: 'token-uid-asha' });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: OTHER })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('Forgot PIN forgets every device but the one it was done on', async () => {
        const { rememberDevice } = await import('../auth/devices.js');
        await rememberDevice('uid-asha', OTHER);
        await call(phone.requestPhoneOtp, { phone: NUMBER, purpose: 'reset' });
        const { ticket } = await call(phone.verifyPhoneOtp, { phone: NUMBER, code: lastCode(), purpose: 'reset' });
        await call(phone.resetPin, { phone: NUMBER, pin: '135792', ticket, deviceKey: KEY });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '135792', deviceKey: OTHER })).rejects.toMatchObject({ details: { reason: 'new-device' } });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '135792', deviceKey: KEY })).resolves.toEqual({ token: 'token-uid-asha' });
    });

    it('a device code needs an account', async () => {
        await expect(call(phone.requestPhoneOtp, { phone: '98765 00000', purpose: 'device' })).rejects.toMatchObject({ details: { reason: 'no-account' } });
    });

    it('with the setting off, nothing changes, and the devices used are remembered for when it is turned on', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true });
        await expect(call(phone.checkPhoneAccount, { phone: NUMBER, deviceKey: OTHER })).resolves.toEqual({ phone: E164, exists: true, hasPin: true, signupOpen: true });
        await call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: OTHER });
        mem.seed('Settings', 'users', { isSignupEnabled: true, phoneSignIn: true, newDeviceCode: true });
        await expect(call(phone.signInWithPin, { phone: NUMBER, pin: '246810', deviceKey: OTHER })).resolves.toEqual({ token: 'token-uid-asha' });
    });
});

describe('a number saved before the (0) was left out', () => {
    const OLD = '+4407700900123';
    beforeEach(async () => {
        mem.seed('Settings', 'sms', { provider: 'log', allowedCountryCodes: ['91', '44'], defaultCountryCode: '91' });
        mem.seed('users', 'rec-uk', { uid: 'uid-uk', name: 'Sam', phone: OLD, phoneVerified: false, email: '', role: 'user', isActive: true, status: 'Active' });
        mem.seed('phone_index', phoneHash(OLD), { userDocId: 'rec-uk', uid: 'uid-uk' });
        await storePin('uid-uk', '246810');
    });

    it('is still that account, however the number is typed', async () => {
        for (const typed of ['+44 (0)7700 900123', '+44 7700 900123', '0044 7700 900123']) {
            await expect(call(phone.checkPhoneAccount, { phone: typed }), typed).resolves.toMatchObject({ exists: true, hasPin: true, phone: '+447700900123' });
        }
        await expect(call(phone.signInWithPin, { phone: '+44 (0)7700 900123', pin: '246810' })).resolves.toEqual({ token: 'token-uid-uk' });
    });

    it('is never another account: the number is not new, and nothing else is guessed', async () => {
        await expect(call(phone.requestPhoneOtp, { phone: '+44 7700 900123', purpose: 'signup' })).rejects.toMatchObject({ details: { reason: 'number-taken' } });
        // Only the site's own codes say where the country code ends; India and Italy keep their numbers as they are
        expect(oldZeroReading('+447700900123', ['91'])).toBeNull();
        expect(oldZeroReading('+447700900123', ['4', '44'])).toBe(OLD);
        expect(oldZeroReading('+919876543210', ['91'])).toBeNull();
        expect(oldZeroReading('+390612345678', ['39'])).toBeNull();
    });
});
