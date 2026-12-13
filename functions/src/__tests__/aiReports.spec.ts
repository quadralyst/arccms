/**
 * The read-only AI views for an app's admin pages (docs/app/ai.html#reports): aiMonthReport,
 * aiAllowanceReached and aiAllowances. The usage is written by askAi's own addToTotals and
 * consumeAllowance, so the views are checked against the counts the core keeps, on a small
 * in-memory Firestore that knows subcollections, merges, increments and equality queries.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Data = Record<string, unknown>;

const h = vi.hoisted(() => {
    const docs = new Map<string, Data>();
    const isInc = (v: unknown): v is { _increment: number } => typeof v === 'object' && v !== null && '_increment' in v;
    const merge = (target: Data, fields: Data): Data => {
        const out = { ...target };
        for (const [k, v] of Object.entries(fields)) {
            if (isInc(v)) out[k] = Number(out[k] ?? 0) + v._increment;
            else if (typeof v === 'object' && v !== null && !Array.isArray(v) && !(v as { toMillis?: unknown }).toMillis) out[k] = merge((out[k] as Data) ?? {}, v as Data);
            else out[k] = v;
        }
        return out;
    };
    const writes: string[] = [];
    let auto = 0;
    const docRef = (path: string): any => ({
        id: path.split('/').pop(),
        path,
        get: async () => ({ id: path.split('/').pop(), exists: docs.has(path), data: () => (docs.has(path) ? { ...docs.get(path) } : undefined) }),
        set: async (data: Data, opts?: { merge?: boolean }) => {
            writes.push(path);
            docs.set(path, opts?.merge ? merge(docs.get(path) ?? {}, data) : merge({}, data));
        },
        update: async (data: Data) => {
            writes.push(path);
            docs.set(path, merge(docs.get(path) ?? {}, data));
        },
        collection: (name: string) => collRef(`${path}/${name}`),
    });
    const children = (prefix: string) => [...docs.keys()].filter((k) => k.startsWith(`${prefix}/`) && !k.slice(prefix.length + 1).includes('/'));
    const queries: Array<{ path: string; filters: string[]; fields: string[] | null; max: number }> = [];
    const query = (path: string, filters: Array<[string, unknown]>, fields: string[] | null, max: number): any => ({
        where: (f: string, op: string, v: unknown) => {
            if (op !== '==') throw new Error(`the fake knows == only, not ${op}`);
            return query(path, [...filters, [f, v]], fields, max);
        },
        select: (...f: string[]) => query(path, filters, f, max),
        limit: (n: number) => query(path, filters, fields, n),
        get: async () => {
            queries.push({ path, filters: filters.map(([f]) => f), fields, max });
            const found = children(path).filter((k) => filters.every(([f, v]) => docs.get(k)![f] === v)).slice(0, max);
            return {
                docs: found.map((k) => {
                    const all = docs.get(k)!;
                    const data = fields ? Object.fromEntries(fields.filter((f) => f in all).map((f) => [f, all[f]])) : { ...all };
                    return { id: k.split('/').pop(), data: () => data };
                }),
            };
        },
    });
    const collRef = (path: string): any => ({
        doc: (id?: string) => docRef(`${path}/${id ?? `auto-${++auto}`}`),
        where: (f: string, op: string, v: unknown) => query(path, [], null, Infinity).where(f, op, v),
    });
    const db = {
        collection: (name: string) => collRef(name),
        runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
            get: (ref: { get: () => Promise<unknown> }) => ref.get(),
            set: (ref: { set: (d: unknown, o?: unknown) => Promise<void> }, d: unknown, o?: unknown) => void ref.set(d, o),
        }),
    };
    const claims: Record<string, Data> = {};
    const owner = { getUser: async (uid: string) => ({ uid, customClaims: claims[uid] }) };
    return { docs, db, owner, claims, writes, queries, zone: 'Europe/Zurich' };
});

vi.mock('../init.js', () => ({ db: h.db, owner: h.owner }));
vi.mock('firebase-admin/firestore', () => {
    class Ts {
        constructor(private ms: number) {}
        static now() { return new Ts(Date.now()); }
        toMillis() { return this.ms; }
    }
    return { Timestamp: Ts, FieldValue: { increment: (n: number) => ({ _increment: n }) } };
});
vi.mock('../shared/site-settings.js', () => ({ getLocalizationSettings: async () => ({ timeZone: h.zone }) }));
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins: async () => undefined }));
vi.mock('firebase-functions/v2/https', () => ({
    HttpsError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock('../custom/ai.js', () => ({
    AI_PURPOSES: {
        'menu-scan': { label: 'Menu scan', instruction: 'x', testAnswer: 'x', perKeyPerDay: 3, limitKeyLabel: 'member' },
        'menu-scan-guest': { label: 'Menu scan, before sign-up', instruction: 'x', testAnswer: 'x', perKeyPerDay: 50 },
        'summary': { label: 'Summary', instruction: 'x', testAnswer: 'x' },
    },
}));

import { aiAllowanceReached, aiAllowances, aiMonthReport, MAX_ALLOWANCE_RECORDS } from '../ai/reports.js';
import { consumeAllowance } from '../ai/limits.js';
import { addToTotals } from '../ai/usage.js';
import { forgetAiSettings } from '../ai/settings.js';
import type { AiCallRecord } from '../ai/records.js';

const adminRequest = { auth: { uid: 'a1', token: { arccms_role: 'admin' } } } as never;
const memberRequest = { auth: { uid: 'm1', token: { arccms_uid: 'm1' } } } as never;
const noOne = {} as never;

/** A call record as askAi writes one, with what each case changes. */
function call(over: Partial<AiCallRecord>): AiCallRecord {
    return {
        purpose: 'menu-scan', kind: 'text', outcome: 'ok', test: false, cached: false, limitKey: 'm1', units: 1,
        connection: 'c1', model: 'm', tokensIn: 10, tokensOut: 5, tokensThinking: 0, costUsd: 0.01,
        ...over,
    } as AiCallRecord;
}

