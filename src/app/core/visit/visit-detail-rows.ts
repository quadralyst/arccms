/**
 * The rows the admin's visit details panel shows (VisitDetailsComponent), grouped as
 * in src/shared/utils/visit-details.ts: where they came from, place and time, the
 * visit, the device. A field that is missing, empty or zero where zero says nothing
 * is left out, and so is a group with no rows.
 */
import type { TranslationKey } from '../i18n/translation-keys';
import { VISIT_DETAIL_GROUPS, type VisitDetails } from '../../../shared/utils/visit-details';

export interface VisitDetailRow {
    key: string;
    label: string;
    value: string;
    icon: string;
}

export interface VisitDetailGroup {
    id: keyof typeof VISIT_DETAIL_GROUPS;
    title: string;
    rows: VisitDetailRow[];
}

type Translate = (key: TranslationKey, params?: Record<string, unknown>) => string;

const K = 'admin.visit_details.';

/** "1h 5m", "4m 10s", "12s". */
export function formatDuration(ms: number): string {
    const seconds = Math.round(ms / 1000);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

/** A long address without its scheme, cut to 60 characters. */
export function shortUrl(url: string): string {
    const plain = url.replace(/^https?:\/\//, '');
    return plain.length > 60 ? `${plain.slice(0, 57)}...` : plain;
}

/** UTC+5:30 from the browser's offset in minutes (negative east of UTC). */
export function utcOffset(minutes: number): string {
    const sign = minutes <= 0 ? '+' : '-';
    const abs = Math.abs(minutes);
    const mins = abs % 60;
    return `UTC${sign}${Math.floor(abs / 60)}${mins ? `:${String(mins).padStart(2, '0')}` : ''}`;
}

function deviceIcon(type: string): string {
    return type === 'mobile' ? 'fa-mobile-alt' : type === 'tablet' ? 'fa-tablet-alt' : 'fa-desktop';
}

export function visitDetailGroups(details: VisitDetails | null | undefined, t: Translate, lang: string): VisitDetailGroup[] {
    if (!details) return [];
    const d = details;
    const date = (ms: number) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
    const yesNo = (v: boolean) => t(v ? 'common.yes' : 'common.no');
    const label = (key: string) => t(`${K}${key}` as TranslationKey);

    const rows: Partial<Record<keyof VisitDetails, VisitDetailRow>> = {};
    const add = (field: keyof VisitDetails, key: string, value: string | undefined, icon: string) => {
        if (value === undefined || value === '') return;
        rows[field] = { key: field, label: label(key), value, icon };
    };
    const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const positive = (v: unknown) => { const n = num(v); return n !== undefined && n > 0 ? n : undefined; };
    const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);

    // Where they came from.
    add('firstSource', 'first_source', d.firstSource === 'direct' ? t(`${K}direct` as TranslationKey) : text(d.firstSource), 'fa-flag-checkered');
    add('firstMedium', 'first_medium', text(d.firstMedium), 'fa-layer-group');
    add('firstCampaign', 'first_campaign', text(d.firstCampaign), 'fa-flag');
    add('firstReferrerUrl', 'first_referrer', text(d.firstReferrerUrl) && shortUrl(d.firstReferrerUrl!), 'fa-link');
    add('firstLandingPage', 'first_landing_page', text(d.firstLandingPage) && shortUrl(d.firstLandingPage!), 'fa-door-open');
    add('utmSource', 'utm_source', text(d.utmSource), 'fa-bullhorn');
    add('utmMedium', 'utm_medium', text(d.utmMedium), 'fa-layer-group');
    add('utmCampaign', 'utm_campaign', text(d.utmCampaign), 'fa-flag');
    add('utmContent', 'utm_content', text(d.utmContent), 'fa-file-alt');
    add('utmTerm', 'utm_term', text(d.utmTerm), 'fa-search');
    add('referrerUrl', 'referrer', text(d.referrerUrl) && shortUrl(d.referrerUrl!), 'fa-link');
    add('entryPage', 'entry_page', text(d.entryPage) && shortUrl(d.entryPage!), 'fa-file');
    add('landingPage', 'landing_page', text(d.landingPage) && shortUrl(d.landingPage!), 'fa-file-signature');
    if (d.queryParams && typeof d.queryParams === 'object' && Object.keys(d.queryParams).length) {
        add('queryParams', 'query_params', Object.entries(d.queryParams).map(([k, v]) => `${k}=${v}`).join(', '), 'fa-question-circle');
    }

    // Place and time.
    add('country', 'country', text(d.country), 'fa-globe-americas');
    add('region', 'region', text(d.region), 'fa-map');
    add('city', 'city', text(d.city), 'fa-map-marker-alt');
    add('timezone', 'timezone', text(d.timezone), 'fa-clock');
    if (text(d.deviceTimeZone) && d.deviceTimeZone !== d.timezone) add('deviceTimeZone', 'device_time_zone', d.deviceTimeZone, 'fa-clock');
    if (num(d.timezoneOffset) !== undefined) add('timezoneOffset', 'utc_offset', utcOffset(d.timezoneOffset!), 'fa-globe');
    if (num(d.signupHour) !== undefined) {
        add('signupHour', 'signup_hour', new Intl.DateTimeFormat(lang, { hour: 'numeric' }).format(new Date(2024, 0, 1, d.signupHour!)), 'fa-sun');
    }
    if (num(d.signupDayOfWeek) !== undefined) {
        const day = d.signupDayOfWeek!;
        // 7 January 2024 was a Sunday, so day n of the week is 7 + n January.
        add('signupDayOfWeek', 'signup_day', day >= 0 && day <= 6
            ? new Intl.DateTimeFormat(lang, { weekday: 'long' }).format(new Date(2024, 0, 7 + day))
            : t(`${K}unknown` as TranslationKey), 'fa-calendar-day');
    }

    // The visit.
    if (positive(d.visitCount) !== undefined) add('visitCount', 'visits', String(d.visitCount), 'fa-redo');
    if (bool(d.isReturnVisitor) !== undefined) add('isReturnVisitor', 'visitor_type', t(`${K}${d.isReturnVisitor ? 'returning' : 'new_visitor'}` as TranslationKey), 'fa-user');
    if (positive(d.pagesViewed) !== undefined) add('pagesViewed', 'pages_viewed', String(d.pagesViewed), 'fa-copy');
    if (positive(d.totalTimeOnPageMs) !== undefined) add('totalTimeOnPageMs', 'time_on_site', formatDuration(d.totalTimeOnPageMs!), 'fa-hourglass-half');
    if (positive(d.timeOnPageMs) !== undefined) add('timeOnPageMs', 'time_on_page', formatDuration(d.timeOnPageMs!), 'fa-clock');
    if (num(d.daysToSignup) !== undefined) add('daysToSignup', 'days_to_signup', String(d.daysToSignup), 'fa-calendar');
    if (positive(d.firstVisitTimestamp) !== undefined) add('firstVisitTimestamp', 'first_visit', date(d.firstVisitTimestamp!), 'fa-calendar-plus');
    if (positive(d.lastVisitTimestamp) !== undefined) add('lastVisitTimestamp', 'last_visit', date(d.lastVisitTimestamp!), 'fa-calendar-check');
    if (num(d.scrollDepthPercent) !== undefined) add('scrollDepthPercent', 'scroll_depth', `${d.scrollDepthPercent}%`, 'fa-arrows-alt-v');
    if (num(d.maxScrollDepthPercent) !== undefined) add('maxScrollDepthPercent', 'max_scroll_depth', `${d.maxScrollDepthPercent}%`, 'fa-arrows-alt-v');
    if (positive(d.formStartCount) !== undefined) add('formStartCount', 'form_starts', String(d.formStartCount), 'fa-hand-pointer');
    if (positive(d.clickCount) !== undefined) add('clickCount', 'clicks', String(d.clickCount), 'fa-mouse-pointer');
    if (positive(d.tabSwitchCount) !== undefined) add('tabSwitchCount', 'tab_switches', String(d.tabSwitchCount), 'fa-exchange-alt');

    // Device.
    if (d.deviceType === 'desktop' || d.deviceType === 'mobile' || d.deviceType === 'tablet') {
        add('deviceType', 'device', t(`${K}device_${d.deviceType}` as TranslationKey), deviceIcon(d.deviceType));
    }
    add('operatingSystem', 'os', text(d.operatingSystem), 'fa-desktop');
    add('browser', 'browser', text(d.browser) && `${d.browser}${d.browserVersion ? ` ${d.browserVersion}` : ''}`, 'fa-globe');
    add('screenResolution', 'screen', text(d.screenResolution), 'fa-expand');
    add('viewportSize', 'viewport', text(d.viewportSize), 'fa-window-maximize');
    add('language', 'language', text(d.language), 'fa-language');
    add('connectionType', 'connection', text(d.connectionType), 'fa-wifi');
    if (num(d.downlinkSpeed) !== undefined) add('downlinkSpeed', 'download_speed', `${d.downlinkSpeed} Mbps`, 'fa-tachometer-alt');
    if (bool(d.prefersDarkMode) !== undefined) add('prefersDarkMode', 'dark_mode', yesNo(d.prefersDarkMode!), 'fa-moon');
    if (bool(d.isTouchDevice) !== undefined) add('isTouchDevice', 'touch_device', yesNo(d.isTouchDevice!), 'fa-hand-pointer');
    if (positive(d.pageLoadTimeMs) !== undefined) add('pageLoadTimeMs', 'page_load', `${d.pageLoadTimeMs} ms`, 'fa-stopwatch');

    // Other.
    if (d.signupMethod && ['form', 'email', 'email-pin', 'phone', 'google'].includes(d.signupMethod)) {
        add('signupMethod', 'method', t(`${K}method_${d.signupMethod.replace('-', '_')}` as TranslationKey), 'fa-right-to-bracket');
    }
    add('appBuild', 'app_build', text(d.appBuild), 'fa-code-branch');
    if (bool(d.isDisposableEmail) !== undefined) {
        add('isDisposableEmail', 'email_type', t(`${K}${d.isDisposableEmail ? 'email_disposable' : 'email_valid'}` as TranslationKey),
            d.isDisposableEmail ? 'fa-exclamation-triangle' : 'fa-check-circle');
    }

    const titles: Record<keyof typeof VISIT_DETAIL_GROUPS, string> = {
        source: 'group_source', place: 'group_place', visit: 'group_visit', device: 'group_device', other: 'group_other',
    };
    return (Object.keys(VISIT_DETAIL_GROUPS) as (keyof typeof VISIT_DETAIL_GROUPS)[])
        .map((id) => ({
            id,
            title: label(titles[id]),
            rows: (VISIT_DETAIL_GROUPS[id] as readonly (keyof VisitDetails)[]).map((field) => rows[field]).filter((row): row is VisitDetailRow => !!row),
        }))
        .filter((group) => group.rows.length > 0);
}
