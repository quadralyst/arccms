/**
 * The kinds of reward there are: the project's, from functions/src/custom/referrals.ts, and
 * "Tell the admin", which Arc CMS has itself. Read when needed, so nothing that only imports
 * the app kit loads the project's file.
 */
import type { ReferralHooks, ReferralKind, ReferralWords } from './types.js';

/** The built-in kind: the admins are told, send it themselves, and mark it as sent. */
export const TELL_ADMIN = 'tell-admin';
export const DEFAULT_MAX_AMOUNT = 1000;

const KIND_ID = /^[a-z][a-z0-9-]{0,39}$/;

export async function referralHooks(): Promise<ReferralHooks> {
    const custom = await import('../custom/referrals.js');
    const hooks = custom.REFERRAL_HOOKS ?? {};
    checkKinds(hooks.kinds ?? []);
    return hooks;
}

/** Throws, naming each mistake, so a wrong kind is found the first time anything uses it. */
export function checkKinds(kinds: readonly ReferralKind[]): void {
    const problems: string[] = [];
    const seen = new Set<string>([TELL_ADMIN]);
    for (const kind of kinds) {
        const id = String(kind?.id);
        if (!KIND_ID.test(id)) problems.push(`"${id}" is not a kind id: lower case letters, digits and -, starting with a letter`);
        else if (seen.has(id)) problems.push(id === TELL_ADMIN ? `"${id}" is Arc CMS's own kind` : `"${id}" is the id of two kinds`);
        seen.add(id);
        if (!words(kind?.label)) problems.push(`"${id}" has no label`);
        if (typeof kind?.grant !== 'function') problems.push(`"${id}" has no grant function`);
    }
    if (problems.length) throw new Error(`functions/src/custom/referrals.ts: ${problems.join('; ')}.`);
}

export async function kindOf(id: string): Promise<ReferralKind | null> {
    return (await referralHooks()).kinds?.find((kind) => kind.id === id) ?? null;
}

/** The text in this language, else English, else any. */
export function words(text: ReferralWords | undefined, lang = 'en'): string {
    if (typeof text === 'string') return text.trim();
    if (!text) return '';
    return String(text[lang] ?? text['en'] ?? Object.values(text)[0] ?? '').trim();
}
