/**
 * The visit details of a new account (auth/visit-details.ts, specs/visit-details-spec.md).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore() };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn, error: vi.fn() } }));

import { db } from '../init.js';
import { recordSignupVisit, signupVisitRecord } from '../auth/visit-details.js';
import { MAX_META_KEYS, MAX_META_VALUE } from '../shared/visit-details.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const now = { seconds: 1, nanoseconds: 0 } as never;

beforeEach(() => {
    mem.store.clear();
    warn.mockClear();
});

describe('signupVisitRecord', () => {
    it('keeps what the page sent, trimmed, and sets the way and the time itself', () => {
        const record = signupVisitRecord({ utmSource: 'news', referrerUrl: 'x'.repeat(900), signupMethod: 'google', at: 'forged', list: [1] }, 'email', now);
        expect(record).toEqual({ utmSource: 'news', referrerUrl: 'x'.repeat(MAX_META_VALUE), signupMethod: 'email', at: now });
    });

    it('keeps no more than the cap of keys from the page', () => {
        const many = Object.fromEntries(Array.from({ length: 90 }, (_, i) => [`k${i}`, i]));
        expect(Object.keys(signupVisitRecord(many, 'phone', now))).toHaveLength(MAX_META_KEYS + 2);
    });

    it('still records the way for a page that sent nothing', () => {
        expect(signupVisitRecord(undefined, 'google', now)).toEqual({ signupMethod: 'google', at: now });
    });
});

describe('recordSignupVisit', () => {
    it('writes users/{id}/visit_details/signup', async () => {
        await recordSignupVisit('doc-1', { country: 'India' }, 'email-pin', now);
        expect(mem.read('users/doc-1/visit_details', 'signup')).toEqual({ country: 'India', signupMethod: 'email-pin', at: now });
    });

    it('never throws: a failed write is logged and the sign-up goes on', async () => {
        const collection = vi.spyOn(mem, 'collection').mockImplementationOnce(() => { throw new Error('down'); });
        await expect(recordSignupVisit('doc-1', {}, 'phone', now)).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
        collection.mockRestore();
    });
});
