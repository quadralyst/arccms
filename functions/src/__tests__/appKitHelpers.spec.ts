/**
 * The app kit's helpers that were core imports before (docs/app/app-kit.html): the
 * trigger path, the site's time zone and the active admin check. The kit hands apps the
 * core's own functions, so an app that moves its import from the core file to the kit
 * keeps exactly the behaviour it had.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';

const fb = vi.hoisted(() => {
    const state = {
        localization: undefined as Record<string, unknown> | undefined | Error,
        admins: [] as Array<{ id: string; data: Record<string, unknown> }>,
    };
    const localizationGet = vi.fn(async () => {
        if (state.localization instanceof Error) throw state.localization;
        return { exists: !!state.localization, data: () => state.localization };
    });
    const adminsQuery = {
        get: vi.fn(async () => ({ docs: state.admins.map((a) => ({ id: a.id, data: () => a.data })) })),
    };
    const where = vi.fn(() => adminsQuery);
    const db = {
        doc: vi.fn((path: string) => ({ get: path === 'Settings/localization' ? localizationGet : vi.fn() })),
        collection: vi.fn(() => ({ where })),
    };
    return { state, db, localizationGet, adminsQuery, where };
});

vi.mock('../init.js', () => ({ db: fb.db }));

import * as kit from '../app-kit/index.js';
import { arcDatabaseParam, arcDocument } from '../arc-config.js';
import { isActiveAdmin, requireAnotherActiveAdmin } from '../users/activeAdmins.js';
import { siteTimeZone as coreSiteTimeZone } from '../shared/time-zone.js';
import { clearSettingsCache, getLocalizationSettings } from '../shared/site-settings.js';

beforeEach(() => {
    vi.clearAllMocks();
    clearSettingsCache();
    fb.state.localization = undefined;
    fb.state.admins = [];
});

describe('arcDocument from the app kit', () => {
    it('is the core function itself', () => {
        expect(kit.arcDocument).toBe(arcDocument);
    });

    it('binds the path to the install database param, as every core trigger does', () => {
        const options = kit.arcDocument('users/{userDocId}/items/{itemId}');
        expect(options).toEqual({ document: 'users/{userDocId}/items/{itemId}', database: arcDatabaseParam });
        expect({ ...kit.arcDocument('Jobs/{id}'), timeoutSeconds: 540 }).toEqual({ document: 'Jobs/{id}', database: arcDatabaseParam, timeoutSeconds: 540 });
    });
});

describe('siteTimeZone from the app kit', () => {
    it('reads the zone an admin set on Settings, Languages', async () => {
        fb.state.localization = { timeZone: 'Europe/Zurich' };
        await expect(kit.siteTimeZone()).resolves.toBe('Europe/Zurich');
    });

    it('answers exactly what the core call siteTimeZone(await getLocalizationSettings()) answers', async () => {
        for (const timeZone of ['Asia/Kolkata', 'America/New_York', 'UTC', 'GMT+2', 'CET', 'Etc/GMT-5', 'Not/AZone', '', 42, undefined]) {
            clearSettingsCache();
            fb.state.localization = timeZone === undefined ? { defaultLanguage: 'en' } : { timeZone };
            const before = coreSiteTimeZone(await getLocalizationSettings());
            clearSettingsCache();
            expect(await kit.siteTimeZone(), String(timeZone)).toBe(before);
        }
    });

    it('is UTC when none is set, when the settings are missing, and when they cannot be read, never throwing', async () => {
        fb.state.localization = { defaultLanguage: 'en' };
        await expect(kit.siteTimeZone()).resolves.toBe('UTC');

        clearSettingsCache();
        fb.state.localization = undefined;
        await expect(kit.siteTimeZone()).resolves.toBe('UTC');

        clearSettingsCache();
        fb.state.localization = new Error('unavailable');
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await expect(kit.siteTimeZone()).resolves.toBe('UTC');
        quiet.mockRestore();
    });

    it('never answers an offset or an abbreviation, only a Region/City name or UTC', async () => {
        fb.state.localization = { timeZone: '+05:30' };
        await expect(kit.siteTimeZone()).resolves.toBe('UTC');
    });

    it('shares the site settings cache: one read for many calls', async () => {
        fb.state.localization = { timeZone: 'Asia/Kolkata' };
        await kit.siteTimeZone();
        await kit.siteTimeZone();
        await getLocalizationSettings();
        expect(fb.localizationGet).toHaveBeenCalledTimes(1);
    });
});

describe('isActiveAdmin from the app kit', () => {
    it('is the core function itself', () => {
        expect(kit.isActiveAdmin).toBe(isActiveAdmin);
    });

    it('is true only for an admin who can still sign in', () => {
        expect(kit.isActiveAdmin({ role: 'admin', uid: 'u1' })).toBe(true);
        expect(kit.isActiveAdmin({ role: 'admin', isActive: true })).toBe(true);
        expect(kit.isActiveAdmin({ role: 'admin', isActive: false })).toBe(false);
        expect(kit.isActiveAdmin({ role: 'admin', status: 'Detached' })).toBe(false);
        expect(kit.isActiveAdmin({ role: 'editor' })).toBe(false);
        expect(kit.isActiveAdmin({ role: 'user' })).toBe(false);
        expect(kit.isActiveAdmin({})).toBe(false);
        expect(kit.isActiveAdmin(undefined)).toBe(false);
    });
});

describe('requireAnotherActiveAdmin from the app kit', () => {
    it('is the core function itself', () => {
        expect(kit.requireAnotherActiveAdmin).toBe(requireAnotherActiveAdmin);
    });

    const refusal = async (work: Promise<void>) => {
        const error = await work.then(() => null, (e: unknown) => e);
        expect(error).toBeInstanceOf(HttpsError);
        return error as HttpsError;
    };

    it('lets an admin go when another active admin with a sign-in of their own stays', async () => {
        fb.state.admins = [
            { id: 'a', data: { role: 'admin', uid: 'ua' } },
            { id: 'b', data: { role: 'admin', uid: 'ub' } },
        ];
        await expect(kit.requireAnotherActiveAdmin(null, 'a', 'ua')).resolves.toBeUndefined();
        expect(fb.where).toHaveBeenCalledWith('role', '==', 'admin');
    });

    it('refuses with last-admin when the only other admins are blocked, detached, without a sign-in, or the same sign-in', async () => {
        fb.state.admins = [
            { id: 'a', data: { role: 'admin', uid: 'ua' } },
            { id: 'b', data: { role: 'admin', uid: 'ub', isActive: false } },
            { id: 'c', data: { role: 'admin', uid: 'uc', status: 'Detached' } },
            { id: 'd', data: { role: 'admin' } },
            { id: 'e', data: { role: 'admin', uid: 'ua' } },
        ];
        const error = await refusal(kit.requireAnotherActiveAdmin(null, 'a', 'ua'));
        expect(error.code).toBe('failed-precondition');
        expect(error.details).toEqual({ reason: 'last-admin' });
        expect(error.message).toBe('This is the only active admin. Make someone else an admin first.');
    });

    it('refuses for the only admin, with the app\'s own message when it gives one', async () => {
        fb.state.admins = [{ id: 'a', data: { role: 'admin', uid: 'ua' } }];
        const error = await refusal(kit.requireAnotherActiveAdmin(null, 'a', 'ua', 'Keep one manager.'));
        expect(error.message).toBe('Keep one manager.');
        expect(error.details).toEqual({ reason: 'last-admin' });
    });

    it('reads the admins through the transaction when given one', async () => {
        fb.state.admins = [
            { id: 'a', data: { role: 'admin', uid: 'ua' } },
            { id: 'b', data: { role: 'admin', uid: 'ub' } },
        ];
        const tx = { get: vi.fn(async (query: { get: () => Promise<unknown> }) => query.get()) };
        await kit.requireAnotherActiveAdmin(tx as never, 'a', 'ua');
        expect(tx.get).toHaveBeenCalledTimes(1);
        expect(tx.get).toHaveBeenCalledWith(fb.adminsQuery);
    });
});
