/**
 * Usernames (specs/usernames-terms-dark-spec.md, U-D1 to U-D14), through the callables:
 * the live check, the first step, sign-in by username, choosing and changing one,
 * Forgot password by username, freeing a name on delete, and no email in any reply.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({
    getUser: vi.fn(),
    getUserByEmail: vi.fn(),
    createCustomToken: vi.fn(async (uid: string) => `token-for-${uid}`),
    updateUser: vi.fn(),
    revokeRefreshTokens: vi.fn(),
}));
const mode = vi.hoisted(() => ({ value: 'optional' as 'off' | 'optional' | 'required', reserved: [] as string[] }));
const mocks = vi.hoisted(() => ({ queueEmail: vi.fn(), ensureDefaultTemplates: vi.fn(), requireAdmin: vi.fn() }));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../sign-in-choice', () => ({
    signInStrength: () => 'strict', pinStrength: () => 'strict', fixedSignIn: () => ({ emailSignIn: null, newDeviceCode: null }),
    usernameChoice: () => ({ mode: mode.value, reserved: mode.reserved }),
    newAccounts: () => 'any',
}));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) {
            super(message);
        }
    },
}));
vi.mock('../email-core/queueEmail', () => ({ queueEmail: mocks.queueEmail }));
vi.mock('../email-core/defaultTemplates', () => ({ ensureDefaultTemplates: mocks.ensureDefaultTemplates }));
vi.mock('../search/auth', () => ({ requireAdmin: mocks.requireAdmin }));

import { db } from '../init.js';
import {
    adminSetUsername, checkPassword, checkUsername, checkUsernameAccount, setUsername, signInWithUsername, suggestUsername,
} from '../auth/usernames.js';
import { freeUsername } from '../auth/usernameLookup.js';
import { requestPasswordReset, resetPassword } from '../auth/passwordReset.js';
import { verifySignupOtp } from '../auth/signupOtp.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
type Handler = (request: unknown) => Promise<any>;
let ip = 1;
const call = (fn: unknown, data: Record<string, unknown>, uid?: string) =>
    (fn as Handler)({ data, rawRequest: { ip: `10.0.0.${ip}`, headers: {} }, ...(uid ? { auth: { uid, token: {} } } : {}) });

const EMAIL = 'asha@example.com';
const fetchOk = vi.fn();

beforeEach(() => {
    mem.store.clear();
    vi.clearAllMocks();
    ip += 1;
    mode.value = 'optional';
    mode.reserved = [];
    process.env.ARC_WEB_API_KEY = 'web-key';
    owner.getUser.mockResolvedValue({ uid: 'uid-a', providerData: [{ providerId: 'password' }] });
    owner.getUserByEmail.mockRejectedValue(Object.assign(new Error('not found'), { code: 'auth/user-not-found' }));
    mocks.queueEmail.mockResolvedValue({ id: 'log', status: 'pending' });
    mem.seed('Settings', 'users', { isSignupEnabled: true });
    mem.seed('EmailTemplate', 'reset', { type: 'password_reset_otp_email', senderEmail: 's@x.com', senderName: 'S', subject: 'Reset', template: '##OTP##' });
    mem.seed('users', 'a-doc', { uid: 'uid-a', name: 'Asha Rao', email: EMAIL, role: 'user', isActive: true, status: 'Active', username: 'Asha_R', usernameLower: 'asha_r' });
    mem.seed('usernames', 'asha_r', { userDocId: 'a-doc', uid: 'uid-a' });
    mem.seed('users', 'b-doc', { uid: 'uid-b', name: 'Ben', email: 'ben@example.com', role: 'user', isActive: true, status: 'Active' });
    vi.stubGlobal('fetch', fetchOk);
    fetchOk.mockImplementation(async (_url: string, init: { body: string }) => {
        const { password } = JSON.parse(init.body);
        return password === 'right-pass'
            ? { ok: true, status: 200, json: async () => ({ localId: 'uid-a' }) }
            : { ok: false, status: 400, json: async () => ({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }) };
    });
});

/** Every reply here is checked for an address: only a masked one may appear. */
function noEmailIn(reply: unknown): void {
    const text = JSON.stringify(reply ?? {});
    expect(text.replace(/a•••@example\.com/g, '')).not.toContain('@');
}

