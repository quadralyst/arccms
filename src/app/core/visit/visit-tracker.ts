/**
 * Visit details in the app (specs/visit-details-spec.md, docs/features/visit-details.html).
 *
 * Records the visit that leads to a signup, for a form join and a new account alike:
 * where the visitor first came from, this visit's source, pages, visible time, scroll,
 * device, time zone and, when the site looks it up, the approximate place. It runs on
 * every page outside the admin area, started once from the root component, and keeps
 * the visitor's history in localStorage (`arc_session_data`), which arc-site.js on
 * published pages shares, with the same field names (src/shared/utils/visit-details.ts).
 *
 * Only when analytics consent allows it, by the same rule as arc-site.js: the visitor
 * accepted the site usage banner, or gave no answer on a site that shows none. Without
 * it nothing is tracked or stored, and a signup carries only the link's campaign, the
 * device's time zone and, when the site chose so (`location.withoutConsent`), the place,
 * looked up once the visitor starts a form or opens the sign-up page and kept in memory.
 *
 * A site in the support scope (Settings/site-usage.visitScope, or the app's lock in
 * src/custom/visit-details.ts; docs/features/visit-details.html#scope) tracks nothing and
 * keeps nothing in the browser, whatever the consent: a history kept before is deleted,
 * and a signup carries, for everyone, only the fields of the support groups (device,
 * connection, time, place, app build), the place looked up as without consent.
 */
