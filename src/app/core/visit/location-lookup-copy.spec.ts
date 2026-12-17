/**
 * The one-time copy of the old Integrations geolocation switch to the Cookie notice page
 * (location-lookup-copy.ts, specs/visit-details-spec.md, VD-D6).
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
import { copyLocationLookupOnce, lookupFromOldSetting, resetLocationLookupCopy } from './location-lookup-copy';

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
    resetLocationLookupCopy();
});

describe('lookupFromOldSetting', () => {
    it('keeps it on unless it was turned off, keeps ipinfo, and never turns on lookups without consent', () => {
        expect(lookupFromOldSetting(undefined)).toEqual({ on: true, provider: 'ipapi', withoutConsent: false });
        expect(lookupFromOldSetting({ geo: { geoEnabled: false } })).toEqual({ on: false, provider: 'ipapi', withoutConsent: false });
        expect(lookupFromOldSetting({ geo: { geoEnabled: true, geoApiProvider: 'ipinfo' } })).toEqual({ on: true, provider: 'ipinfo', withoutConsent: false });
    });
});

describe('copyLocationLookupOnce', () => {
    it('copies the old switch for an admin while the new one is missing', async () => {
        fire.docs['Settings/site-usage'] = { isEnabled: true };
        fire.docs['Settings/integrations'] = { geo: { geoEnabled: false, geoApiProvider: 'ipinfo' } };
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(true);
        expect(fire.setDoc).toHaveBeenCalledWith('Settings/site-usage', { location: { on: false, provider: 'ipinfo', withoutConsent: false }, updatedAt: 'now' }, { merge: true });
    });

    it('never overwrites a choice already made', async () => {
        fire.docs['Settings/site-usage'] = { location: { on: false, provider: 'ipapi', withoutConsent: false } };
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(false);
        expect(fire.setDoc).not.toHaveBeenCalled();
    });

    it('does nothing for someone who is not an admin, and tries again for the next one', async () => {
        await expect(copyLocationLookupOnce(injector('editor'))).resolves.toBe(false);
        expect(fire.setDoc).not.toHaveBeenCalled();
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(true);
    });

    it('runs once a load, and again on the next load after a failure', async () => {
        fire.setDoc.mockRejectedValueOnce(new Error('offline'));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(false);
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(true);
        await expect(copyLocationLookupOnce(injector('admin'))).resolves.toBe(false);
        expect(fire.setDoc).toHaveBeenCalledTimes(2);
    });
});
