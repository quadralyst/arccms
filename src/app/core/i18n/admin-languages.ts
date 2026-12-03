/**
 * The languages the admin UI is available in.
 *
 * Deliberately *not* the site's content languages (`Settings/localization`).
 * A site publishing in Hindi may be run by an admin who reads English, and
 * enabling a content language must not half-translate the admin UI — a
 * language belongs here only once its `src/assets/i18n/{code}.json` exists.
 *
 * Spec: specs/multilingual-spec.md, Phase M6, decision M-D11. An app keeps only some of
 * them with src/custom/admin-languages.ts (docs/app/admin-languages.html).
 */
import { CUSTOM_ADMIN_LANGUAGES } from '../../../custom/admin-languages';

export interface AdminLanguage {
    /** BCP-47 code, and the name of the translation file. */
    code: string;
    /** Shown in the picker, in the language itself. */
    label: string;
}

/** Every admin language Arc CMS ships a translation file for. */
export const ARC_ADMIN_LANGUAGES = [
    { code: 'en', label: 'English' },
    { code: 'hi', label: 'हिन्दी' },
] as const satisfies readonly AdminLanguage[];

/** A language an app may keep for its admin pages. */
export type AdminLanguageCode = (typeof ARC_ADMIN_LANGUAGES)[number]['code'];

/** Falls back to English for anything missing, so a partial file is safe. */
export const DEFAULT_ADMIN_LANGUAGE = 'en';

/** An app's list that cannot be used. The message says what to change. */
export class AdminLanguageError extends Error {
    constructor(problems: readonly string[]) {
        super(`src/custom/admin-languages.ts:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
        this.name = 'AdminLanguageError';
    }
}

/**
 * The admin languages this app keeps, in Arc CMS's order: all of them for an empty
 * list. Throws on a language Arc CMS has no translation for, or a list without English,
 * which fills what a translation lacks. Read by vite.config.ts too, so a mistake stops
 * `npm run dev` and `npm run build`.
 */
export function resolveAdminLanguages(chosen: readonly string[] | undefined): AdminLanguage[] {
    const list: unknown = chosen ?? [];
    if (!Array.isArray(list)) throw new AdminLanguageError([`it must be a list of language codes, like ['en']`]);
    if (list.length === 0) return [...ARC_ADMIN_LANGUAGES];
    const known = ARC_ADMIN_LANGUAGES.map((l) => l.code as string);
    const problems: string[] = [];
    const unknown = list.filter((code) => !known.includes(code));
    if (unknown.length) {
        problems.push(`Arc CMS has no admin translation for ${unknown.map((c) => `"${String(c)}"`).join(', ')}. Admin languages: ${known.join(', ')}`);
    }
    if (!list.includes(DEFAULT_ADMIN_LANGUAGE)) {
        problems.push(`keep '${DEFAULT_ADMIN_LANGUAGE}' in the list: English fills what a translation lacks.`);
    }
    if (problems.length) throw new AdminLanguageError(problems);
    return ARC_ADMIN_LANGUAGES.filter((l) => list.includes(l.code));
}

/** The admin languages: the app's choice of Arc CMS's (src/custom/admin-languages.ts). */
export const ADMIN_LANGUAGES: readonly AdminLanguage[] = resolveAdminLanguages(CUSTOM_ADMIN_LANGUAGES);

export const ADMIN_LANGUAGE_CODES = ADMIN_LANGUAGES.map(language => language.code);

/** Whether a stored preference still names a language we ship. */
export function isAdminLanguage(code: string | null | undefined): boolean {
    return !!code && ADMIN_LANGUAGE_CODES.includes(code);
}

/**
 * Mirrors the preference stored on the user document.
 *
 * That document arrives well after the first paint, so without a local copy
 * the admin would render in English and visibly flip a moment later on every
 * load. It is also the only copy available to `LOCALE_ID`, which Angular
 * resolves once at bootstrap — before any user is signed in.
 */
export const ADMIN_LANGUAGE_CACHE_KEY = 'arc-admin-lang';

/** The remembered admin language, or the default. Safe on the server. */
export function cachedAdminLanguage(): string {
    if (typeof localStorage === 'undefined') return DEFAULT_ADMIN_LANGUAGE;
    try {
        const stored = localStorage.getItem(ADMIN_LANGUAGE_CACHE_KEY);
        return isAdminLanguage(stored) ? stored! : DEFAULT_ADMIN_LANGUAGE;
    } catch {
        // Private browsing or a full quota — the default is the right answer.
        return DEFAULT_ADMIN_LANGUAGE;
    }
}
