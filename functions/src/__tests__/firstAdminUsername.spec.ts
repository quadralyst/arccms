/**
 * A fresh install whose app requires usernames (specs/usernames-terms-dark-spec.md, U-D4):
 * the setup wizard's first admin is created with no username and signs in with their email,
 * while every other sign-up still has to choose one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({ getUser: vi.fn(), setCustomUserClaims: vi.fn(), deleteUser: vi.fn() }));
const claims = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));
const mode = vi.hoisted(() => ({ value: 'required' as 'off' | 'optional' | 'required' }));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }), serverTimestamp: () => FakeTimestamp.now() } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../sign-in-choice', () => ({
    signInStrength: () => 'strict', pinStrength: () => 'strict', fixedSignIn: () => ({ emailSignIn: null, newDeviceCode: null }),
    usernameChoice: () => ({ mode: mode.value, reserved: [] }),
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

import { db } from '../init.js';
import { createAccountRecord } from '../auth/emailAccount.js';
import { FIRST_ADMIN_SENTINEL, siteHasAdmin } from '../users/firstAdmin.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
type Handler = (request: unknown) => Promise<any>;
const password = { email: 'owner@example.com', firebase: { sign_in_provider: 'password' } };
const call = (data: Record<string, unknown>, uid = 'u1') =>
    (createAccountRecord as unknown as Handler)({ data, auth: { uid, token: password }, rawRequest: { ip: '10.0.0.1', headers: {} } });

beforeEach(() => {
    mem.store.clear();
    vi.clearAllMocks();
    mode.value = 'required';
    for (const key of Object.keys(claims)) delete claims[key];
    owner.getUser.mockImplementation(async (uid: string) => ({ uid, customClaims: claims[uid], metadata: { creationTime: new Date().toUTCString() } }));
    owner.setCustomUserClaims.mockImplementation(async (uid: string, value: Record<string, unknown>) => { claims[uid] = value; });
});

describe('the first admin on a fresh install with usernames required', () => {
    it('creates the setup wizard\'s account with no username', async () => {
        const { id, created } = await call({ name: 'Site Owner', firstAdmin: true });
        // Setup reads as started from the first write, so a wizard whose next call failed can go on after a reload.
        expect(mem.read('Settings', 'onboarding_status')).toMatchObject({ completed: false, startedBy: expect.any(String) });
        expect(created).toBe(true);
        const record = mem.read('users', id)!;
        expect(record['email']).toBe('owner@example.com');
        expect(record['username']).toBeUndefined();
    });

    it('still refuses an ordinary sign-up with no username', async () => {
        await expect(call({ name: 'Asha Rao' })).rejects.toMatchObject({ details: { reason: 'username-required' } });
    });

    it('refuses the first-admin pass once the site has an admin', async () => {
        mem.seed(FIRST_ADMIN_SENTINEL.collection, FIRST_ADMIN_SENTINEL.doc, { uid: 'someone' });
        await expect(call({ name: 'Late Comer', firstAdmin: true })).rejects.toMatchObject({ details: { reason: 'username-required' } });
        mem.store.clear();
        mem.seed('users', 'old-admin', { uid: 'u0', role: 'admin', email: 'old@example.com' });
        await expect(call({ name: 'Late Comer', firstAdmin: true })).rejects.toMatchObject({ details: { reason: 'username-required' } });
    });

    it('needs no pass at all while usernames are optional or off', async () => {
        mode.value = 'optional';
        await expect(call({ name: 'Asha Rao' })).resolves.toMatchObject({ created: true });
    });
});

describe('siteHasAdmin', () => {
    it('answers from the sentinel or an admin record', async () => {
        expect(await siteHasAdmin()).toBe(false);
        mem.seed('users', 'm1', { uid: 'u2', role: 'user' });
        expect(await siteHasAdmin()).toBe(false);
        mem.seed('users', 'a1', { uid: 'u3', role: 'admin' });
        expect(await siteHasAdmin()).toBe(true);
        mem.store.clear();
        mem.seed(FIRST_ADMIN_SENTINEL.collection, FIRST_ADMIN_SENTINEL.doc, { uid: 'u3' });
        expect(await siteHasAdmin()).toBe(true);
    });
});
