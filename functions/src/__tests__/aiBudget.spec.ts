/**
 * The monthly AI budget for an app's functions (docs/app/ai.html#budget): aiBudget reads the
 * budget and the site month's spend as askAi checks them; setAiBudget lets only an admin
 * change it and records each change with the old and new amounts. Also allowanceUsed, as
 * the app kit exports it. On a small in-memory Firestore that knows merges and increments.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Data = Record<string, unknown>;

const h = vi.hoisted(() => {
    const docs = new Map<string, Data>();
    const merge = (target: Data, fields: Data): Data => {
        const out = { ...target };
        for (const [k, v] of Object.entries(fields)) {
            if (typeof v === 'object' && v !== null && !Array.isArray(v) && !(v as { toMillis?: unknown }).toMillis) out[k] = merge((out[k] as Data) ?? {}, v as Data);
            else out[k] = v;
        }
        return out;
    };
    let auto = 0;
    const docRef = (path: string): any => ({
        id: path.split('/').pop(),
        path,
        get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? { ...docs.get(path) } : undefined) }),
        set: async (data: Data, opts?: { merge?: boolean }) => void docs.set(path, opts?.merge ? merge(docs.get(path) ?? {}, data) : merge({}, data)),
        collection: (name: string) => collRef(`${path}/${name}`),
    });
    const collRef = (path: string): any => ({ doc: (id?: string) => docRef(`${path}/${id ?? `auto-${++auto}`}`) });
    const db = {
        collection: (name: string) => collRef(name),
        runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
            // Writes land only when the work returns, as in Firestore.
            const writes: Array<() => Promise<void>> = [];
            const out = await fn({
                get: (ref: { get: () => Promise<unknown> }) => ref.get(),
                set: (ref: { set: (d: unknown, o?: unknown) => Promise<void> }, d: unknown, o?: unknown) => void writes.push(() => ref.set(d, o)),
            });
            for (const w of writes) await w();
            return out;
        },
    };
    const claims: Record<string, Data> = {};
    const owner = { getUser: async (uid: string) => ({ uid, customClaims: claims[uid] }) };
    return { docs, db, owner, claims, zone: 'Europe/Zurich' };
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
vi.mock('firebase-functions/v2/https', () => ({
    HttpsError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));

import { AI_BUDGET_ACTIVITY, aiBudget, setAiBudget } from '../ai/budget.js';
import { allowanceUsed, checkBudget, keyId } from '../ai/limits.js';
import { forgetAiSettings, readAiSettings } from '../ai/settings.js';

const adminRequest = { auth: { uid: 'a1', token: { arccms_role: 'admin', email: 'admin@example.com' } } } as never;
const activity = () => [...h.docs.entries()].filter(([k]) => k.startsWith(`${AI_BUDGET_ACTIVITY}/`)).map(([, v]) => v);

beforeEach(() => {
    h.docs.clear();
    for (const k of Object.keys(h.claims)) delete h.claims[k];
    h.zone = 'Europe/Zurich';
    forgetAiSettings();
    vi.useRealTimers();
});

describe('aiBudget', () => {
    it('gives the budget, the site month\'s spend, what is left, and whether a live call would pass', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        // 23:30 UTC on 31 Dec is already 1 Jan in Zurich: the site's month is January.
        vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 50 } });
        h.docs.set('AiUsage/2026-12', { costUsd: 49 });
        h.docs.set('AiUsage/2027-01', { costUsd: 12.5 });
        const b = await aiBudget();
        expect(b).toEqual({ month: '2027-01', monthlyUsd: 50, spentUsd: 12.5, leftUsd: 37.5, canSpend: true, secondsToNextMonth: expect.any(Number) });
        expect(b.secondsToNextMonth).toBe(31 * 86_400 - 30 * 60);
    });

    it('agrees with the check askAi makes before a call, under, at and over the budget', async () => {
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 10 } });
        const month = (await aiBudget()).month;
        for (const cost of [0, 9.99, 10, 14]) {
            h.docs.set(`AiUsage/${month}`, { costUsd: cost });
            const b = await aiBudget();
            const check = await checkBudget(await readAiSettings());
            expect(b.canSpend).toBe(check.ok);
            expect(b.leftUsd).toBe(Math.max(0, 10 - cost));
        }
    });

    it('uses 20 USD and no spend on a new install, and a budget of 0 lets nothing through', async () => {
        expect(await aiBudget()).toMatchObject({ monthlyUsd: 20, spentUsd: 0, leftUsd: 20, canSpend: true });
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 0 } });
        forgetAiSettings();
        expect(await aiBudget()).toMatchObject({ monthlyUsd: 0, leftUsd: 0, canSpend: false });
    });

    it('drops a wrong stored budget for the default, as askAi does', async () => {
        h.docs.set('Settings/ai', { budget: { monthlyUsd: -5 } });
        expect((await aiBudget()).monthlyUsd).toBe(20);
    });
});

describe('setAiBudget', () => {
    it('sets the budget, keeps the other AI settings, and records before, after, who and when', async () => {
        h.docs.set('Settings/ai', { mode: 'live', budget: { monthlyUsd: 20 } });
        await expect(setAiBudget(adminRequest, { monthlyUsd: 75 })).resolves.toEqual({ changed: true, beforeUsd: 20, afterUsd: 75 });
        expect(h.docs.get('Settings/ai')).toMatchObject({ mode: 'live', budget: { monthlyUsd: 75 }, updatedAt: expect.anything() });
        expect(activity()).toEqual([{ beforeUsd: 20, afterUsd: 75, uid: 'a1', email: 'admin@example.com', at: expect.anything() }]);
    });

    it('takes effect at once in this instance: the next read sees it, not the cached settings', async () => {
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 20 } });
        expect((await aiBudget()).monthlyUsd).toBe(20);
        await setAiBudget(adminRequest, { monthlyUsd: 5 });
        expect((await aiBudget()).monthlyUsd).toBe(5);
        expect((await readAiSettings()).budget.monthlyUsd).toBe(5);
    });

    it('records the default as the amount before on a new install', async () => {
        await expect(setAiBudget(adminRequest, { monthlyUsd: 0 })).resolves.toEqual({ changed: true, beforeUsd: 20, afterUsd: 0 });
        expect(activity()).toEqual([expect.objectContaining({ beforeUsd: 20, afterUsd: 0 })]);
        await setAiBudget(adminRequest, { monthlyUsd: -0 });
        expect(Object.is((h.docs.get('Settings/ai')!['budget'] as Data)['monthlyUsd'], 0)).toBe(true);
    });

    it('writes and records nothing when the budget already is that amount', async () => {
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 30 }, updatedAt: 'then' });
        await expect(setAiBudget(adminRequest, { monthlyUsd: 30 })).resolves.toEqual({ changed: false, beforeUsd: 30, afterUsd: 30 });
        expect(h.docs.get('Settings/ai')).toEqual({ budget: { monthlyUsd: 30 }, updatedAt: 'then' });
        expect(activity()).toEqual([]);
    });

    it('accepts an admin by the role on the account when the token has not caught up', async () => {
        h.claims['a2'] = { arccms_role: 'admin' };
        const request = { auth: { uid: 'a2', token: {} } } as never;
        await expect(setAiBudget(request, { monthlyUsd: 40 })).resolves.toMatchObject({ changed: true, afterUsd: 40 });
        expect(activity()).toEqual([expect.objectContaining({ uid: 'a2', email: '' })]);
    });

    it('refuses anyone but an admin, changing and recording nothing', async () => {
        h.docs.set('Settings/ai', { budget: { monthlyUsd: 20 } });
        await expect(setAiBudget({ auth: undefined } as never, { monthlyUsd: 500 })).rejects.toMatchObject({ code: 'unauthenticated' });
        for (const role of ['editor', 'user', undefined]) {
            const request = { auth: { uid: 'm1', token: role ? { arccms_role: role } : {} } } as never;
            await expect(setAiBudget(request, { monthlyUsd: 500 })).rejects.toMatchObject({ code: 'permission-denied' });
        }
        expect(h.docs.get('Settings/ai')).toEqual({ budget: { monthlyUsd: 20 } });
        expect(activity()).toEqual([]);
    });

    it('refuses an amount that is not a number of 0 or more', async () => {
        for (const monthlyUsd of [-1, Number.NaN, Number.POSITIVE_INFINITY, '50', null, undefined]) {
            await expect(setAiBudget(adminRequest, { monthlyUsd } as never)).rejects.toMatchObject({ code: 'invalid-argument' });
        }
        await expect(setAiBudget(adminRequest, undefined as never)).rejects.toMatchObject({ code: 'invalid-argument' });
        expect(h.docs.has('Settings/ai')).toBe(false);
        expect(activity()).toEqual([]);
    });
});

// The app kit exports this very function (appKit.spec.ts checks it is the same one).
describe('allowanceUsed', () => {
    it('reads the units a key used today for a purpose, 0 when it used none', async () => {
        const at = new Date('2026-12-12T10:00:00Z');
        h.docs.set(`AiUsage/2026-12/days/12__menu-scan__${keyId('b1')}`, { units: 7 });
        expect(await allowanceUsed('menu-scan', 'b1', at)).toBe(7);
        expect(await allowanceUsed('menu-scan', 'b2', at)).toBe(0);
        expect(await allowanceUsed('other', 'b1', at)).toBe(0);
    });
});
