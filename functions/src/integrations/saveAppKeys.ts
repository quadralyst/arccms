/**
 * Admin: save an app integration's keys (Settings > Integrations, App keys;
 * docs/app/app-keys.html). The values go to `AppKeys/{id}`, which no browser can read;
 * Settings/integrations gets only what the page shows: a secret's preview (dots and its
 * last 4 characters), a plain field's value, who set it and when. Each change adds an
 * entry to `appKeyActivity`, never with the value. Takes effect within APP_KEY_CACHE_MS,
 * with no deploy.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { requireAdmin } from '../search/auth.js';
import { APP_KEYS, forgetAppKeys, isAppKeyName } from '../app-kit/appKeys.js';

/** The record of changes: integration, field, added, replaced or cleared, who, when. Never a value. */
export const APP_KEY_ACTIVITY = 'appKeyActivity';
/** The most fields one save may change, and the longest value. */
export const MAX_APP_KEY_FIELDS = 20;
export const MAX_APP_KEY_LENGTH = 4000;
/** A secret shorter than this shows no characters at all in its preview. */
const PREVIEW_MIN_LENGTH = 12;

/** What Settings/integrations holds for one field, for the page. */
export interface AppKeyStub {
    preview: string;
    secret: boolean;
    setAt: string;
    setBy: string;
}

export type AppKeyAction = 'added' | 'replaced' | 'cleared';

/** What the page shows of a value: a plain one whole, a secret as dots and its last 4 characters. */
export function appKeyPreview(value: string, secret: boolean): string {
    if (!secret) return value;
    return value.length >= PREVIEW_MIN_LENGTH ? `••••${value.slice(-4)}` : '••••';
}

type Change = { value: string; secret: boolean } | null;

/** The changes a call asks for, checked: field key to a new value, or null to clear it. */
export function readChanges(data: unknown): { integration: string; changes: Record<string, Change> } {
    const input = (data ?? {}) as { integration?: unknown; changes?: unknown };
    if (!isAppKeyName(input.integration)) throw new HttpsError('invalid-argument', 'integration must be lowercase letters, digits and hyphens.');
    if (!input.changes || typeof input.changes !== 'object' || Array.isArray(input.changes)) {
        throw new HttpsError('invalid-argument', 'changes must map field keys to a new value or null.');
    }
    const entries = Object.entries(input.changes as Record<string, unknown>);
    if (!entries.length || entries.length > MAX_APP_KEY_FIELDS) {
        throw new HttpsError('invalid-argument', `Save 1 to ${MAX_APP_KEY_FIELDS} fields at a time.`);
    }
    const changes: Record<string, Change> = {};
    for (const [field, change] of entries) {
        if (!isAppKeyName(field)) throw new HttpsError('invalid-argument', `"${field}" is not a field key: lowercase letters, digits and hyphens.`);
        if (change === null) {
            changes[field] = null;
            continue;
        }
        const { value, secret } = (change ?? {}) as { value?: unknown; secret?: unknown };
        if (typeof value !== 'string') throw new HttpsError('invalid-argument', `The value of "${field}" must be text.`);
        const trimmed = value.trim();
        if (trimmed.length > MAX_APP_KEY_LENGTH) throw new HttpsError('invalid-argument', `The value of "${field}" is longer than ${MAX_APP_KEY_LENGTH} characters.`);
        changes[field] = trimmed ? { value: trimmed, secret: secret === true } : null;
    }
    return { integration: input.integration, changes };
}

export const saveAppKeys = onCall(async (request) => {
    await requireAdmin(request);
    const { integration, changes } = readChanges(request.data);
    const uid = request.auth?.uid ?? null;
    const email = String(request.auth?.token?.['email'] ?? '');
    const setBy = email || uid || 'an admin';
    const setAt = new Date().toISOString();
    const keysRef = db.collection(APP_KEYS).doc(integration);
    const settingsRef = db.collection('Settings').doc('integrations');

    const stubs = await db.runTransaction(async (tx) => {
        const [keysSnap, settingsSnap] = await Promise.all([tx.get(keysRef), tx.get(settingsRef)]);
        const values: Record<string, unknown> = { ...(keysSnap.exists ? keysSnap.data() : {}) };
        const settings = settingsSnap.exists ? settingsSnap.data() ?? {} : {};
        const app: Record<string, unknown> = { ...(settings['app'] && typeof settings['app'] === 'object' ? settings['app'] : {}) };
        const shown: Record<string, unknown> = { ...(app[integration] && typeof app[integration] === 'object' ? (app[integration] as Record<string, unknown>) : {}) };
        const result: Record<string, AppKeyStub | null> = {};
        const at = Timestamp.now();

        for (const [field, change] of Object.entries(changes)) {
            const had = typeof values[field] === 'string' && values[field] !== '';
            if (change === null) {
                delete values[field];
                delete shown[field];
                result[field] = null;
                if (!had) continue;
            } else {
                if (had && values[field] === change.value && (shown[field] as AppKeyStub | undefined)?.secret === change.secret) {
                    result[field] = (shown[field] as AppKeyStub | undefined) ?? null;
                    continue;
                }
                values[field] = change.value;
                shown[field] = result[field] = { preview: appKeyPreview(change.value, change.secret), secret: change.secret, setAt, setBy };
            }
            const action: AppKeyAction = change === null ? 'cleared' : had ? 'replaced' : 'added';
            tx.set(db.collection(APP_KEY_ACTIVITY).doc(), { integration, field, action, uid, email, at });
        }

        if (Object.keys(values).length) tx.set(keysRef, values);
        else if (keysSnap.exists) tx.delete(keysRef);
        if (Object.keys(shown).length) app[integration] = shown;
        else delete app[integration];
        // The whole `app` map, read in this transaction: no other save is lost, and a
        // cleared field leaves no stub behind.
        if (settingsSnap.exists) tx.update(settingsRef, { app, updatedAt: at });
        else tx.set(settingsRef, { app, createdAt: at, updatedAt: at });
        return result;
    });
    forgetAppKeys();
    return { stubs };
});
