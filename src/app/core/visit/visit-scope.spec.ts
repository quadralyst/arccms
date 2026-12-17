/**
 * The app's lock on the visit details scope (visit-scope.ts, src/custom/visit-details.ts,
 * docs/features/visit-details.html#scope) and its write to Settings/site-usage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';

const fire = vi.hoisted(() => ({ docs: {} as Record<string, Record<string, unknown> | undefined>, setDoc: vi.fn() }));
vi.mock('@angular/fire/firestore', () => ({
    Firestore: class Firestore { },
    doc: (_db: unknown, ...path: string[]) => path.join('/'),
    getDoc: async (path: string) => ({ exists: () => fire.docs[path] !== undefined, data: () => fire.docs[path] }),
    setDoc: (...args: unknown[]) => fire.setDoc(...args),
    serverTimestamp: () => 'now',
}));
vi.mock('../../pages/(auth)/auth.store', () => ({ AuthState: class AuthState { } }));

import { Firestore } from '@angular/fire/firestore';
import { AuthState } from '../../pages/(auth)/auth.store';
import { DEFAULT_VISIT_SCOPE } from '../../../shared/utils/visit-details';
import { CUSTOM_VISIT_DETAILS } from '../../../custom/visit-details';
import { hasVisitLock, lockWrite, resolveVisitDetailsLock, withVisitLock } from './visit-scope';
import { resetVisitLockSync, syncVisitLockOnce } from './visit-lock-sync';

function injector(role: string | null) {
    return Injector.create({
        providers: [
            { provide: Firestore, useValue: {} },
            { provide: AuthState, useValue: { recordReady: async () => (role ? { role } : null) } },
        ],
    });
}

beforeEach(() => {
    fire.docs = {};
    fire.setDoc.mockReset().mockResolvedValue(undefined);
    resetVisitLockSync();
});

describe('resolveVisitDetailsLock', () => {
    it('ships empty: nothing locked, so every app behaves as before', () => {
        expect(CUSTOM_VISIT_DETAILS).toEqual({});
        expect(resolveVisitDetailsLock(CUSTOM_VISIT_DETAILS)).toEqual({});
        expect(hasVisitLock(resolveVisitDetailsLock(CUSTOM_VISIT_DETAILS))).toBe(false);
    });

    it('keeps the keys set, the groups in their own order', () => {
        expect(resolveVisitDetailsLock({ scope: 'support', groups: ['place', 'device'], placePrecision: 'region' }))
            .toEqual({ scope: 'support', groups: ['device', 'place'], placePrecision: 'region' });
    });

    it('stops the build on a value it does not know, saying what to write', () => {
        expect(() => resolveVisitDetailsLock({ scope: 'support-only' as never })).toThrow(/scope is "support-only".*'consent' or 'support'/);
        expect(() => resolveVisitDetailsLock({ groups: ['device', 'gps'] as never })).toThrow(/groups/);
        expect(() => resolveVisitDetailsLock({ groups: 'device' as never })).toThrow(/groups/);
        expect(() => resolveVisitDetailsLock({ placePrecision: 'street' as never })).toThrow(/placePrecision/);
    });
});

describe('withVisitLock', () => {
    it('puts each locked key over the stored choice and leaves the rest', () => {
        expect(withVisitLock(DEFAULT_VISIT_SCOPE, {})).toEqual(DEFAULT_VISIT_SCOPE);
        expect(withVisitLock({ ...DEFAULT_VISIT_SCOPE, precision: 'country' }, { scope: 'support', groups: [] }))
            .toEqual({ scope: 'support', groups: [], precision: 'country' });
    });
});

describe('lockWrite', () => {
    it('writes only what differs from the lock', () => {
        const lock = { scope: 'support' as const, groups: ['device' as const], placePrecision: 'country' as const };
        expect(lockWrite({ location: { on: true } }, lock)).toEqual({ visitScope: 'support', visitGroups: ['device'], location: { precision: 'country' } });
        expect(lockWrite({ visitScope: 'support', visitGroups: ['device'], location: { on: true, precision: 'country' } }, lock)).toBeNull();
        expect(lockWrite({ visitScope: 'consent' }, {})).toBeNull();
    });

    it('waits for the place setting to exist before writing a precision, so the one-time copy still runs', () => {
        expect(lockWrite(undefined, { placePrecision: 'region' })).toBeNull();
        expect(lockWrite({}, { scope: 'support', placePrecision: 'region' })).toEqual({ visitScope: 'support' });
    });
});

describe('syncVisitLockOnce', () => {
    it('writes the lock for an admin, merged, once a load', async () => {
        fire.docs['Settings/site-usage'] = { isEnabled: false, location: { on: true } };
        await expect(syncVisitLockOnce(injector('admin'), { scope: 'support' })).resolves.toBe(true);
        expect(fire.setDoc).toHaveBeenCalledWith('Settings/site-usage', { visitScope: 'support', updatedAt: 'now' }, { merge: true });
        await expect(syncVisitLockOnce(injector('admin'), { scope: 'support' })).resolves.toBe(false);
        expect(fire.setDoc).toHaveBeenCalledTimes(1);
    });

    it('writes nothing without a lock, for a member, or when the settings already match', async () => {
        await expect(syncVisitLockOnce(injector('admin'), {})).resolves.toBe(false);
        await expect(syncVisitLockOnce(injector('user'), { scope: 'support' })).resolves.toBe(false);
        fire.docs['Settings/site-usage'] = { visitScope: 'support' };
        await expect(syncVisitLockOnce(injector('admin'), { scope: 'support' })).resolves.toBe(false);
        expect(fire.setDoc).not.toHaveBeenCalled();
    });

    it('never throws: a failed write is tried again on the next call', async () => {
        fire.setDoc.mockRejectedValueOnce(new Error('offline'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(syncVisitLockOnce(injector('admin'), { scope: 'support' })).resolves.toBe(false);
        await expect(syncVisitLockOnce(injector('admin'), { scope: 'support' })).resolves.toBe(true);
        warn.mockRestore();
    });
});
