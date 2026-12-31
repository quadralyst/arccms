/**
 * The team (docs/features/team.html): who is on it, what survives a deleted account, and what
 * it never does: give access, or take a real person for a tester.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ admin: true, notify: vi.fn(), emit: vi.fn() }));
vi.mock('../init', async () => {
    const { RacingFirestore } = await import('./helpers/racingFirestore.js');
    return { db: new RacingFirestore(), owner: { getUser: vi.fn(async () => ({ emailVerified: true })) } };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_path: unknown, handler: unknown) => handler, onDocumentWrittenWithAuthContext: vi.fn() }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (...args: unknown[]) => args[args.length - 1],
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: Record<string, unknown>) { super(message); }
    },
}));
vi.mock('../search/auth', async () => {
    const { HttpsError } = await import('firebase-functions/v2/https');
    return { requireAdmin: vi.fn(async () => { if (!app.admin) throw new HttpsError('permission-denied', 'Admin access required.'); }) };
});
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins: app.notify }));
vi.mock('../email-core/appEvents.js', () => ({ emitAppEvent: app.emit }));

import { db } from '../init.js';
import { onUserCreated } from '../users/onUserCreate.js';
import { contactsChanged, findTeamMember, oneNumber, rememberTeamAccount, spellings, TEAM_MEMBERS, teamAccounts, teamMember, type TeamDoc } from '../users/team.js';
import { adminAddToTeam, adminRemoveTeamMember, adminSaveTeamMember, MAX_ADDED } from '../users/teamCallables.js';
import type { RacingFirestore } from './helpers/racingFirestore.js';

const mem = db as unknown as RacingFirestore;
const PHONE = '+919811111111';
const OTHER = '+919822222222';

const call = (fn: unknown, data: unknown) => (fn as (request: unknown) => Promise<Record<string, unknown>>)({ auth: { uid: 'uid-boss', token: {} }, data });
const refusal = (run: Promise<unknown>) => run.then(() => 'accepted', (err) => err.details?.reason ?? err.code);
const save = (data: Record<string, unknown>) => call(adminSaveTeamMember, { name: 'Dev', kind: 'developer', ...data });
const team = () => mem.all(TEAM_MEMBERS) as unknown as Array<{ id: string; data: TeamDoc }>;
const ids = () => team().flatMap((m) => m.data.accounts.map((a) => a.userDocId));

/** A record as the server makes it for a sign-up by phone. */
const user = (id: string, fields: Record<string, unknown> = {}) => {
    const data = { uid: `uid-${id}`, name: id, role: 'user', by: 'phone', phone: '', phoneVerified: true, email: '', emailVerified: false, ...fields };
    mem.seed('users', id, data);
    return data;
};
const signUp = async (id: string, fields: Record<string, unknown> = {}) => {
    const data = user(id, fields);
    await (onUserCreated as unknown as (event: unknown) => Promise<void>)({ params: { docId: id }, data: { data: () => data } });
};
const told = () => app.notify.mock.calls.filter(([type]) => type === 'admin_new_signup').length;

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mem.store.clear();
    app.admin = true;
});

