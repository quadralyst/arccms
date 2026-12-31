/**
 * Referrals (docs/app/referrals.html), as a sample project uses them: it registers a reward
 * for every friend and another at three friends. Each is given exactly once, whatever is
 * retried, fails or happens at the same moment. The store is one whose transactions race.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { RacingFirestore } = await import('./helpers/racingFirestore.js');
    return { db: new RacingFirestore(), owner: { getUser: vi.fn() } };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: { reason?: string }) {
            super(message);
        }
    },
}));
const { notifyAdmins } = vi.hoisted(() => ({ notifyAdmins: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins }));

/** The sample project: its days are added through the transaction, its parcels are sent outside it. */
const project = vi.hoisted(() => ({
    failNext: 0,
    parcels: [] as string[],
    hooks: {} as Record<string, unknown>,
}));
vi.mock('../custom/referrals.js', () => ({ get REFERRAL_HOOKS() { return project.hooks; } }));

import { countReferral, rewardId } from '../referrals/count.js';
import { cleanCode, codeFor, newCode } from '../referrals/join.js';
import { checkKinds } from '../referrals/kinds.js';
import { accountSince, markContactChange } from '../referrals/people.js';
import { oneInbox } from '../shared/one-inbox.js';
import { settleReward, RETRY_MINUTES } from '../referrals/settle.js';
import { settleReferralRewards } from '../referrals/task.js';
import { eraseReferrals } from '../referrals/erase.js';
import { cancelReferral, checkReferralCode, myReferralCode, referralSetup, saveReferralSettings, settleReferralReward, useReferralCode } from '../referrals/callables.js';
import type { ReferralHooks, ReferralReward } from '../app-kit/index.js';
import { db } from '../init.js';
import { resetPinPepperCache } from '../auth/accounts.js';
import { FakeTimestamp } from './helpers/memoryFirestore.js';
import type { RacingFirestore } from './helpers/racingFirestore.js';

const mem = db as unknown as RacingFirestore;
const DAY = 24 * 60 * 60 * 1000;

const call = (fn: unknown, uid: string | null, data: Record<string, unknown> = {}, token: Record<string, unknown> = {}) =>
    (fn as (request: unknown) => Promise<any>)({ data, auth: uid ? { uid, token } : undefined, rawRequest: { ip: '10.0.0.1', headers: {} } });
const admin = (fn: unknown, data: Record<string, unknown> = {}) => call(fn, 'admin', data, { arccms_role: 'admin' });
const reasonOf = (work: Promise<unknown>) => work.then(() => 'accepted', (err) => err.details?.reason ?? err.message);

let nextPhone = 0;
/** An account, `days` old. Its record id is `<name>-doc`. */
function person(name: string, { days = 0, ...fields }: { days?: number } & Record<string, unknown> = {}) {
    mem.seed('users', `${name}-doc`, {
        uid: name, name, role: 'user', isActive: true, phone: `+9198000${String(++nextPhone).padStart(5, '0')}`, email: '',
        createdAt: FakeTimestamp.fromMillis(Date.now() - days * DAY - 1000 + nextPhone), ...fields,
    });
}
const codeOf = async (name: string): Promise<string> => (await call(myReferralCode, name)).code;
/** New people who came with this person's code. */
async function join(inviter: string, ...friends: string[]) {
    const code = await codeOf(inviter);
    for (const friend of friends) {
        person(friend);
        await call(useReferralCode, friend, { code });
    }
}
const page = (name: string) => (mem.read('referral_people', `${name}-doc`) ?? {}) as Record<string, any>;
const days = (name: string) => Number(mem.read('sample_days', `${name}-doc`)?.['days'] ?? 0);
const rewards = () => mem.all('referral_rewards').map((r) => ({ id: r.id, ...(r.data as Record<string, any>) })) as Array<Record<string, any>>;

const EVERY = { kind: 'days', amount: 5, who: 'both', when: 'every' };
const AT_THREE = { kind: 'parcel', who: 'inviter', when: 'at', at: 3 };
const save = (settings: Record<string, unknown> = {}) => admin(saveReferralSettings, { enabled: true, countsAt: 'project', rules: [EVERY, AT_THREE], ...settings });

