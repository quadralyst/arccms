/**
 * What a username may be (specs/usernames-terms-dark-spec.md, U-D5, U-D6): 3 to 20
 * letters, digits or underscores with at least one letter, unique without regard to
 * case, and not a reserved name.
 *
 * Source of truth; functions/src/shared/username-rule.ts is a mirror for the Cloud
 * Functions build, which cannot import from src/. username-rule.spec.ts checks the
 * two agree.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

/** Why a username cannot be used, as `member.auth.username_error.<problem>` says it. */
export type UsernameProblem = 'short' | 'long' | 'characters' | 'letter';

/**
 * Names nobody may take, whatever the app: the site's own roles and pages, and words
 * that would let someone pass for the site. An app adds its own (reservedUsernames).
 */
export const ARC_RESERVED_USERNAMES: readonly string[] = [
    'admin', 'administrator', 'admins', 'root', 'superuser', 'sysadmin', 'system', 'staff', 'team',
    'support', 'help', 'helpdesk', 'contact', 'info', 'moderator', 'mod', 'official', 'owner',
    'security', 'abuse', 'postmaster', 'webmaster', 'hostmaster', 'noreply', 'no_reply', 'mail', 'email',
    'api', 'www', 'web', 'app', 'site', 'arccms', 'arc_cms', 'null', 'undefined', 'anonymous', 'guest',
    'user', 'users', 'member', 'members', 'account', 'accounts', 'profile', 'settings', 'signin',
    'sign_in', 'signup', 'sign_up', 'login', 'logout', 'register', 'password', 'billing', 'payments',
];

/** The name as typed, without spaces around it or an `@` in front. */
export function cleanUsername(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim().replace(/^@/, '').trim() : '';
}

/** The key two usernames that differ only in case share: the lower-case name. */
export function usernameKey(name: string): string {
    return cleanUsername(name).toLowerCase();
}

/** Why this name cannot be a username, or null when its form is right. Reserved names are checked apart. */
export function usernameProblem(raw: unknown): UsernameProblem | null {
    const name = cleanUsername(raw);
    if (name.length < USERNAME_MIN) return 'short';
    if (name.length > USERNAME_MAX) return 'long';
    if (!/^[A-Za-z0-9_]+$/.test(name)) return 'characters';
    if (!/[A-Za-z]/.test(name)) return 'letter';
    return null;
}

/** Whether nobody may take this name: Arc CMS's list or the app's (`extra`, in lower case). */
export function isReservedUsername(raw: unknown, extra: readonly string[] = []): boolean {
    const key = usernameKey(String(raw ?? ''));
    return ARC_RESERVED_USERNAMES.includes(key) || extra.includes(key);
}

/**
 * Whether the sign-in page's first field holds a username rather than an email or a
 * phone number: no `@`, and at least one letter (a number never has one).
 */
export function looksLikeUsername(raw: unknown): boolean {
    const text = cleanUsername(raw);
    return !!text && !text.includes('@') && /[A-Za-z]/.test(text);
}

/**
 * An email address with most of it hidden, for saying where a code went without
 * telling who the address belongs to: `a•••@example.com`.
 */
export function maskEmail(email: string): string {
    const at = email.lastIndexOf('@');
    if (at < 1) return '•••';
    return `${email[0]}•••${email.slice(at)}`;
}
