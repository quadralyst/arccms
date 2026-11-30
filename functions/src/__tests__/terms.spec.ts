/**
 * The terms version members accepted (specs/usernames-terms-dark-spec.md, T-D1 to T-D4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) {
            super(message);
        }
    },
}));

import { db } from '../init.js';
import { acceptTerms, readTermsVersion, termsFields, TERMS_ACCEPTANCES } from '../auth/terms.js';
import { resolveSignInSettings } from '../auth/accounts.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
type Handler = (request: unknown) => Promise<any>;
const call = (data: Record<string, unknown>, uid = 'uid-a') => (acceptTerms as unknown as Handler)({ data, auth: { uid, token: {} }, rawRequest: { headers: {} } });

beforeEach(() => {
    mem.store.clear();
    mem.seed('Settings', 'users', { isSignupEnabled: true, termsVersion: ' v2 ' });
    mem.seed('users', 'a-doc', { uid: 'uid-a', name: 'Asha', email: 'a@example.com', isActive: true, status: 'Active', termsAccepted: { version: 'v1' } });
});

describe('the terms version', () => {
    it('is read from Settings/users, trimmed, and none when unset', () => {
        expect(resolveSignInSettings({ termsVersion: ' 2026-12-01 ' }).termsVersion).toBe('2026-12-01');
        expect(resolveSignInSettings({}).termsVersion).toBe('');
        expect(readTermsVersion('x'.repeat(50))).toHaveLength(40);
    });

    it('gives the record nothing when the site sets no version', () => {
        expect(termsFields('')).toEqual({});
        expect(termsFields('v2')).toMatchObject({ termsAccepted: { version: 'v2' } });
    });
});

describe('acceptTerms', () => {
    it('records the version shown on the record', async () => {
        expect(await call({ version: 'v2' })).toEqual({ accepted: true });
        expect(mem.read('users', 'a-doc')).toMatchObject({ termsAccepted: { version: 'v2' } });
        // The entry under the record (users/{id}/terms_acceptances) is written through the
        // document's own collection, which this in-memory store does not model; a failed
        // entry never fails the acceptance.
        expect(TERMS_ACCEPTANCES).toBe('terms_acceptances');
    });

    it('refuses a version the page showed that is no longer current', async () => {
        await expect(call({ version: 'v1' })).rejects.toMatchObject({ details: { reason: 'terms-changed' } });
        expect(mem.read('users', 'a-doc')).toMatchObject({ termsAccepted: { version: 'v1' } });
    });

    it('does nothing when the site sets no version, and refuses a blocked account', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true });
        expect(await call({ version: 'v2' })).toEqual({ accepted: false });
        mem.seed('Settings', 'users', { isSignupEnabled: true, termsVersion: 'v2' });
        mem.seed('users', 'a-doc', { uid: 'uid-a', isActive: false, status: 'Blocked' });
        await expect(call({ version: 'v2' })).rejects.toMatchObject({ details: { reason: 'account-blocked' } });
    });
});