describe('someone listed before they sign up', () => {
    it('is recognised by their number: no alert, but the app event still goes out', async () => {
        await save({ phones: ['98111 11111'] });
        await signUp('dev', { phone: PHONE });
        expect(told()).toBe(0);
        expect(app.emit).toHaveBeenCalledWith('user.signed_up', { userId: 'uid-dev' });
        expect(ids()).toEqual(['dev']);
        await signUp('real', { phone: OTHER });
        expect(told()).toBe(1);
        expect(ids()).toEqual(['dev']);
    });

    it('is recognised again after deleting the account, and the old one is still known', async () => {
        await save({ phones: [PHONE] });
        await signUp('one', { phone: PHONE });
        await mem.doc('users', 'one').delete();
        await signUp('two', { phone: PHONE });
        expect(told()).toBe(0);
        expect(ids()).toEqual(['one', 'two']);
        expect(await teamMember({ uid: 'uid-one' })).toMatchObject({ name: 'Dev', kind: 'developer', leaveOut: true });
    });

    it('needs a proven number or email: typing a tester\'s address joins nobody', async () => {
        await save({ emails: ['dev@example.com'], phones: [PHONE] });
        await signUp('typed', { email: 'dev@example.com' });
        await signUp('unproven', { phone: PHONE, phoneVerified: false });
        expect(told()).toBe(2);
        expect(ids()).toEqual([]);
        await signUp('proven', { email: 'Dev+try3@example.com', emailVerified: true });
        expect(told()).toBe(2);
        expect(ids()).toEqual(['proven']);
    });

    it('is told about when Leave out is off, and still listed', async () => {
        await save({ phones: [PHONE], leaveOut: false });
        await signUp('dev', { phone: PHONE });
        expect(told()).toBe(1);
        expect(ids()).toEqual(['dev']);
        expect((await teamAccounts()).has({ userDocId: 'dev' })).toBe(false);
    });

    it('is a real person when the list cannot be read', async () => {
        await save({ phones: [PHONE] });
        const real = mem.collection.bind(mem);
        const broken = vi.spyOn(mem, 'collection').mockImplementation((name: string) => {
            if (name === TEAM_MEMBERS) throw new Error('down');
            return real(name);
        });
        await signUp('dev', { phone: PHONE });
        expect(told()).toBe(1);
        expect(await teamMember({ userDocId: 'dev' })).toBeNull();
        await expect(teamAccounts()).rejects.toThrow('down');
        broken.mockRestore();
    });
});

describe('what an app asks', () => {
    it('knows a new account before the list has it, by record or by uid', async () => {
        await save({ phones: [PHONE] });
        user('dev', { phone: PHONE });
        user('real', { phone: OTHER });
        expect(await teamMember({ userDocId: 'dev' })).toMatchObject({ name: 'Dev' });
        expect(await teamMember({ uid: 'uid-dev' })).toMatchObject({ name: 'Dev' });
        expect(await teamMember({ userDocId: 'real' })).toBeNull();
        expect(await teamMember({ uid: '' })).toBeNull();
    });

    it('gets every account to leave out of a count, and nobody else', async () => {
        user('one', { phone: PHONE });
        user('two', { phone: OTHER });
        user('real', { phone: '+919833333333', uid: '' });
        await call(adminAddToTeam, { userDocIds: ['one', 'two'] });
        const accounts = await teamAccounts();
        expect([accounts.has({ userDocId: 'one' }), accounts.has({ uid: 'uid-two' })]).toEqual([true, true]);
        expect([accounts.has({ userDocId: 'real' }), accounts.has({ uid: '' }), accounts.has({})]).toEqual([false, false, false]);
    });

    it('adds an account whose number changes to a listed one', async () => {
        await save({ phones: [PHONE] });
        const before = user('dev', { phone: OTHER });
        const after = { ...before, phone: PHONE };
        expect(contactsChanged(before, after)).toBe(true);
        expect(contactsChanged(before, { ...before, name: 'New' })).toBe(false);
        expect(contactsChanged({ ...after, phoneVerified: false }, after)).toBe(true);
        await rememberTeamAccount('dev', after);
        await rememberTeamAccount('dev', after);
        expect(ids()).toEqual(['dev']);
    });
});

