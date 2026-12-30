/**
 * A person an admin deletes can sign up again as new; one who deletes their own account
 * cannot (docs/app/account-contract.html#sign-up-again). Runs the real adminDeleteUser,
 * onUserDeleted, referrals and app hook on one in-memory store.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({
    hooks: {} as Record<string, unknown>, deleteUser: vi.fn(), emit: vi.fn(), created: new Map<string, number>(),
}));
vi.mock('../init', async () => {
    const { RacingFirestore } = await import('./helpers/racingFirestore.js');
    const db = Object.assign(new RacingFirestore(), { recursiveDelete: vi.fn() });
    return { db, owner: { deleteUser: app.deleteUser, getUser: vi.fn(async () => ({})), revokeRefreshTokens: vi.fn() }, storage: { bucket: () => ({ deleteFiles: vi.fn() }) } };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentDeleted: (_path: unknown, handler: unknown) => handler, onDocumentWrittenWithAuthContext: vi.fn() }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (...args: unknown[]) => args[args.length - 1],
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: { reason?: string }) { super(message); }
    },
}));
vi.mock('../search/auth', () => ({ requireAdmin: vi.fn() }));
vi.mock('../users/claims.js', async (actual) => ({ ...(await actual<object>()), clearArcClaims: vi.fn() }));
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins: vi.fn() }));
vi.mock('../email-core/appEvents.js', () => ({ emitAppEvent: app.emit }));
vi.mock('../dodo-payments/stopRenewal.js', () => ({ subscriptionsOf: async () => [], stopRenewal: vi.fn() }));
vi.mock('../custom/accounts.js', () => ({ get ACCOUNT_HOOKS() { return app.hooks; } }));

import type { AccountHooks, DeletedAccount } from '../app-kit/index.js';
import { resetPinPepperCache } from '../auth/accounts.js';
import { db } from '../init.js';
import { cancelReferral } from '../referrals/admin.js';
import { countReferral } from '../referrals/count.js';
import { eraseReferrals, rememberDeletedAccount } from '../referrals/erase.js';
import { codeFor, joinWithCode } from '../referrals/join.js';
import { markContactChange } from '../referrals/people.js';
import { ADMIN_DELETES, clearOldNotes } from '../users/adminDeletes.js';
import { adminDeleteUser } from '../users/adminUserAccess.js';
import { onUserDeleted } from '../users/onUserDelete.js';
import { FakeTimestamp } from './helpers/memoryFirestore.js';
import type { RacingFirestore } from './helpers/racingFirestore.js';

const mem = db as unknown as RacingFirestore;
const HOUR = 60 * 60 * 1000;
const PHONE = '+919811111111';
let clock = 0;

/** An account, made `hoursAgo`; its number and email are marked as the trigger on `users` does it. */
async function signUp(id: string, fields: Record<string, unknown> = {}, hoursAgo = 0): Promise<void> {
    const made = FakeTimestamp.fromMillis(Date.now() - hoursAgo * HOUR + ++clock);
    const data = { uid: `uid-${id}`, name: id, role: 'user', isActive: true, phone: '', email: '', createdAt: made, ...fields };
    mem.seed('users', id, data);
    mem.createTimes.set(`users/${id}`, made);
    await markContactChange(id, undefined, data);
}
const record = (id: string) => ({ ref: mem.doc('users', id), id, data: mem.read('users', id)! }) as never;
const useCode = (id: string, code: string) => joinWithCode(record(id), code).then(() => 'accepted', (err) => err.details?.reason ?? err.message);
const page = (id: string) => mem.read('referral_people', id);
const rewardsOf = (id: string) => mem.all('referral_rewards').filter(({ data }) => data['person'] === id);
const seen = () => mem.all('referral_seen');

type Event = { params: { docId: string }; time: string; data: unknown };
const run = (event: Event) => (onUserDeleted as unknown as (event: Event) => Promise<void>)(event);
/** What the trigger gets for a record, taken before it goes. */
const eventFor = async (id: string, hoursAgo = 0): Promise<Event> =>
    ({ params: { docId: id }, time: new Date(Date.now() - hoursAgo * HOUR + ++clock).toISOString(), data: await mem.doc('users', id).get() });
