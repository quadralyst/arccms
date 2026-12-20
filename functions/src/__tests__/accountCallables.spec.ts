/**
 * The account's own callables: the email sign-up record, the claim refresh and
 * deleting your own account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const owner = vi.hoisted(() => ({ getUser: vi.fn(), setCustomUserClaims: vi.fn(), deleteUser: vi.fn() }));
const claims = vi.hoisted(() => ({} as Record<string, Record<string, unknown>>));

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const { mockErase } = vi.hoisted(() => ({ mockErase: vi.fn().mockResolvedValue({}) }));
vi.mock('../email-core/eraseContact', () => ({ eraseContact: mockErase }));
const remember = vi.hoisted(() => vi.fn());
vi.mock('../referrals/erase.js', () => ({ rememberDeletedAccount: remember }));
// What a person may do to their own account (src/custom/own-account.ts): everything unless a test says not.
const own = vi.hoisted(() => ({ value: { selfDelete: true, moveIdentifiers: true } }));
vi.mock('../own-account-choice', () => ({ ownAccount: () => own.value }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: unknown) {
            super(message);
        }
    },
}));

import { db } from '../init.js';
import { createAccountRecord } from '../auth/emailAccount.js';
import { deleteMyAccount, refreshMyClaims, rememberThisDevice, signedInRecently } from '../users/accountCallables.js';
import { knownDevice } from '../auth/devices.js';
import { computeEmailHash } from '../email-core/unsubscribeToken.js';
import { FakeTimestamp, type MemoryFirestore } from './helpers/memoryFirestore.js';
import { newOtpTicket } from '../auth/otpTicket.js';
import { DELETE_ACCOUNT_PURPOSE, FRESH_PROOFS } from '../auth/freshCode.js';

const mem = db as unknown as MemoryFirestore;
type Handler = (request: unknown) => Promise<any>;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const call = (fn: unknown, data: Record<string, unknown>, uid: string, token: Record<string, unknown> = {}) =>
    (fn as Handler)({ data, auth: { uid, token }, rawRequest: { ip: '10.0.0.1', headers: {} } });

beforeEach(() => {
    mem.store.clear();
    vi.clearAllMocks();
    for (const key of Object.keys(claims)) delete claims[key];
    own.value = { selfDelete: true, moveIdentifiers: true };
    owner.getUser.mockImplementation(async (uid: string) => ({ uid, customClaims: claims[uid], metadata: { creationTime: new Date().toUTCString() } }));
    owner.setCustomUserClaims.mockImplementation(async (uid: string, value: Record<string, unknown>) => { claims[uid] = value; });
});

describe('createAccountRecord (email sign-up)', () => {
    const password = { email: 'Asha@Example.com', firebase: { sign_in_provider: 'password' } };

    it('creates the record with the default role and puts both claims on the account', async () => {
        mem.seed('Settings', 'users', { isSignupEnabled: true, defaultRole: 'propertyOwner' });
        const { id, created } = await call(createAccountRecord, { name: 'Asha Rao' }, 'u1', password);
        expect(created).toBe(true);
        expect(mem.read('users', id)).toMatchObject({ uid: 'u1', email: 'asha@example.com', name: 'Asha Rao', role: 'propertyOwner', authOwner: 'arccms', by: 'email' });
        expect(claims['u1']).toEqual({ arccms_role: 'propertyOwner', arccms_uid: id });
    });

    it('notes when the password was chosen, for a sign-in with a password only (docs/app/account-contract.html#password-changed)', async () => {
        const at = (uid: string, providers: string[], created = new Date()) => owner.getUser.mockImplementation(async () => ({
            uid, customClaims: claims[uid], providerData: providers.map((providerId) => ({ providerId })), metadata: { creationTime: created.toUTCString() },
        }));
        at('u1', ['password']);
        const withPassword = await call(createAccountRecord, { name: 'Asha' }, 'u1', password);
        expect(mem.read('users', withPassword.id)!['passwordChangedAt']).toBeInstanceOf(FakeTimestamp);
        mem.store.get('users')!.clear();
        at('u1', []);
        const withoutPassword = await call(createAccountRecord, { name: 'Asha' }, 'u1', password);
        expect(mem.read('users', withoutPassword.id)).not.toHaveProperty('passwordChangedAt');
        // A sign-in another app made two days ago: its password was set there, at a time unknown here.
        mem.store.get('users')!.clear();
        at('u1', ['password'], new Date(Date.now() - 48 * 3_600_000));
        const shared = await call(createAccountRecord, { name: 'Asha' }, 'u1', password);
        expect(mem.read('users', shared.id)).toMatchObject({ authOwner: 'shared' });
        expect(mem.read('users', shared.id)).not.toHaveProperty('passwordChangedAt');
    });

    it('keeps the visit details of a new account, with how they signed up, and none on a later call', async () => {
        owner.getUser.mockImplementation(async () => ({
            uid: 'u1', customClaims: claims['u1'], providerData: [{ providerId: 'password' }], metadata: { creationTime: new Date().toUTCString() },
        }));
        const { id } = await call(createAccountRecord, { name: 'Asha', visit: { utmSource: 'news', country: 'India', pagesViewed: 4, signupMethod: 'google', at: 'forged' } }, 'u1', password);
        expect(mem.read(`users/${id}/visit_details`, 'signup')).toMatchObject({ utmSource: 'news', country: 'India', pagesViewed: 4, signupMethod: 'email' });
        expect(mem.read(`users/${id}/visit_details`, 'signup')!['at']).toBeInstanceOf(FakeTimestamp);
        mem.store.delete(`users/${id}/visit_details`);
        await expect(call(createAccountRecord, { name: 'Asha', visit: { utmSource: 'again' } }, 'u1', password)).resolves.toMatchObject({ created: false });
        expect(mem.read(`users/${id}/visit_details`, 'signup')).toBeUndefined();
    });

    it('takes emailVerified from the server\'s sign-up code, not the browser', async () => {
        const { id } = await call(createAccountRecord, { name: 'Asha', emailVerified: true }, 'u1', password);
        expect(mem.read('users', id)!['emailVerified']).toBe(false);

        // A verified code proves the email only to the browser holding its ticket (review F).
        const { ticket, ticketHash } = newOtpTicket();
        const verified = { purpose: 'signup', verified: true, verifiedAt: FakeTimestamp.now(), ticketHash };
        mem.store.get('users')!.clear();
        mem.seed('signup_otps', computeEmailHash('asha@example.com'), verified);
        const noTicket = await call(createAccountRecord, { name: 'Asha' }, 'u1', password);
        expect(mem.read('users', noTicket.id)!['emailVerified']).toBe(false);

        mem.store.get('users')!.clear();
        const second = await call(createAccountRecord, { name: 'Asha', ticket }, 'u1', password);
        expect(mem.read('users', second.id)!['emailVerified']).toBe(true);
        // Used up: the code cannot verify another account.
        expect(mem.read('signup_otps', computeEmailHash('asha@example.com'))).toBeUndefined();
    });

    describe('when the site asks for a sign-up code', () => {
        const verifiedCode = () => {
            const { ticket, ticketHash } = newOtpTicket();
            mem.seed('signup_otps', computeEmailHash('asha@example.com'), { purpose: 'signup', verified: true, verifiedAt: FakeTimestamp.now(), ticketHash });
            return ticket;
        };

        it('refuses a sign-in made with no code, finishing or not, and writes nothing', async () => {
            mem.seed('Settings', 'email', { isEnabled: true, requireSignupVerification: true });
            await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', password))
                .rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'code-expired' } });
            await expect(call(createAccountRecord, { name: 'Asha', finish: true }, 'u1', password))
                .rejects.toMatchObject({ details: { reason: 'code-expired' } });
            // A ticket that is not this code's proves nothing either.
            verifiedCode();
            await expect(call(createAccountRecord, { name: 'Asha', ticket: 'x'.repeat(32) }, 'u1', password))
                .rejects.toMatchObject({ details: { reason: 'code-expired' } });
            expect(mem.all('users')).toHaveLength(0);
            expect(claims['u1']).toBeUndefined();
        });

        describe('a sign-up whose page was reloaded before the record was made (the ticket is gone)', () => {
            const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toUTCString();
            const orphan = (over: Record<string, unknown> = {}) => owner.getUser.mockImplementation(async (uid: string) => ({
                uid, emailVerified: false, customClaims: claims[uid], providerData: [{ providerId: 'password' }],
                metadata: { creationTime: minutesAgo(1) }, ...over,
            }));
            const codeChecked = (minutes: number) => mem.seed('signup_otps', computeEmailHash('asha@example.com'), {
                purpose: 'signup', verified: true, verifiedAt: FakeTimestamp.fromMillis(Date.now() - minutes * 60_000), ticketHash: 'h',
            });

            beforeEach(() => {
                mem.seed('Settings', 'email', { isEnabled: true, requireSignupVerification: true });
            });

            it('removes the sign-in this site\'s sign-up made and says to sign up again, so the address is free', async () => {
                codeChecked(2);
                orphan();
                await expect(call(createAccountRecord, { name: 'Asha', finish: true }, 'u1', password))
                    .rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'signup-again' } });
                expect(owner.deleteUser).toHaveBeenCalledWith('u1');
                expect(mem.all('users')).toHaveLength(0);
            });

            it('never removes a sign-in this site\'s sign-up did not make: another app\'s user keeps theirs', async () => {
                const cases: [string, () => void][] = [
                    ['no code check here', () => { orphan(); }],
                    ['the code check came after the account', () => { codeChecked(-5); orphan({ metadata: { creationTime: minutesAgo(10) } }); }],
                    ['an account made long after the code', () => { codeChecked(120); orphan(); }],
                    ['a verified email', () => { codeChecked(2); orphan({ emailVerified: true }); }],
                    ['another way to sign in', () => { codeChecked(2); orphan({ providerData: [{ providerId: 'password' }, { providerId: 'google.com' }] }); }],
                    ['a record claim', () => { codeChecked(2); claims['u1'] = { arccms_uid: 'rec-9' }; orphan(); }],
                ];
                for (const [name, setUp] of cases) {
                    mem.store.get('signup_otps')?.clear();
                    for (const key of Object.keys(claims)) delete claims[key];
                    setUp();
                    await expect(call(createAccountRecord, { name: 'Asha', finish: true }, 'u1', password), name)
                        .rejects.toMatchObject({ details: { reason: 'code-expired' } });
                }
                expect(owner.deleteUser).not.toHaveBeenCalled();
            });

            it('keeps the sign-in when a ticket came (a wrong one is the page\'s to handle)', async () => {
                codeChecked(2);
                orphan();
                await expect(call(createAccountRecord, { name: 'Asha', ticket: 'x'.repeat(32) }, 'u1', password))
                    .rejects.toMatchObject({ details: { reason: 'code-expired' } });
                expect(owner.deleteUser).not.toHaveBeenCalled();
            });
        });

        it('creates the record with the code\'s ticket, then uses the code up', async () => {
            mem.seed('Settings', 'email', { isEnabled: true, requireSignupVerification: true });
            const ticket = verifiedCode();
            const { id, created } = await call(createAccountRecord, { name: 'Asha', ticket }, 'u1', password);
            expect(created).toBe(true);
            expect(mem.read('users', id)).toMatchObject({ emailVerified: true });
            expect(mem.read('signup_otps', computeEmailHash('asha@example.com'))).toBeUndefined();
        });

        it('keeps the code when the record could not be written, so the retry still has it', async () => {
            mem.seed('Settings', 'email', { isEnabled: true, requireSignupVerification: true });
            const ticket = verifiedCode();
            const original = mem.collection.bind(mem);
            const spy = vi.spyOn(mem, 'collection').mockImplementation(((name: string) => {
                const c = original(name);
                if (name !== 'users') return c;
                return { ...c, doc: (id?: string) => ({ ...c.doc(id), set: async () => { throw new Error('write failed'); } }) };
            }) as never);
            await expect(call(createAccountRecord, { name: 'Asha', ticket }, 'u1', password)).rejects.toThrow('write failed');
            spy.mockRestore();
            expect(mem.read('signup_otps', computeEmailHash('asha@example.com'))).toMatchObject({ verified: true });
            await expect(call(createAccountRecord, { name: 'Asha', ticket }, 'u1', password)).resolves.toMatchObject({ created: true });
        });

        it('asks for the code with email PIN sign-in on, whatever the email switch says', async () => {
            mem.seed('Settings', 'users', { isSignupEnabled: true, emailSignIn: 'pin' });
            await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', password))
                .rejects.toMatchObject({ details: { reason: 'code-expired' } });
        });

        it('needs no code with email off or the switch off', async () => {
            mem.seed('Settings', 'email', { isEnabled: false, requireSignupVerification: true });
            await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', password)).resolves.toMatchObject({ created: true });
        });
    });

    it('changes nothing for someone who already has a record', async () => {
        mem.seed('users', 'rec-1', { uid: 'u1', email: 'asha@example.com' });
        await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', password)).resolves.toEqual({ id: 'rec-1', created: false });
        expect(mem.all('users')).toHaveLength(1);
    });

    it('finishes an unfinished sign-up only for a login made within a day (review F)', async () => {
        await expect(call(createAccountRecord, { name: 'Asha', finish: true }, 'u1', password)).resolves.toMatchObject({ created: true });
        mem.store.get('users')!.clear();
        owner.getUser.mockImplementation(async (uid: string) => ({ uid, customClaims: {}, metadata: { creationTime: new Date(Date.now() - 48 * 3_600_000).toUTCString() } }));
        await expect(call(createAccountRecord, { name: 'Host User', finish: true }, 'u1', password))
            .rejects.toMatchObject({ code: 'permission-denied', details: { reason: 'no-access' } });
        expect(mem.all('users')).toHaveLength(0);
    });

    it('lets the setup wizard\'s first admin finish their own older try, only while the site has no admin', async () => {
        owner.getUser.mockImplementation(async (uid: string) => ({ uid, customClaims: claims[uid], metadata: { creationTime: new Date(Date.now() - 48 * 3_600_000).toUTCString() } }));
        await expect(call(createAccountRecord, { name: 'Asha', finish: true, firstAdmin: true }, 'u1', password)).resolves.toMatchObject({ created: true });
        mem.store.get('users')!.clear();
        mem.seed('_system', 'first_admin', { uid: 'someone' });
        await expect(call(createAccountRecord, { name: 'Asha', finish: true, firstAdmin: true }, 'u1', password))
            .rejects.toMatchObject({ code: 'permission-denied', details: { reason: 'no-access' } });
        expect(mem.all('users')).toHaveLength(0);
    });

    it('refuses when sign-ups are closed, and for non-password sign-ins', async () => {
        await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', { ...password, firebase: { sign_in_provider: 'custom' } }))
            .rejects.toMatchObject({ code: 'failed-precondition' });
        mem.seed('Settings', 'users', { isSignupEnabled: false });
        await expect(call(createAccountRecord, { name: 'Asha' }, 'u1', password))
            .rejects.toMatchObject({ details: { reason: 'signup-closed' } });
    });
});

describe('rememberThisDevice (specs/sign-in-pin-spec.md)', () => {
    const KEY = 'r'.repeat(43);

    it('remembers the device a signed-in person is on, for PIN sign-in', async () => {
        mem.seed('users', 'rec-7', { uid: 'u7', role: 'user' });
        await expect(call(rememberThisDevice, { deviceKey: KEY }, 'u7')).resolves.toEqual({ remembered: true });
        await expect(knownDevice('u7', KEY)).resolves.toBe(true);
    });

    it('remembers nothing for a blocked account, or without a key', async () => {
        mem.seed('users', 'rec-7', { uid: 'u7', isActive: false });
        await expect(call(rememberThisDevice, { deviceKey: KEY }, 'u7')).resolves.toEqual({ remembered: false });
        mem.seed('users', 'rec-8', { uid: 'u8' });
        await expect(call(rememberThisDevice, { deviceKey: 'short' }, 'u8')).resolves.toEqual({ remembered: false });
        await expect(knownDevice('u7', KEY)).resolves.toBe(false);
    });
});

describe('refreshMyClaims', () => {
    it('puts the record id and role on an account that predates the claim', async () => {
        mem.seed('users', 'rec-7', { uid: 'u7', role: 'admin' });
        claims['u7'] = { hostApp: 'x' };
        await expect(call(refreshMyClaims, {}, 'u7')).resolves.toEqual({ arccms_uid: 'rec-7' });
        expect(claims['u7']).toEqual({ hostApp: 'x', arccms_role: 'admin', arccms_uid: 'rec-7' });
    });

    it('refuses a sign-in with no record here', async () => {
        await expect(call(refreshMyClaims, {}, 'nobody')).rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('gives a blocked or detached record no claims, and takes any back (review F)', async () => {
        for (const blocked of [{ isActive: false }, { status: 'Detached' }]) {
            mem.seed('users', 'rec-7', { uid: 'u7', role: 'admin', ...blocked });
            claims['u7'] = { hostApp: 'x', arccms_role: 'admin', arccms_uid: 'rec-7' };
            await expect(call(refreshMyClaims, {}, 'u7')).rejects.toMatchObject({ code: 'permission-denied' });
            expect(claims['u7']).toEqual({ hostApp: 'x' });
        }
    });
});

describe('deleteMyAccount', () => {
    beforeEach(() => mem.seed('users', 'rec-1', { uid: 'u1', role: 'user' }));

    it('deletes the record (the trigger removes the rest) after a recent sign-in', async () => {
        await expect(call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 60 })).resolves.toEqual({ deleted: true });
        expect(mem.read('users', 'rec-1')).toBeUndefined();
        expect(mockErase).not.toHaveBeenCalled();
    });

    it('notes for referrals that the number and email are used, before the record goes', async () => {
        remember.mockImplementationOnce(async (id: string) => expect(mem.read('users', id)).toBeTruthy());
        await call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 60 });
        expect(remember).toHaveBeenCalledTimes(1);
        expect(remember.mock.calls[0][1]).toMatchObject({ uid: 'u1' });
    });

    it('erases the contact of the address too: its lists and consent (review F)', async () => {
        mem.seed('users', 'rec-1', { uid: 'u1', role: 'user', email: ' Asha@Example.com' });
        await call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 60 });
        expect(mockErase).toHaveBeenCalledWith(computeEmailHash('asha@example.com'), 'u1');
        expect(mem.read('users', 'rec-1')).toBeUndefined();
    });

    it('keeps the account when the contact cannot be erased, so the person can try again', async () => {
        mem.seed('users', 'rec-1', { uid: 'u1', role: 'user', email: 'asha@example.com' });
        mockErase.mockRejectedValueOnce(new Error('down'));
        await expect(call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 60 })).rejects.toThrow('down');
        expect(mem.read('users', 'rec-1')).toBeDefined();
    });

    it("refuses, whatever the proof, when the app chose selfDelete: false (F44)", async () => {
        own.value = { selfDelete: false, moveIdentifiers: true };
        await expect(call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 60 }))
            .rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'self-delete-off' } });
        expect(mem.read('users', 'rec-1')).toBeDefined();
        expect(mockErase).not.toHaveBeenCalled();
    });

    it('asks an account with no address or number to sign in again after 10 minutes', async () => {
        await expect(call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() - 3600 }))
            .rejects.toMatchObject({ details: { reason: 'recent-sign-in' } });
        expect(mem.read('users', 'rec-1')).toBeDefined();
    });

    describe('more than 10 minutes after signing in (RF6 6.10)', () => {
        const old = { auth_time: nowSeconds() - 3600 };
        const proofFor = (purpose: string, uid = 'u1', expiresInMs = 60_000) => {
            const { ticket, ticketHash } = newOtpTicket();
            mem.seed(FRESH_PROOFS, `${uid}__${purpose}`, { uid, purpose, proofHash: ticketHash, expiresAt: FakeTimestamp.fromMillis(Date.now() + expiresInMs) });
            return ticket;
        };
        beforeEach(() => mem.seed('users', 'rec-1', { uid: 'u1', role: 'user', email: 'asha@example.com', emailVerified: true }));

        it('asks for a fresh code, not a new sign-in', async () => {
            await expect(call(deleteMyAccount, {}, 'u1', old)).rejects.toMatchObject({ code: 'permission-denied', details: { reason: 'fresh-code-required' } });
            expect(mem.read('users', 'rec-1')).toBeDefined();
        });

        it('deletes with a fresh code\'s proof for delete-account, and uses it up', async () => {
            const freshProof = proofFor(DELETE_ACCOUNT_PURPOSE);
            await expect(call(deleteMyAccount, { freshProof }, 'u1', old)).resolves.toEqual({ deleted: true });
            expect(mem.read('users', 'rec-1')).toBeUndefined();
            expect(mem.all(FRESH_PROOFS)).toEqual([]);
        });

        it('says to try again with a new code when the delete fails after the proof was used up (RF6)', async () => {
            const before = mem.read('users', 'rec-1') as Record<string, unknown>;
            mem.seed('users', 'rec-1', { ...before, email: 'asha@example.com' });
            mockErase.mockRejectedValueOnce(new Error('down'));
            await expect(call(deleteMyAccount, { freshProof: proofFor(DELETE_ACCOUNT_PURPOSE) }, 'u1', old))
                .rejects.toMatchObject({ code: 'aborted', message: "We couldn't delete your account. Please try again with a new code.", details: { reason: 'delete-failed' } });
            expect(mem.read('users', 'rec-1')).toBeDefined();
            expect(mem.all(FRESH_PROOFS)).toEqual([]);
        });

        it('refuses a proof for another purpose, another person\'s, or an expired one', async () => {
            const cases: [string, () => string][] = [
                ['another purpose', () => proofFor('link-email')],
                ['another person', () => proofFor(DELETE_ACCOUNT_PURPOSE, 'u2')],
                ['expired', () => proofFor(DELETE_ACCOUNT_PURPOSE, 'u1', -1)],
                ['made up', () => 'x'.repeat(43)],
            ];
            for (const [name, make] of cases) {
                mem.store.get(FRESH_PROOFS)?.clear();
                await expect(call(deleteMyAccount, { freshProof: make() }, 'u1', old), name)
                    .rejects.toMatchObject({ details: { reason: 'fresh-code-required' } });
            }
            expect(mem.read('users', 'rec-1')).toBeDefined();
        });
    });

    it('never lets an admin delete themselves', async () => {
        mem.seed('users', 'rec-1', { uid: 'u1', role: 'admin' });
        await expect(call(deleteMyAccount, {}, 'u1', { auth_time: nowSeconds() })).rejects.toMatchObject({ code: 'failed-precondition' });
    });

    it('signedInRecently reads the token auth_time in seconds', () => {
        const now = Date.parse('2026-09-27T10:00:00Z');
        expect(signedInRecently(now / 1000 - 300, now)).toBe(true);
        expect(signedInRecently(now / 1000 - 900, now)).toBe(false);
        expect(signedInRecently(undefined, now)).toBe(false);
    });
});