describe('Choose from users', () => {
    it('adds many at once, one person each, and changes no record or role', async () => {
        user('one', { phone: PHONE });
        user('two', { email: 'two@example.com' });
        user('boss', { role: 'admin' });
        const before = JSON.stringify(mem.all('users'));
        expect(await call(adminAddToTeam, { userDocIds: ['one', 'two', 'two', 'gone', 'boss'], kind: 'developer' })).toEqual({ added: 3 });
        expect(team().map((m) => [m.data.name, m.data.phones, m.data.emails])).toEqual([['one', [PHONE], []], ['two', [], []], ['boss', [], []]]);
        expect(JSON.stringify(mem.all('users'))).toBe(before);
        expect(await call(adminAddToTeam, { userDocIds: ['one', 'two'] })).toEqual({ added: 0 });
        expect(team()).toHaveLength(3);
    });

    it('puts a second account of someone listed with the first', async () => {
        await save({ emails: ['dev@example.com'] });
        user('again', { email: 'dev+2@example.com', emailVerified: true });
        await call(adminAddToTeam, { userDocIds: ['again'] });
        expect(team()).toHaveLength(1);
        expect(ids()).toEqual(['again']);
    });

    it('takes a page of people at most, and no odd ids', async () => {
        expect(await refusal(call(adminAddToTeam, { userDocIds: [] }))).toBe('invalid-argument');
        expect(await refusal(call(adminAddToTeam, { userDocIds: ['a/b'] }))).toBe('invalid-argument');
        expect(await refusal(call(adminAddToTeam, { userDocIds: Array.from({ length: MAX_ADDED + 1 }, (_, i) => `u${i}`) }))).toBe('invalid-argument');
    });
});

describe('saving one person', () => {
    it('finds the account they have now', async () => {
        user('dev', { phone: PHONE });
        user('other', { phone: OTHER });
        expect(await save({ phones: [PHONE] })).toMatchObject({ accounts: 1 });
        expect(ids()).toEqual(['dev']);
    });

    it('lets go of a real person when a mistyped number is put right, and keeps what is theirs', async () => {
        user('real', { phone: OTHER });
        user('picked', { phone: '+919833333333' });
        await call(adminAddToTeam, { userDocIds: ['picked'] });
        const { id } = team()[0];
        await save({ id, phones: [OTHER, PHONE] });
        await signUp('old', { phone: PHONE });
        await mem.doc('users', 'old').delete();
        expect(ids().sort()).toEqual(['old', 'picked', 'real']);
        await save({ id, phones: [PHONE] });
        expect(ids().sort()).toEqual(['old', 'picked']);
        expect((await teamAccounts()).has({ uid: 'uid-real' })).toBe(false);
    });

    it('stops at the number of someone who left, and keeps their old accounts out', async () => {
        const { id } = await save({ phones: [PHONE] });
        await signUp('dev', { phone: PHONE });
        await mem.doc('users', 'dev').delete();
        await save({ id, phones: [PHONE], active: false });
        await signUp('next-owner', { phone: PHONE });
        expect(told()).toBe(1);
        expect((await teamAccounts()).has({ uid: 'uid-dev' })).toBe(true);
        expect(await findTeamMember({ userDocId: 'next-owner' })).toBeNull();
    });

    it('refuses what would not work, with the reason', async () => {
        await save({ phones: [PHONE], emails: ['dev@example.com'] });
        expect(await refusal(save({ name: ' ' }))).toBe('name-required');
        expect(await refusal(save({}))).toBe('contact-required');
        expect(await refusal(save({ phones: ['12'] }))).toBe('bad-number');
        expect(await refusal(save({ emails: ['nope'] }))).toBe('bad-email');
        expect(await refusal(save({ phones: [PHONE] }))).toBe('already-on-team');
        expect(await refusal(save({ emails: ['dev+9@example.com'] }))).toBe('already-on-team');
        expect(await refusal(save({ emails: Array.from({ length: 11 }, (_, i) => `a${i}@example.com`) }))).toBe('too-many-contacts');
        expect(await refusal(save({ id: 'gone', phones: [OTHER] }))).toBe('not-on-team');
        expect(team()).toHaveLength(1);
    });

    it('removes someone added by mistake: their account counts again', async () => {
        user('real', { phone: PHONE });
        const { id } = await save({ phones: [PHONE] });
        await call(adminRemoveTeamMember, { id });
        expect(await teamMember({ userDocId: 'real' })).toBeNull();
    });

    it('keeps every account when two sign up at once', async () => {
        await save({ phones: [PHONE], emails: ['dev@example.com'] });
        await Promise.all([signUp('a', { phone: PHONE }), signUp('b', { email: 'dev@example.com', emailVerified: true })]);
        expect(ids().sort()).toEqual(['a', 'b']);
    });
});

