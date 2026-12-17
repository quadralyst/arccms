import { beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({ getUser: vi.fn(), setCustomUserClaims: vi.fn() }));
// What setCustomUserClaims writes, getUser reads back (specs/app-accounts-spec.md C-D6).
let storedClaims: Record<string, unknown> = {};

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) {
            super(message);
        }
    },
}));

import { db } from '../init.js';
import { authOwnerFor, ensureGoogleAccount } from '../auth/googleAccount.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const googleToken = { email: 'Ravi@Gmail.com', email_verified: true, name: 'Ravi K', picture: 'https://p/x.jpg', firebase: { sign_in_provider: 'google.com' } };
const call = (token: Record<string, unknown> = googleToken, uid = 'uid-g', data: Record<string, unknown> = {}) =>
    (ensureGoogleAccount as unknown as (r: unknown) => Promise<any>)({ data, auth: { uid, token } });

beforeEach(() => {
    mem.store.clear();
    storedClaims = {};
    owner.getUser.mockImplementation(async () => ({ uid: 'uid-g', displayName: 'Ravi K', metadata: { creationTime: new Date().toUTCString() }, customClaims: storedClaims }));
    owner.setCustomUserClaims.mockImplementation(async (_uid: string, next: Record<string, unknown>) => { storedClaims = next; });
    mem.seed('Settings', 'users', { isSignupEnabled: true, googleSignIn: true });
});

describe('ensureGoogleAccount', () => {
    it('creates a record from the Google profile, with no form', async () => {
        await expect(call()).resolves.toEqual({ created: true });
        const [user] = mem.all('users');
        expect(user.data).toMatchObject({
            uid: 'uid-g', name: 'Ravi K', email: 'ravi@gmail.com', emailVerified: true,
            photo: 'https://p/x.jpg', role: 'user', authOwner: 'arccms', by: 'google',
        });
        expect(owner.setCustomUserClaims).toHaveBeenCalledWith('uid-g', { arccms_role: 'user', arccms_uid: user.id });
    });

    it('keeps the visit details of a new account, with google as the way, whatever the page said', async () => {
        await call(googleToken, 'uid-g', { visit: { utmSource: 'news', country: 'India', pagesViewed: 4, signupMethod: 'google', at: 'forged' } });
        const [user] = mem.all('users');
        expect(mem.read(`users/${user.id}/visit_details`, 'signup')).toMatchObject({ utmSource: 'news', country: 'India', signupMethod: 'google' });
        expect(mem.read(`users/${user.id}/visit_details`, 'signup')!['at']).not.toBe('forged');
    });

    it('does nothing for someone who already has a record', async () => {
        mem.seed('users', 'x', { uid: 'uid-g', email: 'ravi@gmail.com' });
        await expect(call()).resolves.toEqual({ created: false });
        expect(mem.all('users')).toHaveLength(1);
    });

    it('refuses when sign-ups are closed or Google is off', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: false, googleSignIn: true });
        await expect(call()).rejects.toMatchObject({ details: { reason: 'signup-closed' } });
        mem.seed('Settings', 'users', { isSignupEnabled: true });
        await expect(call()).rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('refuses a token that is not a verified Google sign-in', async () => {
        await expect(call({ ...googleToken, firebase: { sign_in_provider: 'password' } })).rejects.toMatchObject({ code: 'failed-precondition' });
        await expect(call({ ...googleToken, email_verified: false })).rejects.toMatchObject({ code: 'failed-precondition' });
    });
});

describe('authOwnerFor', () => {
    it('marks an older sign-in account as shared (another app made it)', () => {
        const now = Date.parse('2026-09-27T10:00:00Z');
        expect(authOwnerFor('Sun, 27 Sep 2026 09:55:00 GMT', now)).toBe('arccms');
        expect(authOwnerFor('Sat, 01 Aug 2026 09:00:00 GMT', now)).toBe('shared');
    });
});
