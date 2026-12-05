/**
 * App keys (docs/app/app-keys.html): the app's own third-party keys, declared in
 * src/custom/integrations.ts and entered by an admin on Settings > Integrations.
 *
 * The values live in `AppKeys/{integrationId}`, which no browser can read or write,
 * admins included: the admin-only callable saveAppKeys writes them, and the page sees
 * only a preview in Settings/integrations. appKey reads them at call time, so a changed
 * key works without a deploy, within APP_KEY_CACHE_MS.
 *
 * Never log a value this returns.
 */
import { HttpsError } from 'firebase-functions/v2/https';
import { db } from '../init.js';

/** Where the values are: one document per integration, field key to value. Server only. */
export const APP_KEYS = 'AppKeys';

/** How long one instance keeps an integration's keys it read, in milliseconds. */
export const APP_KEY_CACHE_MS = 30_000;

/** An integration id or field key: lowercase letters, digits and single hyphens, up to 40 characters. */
export function isAppKeyName(name: unknown): name is string {
    return typeof name === 'string' && name.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

const cache = new Map<string, { at: number; values: Record<string, unknown> }>();

/** Forgets the keys this instance read: after saveAppKeys, and between tests. */
export function forgetAppKeys(): void {
    cache.clear();
}

async function savedValues(id: string): Promise<Record<string, unknown>> {
    const kept = cache.get(id);
    if (kept && Date.now() - kept.at < APP_KEY_CACHE_MS) return kept.values;
    const snap = await db.collection(APP_KEYS).doc(id).get();
    const values = (snap.exists ? snap.data() : undefined) ?? {};
    cache.set(id, { at: Date.now(), values });
    return values;
}

/**
 * The value an admin saved for field `key` of the app's integration `id`. When none is
 * saved, throws a `failed-precondition` HttpsError naming the integration and the field
 * to fill in on Settings > Integrations; with `{ optional: true }`, returns null instead.
 */
export async function appKey(id: string, key: string): Promise<string>;
export async function appKey(id: string, key: string, options: { optional: true }): Promise<string | null>;
export async function appKey(id: string, key: string, options?: { optional?: boolean }): Promise<string | null> {
    if (!isAppKeyName(id) || !isAppKeyName(key)) {
        throw new Error(`appKey("${id}", "${key}"): an integration id and field key are lowercase letters, digits and hyphens, as in src/custom/integrations.ts.`);
    }
    const value = (await savedValues(id))[key];
    if (typeof value === 'string' && value) return value;
    if (options?.optional) return null;
    throw new HttpsError(
        'failed-precondition',
        `The "${id}" integration has no "${key}" yet. An admin adds it in Settings > Integrations, under App keys.`,
        { reason: 'app-key-missing', integration: id, field: key },
    );
}