async function adminDeletes(id: string): Promise<Event> {
    const event = await eventFor(id);
    await (adminDeleteUser as unknown as (request: unknown) => Promise<unknown>)({ auth: { uid: 'uid-boss', token: { arccms_uid: 'boss' } }, data: { id } });
    return event;
}
/** As deleteMyAccount does it: remembered, then the record goes. */
async function selfDeletes(id: string): Promise<Event> {
    const event = await eventFor(id);
    await rememberDeletedAccount(id, mem.read('users', id)!);
    await mem.doc('users', id).delete();
    return event;
}

let told: DeletedAccount[] = [];
let code = '';
beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mem.store.clear();
    mem.createTimes.clear();
    resetPinPepperCache();
    app.deleteUser.mockReset();
    clock = 0;
    told = [];
    app.hooks = { onDeletedByAdmin: (account) => void told.push(account) } satisfies AccountHooks;
    mem.seed('Settings', 'referrals', {
        enabled: true, askAtSignUp: true, lateDays: 7, countsAt: 'project',
        rules: [{ id: '0123456789abcdef', kind: 'tell-admin', label: 'A book', unit: '', amount: 0, who: 'both', when: 'every', at: 0 }],
    });
    await signUp('boss', { role: 'admin' }, 100);
    await signUp('asha', { phone: '+919800000001' }, 90);
    code = await codeFor(record('asha'));
});

describe('deleted by an admin', () => {
    it('is new again: a code works, and the app is told the number and email on the server', async () => {
        await signUp('ravi', { phone: PHONE, email: 'ravi@example.com' }, 5);
        const event = await adminDeletes('ravi');
        await run(event);
        expect(told).toEqual([{ userDocId: 'ravi', uid: 'uid-ravi', phone: PHONE, email: 'ravi@example.com', deletedAt: new Date(event.time) }]);
        expect(JSON.stringify(app.emit.mock.calls)).not.toMatch(/98111|ravi@/);
        expect(JSON.stringify(mem.all(ADMIN_DELETES))).not.toMatch(/98111|ravi@/);
        await signUp('ravi2', { phone: PHONE, email: 'ravi@example.com' });
        expect(await useCode('ravi2', code)).toBe('accepted');
        expect(page('asha')).toMatchObject({ joined: 1 });
    });

    it('is new again even when an earlier account of theirs was deleted by themselves', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        await run(await selfDeletes('ravi'));
        await signUp('ravi2', { phone: PHONE });
        expect(await useCode('ravi2', code)).toBe('referral-not-new');
        await run(await adminDeletes('ravi2'));
        await signUp('ravi3', { phone: PHONE });
        expect(await useCode('ravi3', code)).toBe('accepted');
    });

    it('is new again when they signed up before the cleanup got to it', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        const event = await adminDeletes('ravi');
        await new Promise((resolve) => setTimeout(resolve, 5));
        clock += 100;
        await signUp('ravi2', { phone: PHONE });
        expect(await useCode('ravi2', code)).toBe('referral-not-new');
        await run(event);
        expect(told[0].phone).toBe(PHONE);
        expect(seen().find(({ data }) => data['by'] === 'ravi2')).toBeDefined();
        expect(await useCode('ravi2', code)).toBe('accepted');
        // Again, as a trigger can be: the new account's use of the number stays.
        await run(event);
        expect(seen().find(({ data }) => data['by'] === 'ravi2')).toBeDefined();
    });

    it('keeps a number that is another account\'s now, and does not name it to the app', async () => {
        await signUp('ravi', { phone: PHONE, email: 'ravi@example.com' }, 5);
        await signUp('mira', { phone: PHONE }, 3);
        await run(await adminDeletes('ravi'));
        expect(told[0]).toMatchObject({ phone: '', email: 'ravi@example.com' });
        expect(seen().filter(({ data }) => data['by'] === 'ravi')).toHaveLength(1);
        expect(await useCode('mira', code)).toBe('referral-not-new');
    });

    it('keeps a number whose first person still has an account', async () => {
        await signUp('mira', { phone: PHONE }, 9);
        mem.seed('users', 'mira', { ...mem.read('users', 'mira')!, phone: '+919822222222' });
        await signUp('ravi', { phone: PHONE }, 5);
        await run(await adminDeletes('ravi'));
        await signUp('ravi2', { phone: PHONE });
        expect(await useCode('ravi2', code)).toBe('referral-not-new');
    });
});

