/**
 * Visit details: what Arc CMS records about the visit that led to a signup, for a
 * form join and for a new account alike (specs/visit-details-spec.md).
 *
 * One field list, one trim. The browser collectors (VisitTracker in the app,
 * arc-site.js on published pages) send these names; the server keeps them through
 * trimVisitDetails; the admin panel shows them in the groups below.
 *
 * Mirror of src/shared/utils/visit-details.ts, which is the source of truth: the Cloud
 * Functions build cannot import from src/. A parity spec runs the same input through
 * both, so a change here without one there fails the suite.
 */

/** How the person signed up. Set by the server, never taken from the browser. */
export type SignupMethod = 'form' | 'email' | 'email-pin' | 'phone' | 'google';

export interface VisitDetails {
    // This visit's source: the page signed up on.
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmContent?: string;
    utmTerm?: string;
    referrerUrl?: string;
    /** The page signed up on. */
    landingPage?: string;
    /** The first page of this visit. */
    entryPage?: string;
    queryParams?: Record<string, string>;

    // The first visit's source, saved on arrival.
    firstSource?: string;
    firstMedium?: string;
    firstCampaign?: string;
    firstReferrerUrl?: string;
    firstLandingPage?: string;

    // Device.
    deviceType?: 'desktop' | 'mobile' | 'tablet';
    operatingSystem?: string;
    browser?: string;
    browserVersion?: string;
    screenResolution?: string;
    language?: string;
    connectionType?: string;
    downlinkSpeed?: number;
    prefersDarkMode?: boolean;
    viewportSize?: string;
    isTouchDevice?: boolean;
    pageLoadTimeMs?: number;

    // Time.
    /** The device's IANA zone, such as Asia/Kolkata. */
    deviceTimeZone?: string;
    timezoneOffset?: number;
    signupHour?: number;
    signupDayOfWeek?: number;

    // The visit.
    timeOnPageMs?: number;
    scrollDepthPercent?: number;
    isReturnVisitor?: boolean;
    visitCount?: number;
    pageLoadTimestamp?: number;
    firstVisitTimestamp?: number;
    lastVisitTimestamp?: number;
    /** Visible time on every page of the site, all visits together. */
    totalTimeOnPageMs?: number;
    maxScrollDepthPercent?: number;
    formStartCount?: number;
    clickCount?: number;
    tabSwitchCount?: number;
    pagesViewed?: number;
    daysToSignup?: number;

    // Place, from the keyless lookup by IP address (the address itself is never kept).
    country?: string;
    region?: string;
    city?: string;
    /** The place's zone from the lookup, else the device's. */
    timezone?: string;
    /** Old form records only: never filled. */
    ipAddress?: string;

    // Quality and consent.
    isDisposableEmail?: boolean;
    /** Whether the visitor allowed visit details (analytics consent). */
    detailsAllowed?: boolean;
    signupMethod?: SignupMethod;
    /** The app build the person was on, such as "v1.2.0.25 android (533b6d02)". */
    appBuild?: string;
    /** 'support' on a record kept in the support scope; set by the server, never taken from the browser. */
    visitScope?: VisitScope;
}

/** Old name, kept so form code and old records read as before. */
export type ISignupMetadata = VisitDetails;

/** The groups the admin panel shows, in order, with the fields of each. */
export const VISIT_DETAIL_GROUPS = {
    source: [
        'firstSource', 'firstMedium', 'firstCampaign', 'firstReferrerUrl', 'firstLandingPage',
        'utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm', 'referrerUrl', 'entryPage', 'landingPage', 'queryParams',
    ],
    place: ['country', 'region', 'city', 'timezone', 'deviceTimeZone', 'timezoneOffset', 'signupHour', 'signupDayOfWeek'],
    visit: [
        'visitCount', 'isReturnVisitor', 'pagesViewed', 'totalTimeOnPageMs', 'timeOnPageMs', 'daysToSignup',
        'firstVisitTimestamp', 'lastVisitTimestamp', 'pageLoadTimestamp', 'scrollDepthPercent', 'maxScrollDepthPercent',
        'formStartCount', 'clickCount', 'tabSwitchCount',
    ],
    device: [
        'deviceType', 'operatingSystem', 'browser', 'browserVersion', 'screenResolution', 'viewportSize', 'language',
        'connectionType', 'downlinkSpeed', 'prefersDarkMode', 'isTouchDevice', 'pageLoadTimeMs',
    ],
    other: ['signupMethod', 'appBuild', 'detailsAllowed', 'isDisposableEmail', 'ipAddress', 'visitScope'],
} as const satisfies Record<string, readonly (keyof VisitDetails)[]>;

