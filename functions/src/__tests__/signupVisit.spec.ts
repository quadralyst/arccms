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
import { readVisitScopeSetting, recordSignupVisit, signupVisitRecord } from '../auth/visit-details.js';
import { DEFAULT_VISIT_SCOPE, MAX_META_KEYS, MAX_META_VALUE, type VisitScopeChoice } from '../shared/visit-details.js';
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
        const collection = vi.spyOn(mem, 'collection').mockImplementation(() => { throw new Error('down'); });
        await expect(recordSignupVisit('doc-1', {}, 'phone', now)).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalled();
        collection.mockRestore();
    });

    it('keeps only the support fields when the site chose the support scope, whatever the page sent', async () => {
        mem.seed('Settings', 'site-usage', { visitScope: 'support' });
        await recordSignupVisit('doc-1', { ...FULL_VISIT, visitScope: 'consent' }, 'google', now);
        expect(mem.read('users/doc-1/visit_details', 'signup')).toEqual({ ...SUPPORT_PART, visitScope: 'support', signupMethod: 'google', at: now });
    });

    it('keeps the whole visit, as today, when the site never chose', async () => {
        await recordSignupVisit('doc-1', FULL_VISIT, 'email', now);
        expect(mem.read('users/doc-1/visit_details', 'signup')).toEqual({ ...FULL_VISIT, signupMethod: 'email', at: now });
    });
});

/** A whole visit, as the consent scope sends it. */
const FULL_VISIT = {
    utmSource: 'news', referrerUrl: 'https://mail.example/', firstSource: 'search.example', pagesViewed: 4, clickCount: 9,
    totalTimeOnPageMs: 5000, detailsAllowed: true,
    deviceType: 'mobile', operatingSystem: 'iOS 18.1', browser: 'Safari', browserVersion: '18', screenResolution: '390x844',
    viewportSize: '390x700', language: 'en-IN', isTouchDevice: true, prefersDarkMode: false,
    connectionType: '4g', downlinkSpeed: 10, pageLoadTimeMs: 800,
    deviceTimeZone: 'Asia/Kolkata', timezoneOffset: -330, signupHour: 9, signupDayOfWeek: 2,
    country: 'India', region: 'Karnataka', city: 'Bengaluru', timezone: 'Asia/Kolkata',
    appBuild: 'v1.2.0.25 (533b6d02)', isDisposableEmail: false,
};
/** Its support part with every group. */
const SUPPORT_PART = {
    deviceType: 'mobile', operatingSystem: 'iOS 18.1', browser: 'Safari', browserVersion: '18', screenResolution: '390x844',
    viewportSize: '390x700', language: 'en-IN', isTouchDevice: true, prefersDarkMode: false,
    connectionType: '4g', downlinkSpeed: 10, pageLoadTimeMs: 800,
    deviceTimeZone: 'Asia/Kolkata', timezoneOffset: -330,
    country: 'India', region: 'Karnataka', city: 'Bengaluru', timezone: 'Asia/Kolkata',
    appBuild: 'v1.2.0.25 (533b6d02)', isDisposableEmail: false,
};
const SUPPORT: VisitScopeChoice = { ...DEFAULT_VISIT_SCOPE, scope: 'support' };

describe('the scope (docs/features/visit-details.html#scope)', () => {
    it('reads Settings/site-usage: missing is the consent scope, every group, to the city', async () => {
        await expect(readVisitScopeSetting()).resolves.toEqual(DEFAULT_VISIT_SCOPE);
        mem.seed('Settings', 'site-usage', { visitScope: 'support', visitGroups: ['place', 'device', 'nonsense'], location: { on: true, precision: 'region' } });
        await expect(readVisitScopeSetting()).resolves.toEqual({ scope: 'support', groups: ['device', 'place'], precision: 'region' });
        mem.seed('Settings', 'site-usage', { visitScope: 'anything else', location: { precision: 'street' } });
        await expect(readVisitScopeSetting()).resolves.toEqual(DEFAULT_VISIT_SCOPE);
    });

    it('falls back to the support scope when the setting cannot be read, so a support site never keeps more', async () => {
        const collection = vi.spyOn(mem, 'collection').mockImplementationOnce(() => { throw new Error('down'); });
        await expect(readVisitScopeSetting()).resolves.toEqual({ ...DEFAULT_VISIT_SCOPE, scope: 'support' });
        expect(warn).toHaveBeenCalled();
        collection.mockRestore();
    });

    it('keeps the support groups chosen and nothing of the visit', () => {
        const record = signupVisitRecord(FULL_VISIT, 'phone', now, { ...SUPPORT, groups: ['device', 'app'] });
        expect(record).toEqual({
            deviceType: 'mobile', operatingSystem: 'iOS 18.1', browser: 'Safari', browserVersion: '18', screenResolution: '390x844',
            viewportSize: '390x700', language: 'en-IN', isTouchDevice: true, prefersDarkMode: false,
            appBuild: 'v1.2.0.25 (533b6d02)', isDisposableEmail: false,
            visitScope: 'support', signupMethod: 'phone', at: now,
        });
    });

    it('keeps no group at all when none is chosen: only the way, the time and the scope', () => {
        expect(signupVisitRecord(FULL_VISIT, 'email', now, { ...SUPPORT, groups: [] }))
            .toEqual({ isDisposableEmail: false, visitScope: 'support', signupMethod: 'email', at: now });
    });

    it('cuts the place to the precision in either scope', () => {
        const country = signupVisitRecord(FULL_VISIT, 'email', now, { ...DEFAULT_VISIT_SCOPE, precision: 'country' });
        expect(country).toMatchObject({ country: 'India', timezone: 'Asia/Kolkata', utmSource: 'news' });
        expect(country).not.toHaveProperty('region');
        expect(country).not.toHaveProperty('city');
        const region = signupVisitRecord(FULL_VISIT, 'email', now, { ...SUPPORT, precision: 'region' });
        expect(region).toMatchObject({ country: 'India', region: 'Karnataka' });
        expect(region).not.toHaveProperty('city');
    });

    it('never takes the scope mark from the page', () => {
        expect(signupVisitRecord({ visitScope: 'support', utmSource: 'x' }, 'email', now)).toEqual({ utmSource: 'x', signupMethod: 'email', at: now });
    });
});
