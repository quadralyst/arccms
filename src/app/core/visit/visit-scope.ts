/**
 * The app's lock on the visit details scope (docs/features/visit-details.html#scope),
 * from src/custom/visit-details.ts. Plain TypeScript, so vite.config.ts can check it when
 * the build starts.
 *
 * Each key the app sets is fixed: the browser follows it at once, the admin shell writes
 * it to Settings/site-usage (where the sign-up functions and published pages read it),
 * and the Cookie notice page shows it as set by the app. A key left out stays the admin's
 * choice on that page.
 */
import {
    PLACE_PRECISIONS,
    SUPPORT_GROUP_IDS,
    type PlacePrecision,
    type SupportGroup,
    type VisitScope,
    type VisitScopeChoice,
} from '../../../shared/utils/visit-details';

/** What an app puts in src/custom/visit-details.ts. Empty: the admin chooses, and the default is today's. */
export interface CustomVisitDetails {
    /** 'consent': the whole visit, as analytics consent allows. 'support': device, time and place at sign-up only. */
    scope?: VisitScope;
    /** The support groups kept (device, connection, time, place, app); read in the support scope. */
    groups?: SupportGroup[];
    /** How exact the place is: 'country', 'region' or 'city'. */
    placePrecision?: PlacePrecision;
}

/** The lock, checked: a value Arc CMS does not know stops the build with what to write. */
export function resolveVisitDetailsLock(lock: CustomVisitDetails | undefined): CustomVisitDetails {
    const out: CustomVisitDetails = {};
    if (!lock) return out;
    const problem = (key: string, value: unknown, allowed: string) => new Error(
        `src/custom/visit-details.ts: ${key} is ${JSON.stringify(value)}. Write ${allowed}, or leave it out for the admin to choose ` +
            '(docs/features/visit-details.html#scope).',
    );
    if (lock.scope !== undefined) {
        if (lock.scope !== 'consent' && lock.scope !== 'support') throw problem('scope', lock.scope, "'consent' or 'support'");
        out.scope = lock.scope;
    }
    if (lock.groups !== undefined) {
        const groups: unknown = lock.groups;
        if (!Array.isArray(groups) || groups.some((group) => !SUPPORT_GROUP_IDS.includes(group))) {
            throw problem('groups', groups, `a list of ${SUPPORT_GROUP_IDS.map((g) => `'${g}'`).join(', ')}`);
        }
        out.groups = SUPPORT_GROUP_IDS.filter((group) => groups.includes(group));
    }
    if (lock.placePrecision !== undefined) {
        if (!PLACE_PRECISIONS.includes(lock.placePrecision)) {
            throw problem('placePrecision', lock.placePrecision, "'country', 'region' or 'city'");
        }
        out.placePrecision = lock.placePrecision;
    }
    return out;
}

/** The stored choice with the app's lock over it. */
export function withVisitLock(stored: VisitScopeChoice, lock: CustomVisitDetails): VisitScopeChoice {
    return {
        scope: lock.scope ?? stored.scope,
        groups: lock.groups ? [...lock.groups] : stored.groups,
        precision: lock.placePrecision ?? stored.precision,
    };
}

/** Whether the app fixed anything. */
export function hasVisitLock(lock: CustomVisitDetails): boolean {
    return lock.scope !== undefined || lock.groups !== undefined || lock.placePrecision !== undefined;
}

/**
 * What Settings/site-usage must change to match the lock, as a merge write; null when it
 * already does. Compared with the raw stored values, so a lock to today's default also
 * writes it once and a later change on the page cannot drift from it.
 */
export function lockWrite(stored: Record<string, unknown> | undefined, lock: CustomVisitDetails): Record<string, unknown> | null {
    const doc = stored ?? {};
    const write: Record<string, unknown> = {};
    if (lock.scope !== undefined && doc['visitScope'] !== lock.scope) write['visitScope'] = lock.scope;
    if (lock.groups !== undefined) {
        const now = Array.isArray(doc['visitGroups']) ? doc['visitGroups'] : null;
        if (!now || now.length !== lock.groups.length || lock.groups.some((g, i) => now[i] !== g)) write['visitGroups'] = [...lock.groups];
    }
    // Only once `location` exists: while it is missing, the one-time copy of the old
    // Integrations switch has yet to run (location-lookup-copy.ts), and a lone precision
    // would make it think it had.
    const location = doc['location'] && typeof doc['location'] === 'object' ? doc['location'] as Record<string, unknown> : null;
    if (lock.placePrecision !== undefined && location && location['precision'] !== lock.placePrecision) {
        write['location'] = { precision: lock.placePrecision };
    }
    return Object.keys(write).length ? write : null;
}
