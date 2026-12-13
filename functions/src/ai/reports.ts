/**
 * Read-only views of AI use for an app's own admin pages (docs/app/ai.html#reports): the
 * month's totals by day and by purpose, the keys that used all of a purpose's daily
 * allowance today, and the mode with each purpose's allowance. They read what askAi already
 * keeps (`AiUsage`, Settings/ai) and write nothing, so the counts are the ones Settings, AI
 * shows: a test call is only counted as one, a hit in Arc's cache is not a call, and a long
 * job is added when it ends, so one still running is no failure.
 */
import { db } from '../init.js';
import { requireAdmin } from '../search/auth.js';
import { AI_PURPOSES } from '../custom/ai.js';
import { AI_USAGE, currentSiteDay } from './limits.js';
import { purposeSettings, readAiSettings, type AiMode } from './settings.js';
import type { CallableRequest } from 'firebase-functions/v2/https';

/** The most day records aiAllowanceReached reads for one purpose; past it the answer says `capped`. */
export const MAX_ALLOWANCE_RECORDS = 10_000;

export interface AiDayTotals {
    /** `01` to `31`, the site's day of the month. */
    day: string;
    calls: number;
    failed: number;
    costUsd: number;
}

export interface AiPurposeTotals {
    purpose: string;
    calls: number;
    failed: number;
    costUsd: number;
    /** Answered from Arc's cache: kept apart, never in `calls`. */
    cacheHits: number;
}