import { Injectable, Injector, OnDestroy, PLATFORM_ID, effect, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { SiteUsageService } from '../../pages/admin/(settings)/site-usage/site-usage.service';
import { ILocationLookup, SITE_USAGE_STORAGE_KEY } from '../../pages/admin/(settings)/site-usage/site-usage.model';
import { canonicalZone, deviceZone } from '../time/zones';
import {
    DEFAULT_VISIT_SCOPE,
    NO_CONSENT_FIELDS,
    PLACE_FIELDS,
    VisitDetails,
    VisitScopeChoice,
    atPrecision,
    daysBetween,
    pickVisitDetails,
    scopeVisitDetails,
    sourceOf,
    trimVisitDetails,
} from '../../../shared/utils/visit-details';
import { APP_VERSION, type AppVersion } from '../version/app-version';
import { browserName, browserVersion, deviceTypeOf, isDisposableEmail, osName } from './visit-device';

/** The visitor's history across visits, shared with arc-site.js. */
export const SESSION_DATA_KEY = 'arc_session_data';
/** This visit's entry: the first page, its referrer and campaign (sessionStorage, per tab). */
export const VISIT_ENTRY_KEY = 'arc_visit_entry';
const LEGACY_RETURN_VISITOR_KEY = 'arc_return_visitor';
const LEGACY_VISIT_COUNT_KEY = 'arc_visit_count';

/** A new visit after this long without a page. */
export const VISIT_GAP_MS = 30 * 60 * 1000;
/** The place is looked up again after this long. */
export const PLACE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PLACE_TIMEOUT_MS = 5000;

const UTM_KEYS = ['source', 'medium', 'campaign', 'content', 'term'] as const;

export interface VisitPlace {
    country?: string;
    region?: string;
    city?: string;
    timezone?: string;
    at: number;
}

/** What arc_session_data holds. Older copies lack the newer fields. */
export interface SessionData {
    firstVisitTimestamp: number;
    lastVisitTimestamp: number;
    visitCount: number;
    maxScrollDepthPercent: number;
    totalTimeOnPageMs: number;
    formStartCount: number;
    pagesViewed?: number;
    firstTouch?: { source: string; medium?: string; campaign?: string; referrerUrl?: string; landingPage?: string };
    location?: VisitPlace;
}

/** What the app shares with arc-site.js on the website pages it draws. */
export interface ArcVisitDetails {
    collect(email?: string): Promise<VisitDetails>;
    signupStarted(): void;
}

/** This visit's entry, kept per tab. */
export interface VisitEntry {
    entryPage: string;
    referrerUrl?: string;
    utm: Record<string, string>;
    at: number;
}

/** The campaign tags of an address, as `utmSource` and so on. */
export function utmOf(search: string): Record<string, string> {
    const params = new URLSearchParams(search);
    const out: Record<string, string> = {};
    for (const key of UTM_KEYS) {
        const value = params.get(`utm_${key}`);
        if (value) out[`utm${key.charAt(0).toUpperCase()}${key.slice(1)}`] = value;
    }
    return out;
}

/** The place from either keyless service's answer; the IP address is left out. */
export function placeFrom(data: Record<string, unknown>, at: number): VisitPlace {
    const text = (...keys: string[]) => {
        for (const key of keys) {
            const value = data[key];
            if (typeof value === 'string' && value.trim()) return value.trim();
        }
        return undefined;
    };
    return {
        country: countryName(text('country_name', 'country')),
        region: text('region', 'region_name'),
        city: text('city'),
        timezone: text('timezone', 'time_zone'),
        at,
    };
}

/** ipinfo.io gives a two-letter code (IN) where ipapi.co gives the name: both are kept as the English name. */
export function countryName(country: string | undefined): string | undefined {
    if (!country || !/^[A-Z]{2}$/.test(country)) return country;
    try {
        return new Intl.DisplayNames(['en'], { type: 'region' }).of(country) ?? country;
    } catch {
        return country;
    }
}

/** The build for `appBuild`: "v1.2.0.25 android (533b6d02)", the version or the commit alone, or nothing. */
export function appBuildOf(version: AppVersion): string | undefined {
    const text = version.text.trim();
    const commit = version.commit.trim();
    if (text && commit) return `${text} (${commit})`;
    return text || commit || undefined;
}

export function placeUrl(provider: ILocationLookup['provider']): string {
    return provider === 'ipinfo' ? 'https://ipinfo.io/json' : 'https://ipapi.co/json/';
}

function isAdminPath(url: string): boolean {
    return /^\/admin(\/|$|\?|#)/.test(url);
}

@Injectable({ providedIn: 'root' })
export class VisitTracker implements OnDestroy {
    private readonly platformId = inject(PLATFORM_ID);
    private readonly injector = inject(Injector);
    private readonly browser = isPlatformBrowser(this.platformId);

    private tracking = false;
    private session: SessionData | null = null;
    private entry: VisitEntry | null = null;
    /** The place looked up without consent: memory only. */
    private memoryPlace: VisitPlace | null = null;
    private placeLookup: Promise<void> | null = null;
    /** A sign-up or form was started: the place is looked up once the settings allow it. */
    private placeWanted = false;
    /** The support scope deleted this browser's history this load. */
    private historyForgotten = false;

    private pageStart = 0;
    private visibleSince = 0;
    private onAdmin = false;
    private lastPage = '';
    private maxScroll = 0;
    private clickCount = 0;
    private tabSwitchCount = 0;
    private formStarted = false;
    private readonly loadedAt = Date.now();

    /** Starts watching consent; called once from the root component. Nothing happens on the server. */
    start(): void {
        if (!this.browser || this.started) return;
        this.started = true;
        // arc-site.js on a website page the app draws hands its forms' details to this
        // tracker, so a page is never counted twice (window.arcVisitDetails).
        const shared: ArcVisitDetails = { collect: (email) => this.collect(email), signupStarted: () => this.signupStarted() };
        (window as Window & { arcVisitDetails?: ArcVisitDetails }).arcVisitDetails = shared;
        this.stops.push(() => {
            const w = window as Window & { arcVisitDetails?: ArcVisitDetails };
            if (w.arcVisitDetails === shared) delete w.arcVisitDetails;
        });
        const router = this.injector.get(Router, null);
        const usage = this.siteUsage();
        if (usage) {
            effect(() => {
                usage.consent();
                usage.settingsLoaded();
                usage.bannerEnabled();
                const lookup = usage.locationLookup();
                usage.visitScope?.();
                if (this.inSupportScope()) {
                    if (this.tracking) this.stopTracking();
                    this.forgetHistory();
                } else if (this.trackingAllowed()) {
                    this.begin(location.pathname + location.search);
                    if (lookup.on) void this.lookUpPlace(lookup, true);
                } else if (this.tracking) {
                    this.stopTracking();
                }
                if (this.placeWanted) this.lookUpPlaceWithoutTracking();
            }, { injector: this.injector });
        }
        if (router) {
            const sub = router.events.subscribe((event) => {
                if (event instanceof NavigationEnd) this.onPage(event.urlAfterRedirects);
            });
            this.stops.push(() => sub.unsubscribe());
        }
    }
    private started = false;
    private readonly stops: (() => void)[] = [];

    ngOnDestroy(): void {
        this.flushTime();
        this.tracking = false;
        for (const stop of this.stops.splice(0)) stop();
    }

    /**
     * Consent was withdrawn (the visitor rejected the notice after accepting it), or the
     * site turned the notice on: tracking stops, and after a rejection the visit history
     * kept in this browser is deleted, as Google Analytics deletes its cookies.
     */
    private stopTracking(): void {
        this.tracking = false;
        this.session = null;
        this.entry = null;
        this.lastPage = '';
        this.visibleSince = 0;
        this.stopListeners?.();
        this.stopListeners = null;
        let rejected = false;
        try {
            rejected = localStorage.getItem(SITE_USAGE_STORAGE_KEY) === 'rejected';
            if (rejected) {
                localStorage.removeItem(SESSION_DATA_KEY);
                sessionStorage.removeItem(VISIT_ENTRY_KEY);
            }
        } catch {
            // storage off: nothing kept
        }
    }
    private stopListeners: (() => void) | null = null;

    /**
     * Whether this visit may be tracked. Unknown counts as no: never in the support scope,
     * nor before the settings say which scope it is, unless the app locked it.
     */
    trackingAllowed(): boolean {
        if (!this.browser) return false;
        const scopeUsage = this.siteUsage();
        if (scopeUsage && (!this.scopeKnown(scopeUsage) || this.scopeChoice().scope === 'support')) return false;
        let answer: string | null = null;
        try {
            answer = localStorage.getItem(SITE_USAGE_STORAGE_KEY);
        } catch {
            // storage off: no answer
        }
        if (answer === 'accepted') return true;
        if (answer === 'rejected') return false;
        const usage = this.siteUsage();
        return !!usage && usage.settingsLoaded() && !usage.bannerEnabled();
    }

    /**
     * The visitor started a form or opened the sign-up page: counts a form start (with
     * consent) and, when the site looks up the place without consent or in the support
     * scope, looks it up now, or once the settings arrive.
     */
    signupStarted(): void {
        if (!this.browser) return;
        if (this.tracking && !this.formStarted) {
            this.formStarted = true;
            const data = this.load();
            data.formStartCount += 1;
            this.save();
        }
        this.placeWanted = true;
        this.lookUpPlaceWithoutTracking();
    }

    /** The place for a visitor not tracked, in memory only, when the site wants it for them. */
    private lookUpPlaceWithoutTracking(): void {
        const usage = this.siteUsage();
        const lookup = usage?.locationLookup();
        if (!usage || !lookup?.on || this.tracking) return;
        const wanted = this.inSupportScope() ? this.scopeChoice().groups.includes('place') : lookup.withoutConsent;
        if (wanted) void this.lookUpPlace(lookup, false);
    }

    /** The scope is known: the app locked it, or the settings arrived. */
    private scopeKnown(usage: SiteUsageService): boolean {
        return usage.visitLock?.scope !== undefined || usage.settingsLoaded();
    }

    private scopeChoice(): VisitScopeChoice {
        return this.siteUsage()?.visitScope?.() ?? DEFAULT_VISIT_SCOPE;
    }

    /** The site keeps support details only, as far as is known now. */
    private inSupportScope(): boolean {
        const usage = this.siteUsage();
        return !!usage && this.scopeKnown(usage) && this.scopeChoice().scope === 'support';
    }

    /** The support scope keeps nothing in the browser: a history from before is deleted, once a load. */
    private forgetHistory(): void {
        if (this.historyForgotten) return;
        this.historyForgotten = true;
        this.session = null;
        this.entry = null;
        try {
            localStorage.removeItem(SESSION_DATA_KEY);
            localStorage.removeItem(LEGACY_VISIT_COUNT_KEY);
            localStorage.removeItem(LEGACY_RETURN_VISITOR_KEY);
            sessionStorage.removeItem(VISIT_ENTRY_KEY);
        } catch {
            // storage off: nothing kept
        }
    }

    /**
     * The details to send with a signup. Waits for a place lookup already under way
     * (never more than its own timeout), so a fast submit still carries the place.
     */
    async collect(email?: string): Promise<VisitDetails> {
        if (!this.browser) return {};
        if (this.placeLookup) await this.placeLookup;
        const allowed = this.tracking && this.trackingAllowed();
        const now = Date.now();
        const zone = canonicalZone(deviceZone()) ?? undefined;
        const disposable = email ? isDisposableEmail(email) : undefined;
        const choice = this.scopeChoice();

        if (this.inSupportScope()) {
            const lookup = this.siteUsage()?.locationLookup();
            const place = lookup?.on && this.memoryPlace ? pickVisitDetails(this.memoryPlace as VisitDetails, PLACE_FIELDS) : {};
            return trimVisitDetails(scopeVisitDetails({
                ...this.deviceFields(),
                deviceTimeZone: zone,
                timezoneOffset: new Date(now).getTimezoneOffset(),
                ...place,
                appBuild: appBuildOf(APP_VERSION),
                isDisposableEmail: disposable,
            }, choice)) as VisitDetails;
        }

        if (!allowed) {
            const lookup = this.siteUsage()?.locationLookup();
            const place = lookup?.on && lookup.withoutConsent && this.memoryPlace ? pickVisitDetails(this.memoryPlace as VisitDetails, PLACE_FIELDS) : {};
            const base = pickVisitDetails(
                { ...utmOf(location.search), deviceTimeZone: zone, isDisposableEmail: disposable, detailsAllowed: false },
                NO_CONSENT_FIELDS,
            );
            return trimVisitDetails(atPrecision({ ...base, ...place }, choice.precision)) as VisitDetails;
        }

        const data = this.load();
        const entry = this.entry;
        const thisPageUtm = utmOf(location.search);
        const utm = Object.keys(thisPageUtm).length ? thisPageUtm : entry?.utm ?? {};
        const place = data.location;
        const nowDate = new Date(now);
        const running = this.runningTime(now);

        return trimVisitDetails(atPrecision({
            ...utm,
            referrerUrl: entry?.referrerUrl,
            landingPage: location.href,
            entryPage: entry?.entryPage,
            queryParams: this.otherQueryParams(),
            firstSource: data.firstTouch?.source,
            firstMedium: data.firstTouch?.medium,
            firstCampaign: data.firstTouch?.campaign,
            firstReferrerUrl: data.firstTouch?.referrerUrl,
            firstLandingPage: data.firstTouch?.landingPage,
            ...this.deviceFields(),
            deviceTimeZone: zone,
            timezoneOffset: nowDate.getTimezoneOffset(),
            signupHour: nowDate.getHours(),
            signupDayOfWeek: nowDate.getDay(),
            timeOnPageMs: this.pageStart ? now - this.pageStart : undefined,
            scrollDepthPercent: this.maxScroll,
            maxScrollDepthPercent: data.maxScrollDepthPercent,
            isReturnVisitor: data.visitCount > 1,
            visitCount: data.visitCount,
            pageLoadTimestamp: this.loadedAt,
            firstVisitTimestamp: data.firstVisitTimestamp || undefined,
            lastVisitTimestamp: data.lastVisitTimestamp || undefined,
            totalTimeOnPageMs: data.totalTimeOnPageMs + running,
            formStartCount: data.formStartCount || undefined,
            clickCount: this.clickCount || undefined,
            tabSwitchCount: this.tabSwitchCount || undefined,
            pagesViewed: data.pagesViewed || undefined,
            daysToSignup: daysBetween(data.firstVisitTimestamp, now),
            country: place?.country,
            region: place?.region,
            city: place?.city,
            timezone: place?.timezone ?? zone,
            isDisposableEmail: disposable,
            detailsAllowed: true,
            appBuild: appBuildOf(APP_VERSION),
        }, choice.precision)) as VisitDetails;
    }

    /** The device, browser and connection, as both scopes send them. */
    private deviceFields(): VisitDetails {
        const ua = navigator.userAgent;
        const conn = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number } }).connection;
        return {
            deviceType: deviceTypeOf(ua),
            operatingSystem: osName(ua),
            browser: browserName(ua),
            browserVersion: browserVersion(ua) || undefined,
            screenResolution: `${screen.width}x${screen.height}`,
            viewportSize: `${innerWidth}x${innerHeight}`,
            language: navigator.language || undefined,
            connectionType: conn?.effectiveType || undefined,
            downlinkSpeed: conn?.downlink || undefined,
            prefersDarkMode: typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)').matches : undefined,
            isTouchDevice: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
            pageLoadTimeMs: this.firstPaint(),
        };
    }

    // ─── Tracking ────────────────────────────────────────────────────────────

    private begin(url: string): void {
        if (this.tracking) return;
        this.tracking = true;
        // A later switch to the support scope deletes what this tracking keeps.
        this.historyForgotten = false;
        const now = Date.now();
        const data = this.load();
        const entry = this.loadEntry();
        // A new visit only after the gap; another tab within it is the same visit, with its own entry.
        const newVisit = !data.lastVisitTimestamp || now - data.lastVisitTimestamp > VISIT_GAP_MS;
        if (newVisit) {
            data.visitCount += 1;
            if (!data.firstVisitTimestamp) data.firstVisitTimestamp = now;
        }
        if (newVisit || !entry) {
            this.entry = {
                entryPage: location.href,
                referrerUrl: document.referrer || undefined,
                utm: utmOf(location.search),
                at: now,
            };
            this.saveEntry();
        } else {
            this.entry = entry;
        }
        if (!data.firstTouch) {
            const first = this.entry!;
            data.firstTouch = {
                source: sourceOf(first.utm['utmSource'], first.referrerUrl, location.hostname),
                medium: first.utm['utmMedium'],
                campaign: first.utm['utmCampaign'],
                referrerUrl: first.referrerUrl,
                landingPage: first.entryPage,
            };
        }
        data.lastVisitTimestamp = now;
        this.maxScroll = 0;
        this.save();

        this.onPage(url);

        addEventListener('scroll', this.handleScroll, { passive: true });
        addEventListener('click', this.handleClick, { passive: true });
        document.addEventListener('visibilitychange', this.handleVisibility);
        addEventListener('pagehide', this.flushTime);
        this.stopListeners = () => {
            removeEventListener('scroll', this.handleScroll);
            removeEventListener('click', this.handleClick);
            document.removeEventListener('visibilitychange', this.handleVisibility);
            removeEventListener('pagehide', this.flushTime);
        };
        this.stops.push(() => this.stopListeners?.());
    }

    /** A page opened: counted, and its time starts, outside the admin area. */
    private onPage(url: string): void {
        if (!this.tracking || url === this.lastPage) return;
        this.lastPage = url;
        const now = Date.now();
        this.flushTime();
        this.onAdmin = isAdminPath(url);
        if (this.onAdmin) return;
        const data = this.load();
        data.pagesViewed = (data.pagesViewed ?? 0) + 1;
        data.lastVisitTimestamp = now;
        this.save();
        this.pageStart = now;
        this.visibleSince = document.visibilityState === 'hidden' ? 0 : now;
        this.maxScroll = 0;
        this.formStarted = false;
    }

    /** Time seen on screen since the last save, outside the admin area. */
    private runningTime(now: number): number {
        return this.visibleSince && !this.onAdmin ? Math.max(0, now - this.visibleSince) : 0;
    }

    private readonly flushTime = (): void => {
        if (!this.tracking) return;
        const now = Date.now();
        const running = this.runningTime(now);
        if (running) {
            const data = this.load();
            data.totalTimeOnPageMs += running;
            data.lastVisitTimestamp = now;
            this.save();
        }
        this.visibleSince = document.visibilityState === 'hidden' || this.onAdmin ? 0 : now;
    };

    private readonly handleVisibility = (): void => {
        if (document.visibilityState === 'visible') {
            this.tabSwitchCount++;
            this.visibleSince = this.onAdmin ? 0 : Date.now();
        } else {
            this.flushTime();
        }
    };

    private readonly handleScroll = (): void => {
        const top = scrollY || document.documentElement.scrollTop;
        const height = document.documentElement.scrollHeight - innerHeight;
        if (height <= 0) return;
        const percent = Math.min(100, Math.round((top / height) * 100));
        if (percent <= this.maxScroll) return;
        this.maxScroll = percent;
        const data = this.load();
        if (percent > data.maxScrollDepthPercent) {
            data.maxScrollDepthPercent = percent;
            this.save();
        }
    };

    private readonly handleClick = (): void => {
        this.clickCount++;
    };

    // ─── Place ───────────────────────────────────────────────────────────────

    /** Looks up the place once: kept in arc_session_data with consent, in memory without. */
    private lookUpPlace(lookup: ILocationLookup, store: boolean): Promise<void> {
        if (this.placeLookup) return this.placeLookup;
        const now = Date.now();
        if (store) {
            const cached = this.load().location;
            if (cached && now - cached.at < PLACE_MAX_AGE_MS) return Promise.resolve();
        } else if (this.memoryPlace) {
            return Promise.resolve();
        }
        this.placeLookup = (async () => {
            try {
                const response = await fetch(placeUrl(lookup.provider), { signal: AbortSignal.timeout(PLACE_TIMEOUT_MS) });
                if (!response.ok) return;
                const place = placeFrom(await response.json(), Date.now());
                if (store && this.tracking) {
                    this.load().location = place;
                    this.save();
                } else {
                    this.memoryPlace = place;
                }
            } catch {
                // no place: never an error
            } finally {
                this.placeLookup = null;
            }
        })();
        return this.placeLookup;
    }

    // ─── Storage ─────────────────────────────────────────────────────────────

    private load(): SessionData {
        if (this.session) return this.session;
        const fresh: SessionData = {
            firstVisitTimestamp: 0,
            lastVisitTimestamp: 0,
            visitCount: 0,
            maxScrollDepthPercent: 0,
            totalTimeOnPageMs: 0,
            formStartCount: 0,
        };
        try {
            const stored = localStorage.getItem(SESSION_DATA_KEY);
            if (stored) {
                const parsed = JSON.parse(stored);
                if (parsed && typeof parsed === 'object') {
                    this.session = { ...fresh, ...parsed };
                    return this.session!;
                }
            }
            // Older keys from before arc_session_data.
            const legacyCount = parseInt(localStorage.getItem(LEGACY_VISIT_COUNT_KEY) || '0', 10);
            const legacyReturn = localStorage.getItem(LEGACY_RETURN_VISITOR_KEY) === 'true';
            fresh.visitCount = legacyCount > 0 ? legacyCount : legacyReturn ? 1 : 0;
            if (legacyCount > 0 || legacyReturn) {
                localStorage.removeItem(LEGACY_VISIT_COUNT_KEY);
                localStorage.removeItem(LEGACY_RETURN_VISITOR_KEY);
            }
        } catch {
            // storage off: a fresh history in memory
        }
        this.session = fresh;
        return fresh;
    }

    private save(): void {
        if (!this.tracking || !this.session) return;
        try {
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify(this.session));
        } catch {
            // quota or private mode
        }
    }

    private loadEntry(): VisitEntry | null {
        try {
            const stored = sessionStorage.getItem(VISIT_ENTRY_KEY);
            const parsed = stored ? JSON.parse(stored) : null;
            return parsed && typeof parsed.entryPage === 'string' ? { utm: {}, ...parsed } : null;
        } catch {
            return null;
        }
    }

    private saveEntry(): void {
        try {
            sessionStorage.setItem(VISIT_ENTRY_KEY, JSON.stringify(this.entry));
        } catch {
            // storage off
        }
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    private otherQueryParams(): Record<string, string> | undefined {
        const out: Record<string, string> = {};
        new URLSearchParams(location.search).forEach((value, key) => {
            if (!/^utm_(source|medium|campaign|content|term)$|^ref$/.test(key)) out[key] = value;
        });
        return Object.keys(out).length ? out : undefined;
    }

    private firstPaint(): number | undefined {
        try {
            const entry = performance.getEntriesByName('first-contentful-paint')[0];
            return entry ? Math.round(entry.startTime) : undefined;
        } catch {
            return undefined;
        }
    }

    private siteUsage(): SiteUsageService | null {
        try {
            return this.injector.get(SiteUsageService);
        } catch {
            return null;
        }
    }
}
