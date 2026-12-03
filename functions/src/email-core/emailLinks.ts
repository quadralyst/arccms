/**
 * Links that work in an email. A page on the site can link to a path such as
 * '/admin/users', but a mail client has no page to read it against: it shows a link that
 * goes nowhere, or guesses a host and opens https://admin/users. So a path becomes a full
 * address on the site's public base (getPublicBaseUrl, the same base as the unsubscribe
 * link). A full address is left exactly as written.
 */

/** A link a mail client opens as written: a full http(s) address, an email address or a phone number. */
const FULL = /^(https?:\/\/[^\s/]|mailto:|tel:)/i;

/** A path on this site: one slash, then not a second one. */
const PATH = /^\/(?!\/)/;

/**
 * `link` as an address an email can carry. A full address (http, https, mailto, tel) is
 * kept. A path is joined to `base`, which ends with a slash. Anything else, such as an
 * empty link or `javascript:`, gives `fallback` instead, made full the same way. Empty
 * when the result cannot be a full address: no base known (`/`) and only a path to offer.
 */
export function emailLink(link: unknown, base: string, fallback = ''): string {
    const full = (value: string): string => {
        if (FULL.test(value)) return value;
        if (PATH.test(value) && /^https?:\/\//i.test(base)) return base.replace(/\/+$/, '') + value;
        return '';
    };
    const written = typeof link === 'string' ? link.trim() : '';
    return full(written) || (fallback ? full(fallback) : '');
}

/** Where a notification email's link goes when the notification has none: the recipient's own list. */
export function notificationsPage(role: unknown): string {
    return role === 'admin' ? '/admin/notifications' : '/notifications';
}

/** An opening `<a>` or `<img>` tag's address: `href` or `src`, quoted, bare or empty. */
const ADDRESS = /\s(href|src)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?(?=[\s/>])/i;

/**
 * What is wrong with the links and images of a finished email, one line each: an address
 * that is empty, only a path, not https, or still holds a `##TAG##`. Empty when every
 * one is a full https address, or mailto: or tel: on a link. For a spec that checks an
 * app's own email templates the way Arc CMS checks its defaults.
 */
export function emailLinkProblems(html: string): string[] {
    const problems: string[] = [];
    for (const tag of html.match(/<(a|img)\b[^>]*>/gi) ?? []) {
        const found = ADDRESS.exec(tag);
        if (!found) continue;
        const [, attr] = found;
        const value = (found[2] ?? found[3] ?? found[4] ?? '').trim();
        const isLink = /^<a/i.test(tag);
        if (value.includes('##')) problems.push(`${attr}="${value}" still holds a tag`);
        else if (isLink && /^(mailto|tel):\S/i.test(value)) continue;
        else if (!/^https:\/\/[^\s/]/i.test(value)) problems.push(`${attr}="${value}" is not a full https address`);
    }
    return problems;
}
