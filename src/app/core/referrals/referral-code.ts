/**
 * The code of whoever invited the person on this device (docs/app/referrals.html#links),
 * from the link they opened or the sign-up page's box, until their account exists and it can
 * be sent. Plain functions: the sign-in state asks on every load, long before anything else
 * of referrals is needed.
 */

/** As functions/src/referrals/join.ts has them; a test keeps the two in step. */
export const CODE_LETTERS = 'BCDFGHJKMNPQRSTVWXYZ3479';
export const CODE_LENGTH = 6;
const CODE = new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`);

/** How long a link is remembered: people think it over, and a month-old link is not why they came. */
export const REMEMBER_DAYS = 30;
const STORAGE_KEY = 'arc-referral-code';

export interface RememberedCode {
    code: string;
    /** Typed in the box rather than opened from a link: a refusal is said, not passed over. */
    typed: boolean;
}

/** For this page only, where the browser keeps nothing (a private window). */
let onPage: RememberedCode | null = null;

/** A code as typed or pasted, in capitals without spaces; null when it cannot be one. */
export function cleanReferralCode(value: unknown): string | null {
    const code = typeof value === 'string' ? value.slice(0, 40).replace(/[\s-]/g, '').toUpperCase() : '';
    return CODE.test(code) ? code : null;
}

/** The letters and digits typed that no code ever has, each once, in capitals: an 8 read for a B, a vowel. */
export function neverInACode(value: string): string[] {
    const typed = value.slice(0, 40).replace(/[\s-]/g, '').toUpperCase();
    return [...new Set(typed)].filter((c) => !CODE_LETTERS.includes(c));
}

/** Keeps a code on this device; false when it cannot be one. The newest link wins. */
export function rememberReferralCode(value: unknown, typed = false, now = Date.now()): boolean {
    const code = cleanReferralCode(value);
    if (!code) return false;
    onPage = { code, typed };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ code, typed, at: now }));
    } catch { /* kept for this page */ }
    return true;
}

export function rememberedReferralCode(now = Date.now()): RememberedCode | null {
    try {
        const kept = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { code?: unknown; typed?: unknown; at?: unknown } | null;
        if (kept) {
            const code = cleanReferralCode(kept.code);
            if (code && typeof kept.at === 'number' && now - kept.at < REMEMBER_DAYS * 24 * 60 * 60 * 1000) return { code, typed: kept.typed === true };
            forgetReferralCode();
        }
    } catch { /* nothing kept, or not ours: this page's, if any */ }
    return onPage;
}

export function forgetReferralCode(): void {
    onPage = null;
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch { /* nothing kept */ }
}
