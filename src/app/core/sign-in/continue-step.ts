/**
 * What a signed-in person still has to do before the app opens
 * (specs/usernames-terms-dark-spec.md, U-D4, T-D3, T-D4): choose a username while the app
 * requires one, accept the terms a Google sign-up never showed, or accept terms the admin
 * changed. The sign-in page's continue step, userGuard and the terms popup read the same
 * rules here.
 */
import type { UsernameMode } from '../../../shared/utils/sign-in-strength';

/** The record fields these rules read. */
export interface ContinueRecord {
    username?: string;
    by?: string;
    role?: string;
    isActive?: boolean;
    selfService?: boolean;
    termsAccepted?: { version?: string } | null;
    createdAt?: unknown;
}

/** The settings fields these rules read (Settings/users). */
export interface TermsSettings {
    termsVersion?: string;
    termsMessage?: string;
    termsAskExisting?: boolean;
}

/** An app account its app manages: it has no sign-in of its own to ask anything of. */
function appManaged(record: ContinueRecord): boolean {
    return record.by === 'app' && record.selfService !== true;
}

/**
 * While usernames are required: a person with none chooses one. App accounts and admins are
 * exempt: an admin, the setup wizard's first admin among them, signs in with their email.
 */
export function needsUsername(record: ContinueRecord | null | undefined, mode: UsernameMode): boolean {
    if (!record || mode !== 'required' || appManaged(record) || record.isActive === false || record.role === 'admin') return false;
    return !String(record.username ?? '').trim();
}

/** How long after a Google sign-up its terms are still asked on the sign-in page. */
export const GOOGLE_TERMS_WINDOW_MS = 24 * 60 * 60 * 1000;

function millis(value: unknown): number {
    if (value instanceof Date) return value.getTime();
    const t = value as { toMillis?: () => number; seconds?: number } | null | undefined;
    if (typeof t?.toMillis === 'function') return t.toMillis();
    if (typeof t?.seconds === 'number') return t.seconds * 1000;
    return 0;
}

/**
 * A new Google account, whose sign-up showed no notice, accepts the terms on the continue
 * step: while the site sets a terms version, the account has accepted none, and it was made
 * on this page (`created`) or within the last day.
 */
export function needsSignUpTerms(record: ContinueRecord | null | undefined, settings: TermsSettings | null | undefined, created = false, now = Date.now()): boolean {
    const version = settings?.termsVersion?.trim();
    if (!record || !version || record.termsAccepted?.version || record.by !== 'google') return false;
    return created || now - millis(record.createdAt) < GOOGLE_TERMS_WINDOW_MS;
}

/**
 * The admin asked members who accepted an earlier version (or none) to accept this one:
 * the popup outside the admin area. App accounts and blocked ones are never asked.
 */
export function needsTermsUpdate(record: ContinueRecord | null | undefined, settings: TermsSettings | null | undefined): boolean {
    const version = settings?.termsVersion?.trim();
    if (!record || !version || settings?.termsAskExisting !== true) return false;
    if (appManaged(record) || record.isActive === false) return false;
    return record.termsAccepted?.version !== version;
}