describe('checkUsername', () => {
    it('says free, taken (with a free suggestion) or badly formed, and never whose it is', async () => {
        const free = await call(checkUsername, { username: 'new_name' });
        expect(free).toEqual({ state: 'available' });
        const taken = await call(checkUsername, { username: 'ASHA_R' });
        expect(taken.state).toBe('taken');
        expect(taken.suggestion).toMatch(/^ASHA_R/);
        expect(await call(checkUsername, { username: '1234' })).toEqual({ state: 'invalid', problem: 'letter' });
        for (const reply of [free, taken]) noEmailIn(reply);
    });

    it('reads reserved names, Arc CMS\'s and the app\'s, as taken', async () => {
        mode.reserved = ['acme'];
        expect(await call(checkUsername, { username: 'Admin' })).toEqual({ state: 'taken' });
        expect((await call(checkUsername, { username: 'ACME' })).state).toBe('taken');
    });

    it("says the caller's own name is fine to keep", async () => {
        expect(await call(checkUsername, { username: 'asha_r' }, 'uid-a')).toEqual({ state: 'available', own: true });
    });

    it('refuses everything while usernames are off', async () => {
        mode.value = 'off';
        await expect(call(checkUsername, { username: 'x_y_z' })).rejects.toMatchObject({ details: { reason: 'usernames-off' } });
        await expect(call(signInWithUsername, { username: 'asha_r', password: 'right-pass' })).rejects.toMatchObject({ details: { reason: 'usernames-off' } });
    });
});

describe('checkUsernameAccount and signInWithUsername', () => {
    it('finds a name with a password, says unknown for others, and never sends an email', async () => {
        const known = await call(checkUsernameAccount, { username: 'Asha_R' });
        expect(known).toEqual({ status: 'registered', signInWith: 'password' });
        expect(await call(checkUsernameAccount, { username: 'nobody_here' })).toEqual({ status: 'unknown' });
        noEmailIn(known);
    });

    it('signs in with the right password: a token, and the email checked only on the server', async () => {
        const reply = await call(signInWithUsername, { username: 'asha_r', password: 'right-pass' });
        expect(reply).toEqual({ token: 'token-for-uid-a' });
        expect(JSON.parse(fetchOk.mock.calls[0][1].body)).toMatchObject({ email: EMAIL });
    });

    it('a wrong password and an unknown name get the same answer', async () => {
        await expect(call(signInWithUsername, { username: 'asha_r', password: 'wrong' })).rejects.toMatchObject({ details: { reason: 'wrong-password' } });
        await expect(call(signInWithUsername, { username: 'nobody_here', password: 'wrong' })).rejects.toMatchObject({ details: { reason: 'wrong-password' } });
    });

    it('waits after 10 wrong passwords for one name in an hour', async () => {
        for (let i = 0; i < 10; i++) await call(signInWithUsername, { username: 'asha_r', password: 'wrong' }).catch(() => undefined);
        await expect(call(signInWithUsername, { username: 'asha_r', password: 'right-pass' })).rejects.toMatchObject({ details: { reason: 'too-many-attempts' } });
    });

    it('refuses a blocked account and a locked app account', async () => {
        mem.seed('users', 'a-doc', { ...mem.read('users', 'a-doc'), isActive: false });
        await expect(call(signInWithUsername, { username: 'asha_r', password: 'right-pass' })).rejects.toMatchObject({ details: { reason: 'account-blocked' } });
        expect(await call(checkUsernameAccount, { username: 'asha_r' })).toEqual({ status: 'registered', signInWith: 'blocked' });
        mem.seed('users', 'a-doc', { ...mem.read('users', 'a-doc'), isActive: true, by: 'app' });
        expect(await call(checkUsernameAccount, { username: 'asha_r' })).toEqual({ status: 'unknown' });
    });

    it('says sign-in is not ready, not a wrong password, without the web API key', async () => {
        process.env.ARC_WEB_API_KEY = '';
        await expect(call(signInWithUsername, { username: 'asha_r', password: 'right-pass' })).rejects.toMatchObject({ details: { reason: 'sign-in-not-ready' } });
        expect(await checkPassword(EMAIL, 'x', '')).toEqual({ ok: false, reason: 'not-ready' });
    });
});

