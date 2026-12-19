/**
 * Addresses without the ids of records in them (docs/features/analytics.html#ids), for a
 * site that sends Google Analytics nothing that points at one person.
 *
 * A record's id is recognised by its shape, not its route: one unbroken run of 20 or more
 * letters and digits, as Firestore and Firebase Auth make them. A page number, a slug
 * (words joined by hyphens) and a short code stay, since reports need them.
 */
const RECORD_ID = /^[A-Za-z0-9]{20,}$/;
/** Both a letter and a digit or a capital: one long lower-case word is a word. */
const MIXED = /[0-9A-Z]/;

/** What stands in for an id. */
export const HIDDEN_ID = ':id';

const isRecordId = (part: string) => RECORD_ID.test(part) && MIXED.test(part);

/** The address with every record id in its path and query replaced by `:id`; the fragment goes. */
export function withoutRecordIds(address: string): string {
    const [beforeHash] = address.split('#');
    const at = beforeHash.indexOf('?');
    const path = at < 0 ? beforeHash : beforeHash.slice(0, at);
    const clean = path.split('/').map((part) => (isRecordId(part) ? HIDDEN_ID : part)).join('/');
    if (at < 0) return clean;
    const query = beforeHash.slice(at + 1).split('&').map((pair) => {
        const eq = pair.indexOf('=');
        return eq >= 0 && isRecordId(pair.slice(eq + 1)) ? `${pair.slice(0, eq)}=${HIDDEN_ID}` : pair;
    }).join('&');
    return `${clean}?${query}`;
}