const at = (iso: string) => new Date(iso);

beforeEach(() => {
    h.docs.clear();
    h.writes.length = 0;
    h.queries.length = 0;
    for (const k of Object.keys(h.claims)) delete h.claims[k];
    h.zone = 'Europe/Zurich';
    forgetAiSettings();
    vi.useRealTimers();
});

describe('aiMonthReport', () => {
    it('counts as AiUsage does: test calls apart, cache hits not calls, failures and cost by day and purpose', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('2026-12-03T10:00:00Z'));
        await addToTotals(call({ costUsd: 0.02 }), at('2026-12-01T09:00:00Z'));
        await addToTotals(call({ outcome: 'unavailable' as never, costUsd: 0 }), at('2026-12-01T10:00:00Z'));
        await addToTotals(call({ purpose: 'summary', limitKey: undefined, costUsd: 0.5, tokensIn: 100, tokensOut: 50 }), at('2026-12-03T08:00:00Z'));
        await addToTotals(call({ test: true }), at('2026-12-03T08:30:00Z'));
        await addToTotals(call({ cached: true }), at('2026-12-03T09:00:00Z'));
        await addToTotals(call({ purpose: 'menu-scan-guest', cached: true }), at('2026-12-03T09:10:00Z'));

        const r = await aiMonthReport();
        expect(r).toMatchObject({ month: '2026-12', calls: 3, failed: 1, testCalls: 1, cacheHits: 2, tokensIn: 120, tokensOut: 60 });
        expect(r.costUsd).toBeCloseTo(0.52);
        expect(r.byDay).toEqual([
            { day: '01', calls: 2, failed: 1, costUsd: 0.02 },
            { day: '02', calls: 0, failed: 0, costUsd: 0 },
            { day: '03', calls: 1, failed: 0, costUsd: 0.5 },
        ]);
        expect(r.byPurpose).toEqual([
            { purpose: 'menu-scan', calls: 2, failed: 1, costUsd: 0.02, cacheHits: 1 },
            { purpose: 'summary', calls: 1, failed: 0, costUsd: 0.5, cacheHits: 0 },
            // Only cache hits: listed, with no calls.
            { purpose: 'menu-scan-guest', calls: 0, failed: 0, costUsd: 0, cacheHits: 1 },
        ]);
    });

    it('takes the site\'s month and day: 23:30 UTC on 31 Dec is already January in Zurich', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('2026-12-31T23:30:00Z'));
        await addToTotals(call({}), at('2026-12-31T23:30:00Z'));
        const r = await aiMonthReport();
        expect(r.month).toBe('2027-01');
        expect(r.byDay).toEqual([{ day: '01', calls: 1, failed: 0, costUsd: 0.01 }]);
    });

    it('lists every day of a past month, none of a future one, and zeros for a month with no use', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('2026-12-13T10:00:00Z'));
        const feb = await aiMonthReport({ month: '2026-02' });
        expect(feb.byDay.map((d) => d.day)).toEqual(Array.from({ length: 28 }, (_, i) => String(i + 1).padStart(2, '0')));
        expect(feb).toMatchObject({ calls: 0, failed: 0, costUsd: 0, testCalls: 0, cacheHits: 0, byPurpose: [] });
        expect((await aiMonthReport({ month: '2027-01' })).byDay).toEqual([]);
    });

    it('reads a damaged month as zeros rather than passing on what is not a number', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('2026-12-02T10:00:00Z'));
        h.docs.set('AiUsage/2026-12', { calls: 'lots', costUsd: NaN, byDay: { '01': { calls: 2, costUsd: 'x' } }, byPurpose: { p: 'odd', q: { calls: 1 } } });
        const r = await aiMonthReport();
        expect(r).toMatchObject({ calls: 0, costUsd: 0 });
        expect(r.byDay[0]).toEqual({ day: '01', calls: 2, failed: 0, costUsd: 0 });
        expect(r.byPurpose).toEqual([{ purpose: 'q', calls: 1, failed: 0, costUsd: 0, cacheHits: 0 }]);
    });

    it('refuses a month that is not yyyy-mm', async () => {
        for (const month of ['2026-13', '2026-1', 'December', 202612]) {
            await expect(aiMonthReport({ month: month as never })).rejects.toThrow(/yyyy-mm/);
        }
    });

    it('only reads', async () => {
        await aiMonthReport();
        expect(h.writes).toEqual([]);
    });
});