beforeEach(async () => {
    mem.store.clear();
    mem.restarts = 0;
    resetPinPepperCache();
    vi.clearAllMocks();
    project.failNext = 0;
    project.parcels = [];
    const maybeFail = () => {
        if (project.failNext > 0) {
            project.failNext--;
            throw new Error('the shop is closed');
        }
    };
    project.hooks = {
        countsWhen: 'they place their first order',
        kinds: [
            {
                id: 'days', label: { en: 'Free days', hi: 'मुफ़्त दिन' }, unit: 'days', maxAmount: 60,
                grant: async (reward: ReferralReward, tx: any) => {
                    maybeFail();
                    const ref = mem.collection('sample_days').doc(reward.userDocId);
                    const had = (await tx.get(ref)).data()?.['days'] ?? 0;
                    tx.set(ref, { days: had + reward.amount });
                },
            },
            {
                id: 'parcel', label: 'A parcel',
                // Outside the transaction, so it is keyed on the reward's id, as the docs ask.
                grant: (reward: ReferralReward) => {
                    maybeFail();
                    if (!project.parcels.includes(reward.id)) project.parcels.push(reward.id);
                },
            },
        ],
    } satisfies ReferralHooks;
    person('admin', { role: 'admin' });
    person('asha', { days: 100 });
    await save();
});

