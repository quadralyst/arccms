/**
 * App keys (docs/app/app-keys.html): saveAppKeys keeps the values where no browser reads
 * them, with only previews in Settings/integrations and a record of each change, and
 * appKey reads them at call time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const isAdmin = vi.hoisted(() => ({ value: true }));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('../search/auth', async () => {
    const { HttpsError } = await import('firebase-functions/v2/https');
    return {
        requireAdmin: vi.fn(async () => {
            if (!isAdmin.value) throw new HttpsError('permission-denied', 'Admin access required.');
        }),
    };
});
vi.mock('firebase-functions/v2/https', async (actual) => ({
    ...(await actual<typeof import('firebase-functions/v2/https')>()),
    onCall: vi.fn((handler: unknown) => handler),
}));
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp };
});

import { db } from '../init.js';
import { appKey, APP_KEY_CACHE_MS, APP_KEYS, forgetAppKeys, isAppKeyName } from '../app-kit/appKeys.js';
import * as appKit from '../app-kit/index.js';
import { APP_KEY_ACTIVITY, appKeyPreview, MAX_APP_KEY_FIELDS, MAX_APP_KEY_LENGTH, readChanges, saveAppKeys } from '../integrations/saveAppKeys.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const SECRET = 'sk-live-very-secret-value';
type Handler = (request: unknown) => Promise<{ stubs: Record<string, unknown> }>;
const save = (data: unknown) =>
    (saveAppKeys as unknown as Handler)({ data, auth: { uid: 'admin-1', token: { email: 'admin@example.com' } } });

beforeEach(() => {
    mem.store.clear();
    forgetAppKeys();
    isAdmin.value = true;
});
afterEach(() => vi.useRealTimers());

describe('appKey', () => {
    it('is in the app kit, with a cache of a minute or less', () => {
        expect(appKit.appKey).toBe(appKey);
        expect(APP_KEY_CACHE_MS).toBeLessThanOrEqual(60_000);
    });

    it('returns the value saved in AppKeys', async () => {
        mem.seed(APP_KEYS, 'catalog', { 'api-key': SECRET });
        await expect(appKey('catalog', 'api-key')).resolves.toBe(SECRET);
    });

    it('throws failed-precondition naming the integration and field when nothing is saved, without any value', async () => {
        mem.seed(APP_KEYS, 'catalog', { region: 'eu' });
        mem.seed(APP_KEYS, 'other', { token: SECRET });
        const error = await appKey('catalog', 'api-key').catch((e) => e);
        expect(error.code).toBe('failed-precondition');
        expect(error.message).toContain('"catalog"');
        expect(error.message).toContain('"api-key"');
        expect(error.message).toContain('Settings > Integrations');
        expect(error.details).toEqual({ reason: 'app-key-missing', integration: 'catalog', field: 'api-key' });
        expect(JSON.stringify(error)).not.toContain(SECRET);
    });

    it('reads AppKeys only, never the previews in Settings/integrations', async () => {
        mem.seed('Settings', 'integrations', { app: { catalog: { 'api-key': { preview: '••••alue', secret: true } } } });
        await expect(appKey('catalog', 'api-key')).rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('returns null for a missing optional key', async () => {
        await expect(appKey('catalog', 'region', { optional: true })).resolves.toBeNull();
    });

    it('refuses an id or key that is not lowercase letters, digits and hyphens', async () => {
        await expect(appKey('Catalog', 'api-key')).rejects.toThrow('lowercase letters, digits and hyphens');
        await expect(appKey('catalog', 'a.b')).rejects.toThrow('lowercase letters, digits and hyphens');
        expect(isAppKeyName('a'.repeat(41))).toBe(false);
        expect(isAppKeyName('web-search2')).toBe(true);
    });

    it('reads the document again after the cache period, so a key changed elsewhere works without a deploy', async () => {
        vi.useFakeTimers();
        mem.seed(APP_KEYS, 'catalog', { 'api-key': 'old' });
        await expect(appKey('catalog', 'api-key')).resolves.toBe('old');
        mem.seed(APP_KEYS, 'catalog', { 'api-key': 'new' });
        await expect(appKey('catalog', 'api-key')).resolves.toBe('old');
        vi.advanceTimersByTime(APP_KEY_CACHE_MS);
        await expect(appKey('catalog', 'api-key')).resolves.toBe('new');
    });
});

describe('appKeyPreview', () => {
    it('shows a plain value whole, a secret as dots and its last 4, and a short secret as dots only', () => {
        expect(appKeyPreview('eu-west', false)).toBe('eu-west');
        expect(appKeyPreview(SECRET, true)).toBe('••••alue');
        expect(appKeyPreview('short-key', true)).toBe('••••');
    });
});

describe('readChanges', () => {
    it('trims values, treats an empty one as a clear, and keeps the secret flag', () => {
        expect(readChanges({ integration: 'catalog', changes: { 'api-key': { value: ' k ', secret: true }, region: { value: '  ' }, user: null } }))
            .toEqual({ integration: 'catalog', changes: { 'api-key': { value: 'k', secret: true }, region: null, user: null } });
    });

    it.each([
        [{ integration: 'Catalog', changes: { a: null } }, 'integration'],
        [{ integration: 'catalog', changes: [] }, 'changes must map'],
        [{ integration: 'catalog', changes: {} }, 'Save 1 to'],
        [{ integration: 'catalog', changes: Object.fromEntries(Array.from({ length: MAX_APP_KEY_FIELDS + 1 }, (_, i) => [`f${i}`, null])) }, 'Save 1 to'],
        [{ integration: 'catalog', changes: { 'a.b': null } }, 'not a field key'],
        [{ integration: 'catalog', changes: { a: { value: 42 } } }, 'must be text'],
        [{ integration: 'catalog', changes: { a: { value: 'x'.repeat(MAX_APP_KEY_LENGTH + 1) } } }, 'longer than'],
    ])('refuses %j', (data, message) => {
        expect(() => readChanges(data)).toThrow(message);
    });
});

describe('saveAppKeys', () => {
    it('refuses anyone but an admin, and writes nothing', async () => {
        isAdmin.value = false;
        await expect(save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true } } })).rejects.toMatchObject({ code: 'permission-denied' });
        expect(mem.all(APP_KEYS)).toEqual([]);
        expect(mem.all(APP_KEY_ACTIVITY)).toEqual([]);
    });

    it('keeps the value in AppKeys and only a preview in Settings, keeping the other settings', async () => {
        mem.seed('Settings', 'integrations', { unsplash: { accessKey: 'u', secretKey: 's' }, geo: { geoEnabled: true }, app: { other: { token: { preview: '••••', secret: true, setAt: 'x', setBy: 'y' } } } });
        const { stubs } = await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true }, region: { value: 'eu', secret: false } } });

        expect(mem.read(APP_KEYS, 'catalog')).toEqual({ 'api-key': SECRET, region: 'eu' });
        const settings = mem.read('Settings', 'integrations')!;
        expect(JSON.stringify(settings)).not.toContain(SECRET);
        expect(settings['unsplash']).toEqual({ accessKey: 'u', secretKey: 's' });
        expect(settings['geo']).toEqual({ geoEnabled: true });
        const app = settings['app'] as Record<string, Record<string, Record<string, unknown>>>;
        expect(app['other']['token']['preview']).toBe('••••');
        expect(app['catalog']['api-key']).toMatchObject({ preview: '••••alue', secret: true, setBy: 'admin@example.com' });
        expect(app['catalog']['region']).toMatchObject({ preview: 'eu', secret: false });
        expect(stubs).toEqual(app['catalog']);
        expect(JSON.stringify(stubs)).not.toContain(SECRET);
    });

    it('creates Settings/integrations when there is none', async () => {
        await save({ integration: 'catalog', changes: { region: { value: 'eu', secret: false } } });
        expect(mem.read('Settings', 'integrations')).toMatchObject({ app: { catalog: { region: { preview: 'eu' } } } });
    });

    it('records each change with who and when, never a value', async () => {
        await save({ integration: 'catalog', changes: { 'api-key': { value: 'first-secret-value', secret: true } } });
        await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true }, region: { value: 'eu', secret: false } } });
        await save({ integration: 'catalog', changes: { 'api-key': null, user: null } });

        const entries = mem.all(APP_KEY_ACTIVITY).map((e) => e.data);
        expect(entries.map(({ integration, field, action }) => `${integration}/${field}/${action}`)).toEqual([
            'catalog/api-key/added', 'catalog/api-key/replaced', 'catalog/region/added', 'catalog/api-key/cleared',
        ]);
        expect(entries[0]).toMatchObject({ uid: 'admin-1', email: 'admin@example.com' });
        expect(entries[0]['at']).toBeDefined();
        const text = JSON.stringify(entries);
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain('first-secret-value');
        expect(text).not.toContain('"eu"');
    });

    it('clears a field from both places, and the integration once its last field goes', async () => {
        await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true }, region: { value: 'eu', secret: false } } });
        const { stubs } = await save({ integration: 'catalog', changes: { 'api-key': null } });
        expect(stubs).toEqual({ 'api-key': null });
        expect(mem.read(APP_KEYS, 'catalog')).toEqual({ region: 'eu' });
        expect((mem.read('Settings', 'integrations')!['app'] as Record<string, Record<string, unknown>>)['catalog']['api-key']).toBeUndefined();

        await save({ integration: 'catalog', changes: { region: null } });
        expect(mem.read(APP_KEYS, 'catalog')).toBeUndefined();
        expect(mem.read('Settings', 'integrations')!['app']).toEqual({});
    });

    it('records nothing for the same value saved again', async () => {
        await save({ integration: 'catalog', changes: { region: { value: 'eu', secret: false } } });
        await save({ integration: 'catalog', changes: { region: { value: 'eu', secret: false }, user: null } });
        expect(mem.all(APP_KEY_ACTIVITY)).toHaveLength(1);
    });

    it('rewrites the preview when a field saved as plain is saved again as secret', async () => {
        await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: false } } });
        const { stubs } = await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true } } });
        expect(stubs['api-key']).toMatchObject({ preview: '••••alue', secret: true });
        expect(JSON.stringify(mem.read('Settings', 'integrations'))).not.toContain(SECRET);
    });

    it('works at once for appKey in the same instance', async () => {
        mem.seed(APP_KEYS, 'catalog', { 'api-key': 'old-secret-value' });
        await expect(appKey('catalog', 'api-key')).resolves.toBe('old-secret-value');
        await save({ integration: 'catalog', changes: { 'api-key': { value: SECRET, secret: true } } });
        await expect(appKey('catalog', 'api-key')).resolves.toBe(SECRET);
    });
});