describe('aiAllowances', () => {
    it('gives the mode and each app purpose\'s allowance as askAi counts it: the admin\'s number, else the purpose\'s own', async () => {
        h.docs.set('Settings/ai', {
            mode: 'live',
            purposes: {
                'menu-scan': { perKeyPerDay: 10 },
                'menu-scan-guest': { enabled: false },
                // An admin's number on a purpose with no allowance in the code: askAi counts none.
                'summary': { perKeyPerDay: 5 },
            },
        });
        expect(await aiAllowances()).toEqual({
            mode: 'live',
            purposes: {
                'menu-scan': { enabled: true, perKeyPerDay: 10, ownPerKeyPerDay: 3, setByAdmin: true },
                'menu-scan-guest': { enabled: false, perKeyPerDay: 50, ownPerKeyPerDay: 50, setByAdmin: false },
                'summary': { enabled: true, perKeyPerDay: null, ownPerKeyPerDay: null, setByAdmin: false },
            },
        });
    });

    it('is in test mode on a new install, with the purposes\' own allowances, and leaves Arc\'s own purposes out', async () => {
        const a = await aiAllowances();
        expect(a.mode).toBe('test');
        expect(Object.keys(a.purposes).sort()).toEqual(['menu-scan', 'menu-scan-guest', 'summary']);
        expect(a.purposes['menu-scan']).toEqual({ enabled: true, perKeyPerDay: 3, ownPerKeyPerDay: 3, setByAdmin: false });
        expect(h.writes).toEqual([]);
    });
});