describe('deleted in any other way', () => {
    it('by the person: the number and email stay used, and the app is not told', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        await run(await selfDeletes('ravi'));
        expect(told).toEqual([]);
        await signUp('ravi2', { phone: PHONE });
        expect(await useCode('ravi2', code)).toBe('referral-not-new');
    });

    it('by the person, on the account they made after an admin deleted the first', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        const first = await adminDeletes('ravi');
        await run(first);
        await signUp('ravi2', { phone: PHONE });
        await run(await selfDeletes('ravi2'));
        expect(told).toHaveLength(1);
        // The admin's delete reaching the function again changes nothing either.
        await run(first);
        await signUp('ravi3', { phone: PHONE });
        expect(await useCode('ravi3', code)).toBe('referral-not-new');
    });

    it('after an admin\'s delete that was refused: no mark is left', async () => {
        await signUp('till', { phone: PHONE, by: 'app' }, 5);
        await expect(adminDeletes('till')).rejects.toMatchObject({ details: { reason: 'app-managed' } });
        await expect(adminDeletes('boss')).rejects.toMatchObject({ details: { reason: 'own-account' } });
        expect(mem.all(ADMIN_DELETES)).toEqual([]);
        await run(await selfDeletes('till'));
        expect(told).toEqual([]);
    });

    it('a later record with the same id is not the one the admin deleted', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        await run(await adminDeletes('ravi'));
        await signUp('ravi', { phone: PHONE });
        await run(await selfDeletes('ravi'));
        expect(told).toHaveLength(1);
        expect(seen().filter(({ data }) => data['by'] === 'ravi')).toHaveLength(1);
    });
});

describe('trying again', () => {
    it('tells the app until it works, still as an admin\'s delete, and names nobody in the log', async () => {
        await signUp('ravi', { phone: PHONE, email: 'ravi@example.com' }, 5);
        let left = 2;
        app.hooks = { onDeletedByAdmin: (account: DeletedAccount) => {
            if (left-- > 0) throw new Error(`no answer for ${account.phone} / ${account.email} / ${account.phone.slice(1)}`);
            told.push(account);
        } };
        const event = await adminDeletes('ravi');
        for (let i = 0; i < 2; i++) await expect(run(event)).rejects.toThrow('the app after an admin delete failed; will retry');
        expect(app.emit).not.toHaveBeenCalled();
        const logged = vi.mocked(console.error).mock.calls.flat().map(String).join('\n');
        expect(logged).toContain('no answer for [hidden]');
        expect(logged).not.toMatch(/98111|ravi@/);
        await run(event);
        expect(told).toHaveLength(1);
        expect(app.emit).toHaveBeenCalledTimes(1);
    });

    it('waits to know who deleted it, rather than guess', async () => {
        await signUp('ravi', { phone: PHONE }, 5);
        const event = await adminDeletes('ravi');
        const read = vi.spyOn(mem, 'collection').mockImplementationOnce(() => { throw new Error('busy'); });
        await expect(run(event)).rejects.toThrow('reading who deleted it');
        read.mockRestore();
        expect(told).toEqual([]);
        await run(event);
        expect(told).toHaveLength(1);
        await signUp('ravi2', { phone: PHONE });
        expect(await useCode('ravi2', code)).toBe('accepted');
    });

    it('clears only old notes', async () => {
        mem.seed(ADMIN_DELETES, 'old', { recordMadeAt: 1, at: FakeTimestamp.fromMillis(Date.now() - 8 * 24 * HOUR) });
        mem.seed(ADMIN_DELETES, 'new', { recordMadeAt: 1, at: FakeTimestamp.fromMillis(Date.now() - 24 * HOUR) });
        await clearOldNotes();
        expect(mem.all(ADMIN_DELETES).map(({ id }) => id)).toEqual(['new']);
    });
});