/** Every field name, from the groups. */
export const VISIT_DETAIL_FIELDS: readonly (keyof VisitDetails)[] = Object.values(VISIT_DETAIL_GROUPS).flat();

/** What a visitor without consent still sends: the link's campaign and nothing of the visit. */
export const NO_CONSENT_FIELDS: readonly (keyof VisitDetails)[] = [
    'utmSource', 'utmMedium', 'utmCampaign', 'utmContent', 'utmTerm',
    'deviceTimeZone', 'isDisposableEmail', 'detailsAllowed',
];

/** The place fields a site may look up without consent, when it chose to (VD-D19). */
export const PLACE_FIELDS: readonly (keyof VisitDetails)[] = ['country', 'region', 'city', 'timezone'];

// ─── Scope (Settings/site-usage.visitScope, docs/features/visit-details.html#scope) ───

/**
 * How much a site records. 'consent' (missing means this): the whole visit, as analytics
 * consent allows. 'support': nothing tracked and nothing kept in the browser; at signup
 * only, for everyone, the fields of the chosen support groups, to debug and help people.
 */
export type VisitScope = 'consent' | 'support';

/** How exact the looked-up place is: the country, the country and region, or the city too. */
export type PlacePrecision = 'country' | 'region' | 'city';

export const PLACE_PRECISIONS: readonly PlacePrecision[] = ['country', 'region', 'city'];

/** The groups of fields a support record may keep, each on unless the site turns it off. */
export const SUPPORT_GROUPS = {
    device: [
        'deviceType', 'operatingSystem', 'browser', 'browserVersion', 'screenResolution', 'viewportSize', 'language',
        'isTouchDevice', 'prefersDarkMode',
    ],
    connection: ['connectionType', 'downlinkSpeed', 'pageLoadTimeMs'],
    time: ['deviceTimeZone', 'timezoneOffset'],
    place: ['country', 'region', 'city', 'timezone'],
    app: ['appBuild'],
} as const satisfies Record<string, readonly (keyof VisitDetails)[]>;

export type SupportGroup = keyof typeof SUPPORT_GROUPS;

export const SUPPORT_GROUP_IDS = Object.keys(SUPPORT_GROUPS) as SupportGroup[];

/** What a support record keeps whatever the groups: the throwaway-address flag of a form join. */
export const SUPPORT_ALWAYS: readonly (keyof VisitDetails)[] = ['isDisposableEmail'];

/** A site's choice, as read from Settings/site-usage. */
export interface VisitScopeChoice {
    scope: VisitScope;
    /** The support groups kept; only read in the support scope. */
    groups: SupportGroup[];
    /** How exact the place is, in either scope. */
    precision: PlacePrecision;
}

/** Today's behaviour: the whole visit as consent allows, the place to the city. */
export const DEFAULT_VISIT_SCOPE: VisitScopeChoice = { scope: 'consent', groups: [...SUPPORT_GROUP_IDS], precision: 'city' };

/** The support groups of a stored value: every group when missing or not a list, unknown names dropped. */
export function readSupportGroups(value: unknown): SupportGroup[] {
    if (!Array.isArray(value)) return [...SUPPORT_GROUP_IDS];
    return SUPPORT_GROUP_IDS.filter((group) => value.includes(group));
}

export function readPlacePrecision(value: unknown): PlacePrecision {
    return PLACE_PRECISIONS.includes(value as PlacePrecision) ? value as PlacePrecision : 'city';
}

/**
 * The scope a Settings/site-usage document sets: `visitScope`, `visitGroups` and
 * `location.precision`. Anything missing or unknown reads as today's behaviour.
 */