describe('aiAllowanceReached', () => {
    async function use(purpose: string, key: string, units: number, perDay: number, now: Date) {
        const r = await consumeAllowance(purpose, key, units, perDay, now);
        expect(r.ok).toBe(true);
        return r as Extract<typeof r, { ok: true }>;
    }

    it('lists the keys that used all of the purpose\'s allowance today, from the records askAi counts', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = at('2026-12-13T10:00:00Z');
        vi.setSystemTime(now);
        await use('menu-scan', 'm1', 3, 3, now);
        await use('menu-scan', 'm2', 2, 3, now);
        await use('menu-scan', 'm3', 1, 3, now);
        await use('menu-scan', 'm3', 2, 3, now);
        // Another purpose, and yesterday, count for nothing here.
        await use('menu-scan-guest', 'm4', 50, 50, now);
        await use('menu-scan', 'm5', 3, 3, at('2026-12-12T10:00:00Z'));
        // Given back: a failed call before a provider answered.
        const back = await use('menu-scan', 'm6', 3, 3, now);
        await back.release();

        const r = await aiAllowanceReached(adminRequest, { purpose: 'menu-scan' });
        expect(r).toEqual({ purpose: 'menu-scan', day: '2026-12-13', perDay: 3, keys: [{ limitKey: 'm1', units: 3 }, { limitKey: 'm3', units: 3 }], capped: false });
        // Two equality filters, as Firestore answers from its own single-field indexes, and no more than the cap.
        expect(h.queries[0]).toMatchObject({ path: 'AiUsage/2026-12/days', filters: ['day', 'purpose'], fields: ['limitKey', 'units'], max: MAX_ALLOWANCE_RECORDS + 1 });
        expect(h.writes.filter((w) => !w.startsWith('AiUsage/2026-12/days/'))).toEqual([]);
    });

    it('measures against the admin\'s number when there is one, or the perDay the app passes to askAi', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = at('2026-12-13T10:00:00Z');
        vi.setSystemTime(now);
        h.docs.set('Settings/ai', { purposes: { 'menu-scan': { perKeyPerDay: 2 } } });
        await use('menu-scan', 'm1', 2, 2, now);
        await use('menu-scan', 'm2', 1, 2, now);
        expect((await aiAllowanceReached(adminRequest, { purpose: 'menu-scan' })).keys.map((k) => k.limitKey)).toEqual(['m1']);
        const own = await aiAllowanceReached(adminRequest, { purpose: 'menu-scan', perDay: 1 });
        expect(own.perDay).toBe(1);
        expect(own.keys.map((k) => k.limitKey)).toEqual(['m1', 'm2']);
    });

    it('takes the site\'s day', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        h.zone = 'Pacific/Auckland';
        const now = at('2026-12-13T20:00:00Z');
        vi.setSystemTime(now);
        await use('menu-scan', 'm1', 3, 3, now);
        expect(await aiAllowanceReached(adminRequest, { purpose: 'menu-scan' })).toMatchObject({ day: '2026-12-14', keys: [{ limitKey: 'm1', units: 3 }] });
    });

    it('answers no keys and reads nothing for a purpose with no allowance', async () => {
        expect(await aiAllowanceReached(adminRequest, { purpose: 'summary' })).toMatchObject({ purpose: 'summary', perDay: null, keys: [], capped: false });
        expect(h.queries).toEqual([]);
    });

    it('says when there were more records than it reads', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(at('2026-12-13T10:00:00Z'));
        for (let i = 0; i <= MAX_ALLOWANCE_RECORDS; i += 1) {
            h.docs.set(`AiUsage/2026-12/days/13__menu-scan__k${i}`, { purpose: 'menu-scan', limitKey: `k${i}`, day: '2026-12-13', units: 3 });
        }
        const r = await aiAllowanceReached(adminRequest, { purpose: 'menu-scan' });
        expect(r.capped).toBe(true);
        expect(r.keys).toHaveLength(MAX_ALLOWANCE_RECORDS);
    });

    it('is for admins only: by the token\'s role or the account\'s', async () => {
        await expect(aiAllowanceReached(noOne, { purpose: 'menu-scan' })).rejects.toMatchObject({ code: 'unauthenticated' });
        await expect(aiAllowanceReached(memberRequest, { purpose: 'menu-scan' })).rejects.toMatchObject({ code: 'permission-denied' });
        h.claims['m1'] = { arccms_role: 'admin' };
        await expect(aiAllowanceReached(memberRequest, { purpose: 'menu-scan' })).resolves.toMatchObject({ purpose: 'menu-scan' });
    });

    it('checks the caller before the input, and refuses a purpose the app does not have or a wrong perDay', async () => {
        await expect(aiAllowanceReached(memberRequest, { purpose: 'nope' })).rejects.toMatchObject({ code: 'permission-denied' });
        await expect(aiAllowanceReached(adminRequest, { purpose: 'nope' })).rejects.toThrow(/not one of the app's purposes/);
        await expect(aiAllowanceReached(adminRequest, { purpose: 'arc-media-image' })).rejects.toThrow(/not one of the app's purposes/);
        await expect(aiAllowanceReached(adminRequest, { purpose: 'toString' })).rejects.toThrow(/not one of the app's purposes/);
        for (const perDay of [-1, 1.5, NaN, '3']) {
            await expect(aiAllowanceReached(adminRequest, { purpose: 'menu-scan', perDay: perDay as never })).rejects.toThrow(/whole number/);
        }
    });
});