describe('setUsername and adminSetUsername', () => {
    it('chooses a first name, then changes it: the old one is free at once', async () => {
        expect(await call(setUsername, { username: 'Ben_Builds' }, 'uid-b')).toEqual({ username: 'Ben_Builds' });
        expect(mem.read('usernames', 'ben_builds')).toMatchObject({ userDocId: 'b-doc' });
        expect(mem.read('users', 'b-doc')).toMatchObject({ username: 'Ben_Builds', usernameLower: 'ben_builds' });
        await call(setUsername, { username: 'ben_two' }, 'uid-b');
        expect(mem.read('usernames', 'ben_builds')).toBeUndefined();
        expect(mem.read('usernames', 'ben_two')).toMatchObject({ userDocId: 'b-doc' });
    });

    it('refuses a name someone else has, and writes nothing', async () => {
        await expect(call(setUsername, { username: 'asha_r' }, 'uid-b')).rejects.toMatchObject({ details: { reason: 'username-taken' } });
        expect(mem.read('users', 'b-doc')?.['username']).toBeUndefined();
    });

    it('takes a name off only while usernames are optional', async () => {
        expect(await call(setUsername, { username: '' }, 'uid-a')).toEqual({ username: '' });
        expect(mem.read('usernames', 'asha_r')).toBeUndefined();
        mode.value = 'required';
        await call(setUsername, { username: 'asha_again' }, 'uid-a');
        await expect(call(setUsername, { username: '' }, 'uid-a')).rejects.toMatchObject({ details: { reason: 'username-required' } });
    });

    it('allows 3 changes a day', async () => {
        await call(setUsername, { username: 'one_name' }, 'uid-a');
        await call(setUsername, { username: 'two_name' }, 'uid-a');
        await call(setUsername, { username: 'three_name' }, 'uid-a');
        await expect(call(setUsername, { username: 'four_name' }, 'uid-a')).rejects.toMatchObject({ details: { reason: 'too-many-changes' } });
    });

    it("lets an admin set someone's name, with the same checks", async () => {
        expect(await call(adminSetUsername, { id: 'b-doc', username: 'ben_admin' }, 'uid-admin')).toEqual({ username: 'ben_admin' });
        await expect(call(adminSetUsername, { id: 'b-doc', username: 'asha_r' }, 'uid-admin')).rejects.toMatchObject({ details: { reason: 'username-taken' } });
        expect(mocks.requireAdmin).toHaveBeenCalled();
    });

    it('suggests a free name', async () => {
        expect(await suggestUsername('asha_r', new Date(Date.UTC(2026, 0, 1)))).toBe('asha_r_2026');
    });
});

describe('Forgot password by username, and deleting the account', () => {
    it('sends the code to the address on file, says where only masked, and resets with the name', async () => {
        const sent = await call(requestPasswordReset, { username: 'Asha_R' });
        expect(sent).toMatchObject({ sent: true, to: 'a•••@example.com' });
        noEmailIn(sent);
        const otp = mocks.queueEmail.mock.calls[0][0].data.otp;
        expect(mocks.queueEmail.mock.calls[0][0].toEmail).toBe(EMAIL);
        const checked = await call(verifySignupOtp, { username: 'asha_r', code: otp, purpose: 'reset' });
        noEmailIn(checked);
        await call(resetPassword, { username: 'asha_r', password: 'river-lamp-2024', ticket: checked.ticket });
        expect(owner.updateUser).toHaveBeenCalledWith('uid-a', { password: 'river-lamp-2024' });
    });

    it('says an unknown name is not found', async () => {
        await expect(call(requestPasswordReset, { username: 'nobody_here' })).rejects.toMatchObject({ details: { reason: 'no-username-account' } });
    });

    it('frees the name when the record goes, only when it still points there', async () => {
        await freeUsername('other-doc', { usernameLower: 'asha_r' });
        expect(mem.read('usernames', 'asha_r')).toBeDefined();
        await freeUsername('a-doc', { usernameLower: 'asha_r' });
        expect(mem.read('usernames', 'asha_r')).toBeUndefined();
    });
});
