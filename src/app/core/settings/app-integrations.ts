/**
 * App keys (docs/app/app-keys.html): the third-party services an app declares in
 * src/custom/integrations.ts, whose keys an admin enters on Settings > Integrations.
 *
 * The values live on the server only, in `AppKeys/{id}`, which no browser can read,
 * admins included. The admin-only callable saveAppKeys writes them, and leaves in
 * Settings/integrations, under `app.<id>.<key>`, only what the page shows (AppKeyStub).
 * The app's Cloud Functions read them with appKey(id, key) from the functions app kit.
 */
import { CUSTOM_INTEGRATIONS } from '../../../custom/integrations';

/** One field of an integration: a key, an account id, an address. */
export interface AppIntegrationField {
    /** Where the value is stored: `app.<id>.<key>`. Lowercase letters, digits and hyphens. */
    key: string;
    /** The field's label on the page. */
    label: string;
    /** A secret never comes back to the browser: once saved, the page shows only its last 4 characters. */
    secret?: boolean;
    /** Shown in the empty field. */
    placeholder?: string;
}

/** A third-party service the app calls, such as a catalog or search API. */
export interface AppIntegration {
    /** Where its values are stored: `app.<id>`. Lowercase letters, digits and hyphens. */
    id: string;
    /** The service's name, the card's title. */
    name: string;
    /** One line under the name: what the app uses it for, or where to get a key. */
    help?: string;
    /** An https address where an admin gets the key, shown as a link. */
    link?: string;
    /** The values the app needs, at least one. */
    fields: readonly AppIntegrationField[];
}

/** An integration id or field key: lowercase letters, digits and single hyphens, up to 40 characters. */
export const APP_KEY_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 40;

function validName(name: unknown): name is string {
    return typeof name === 'string' && name.length <= MAX_NAME && APP_KEY_NAME.test(name);
}

function filled(text: unknown): text is string {
    return typeof text === 'string' && text.trim().length > 0;
}

/**
 * The integrations of an app's declaration that are fit to show. A bad entry is left
 * out with a console error naming it: an id or key that is not lowercase letters,
 * digits and hyphens, a repeated id or key, no name or label, or no fields left. A
 * link that is not https is dropped, the rest of its integration kept.
 */
export function appIntegrations(declared: readonly AppIntegration[]): AppIntegration[] {
    const where = '(src/custom/integrations.ts)';
    const kept: AppIntegration[] = [];
    const ids = new Set<string>();
    for (const entry of declared ?? []) {
        const id = (entry as Partial<AppIntegration> | undefined)?.id;
        if (!validName(id)) {
            console.error(`App integration "${id}" has an id that is not lowercase letters, digits and hyphens; it is left out ${where}.`);
            continue;
        }
        if (ids.has(id)) {
            console.error(`App integration "${id}" is listed twice; the second is left out ${where}.`);
            continue;
        }
        if (!filled(entry.name)) {
            console.error(`App integration "${id}" has no name; it is left out ${where}.`);
            continue;
        }
        const keys = new Set<string>();
        const fields: AppIntegrationField[] = [];
        for (const field of entry.fields ?? []) {
            const key = field?.key;
            if (!validName(key)) {
                console.error(`Field "${key}" of app integration "${id}" is not lowercase letters, digits and hyphens; it is left out ${where}.`);
                continue;
            }
            if (keys.has(key)) {
                console.error(`Field "${key}" of app integration "${id}" is listed twice; the second is left out ${where}.`);
                continue;
            }
            if (!filled(field.label)) {
                console.error(`Field "${key}" of app integration "${id}" has no label; it is left out ${where}.`);
                continue;
            }
            keys.add(key);
            fields.push({ key, label: field.label, secret: field.secret === true, ...(filled(field.placeholder) ? { placeholder: field.placeholder } : {}) });
        }
        if (!fields.length) {
            console.error(`App integration "${id}" has no fields; it is left out ${where}.`);
            continue;
        }
        let link: string | undefined;
        if (entry.link !== undefined) {
            if (typeof entry.link === 'string' && /^https:\/\/[^\s]+$/.test(entry.link)) link = entry.link;
            else console.error(`The link of app integration "${id}" is not an https address; it is left out ${where}.`);
        }
        ids.add(id);
        kept.push({ id, name: entry.name, ...(filled(entry.help) ? { help: entry.help } : {}), ...(link ? { link } : {}), fields });
    }
    return kept;
}

/** The app's integrations, as Settings > Integrations shows them. */
export const APP_INTEGRATIONS = appIntegrations(CUSTOM_INTEGRATIONS);

/** What the page knows of a saved field (Settings/integrations, `app.<id>.<key>`), written by saveAppKeys. */
export interface AppKeyStub {
    /** A plain field's value; a secret's dots and last 4 characters, or only dots when it is short. */
    preview: string;
    secret: boolean;
    /** When, as an ISO date, and by whom (email, or uid). */
    setAt: string;
    setBy: string;
}

/** The saved stubs, by integration id, then field key. */
export type AppKeyStubs = Record<string, Record<string, AppKeyStub>>;

/** A change to save, by field key: a new value, or null to clear it. */
export type AppKeyChanges = Record<string, { value: string; secret: boolean } | null>;