export interface AiMonthReport {
    /** `2026-12`, a month of the site's time zone. */
    month: string;
    /** Live calls: not test calls, not cache hits. */
    calls: number;
    /** Live calls that did not answer `ok`. */
    failed: number;
    costUsd: number;
    tokensIn: number;
    tokensOut: number;
    /** Calls made in test mode: counted only, they cost nothing. */
    testCalls: number;
    cacheHits: number;
    /** Every day of the month so far (all of a past month, none of a future one), oldest first, 0 on a day with no call. */
    byDay: AiDayTotals[];
    /** Each purpose with a call or a cache hit this month, the most calls first. */
    byPurpose: AiPurposeTotals[];
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

function num(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function obj(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The days of `month` to list when the site's month now is `current` and its day `today`. */
function daysOf(month: string, current: string, today: string): string[] {
    if (month > current) return [];
    const [y, m] = month.split('-').map(Number);
    const last = month === current ? Number(today) : new Date(Date.UTC(y, m, 0)).getUTCDate();
    return Array.from({ length: last }, (_, i) => String(i + 1).padStart(2, '0'));
}

/**
 * A month's AI use, the site's month now when `month` is left out: the totals, each day's
 * and each purpose's calls, failures and cost, from `AiUsage/{month}` as askAi counts them.
 */
export async function aiMonthReport(options: { month?: string } = {}): Promise<AiMonthReport> {
    if (options?.month !== undefined && (typeof options.month !== 'string' || !MONTH.test(options.month))) {
        throw new Error('aiMonthReport: month is yyyy-mm, such as 2026-10.');
    }
    const now = await currentSiteDay();
    const month = options?.month ?? now.month;
    const data = (await db.collection(AI_USAGE).doc(month).get()).data() ?? {};
    const byDay = obj(data['byDay']);
    return {
        month,
        calls: num(data['calls']),
        failed: num(data['failed']),
        costUsd: num(data['costUsd']),
        tokensIn: num(data['tokensIn']),
        tokensOut: num(data['tokensOut']),
        testCalls: num(data['testCalls']),
        cacheHits: num(data['cacheHits']),
        byDay: daysOf(month, now.month, now.day).map((day) => {
            const t = obj(byDay[day]);
            return { day, calls: num(t['calls']), failed: num(t['failed']), costUsd: num(t['costUsd']) };
        }),
        byPurpose: Object.entries(obj(data['byPurpose']))
            .map(([purpose, raw]) => {
                const t = obj(raw);
                return { purpose, calls: num(t['calls']), failed: num(t['failed']), costUsd: num(t['costUsd']), cacheHits: num(t['cacheHits']) };
            })
            .filter((p) => p.calls > 0 || p.cacheHits > 0)
            .sort((a, b) => b.calls - a.calls || a.purpose.localeCompare(b.purpose)),
    };
}

export interface AiPurposeAllowance {
    /** Whether the purpose is on in Settings, AI: a call to one that is off answers `off`. */
    enabled: boolean;
    /** The allowance per key a day askAi counts against: the admin's number, else the purpose's own; null: none. */
    perKeyPerDay: number | null;
    /** The purpose's own `perKeyPerDay` in functions/src/custom/ai.ts; null: none. */
    ownPerKeyPerDay: number | null;
    /** Whether the admin's number in Settings, AI replaces the purpose's own. */
    setByAdmin: boolean;
}

export interface AiAllowances {
    /** `test`: no provider is called and nothing is spent (calls still count against allowances); `live`: real calls. */
    mode: AiMode;
    /** Each of the app's purposes, by id. */
    purposes: Record<string, AiPurposeAllowance>;
}

/**
 * The AI mode and, for each of the app's purposes, whether it is on and its daily allowance
 * per key, as askAi reads them: at most every 15 seconds per instance. A call's own `perDay`
 * replaces the allowance for that call only, so it is not here.
 */
export async function aiAllowances(): Promise<AiAllowances> {
    const settings = await readAiSettings();
    const purposes: Record<string, AiPurposeAllowance> = {};
    for (const [id, purpose] of Object.entries(AI_PURPOSES)) {
        const ps = purposeSettings(settings, id);
        const own = purpose.perKeyPerDay ?? null;
        // As askAi: the admin's number counts only for a purpose that has an allowance in the code.
        const setByAdmin = own !== null && ps.perKeyPerDay !== null;
        purposes[id] = { enabled: ps.enabled, perKeyPerDay: own === null ? null : ps.perKeyPerDay ?? own, ownPerKeyPerDay: own, setByAdmin };
    }
    return { mode: settings.mode, purposes };
}

export interface AiAllowanceReached {
    purpose: string;
    /** `2026-12-13`, the site's day. */
    day: string;
    /** The allowance the keys were measured against; null when the purpose has none and none was passed. */
    perDay: number | null;
    /** The keys that used all of it today, most units first. */
    keys: Array<{ limitKey: string; units: number }>;
    /** More than MAX_ALLOWANCE_RECORDS keys used the purpose today: `keys` holds those read. */
    capped: boolean;
}

/**
 * The keys, such as members, that have used all of a purpose's daily allowance today. For an
 * admin only, from the app's own callable: pass its request. Throws `unauthenticated` or
 * `permission-denied` unless the caller is an admin. The allowance is the purpose's, as
 * aiAllowances gives it, unless `perDay` gives the one your calls pass to askAi.
 */
export async function aiAllowanceReached(request: CallableRequest, input: { purpose: string; perDay?: number }): Promise<AiAllowanceReached> {
    await requireAdmin(request);
    const purpose = input?.purpose;
    if (typeof purpose !== 'string' || !Object.prototype.hasOwnProperty.call(AI_PURPOSES, purpose)) {
        throw new Error(`aiAllowanceReached: "${String(purpose)}" is not one of the app's purposes in functions/src/custom/ai.ts.`);
    }
    const given = input.perDay;
    if (given !== undefined && (typeof given !== 'number' || !Number.isInteger(given) || given < 0)) {
        throw new Error('aiAllowanceReached: perDay is a whole number of 0 or more.');
    }
    const [now, allowances] = await Promise.all([currentSiteDay(), given === undefined ? aiAllowances() : Promise.resolve(null)]);
    const day = `${now.month}-${now.day}`;
    const perDay = given ?? allowances?.purposes[purpose]?.perKeyPerDay ?? null;
    if (perDay === null) return { purpose, day, perDay, keys: [], capped: false };

    const snap = await db.collection(AI_USAGE).doc(now.month).collection('days')
        .where('day', '==', day)
        .where('purpose', '==', purpose)
        .select('limitKey', 'units')
        .limit(MAX_ALLOWANCE_RECORDS + 1)
        .get();
    const docs = snap.docs.slice(0, MAX_ALLOWANCE_RECORDS);
    const keys = docs
        .map((d) => d.data())
        .map((d) => ({ limitKey: typeof d['limitKey'] === 'string' ? d['limitKey'] : '', units: num(d['units']) }))
        .filter((k) => k.limitKey && k.units > 0 && k.units >= perDay)
        .sort((a, b) => b.units - a.units || a.limitKey.localeCompare(b.limitKey));
    return { purpose, day, perDay, keys, capped: snap.docs.length > MAX_ALLOWANCE_RECORDS };
}