describe('the inviter of someone who comes back', () => {
    const invited = async (id: string, by = code) => {
        await signUp(id, { phone: PHONE });
        expect(await useCode(id, by)).toBe('accepted');
        expect(await countReferral(id)).toBe('counted');
    };

    it('has them once in the numbers and is rewarded once; the friend gets what a new friend gets', async () => {
        await invited('ravi');
        expect([page('asha'), rewardsOf('asha').length]).toMatchObject([{ joined: 1, counted: 1 }, 1]);
        const first = await adminDeletes('ravi');
        await run(first);
        await invited('ravi2');
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
        expect(rewardsOf('asha')).toHaveLength(1);
        expect(rewardsOf('ravi2')).toHaveLength(1);
        // And a third time, with the first delete arriving once more.
        await run(await adminDeletes('ravi2'));
        await run(first);
        await invited('ravi3');
        expect([page('asha'), rewardsOf('asha').length]).toMatchObject([{ joined: 1, counted: 1 }, 1]);
        // Cancelling or losing the one who came back takes nothing off the numbers.
        await cancelReferral('ravi3', 'boss');
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
    });

    it('comes back once: deleting that new account themselves makes the number used again', async () => {
        await invited('ravi');
        await run(await adminDeletes('ravi'));
        await signUp('ravi2', { phone: PHONE });
        await run(await selfDeletes('ravi2'));
        await signUp('ravi3', { phone: PHONE });
        expect(await useCode('ravi3', code)).toBe('referral-not-new');
    });

    it('also when the counted account was deleted by its person and a later one by an admin', async () => {
        await invited('ravi');
        await run(await selfDeletes('ravi'));
        await signUp('ravi2', { phone: PHONE });
        await run(await adminDeletes('ravi2'));
        await invited('ravi3');
        expect([page('asha'), rewardsOf('asha').length]).toMatchObject([{ joined: 1, counted: 1 }, 1]);
    });

    it('also when an admin had cancelled it, and never for a friend who had not counted', async () => {
        await invited('ravi');
        await cancelReferral('ravi', 'boss');
        await run(await adminDeletes('ravi'));
        await invited('ravi2');
        expect(page('asha')).toMatchObject({ joined: 0, counted: 0 });

        const other = { phone: '+919833333333' };
        await signUp('mira', other);
        await useCode('mira', code);
        await run(await adminDeletes('mira'));
        expect(page('asha')).toMatchObject({ joined: 0 });
        await signUp('mira2', other);
        await useCode('mira2', code);
        expect(await countReferral('mira2')).toBe('counted');
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
    });

    it('leaves the numbers as they are when the one who came back goes before counting', async () => {
        await invited('ravi');
        await run(await adminDeletes('ravi'));
        await signUp('ravi2', { phone: PHONE });
        await useCode('ravi2', code);
        await run(await selfDeletes('ravi2'));
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
    });

    it('someone else who invites them later is rewarded as for any new friend', async () => {
        await signUp('dev', { phone: '+919800000002' }, 80);
        const devCode = await codeFor(record('dev'));
        await invited('ravi');
        await run(await adminDeletes('ravi'));
        await invited('ravi2', devCode);
        expect([rewardsOf('asha').length, rewardsOf('dev').length]).toEqual([1, 1]);
        await run(await adminDeletes('ravi2'));
        await invited('ravi3', code);
        expect([rewardsOf('asha').length, rewardsOf('dev').length]).toEqual([1, 1]);
    });
});

it('eraseReferrals on its own treats a delete as the person\'s', async () => {
    await signUp('ravi', { phone: PHONE });
    await eraseReferrals('ravi', mem.read('users', 'ravi')!);
    expect(seen().filter(({ data }) => data['by'] === 'ravi')).toHaveLength(1);
});