describe('a number, however it is written', () => {
    const INDIA = { defaultCountryCode: '91', allowedCountryCodes: ['91'] };
    const BRITAIN = { defaultCountryCode: '44', allowedCountryCodes: ['44', '91'] };
    const WAYS = [PHONE, '9811111111', '09811111111', '919811111111', '0091 98111 11111', '+91 98111-11111', ' (+91) 98111 11111 '];

    it('is one number', () => {
        for (const way of WAYS) expect(oneNumber(way, INDIA), way).toBe(PHONE);
        for (const way of ['+447700900123', '+44 (0)7700 900123', '+4407700900123', '07700 900123', '7700900123']) expect(oneNumber(way, BRITAIN), way).toBe('+447700900123');
        // An Italian number may start with 0: that is another number.
        expect(oneNumber('+390612345678', { defaultCountryCode: '39', allowedCountryCodes: ['39'] })).toBe('+390612345678');
        for (const not of ['', '12', 'dev@example.com', null, undefined]) expect(oneNumber(not, INDIA)).toBe('');
    });

    it('is looked up in every way a record may hold it, and a foreign one never without its code', () => {
        expect(spellings(PHONE, INDIA)).toEqual([PHONE, '919811111111', '9811111111', '09811111111']);
        expect(spellings('+447700900123', BRITAIN)).toContain('+4407700900123');
        expect(spellings(PHONE, BRITAIN)).toEqual([PHONE, '919811111111']);
    });

    it.each(WAYS)('finds a person whose record has %s', async (way) => {
        await save({ phones: [PHONE] });
        await signUp('dev', { phone: way });
        expect(told()).toBe(0);
        expect(ids()).toEqual(['dev']);
        expect(await teamMember({ userDocId: 'dev' })).toMatchObject({ name: 'Dev' });
    });

    it.each(WAYS)('typed as %s on the Team page finds the account there is, and is kept in one form', async (way) => {
        user('dev', { phone: PHONE });
        user('older', { phone: '9811111111' });
        await save({ phones: [way] });
        expect(team()[0].data.phones).toEqual([PHONE]);
        expect(ids().sort()).toEqual(['dev', 'older']);
        expect(await refusal(save({ name: 'Twin', phones: ['98111 11111'] }))).toBe('already-on-team');
    });

    it('is kept in one form from Choose from users, so the next sign-up is known', async () => {
        user('one', { phone: '098111 11111' });
        user('two', { phone: PHONE });
        await call(adminAddToTeam, { userDocIds: ['one', 'two'] });
        expect(team().map((m) => m.data.phones)).toEqual([[PHONE]]);
        await signUp('three', { phone: PHONE });
        expect(told()).toBe(0);
        expect(ids()).toEqual(['one', 'two', 'three']);
    });

    it('is read as the site\'s own country when it has no code', async () => {
        mem.seed('Settings', 'sms', { defaultCountryCode: '44', allowedCountryCodes: ['44'] });
        await save({ phones: ['07700 900123'] });
        expect(team()[0].data.phones).toEqual(['+447700900123']);
        await signUp('dev', { phone: '+4407700900123' });
        expect(ids()).toEqual(['dev']);
        await signUp('other', { phone: '+917700900123' });
        expect(ids()).toEqual(['dev']);
    });
});

it('is for admins: a team member can change nothing on the list', async () => {
    app.admin = false;
    for (const fn of [adminAddToTeam, adminSaveTeamMember, adminRemoveTeamMember]) {
        expect(await refusal(call(fn, { id: 'x', userDocIds: ['x'], name: 'x', phones: [PHONE] }))).toBe('permission-denied');
    }
    expect(team()).toHaveLength(0);
});