export function readVisitScope(settings: unknown): VisitScopeChoice {
    const doc = isPlainObject(settings) ? settings : {};
    const location = isPlainObject(doc['location']) ? doc['location'] : {};
    return {
        scope: doc['visitScope'] === 'support' ? 'support' : 'consent',
        groups: readSupportGroups(doc['visitGroups']),
        precision: readPlacePrecision(location['precision']),
    };
}

/** The fields a support record keeps with these groups. */
export function supportFields(groups: readonly SupportGroup[]): (keyof VisitDetails)[] {
    return [...SUPPORT_ALWAYS, ...SUPPORT_GROUP_IDS.filter((group) => groups.includes(group)).flatMap((group) => SUPPORT_GROUPS[group])];
}

/** The place cut to the precision: no city below 'city', no region at 'country'. */
export function atPrecision<T extends Record<string, unknown>>(details: T, precision: PlacePrecision): T {
    if (precision === 'city') return details;
    const out: Record<string, unknown> = { ...details };
    delete out['city'];
    if (precision === 'country') delete out['region'];
    return out as T;
}

/**
 * Details cut to a site's scope, by the browser before sending and by the server before
 * keeping, so a browser that sends more than its scope allows still has it dropped. The
 * consent scope keeps every field; either scope cuts the place to the precision.
 */
export function scopeVisitDetails<T extends Record<string, unknown>>(details: T, choice: VisitScopeChoice): T {
    const kept = choice.scope === 'support'
        ? pickVisitDetails(details as VisitDetails, supportFields(choice.groups)) as Record<string, unknown>
        : details;
    return atPrecision(kept, choice.precision) as T;
}

/** Caps: keys kept, key length, string length, and the nested query parameters. */
export const MAX_META_KEYS = 60;
export const MAX_META_KEY = 64;
export const MAX_META_VALUE = 500;
export const MAX_META_PARAMS = 20;
export const MAX_META_PARAM = 200;

export type VisitDetailValue = string | number | boolean | Record<string, string>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The details a page sent, trimmed to the caps: anything else is dropped, never refused,
 * because the page gathered them and a long referrer must never cost a signup.
 */
export function trimVisitDetails(value: unknown): Record<string, VisitDetailValue> {
    if (!isPlainObject(value)) return {};
    const out: Record<string, VisitDetailValue> = {};
    let kept = 0;
    for (const [key, field] of Object.entries(value)) {
        if (kept >= MAX_META_KEYS) break;
        if (!key || key.length > MAX_META_KEY || /^__.*__$/.test(key)) continue;
        if (typeof field === 'string') {
            out[key] = field.slice(0, MAX_META_VALUE);
        } else if ((typeof field === 'number' && Number.isFinite(field)) || typeof field === 'boolean') {
            out[key] = field;
        } else if (isPlainObject(field)) {
            // queryParams: one level of text.
            const params: Record<string, string> = {};
            for (const [name, param] of Object.entries(field).slice(0, MAX_META_PARAMS)) {
                if (name && name.length <= MAX_META_KEY && !/^__.*__$/.test(name) && typeof param === 'string') {
                    params[name] = param.slice(0, MAX_META_PARAM);
                }
            }
            out[key] = params;
        } else {
            continue;
        }
        kept++;
    }
    return out;
}

/** Only the named fields of a set of details, the others left out. */
export function pickVisitDetails(details: VisitDetails, fields: readonly (keyof VisitDetails)[]): VisitDetails {
    const out: Record<string, unknown> = {};
    for (const field of fields) {
        if (details[field] !== undefined) out[field] = details[field];
    }
    return out as VisitDetails;
}

/** Whole days from the first visit to now; undefined without a first visit. */
export function daysBetween(firstVisit: number | undefined, now: number): number | undefined {
    if (!firstVisit || firstVisit > now) return undefined;
    return Math.floor((now - firstVisit) / 86_400_000);
}

/** The source of a visit for the first-visit fields: the campaign, else the referring site, else direct. */
export function sourceOf(utmSource: string | undefined, referrer: string | undefined, ownHost: string): string {
    if (utmSource) return utmSource;
    if (referrer) {
        try {
            const host = new URL(referrer).hostname;
            if (host && host !== ownHost) return host;
        } catch {
            // not a URL: direct
        }
    }
    return 'direct';
}