describe('a sample project: 5 days for every friend, a parcel at three', () => {
    it('gives each reward once, to the inviter and the friend, as each friend counts', async () => {
        await join('asha', 'f1', 'f2', 'f3', 'f4');
        expect(page('asha')).toMatchObject({ joined: 4 });
        expect(days('asha')).toBe(0);
        for (const [i, friend] of ['f1', 'f2', 'f3', 'f4'].entries()) {
            expect(await countReferral(`${friend}-doc`)).toBe('counted');
            expect(days('asha')).toBe(5 * (i + 1));
            expect(days(friend)).toBe(5);
            expect(project.parcels).toHaveLength(i >= 2 ? 1 : 0);
        }
        expect(page('asha')).toMatchObject({ joined: 4, counted: 4, totals: { days: { count: 4, amount: 20 }, parcel: { count: 1, amount: 0 } } });
        expect(rewards().every((r) => r['status'] === 'given' && !('nextTryAt' in r))).toBe(true);
    });

    it('counts someone who did it before they added the code, when the project can say so', async () => {
        const done = new Set(['early-doc']);
        const code = await codeOf('asha');
        person('early');
        expect(await countReferral('early-doc')).toBe('none');
        project.hooks['alreadyCounts'] = async (id: string) => done.has(id);
        await call(useReferralCode, 'early', { code });
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
        expect(days('early')).toBe(5);
        // Someone who has not done it waits for the project, as ever.
        person('later');
        await call(useReferralCode, 'later', { code });
        expect(page('asha')).toMatchObject({ joined: 2, counted: 1 });
    });

    it('asks again when the project could not say, with the same code', async () => {
        const code = await codeOf('asha');
        const ask = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(true);
        project.hooks['alreadyCounts'] = ask;
        person('early');
        await expect(call(useReferralCode, 'early', { code })).rejects.toThrow('down');
        expect(page('asha')).toMatchObject({ joined: 1 });
        await call(useReferralCode, 'early', { code });
        await call(useReferralCode, 'early', { code });
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
        expect(ask).toHaveBeenCalledTimes(2);
    });

    it('counts a person once however often, and however many at a time, the project says so', async () => {
        await join('asha', 'f1');
        const results = await Promise.all(Array.from({ length: 8 }, () => countReferral('f1-doc')));
        expect(results.filter((r) => r === 'counted')).toHaveLength(1);
        expect(await countReferral('f1-doc')).toBe('already');
        expect(page('asha')['counted']).toBe(1);
        expect(days('asha')).toBe(5);
        expect(days('f1')).toBe(5);
    });

    it('neither skips nor doubles the reward at three when all the friends count at the same moment', async () => {
        await join('asha', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6');
        await Promise.all(['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].flatMap((f) => [countReferral(`${f}-doc`), countReferral(`${f}-doc`)]));
        expect(mem.restarts).toBeGreaterThan(0);
        expect(page('asha')).toMatchObject({ counted: 6, totals: { days: { count: 6, amount: 30 }, parcel: { count: 1, amount: 0 } } });
        expect(days('asha')).toBe(30);
        expect(project.parcels).toHaveLength(1);
        expect(rewards()).toHaveLength(13);
    });

    it('tries a reward that failed again by itself, and never gives it twice', async () => {
        await join('asha', 'f1');
        project.failNext = 2; // the inviter's and the friend's first try
        expect(await countReferral('f1-doc')).toBe('counted');
        expect(days('asha')).toBe(0);
        expect(rewards().map((r) => [r['status'], r['attempts'], r['error']])).toEqual([['failed', 1, 'the shop is closed'], ['failed', 1, 'the shop is closed']]);
        expect(page('asha')['rewards'][0]).toMatchObject({ status: 'on-its-way', amount: 5 });

        await settleReferralRewards();
        expect(days('asha')).toBe(0); // not due yet
        const due = Date.now() + RETRY_MINUTES[0] * 60_000 + 1000;
        await Promise.all([settleReferralRewards(due), settleReferralRewards(due), settleReferralRewards(due)]);
        expect(days('asha')).toBe(5);
        expect(days('f1')).toBe(5);
        expect(page('asha')['rewards']).toHaveLength(1);
        expect(page('asha')['rewards'][0]).toMatchObject({ status: 'given' });
        expect(await settleReferralRewards(due + DAY)).toBeUndefined();
    });

    it('gives what a request that stopped after counting left behind', async () => {
        await join('asha', 'f1');
        await countReferral('f1-doc');
        // As the database is when the request dies between the count and the gift.
        for (const r of rewards()) mem.seed('referral_rewards', r['id'], { ...r, status: 'pending', nextTryAt: FakeTimestamp.now() });
        mem.store.get('sample_days')!.clear();
        await settleReferralRewards(Date.now() + 1000);
        expect(days('asha')).toBe(5);
        expect(days('f1')).toBe(5);
    });

    it('tells the admins once when it keeps failing, then waits for them', async () => {
        await join('asha', 'f1');
        project.failNext = 1000;
        await countReferral('f1-doc');
        let now = Date.now();
        for (const minutes of [...RETRY_MINUTES, 10_000]) await settleReferralRewards(now += minutes * 60_000 + 1000);
        expect(notifyAdmins).toHaveBeenCalledTimes(2); // one for each side's reward
        expect(rewards().every((r) => r['status'] === 'failed' && !('nextTryAt' in r) && r['attempts'] === RETRY_MINUTES.length + 1)).toBe(true);
        project.failNext = 0;
        const mine = rewards().find((r) => r['side'] === 'inviter')!;
        expect(await admin(settleReferralReward, { reward: mine['id'] })).toEqual({ status: 'given' });
        expect(await admin(settleReferralReward, { reward: mine['id'] })).toEqual({ status: 'given' });
        expect(days('asha')).toBe(5);
    });

    it('keeps a reward of a kind the project removed, with the reason', async () => {
        await join('asha', 'f1');
        project.hooks = { countsWhen: 'x' };
        await countReferral('f1-doc');
        expect(rewards()[0]).toMatchObject({ status: 'failed', error: 'This project no longer has the reward "days".' });
    });
});

describe('who can use a code', () => {
    it('gives everyone one code, also when asked for twice at once, with nothing easily misread', async () => {
        const codes = await Promise.all([codeOf('asha'), codeOf('asha'), codeOf('asha')]);
        expect(new Set(codes).size).toBe(1);
        expect(mem.all('referral_codes')).toHaveLength(1);
        for (let i = 0; i < 200; i++) expect(newCode()).toMatch(/^[BCDFGHJKMNPQRSTVWXYZ3479]{6}$/);
        expect(cleanCode(' bcd-fgh ')).toBe('BCDFGH');
        expect(cleanCode('ABCDEF')).toBeNull();
        expect(cleanCode({})).toBeNull();
    });

    it('never gives out a code that is taken', async () => {
        mem.seed('referral_codes', 'BBBBBB', { userDocId: 'someone' });
        const tries = ['BBBBBB', 'BBBBBB', 'CCCCCC'];
        const record = { ref: mem.doc('users', 'asha-doc'), data: mem.read('users', 'asha-doc')! };
        expect(await codeFor(record as never, () => tries.shift()!)).toBe('CCCCCC');
        expect(mem.read('referral_codes', 'BBBBBB')).toEqual({ userDocId: 'someone' });
    });

    it('takes one inviter per person, and the same code again as the same answer', async () => {
        person('ravi', { days: 50 });
        const [asha, ravi] = [await codeOf('asha'), await codeOf('ravi')];
        person('new');
        const both = await Promise.all([reasonOf(call(useReferralCode, 'new', { code: asha })), reasonOf(call(useReferralCode, 'new', { code: ravi }))]);
        expect(both.sort()).toEqual(['accepted', 'referral-already']);
        expect((page('asha')['joined'] ?? 0) + (page('ravi')['joined'] ?? 0)).toBe(1);
        const used = mem.read('referrals', 'new-doc')!['code'] as string;
        expect(await reasonOf(call(useReferralCode, 'new', { code: used }))).toBe('accepted');
        expect((page('asha')['joined'] ?? 0) + (page('ravi')['joined'] ?? 0)).toBe(1);
    });

    it('refuses an unknown code, their own, a blocked person\'s, and any while it is off', async () => {
        const code = await codeOf('asha');
        person('new');
        expect(await reasonOf(call(useReferralCode, 'new', { code: 'BBBBBB' }))).toBe('referral-unknown');
        expect(await reasonOf(call(useReferralCode, 'new', { code: 'nonsense' }))).toBe('referral-unknown');
        expect(await reasonOf(call(useReferralCode, 'new', { code: await codeOf('new') }))).toBe('referral-own-code');
        mem.seed('users', 'asha-doc', { ...mem.read('users', 'asha-doc')!, isActive: false });
        expect(await reasonOf(call(useReferralCode, 'new', { code }))).toBe('referral-unknown');
        expect(await call(checkReferralCode, null, { code })).toEqual({ found: false });
        await save({ enabled: false });
        expect(await reasonOf(call(useReferralCode, 'new', { code }))).toBe('referral-off');
        expect(await reasonOf(call(myReferralCode, 'new'))).toBe('referral-off');
    });

    it('lets a late code in for the days set, and a link always for one day', async () => {
        const code = await codeOf('asha');
        person('day6', { days: 6 });
        person('day8', { days: 8 });
        expect(await reasonOf(call(useReferralCode, 'day6', { code }))).toBe('accepted');
        expect(await reasonOf(call(useReferralCode, 'day8', { code }))).toBe('referral-too-late');
        await save({ lateDays: 0 });
        person('day2', { days: 2 });
        person('now');
        expect(await reasonOf(call(useReferralCode, 'day2', { code }))).toBe('referral-too-late');
        expect(await reasonOf(call(useReferralCode, 'now', { code }))).toBe('accepted');
    });

    it('refuses someone who joined later than the person, so two people cannot invite each other', async () => {
        person('first', { days: 2 });
        person('second', { days: 1 });
        expect(await reasonOf(call(useReferralCode, 'first', { code: await codeOf('second') }))).toBe('referral-newer');
        expect(await reasonOf(call(useReferralCode, 'second', { code: await codeOf('first') }))).toBe('accepted');
        // The browser may change `createdAt` on its own record: it still cannot make a circle.
        mem.seed('users', 'second-doc', { ...mem.read('users', 'second-doc')!, createdAt: FakeTimestamp.fromMillis(1) });
        expect(await reasonOf(call(useReferralCode, 'first', { code: await codeOf('second') }))).toBe('referral-newer');
    });

    it('reads an account\'s age from the database, not from what its owner can write', () => {
        const snap = (createTime: number | undefined, createdAt: number) => ({
            createTime: createTime ? FakeTimestamp.fromMillis(createTime) : undefined, data: () => ({ createdAt: FakeTimestamp.fromMillis(createdAt) }),
        }) as never;
        expect(accountSince(snap(1000, 9000))).toBe(1000);
        expect(accountSince(snap(9000, 1000))).toBe(1000); // a record copied from another database
    });

    it('takes a phone number or an email as new once, also after the account is deleted', async () => {
        const code = await codeOf('asha');
        person('new', { phone: '+919811111111' });
        await call(useReferralCode, 'new', { code });
        await countReferral('new-doc');
        mem.store.get('users')!.delete('new-doc');
        await eraseReferrals('new-doc', { phone: '+919811111111' });
        person('again', { phone: '+919811111111' });
        expect(await reasonOf(call(useReferralCode, 'again', { code }))).toBe('referral-not-new');
        expect(mem.all('referral_seen').every(({ id, data }) => /^[0-9a-f]{64}$/.test(id) && !JSON.stringify(data).includes('98111'))).toBe(true);

        // A project without phones: one inbox is one person, however it is spelled.
        person('mail', { phone: '', email: 'ravi.k@gmail.com' });
        person('mail2', { phone: '', email: 'RaviK+two@googlemail.com' });
        expect(await reasonOf(call(useReferralCode, 'mail', { code }))).toBe('accepted');
        expect(await reasonOf(call(useReferralCode, 'mail2', { code }))).toBe('referral-not-new');
        expect([oneInbox('A.b+c@Example.com'), oneInbox('nonsense'), oneInbox('')]).toEqual(['a.b@example.com', '', '']);
        person('nothing', { phone: '', email: '' });
        expect(await reasonOf(call(useReferralCode, 'nothing', { code }))).toBe('referral-no-contact');
    });

    it('does not take a member of today as new under another spelling, or with a contact someone had', async () => {
        const code = await codeOf('asha');
        // Here since before referrals were on: nothing marked them.
        person('member', { phone: '', email: 'kavi@example.com' });
        person('tagged', { phone: '', email: 'kavi+free@example.com' });
        expect(await reasonOf(call(useReferralCode, 'tagged', { code }))).toBe('referral-not-new');

        // A number given up or taken on is marked when the record changes.
        await markContactChange('mover-doc', { phone: '+919833333331', email: '' }, { phone: '+919833333332', email: '' });
        for (const phone of ['+919833333331', '+919833333332']) {
            person('second', { phone });
            expect(await reasonOf(call(useReferralCode, 'second', { code }))).toBe('referral-not-new');
        }
        // Their own change keeps them new.
        person('fresh', { phone: '+919833333334' });
        await markContactChange('fresh-doc', { phone: '+919833333333' }, { phone: '+919833333334' });
        expect(await reasonOf(call(useReferralCode, 'fresh', { code }))).toBe('accepted');
        expect(mem.all('referral_seen').filter(({ data }) => data['by'] === 'fresh-doc')).toHaveLength(2);
    });

    it('does not take a person who was here before, even one nobody invited', async () => {
        person('old', { phone: '+919822222222' });
        await eraseReferrals('old-doc', mem.read('users', 'old-doc')!);
        mem.store.get('users')!.delete('old-doc');
        person('new', { phone: '+919822222222' });
        expect(await reasonOf(call(useReferralCode, 'new', { code: await codeOf('asha') }))).toBe('referral-not-new');
    });

    it('says whether a code works without saying whose it is, to nobody in a hurry', async () => {
        const code = await codeOf('asha');
        expect(await call(checkReferralCode, null, { code: code.toLowerCase() })).toEqual({ found: true });
        expect(await call(checkReferralCode, null, { code: 'BBBBBB' })).toEqual({ found: false });
        for (let i = 2; i < 100; i++) await call(checkReferralCode, null, { code });
        expect(await reasonOf(call(checkReferralCode, null, { code }))).toBe('too-many-attempts');
    });

    it('never tells the inviter who joined', async () => {
        await join('asha', 'f1', 'f2', 'f3');
        for (const f of ['f1', 'f2', 'f3']) await countReferral(`${f}-doc`);
        expect(JSON.stringify(page('asha'))).not.toMatch(/f[123]-doc|"f[123]"/);
    });
});

describe('what the admin page is told about new email accounts', () => {
    it.each([
        ['nothing is asked', {}, {}, false],
        ['a code is asked', { isEnabled: true, requireSignupVerification: true }, {}, true],
        ['that switch is on but email is off', { isEnabled: false, requireSignupVerification: true }, {}, false],
        ['email sign-in is with a PIN', {}, { emailSignIn: 'pin' }, true],
    ])('%s', async (_when, email, users, proved) => {
        mem.seed('Settings', 'email', email);
        mem.seed('Settings', 'users', users);
        expect((await admin(referralSetup)).emailProved).toBe(proved);
    });
});

describe('counting at sign-up, for a project with nothing to say when', () => {
    it('counts as the code is used, and finishes one that was cut short', async () => {
        await save({ countsAt: 'sign-up' });
        await join('asha', 'f1');
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
        expect(days('asha')).toBe(5);
        person('f2');
        await call(useReferralCode, 'f2', { code: await codeOf('asha') });
        // As it is when the request died before counting.
        mem.seed('referrals', 'f3-doc', { inviter: 'asha-doc', code: 'x', status: 'joined', countNow: true, joinedAt: FakeTimestamp.fromMillis(Date.now() - DAY) });
        person('f3');
        await settleReferralRewards();
        expect(page('asha')['counted']).toBe(3);
        expect(mem.read('referrals', 'f3-doc')).not.toHaveProperty('countNow');
        expect(project.parcels).toHaveLength(1);
    });

    it('leaves people who joined before the setting changed to the project', async () => {
        await join('asha', 'f1');
        await save({ countsAt: 'sign-up' });
        await settleReferralRewards(Date.now() + DAY);
        expect(page('asha')['counted']).toBeUndefined();
    });

    it('is the only choice when the project never says', async () => {
        project.hooks = { kinds: [] };
        expect((await save({ countsAt: 'project', rules: [] })).settings.countsAt).toBe('sign-up');
        expect(await admin(referralSetup)).toEqual({ emailProved: false, kinds: [{ id: 'tell-admin', label: 'Tell the admin', unit: null, maxAmount: 0 }], countsWhen: null });
    });
});

describe('the rules an admin sets', () => {
    it('apply from then on: nothing is taken back, given again or left out', async () => {
        await join('asha', 'f1', 'f2', 'f3', 'f4');
        await countReferral('f1-doc');
        await countReferral('f2-doc');
        const { settings } = await save({ rules: [{ ...EVERY, amount: 5 }, { ...AT_THREE, at: 10 }] });
        const [every, parcel] = settings.rules;
        await countReferral('f3-doc');
        expect(project.parcels).toHaveLength(0);
        // Lowered below the three friends there are: theirs at the next friend, once.
        await save({ rules: [{ ...every, amount: 7, who: 'inviter' }, { ...parcel, at: 2 }] });
        await countReferral('f4-doc');
        expect(days('asha')).toBe(5 * 3 + 7);
        expect(days('f4')).toBe(0);
        expect(project.parcels).toHaveLength(1);
        await join('asha', 'f5');
        await countReferral('f5-doc');
        expect(project.parcels).toHaveLength(1);
    });

    it('are checked, and say which one is wrong', async () => {
        const problem = async (rule: Record<string, unknown>) => admin(saveReferralSettings, { rules: [EVERY, rule] }).then(() => null, (err) => err.details);
        expect(await problem({ ...EVERY, kind: 'gold' })).toEqual({ reason: 'referral-rule', index: 1, field: 'kind' });
        expect(await problem({ ...EVERY, amount: 61 })).toMatchObject({ field: 'amount' });
        expect(await problem({ ...EVERY, amount: 1.5 })).toMatchObject({ field: 'amount' });
        expect(await problem({ ...AT_THREE, at: 0 })).toMatchObject({ field: 'at' });
        expect(await problem({ kind: 'tell-admin', label: ' ' })).toMatchObject({ field: 'label' });
        expect(await admin(saveReferralSettings, { rules: Array(21).fill(EVERY) }).catch((err) => err.details)).toMatchObject({ field: 'count' });
        expect(mem.read('Settings', 'referrals')!['rules']).toHaveLength(2);
    });

    it('keep their ids, never one of another rule or of someone\'s making', async () => {
        const [a] = (await save({ rules: [EVERY] })).settings.rules;
        const next = (await save({ rules: [{ ...a }, { ...a }, { ...EVERY, id: 'x/../y' }] })).settings.rules;
        expect(next[0].id).toBe(a.id);
        expect(new Set(next.map((r: { id: string }) => r.id)).size).toBe(3);
        expect(next[2].id).toMatch(/^[0-9a-f]{16}$/);
    });

    it('can ask the admins to send something, which they mark as sent', async () => {
        await save({ rules: [{ kind: 'tell-admin', label: 'A printed book', who: 'friend', when: 'every' }] });
        await join('asha', 'f1');
        await countReferral('f1-doc');
        expect(notifyAdmins).toHaveBeenCalledWith('admin_referral_reward', expect.objectContaining({ body: 'f1 earned: A printed book. Send it, then mark it as sent under Referrals.', link: '/admin/referrals' }));
        const [reward] = rewards();
        expect(reward).toMatchObject({ status: 'to-send', person: 'f1-doc' });
        expect(page('f1')['rewards'][0]).toMatchObject({ label: 'A printed book', status: 'on-its-way' });
        expect(await admin(settleReferralReward, { reward: reward['id'], action: 'retry' })).toEqual({ status: 'to-send' });
        await Promise.all([1, 2].map(() => admin(settleReferralReward, { reward: reward['id'], action: 'sent' })));
        expect(page('f1')).toMatchObject({ rewards: [{ status: 'given' }], totals: { 'tell-admin': { count: 1, amount: 0 } } });
    });

    it('give a reward at a number of friends to the friend who completes it, too', async () => {
        await save({ rules: [{ ...AT_THREE, at: 2, who: 'both' }] });
        await join('asha', 'f1', 'f2');
        await countReferral('f1-doc');
        await countReferral('f2-doc');
        expect(rewards().map((r) => [r['person'], r['side']]).sort()).toEqual([['asha-doc', 'inviter'], ['f2-doc', 'friend']]);
    });

    it('refuse a project\'s mistakes in words', () => {
        const grant = () => undefined;
        expect(() => checkKinds([{ id: 'Free Days', label: 'x', grant }])).toThrow('"Free Days" is not a kind id');
        expect(() => checkKinds([{ id: 'a', label: 'x', grant }, { id: 'a', label: '', grant: null as never }])).toThrow('"a" is the id of two kinds; "a" has no label; "a" has no grant function');
        expect(() => checkKinds([{ id: 'tell-admin', label: 'x', grant }])).toThrow('Arc CMS\'s own kind');
    });

    it('are for admins only', async () => {
        for (const fn of [referralSetup, saveReferralSettings, cancelReferral, settleReferralReward]) {
            await expect(call(fn, 'asha', { referral: 'x', reward: 'x' })).rejects.toThrow('Admin access required.');
            await expect(call(fn, null)).rejects.toThrow('Authentication required.');
        }
        await expect(admin(cancelReferral, { referral: '../users/x' })).rejects.toThrow('referral is missing.');
    });
});

describe('cancelling a false referral', () => {
    it('stops it counting and keeps what was given', async () => {
        await join('asha', 'f1', 'f2');
        await countReferral('f1-doc');
        expect(await admin(cancelReferral, { referral: 'f1-doc' })).toEqual({ cancelled: 0, kept: 2 });
        expect(await admin(cancelReferral, { referral: 'f1-doc' })).toEqual({ cancelled: 0, kept: 0 });
        expect(page('asha')).toMatchObject({ joined: 1, counted: 0 });
        expect(days('asha')).toBe(5);
        expect(await countReferral('f1-doc')).toBe('cancelled');
        expect(await reasonOf(call(useReferralCode, 'f1', { code: await codeOf('asha') }))).toBe('referral-already');
        // One who has not counted yet never will.
        await admin(cancelReferral, { referral: 'f2-doc' });
        expect(await countReferral('f2-doc')).toBe('cancelled');
        expect(page('asha')).toMatchObject({ joined: 0, counted: 0 });
    });

    it('takes back a reward not given yet, which a real friend then earns again', async () => {
        await save({ rules: [{ kind: 'tell-admin', label: 'A book', who: 'inviter', when: 'at', at: 2 }, EVERY] });
        await join('asha', 'f1', 'f2', 'f3');
        await countReferral('f1-doc');
        await countReferral('f2-doc');
        expect(page('asha')['reached']).not.toEqual({});
        // The first friend was false: with one friend left, the book for two is not due.
        expect(await admin(cancelReferral, { referral: 'f1-doc' })).toEqual({ cancelled: 1, kept: 2 });
        expect(page('asha')).toMatchObject({ counted: 1, reached: {} });
        expect(page('asha')['rewards'].map((r: { label: string }) => r.label)).toEqual(['Free days', 'Free days']);
        await countReferral('f3-doc');
        const books = rewards().filter((r) => r['kind'] === 'tell-admin');
        expect(books).toHaveLength(1);
        expect(books[0]).toMatchObject({ status: 'to-send', referral: 'f3-doc' });
    });

    it('and a gift at the same moment agree on one outcome', async () => {
        for (let round = 0; round < 10; round++) {
            const friend = `r${round}`;
            await join('asha', friend);
            project.failNext = 2;
            await countReferral(`${friend}-doc`);
            const mine = rewards().filter((r) => r['referral'] === `${friend}-doc`);
            const before = days('asha');
            await Promise.all([admin(cancelReferral, { referral: `${friend}-doc` }), ...mine.map((r) => settleReward(r['id']))]);
            const side = mem.read('referral_rewards', mine.find((r) => r['side'] === 'inviter')!['id'])!;
            expect(days('asha') - before).toBe(side['status'] === 'given' ? 5 : 0);
            expect(['given', 'cancelled']).toContain(side['status']);
        }
        expect(page('asha')).toMatchObject({ counted: 0, joined: 0 });
    });
});

describe('deleted and blocked accounts', () => {
    it('an inviter who left gets nothing, and their friend still does', async () => {
        await join('asha', 'f1', 'f2');
        mem.store.get('users')!.delete('asha-doc');
        expect(await countReferral('f1-doc')).toBe('counted'); // before the clean-up ran
        await eraseReferrals('asha-doc', {});
        await eraseReferrals('asha-doc', {});
        expect(await countReferral('f2-doc')).toBe('counted'); // and after it
        expect([days('asha'), days('f1'), days('f2')]).toEqual([0, 5, 5]);
        expect(mem.read('referral_people', 'asha-doc')).toBeUndefined();
        expect(mem.all('referral_codes')).toEqual([]);
        expect(JSON.stringify(mem.all('referrals'))).not.toContain('asha');
        expect(rewards().every((r) => r['side'] === 'friend')).toBe(true);
        expect(await admin(cancelReferral, { referral: 'f2-doc' })).toMatchObject({ kept: 1 });
    });

    it('a friend who left without counting is taken off the number; one who counted stays', async () => {
        await join('asha', 'f1', 'f2');
        await countReferral('f1-doc');
        for (const f of ['f1', 'f2']) {
            mem.store.get('users')!.delete(`${f}-doc`);
            await eraseReferrals(`${f}-doc`, { phone: `+9198${f}` });
            await eraseReferrals(`${f}-doc`, { phone: `+9198${f}` });
        }
        expect(page('asha')).toMatchObject({ joined: 1, counted: 1 });
        expect(mem.read('referrals', 'f1-doc')).toMatchObject({ status: 'counted', gone: true });
        expect(mem.read('referrals', 'f2-doc')).toBeUndefined();
        expect(rewards().map((r) => r['side'])).toEqual(['inviter']);
        // It can still be cancelled: someone who signs up, counts and leaves is worth a look.
        await admin(cancelReferral, { referral: 'f1-doc' });
        expect(page('asha')).toMatchObject({ joined: 0, counted: 0 });
    });

    it('a blocked person does not count, and can once they are let in again', async () => {
        await join('asha', 'f1');
        const user = mem.read('users', 'f1-doc')!;
        mem.seed('users', 'f1-doc', { ...user, isActive: false });
        expect(await countReferral('f1-doc')).toBe('gone');
        mem.seed('users', 'f1-doc', user);
        expect(await countReferral('f1-doc')).toBe('counted');
    });

    it('a reward waiting for someone who left is dropped', async () => {
        await join('asha', 'f1');
        project.failNext = 2;
        await countReferral('f1-doc');
        const mine = rewards().find((r) => r['side'] === 'friend')!;
        mem.store.get('users')!.delete('f1-doc');
        expect(await settleReward(mine['id'])).toBe('missing');
        expect(mem.read('referral_rewards', mine['id'])).toBeUndefined();
    });

    it('answers for people nobody invited, and for nonsense', async () => {
        expect(await countReferral('asha-doc')).toBe('none');
        expect(await countReferral('')).toBe('none');
        expect(await countReferral('a/b')).toBe('none');
        expect(await countReferral(undefined as never)).toBe('none');
    });
});

describe('reward ids', () => {
    it('are one per friend for every friend, and one per inviter at a number', () => {
        const every = { id: 'r1', when: 'every' } as const;
        const at = { id: 'r1', when: 'at' } as const;
        expect(rewardId(every, 'inviter', 'a', 'f1')).not.toBe(rewardId(every, 'inviter', 'a', 'f2'));
        expect(rewardId(at, 'inviter', 'a', 'f1')).toBe(rewardId(at, 'inviter', 'a', 'f2'));
        expect(rewardId(at, 'friend', 'f1', 'f1')).not.toBe(rewardId(at, 'friend', 'f2', 'f2'));
    });
});
