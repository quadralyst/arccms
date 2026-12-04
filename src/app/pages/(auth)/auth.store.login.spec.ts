/**
 * Signing in (CO6.6): a valid password without an ArcCMS record is no access.
 * The sign-in pool can be shared with another app, whose users must not end up
 * signed in to Firebase and treated as nobody.
 */
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { TranslocoService } from '@jsverse/transloco';
import { Auth } from '@angular/fire/auth';

vi.mock('@angular/fire/auth', () => ({ Auth: class {}, onAuthStateChanged: vi.fn(() => () => undefined) }));

import { AuthState, NO_ACCESS_CODE, SIGNUP_AGAIN_CODE } from './auth.store';
import { english } from '../../../test/english';
import { ConstantVariables } from '../../../shared/constants/common-constants';
import { AuthService } from './auth.service';
import { SignInService } from './sign-in.service';
import { ToastService } from '../../../shared/services/toast.service';

describe('AuthState.login', () => {
    const authService = {
        register: vi.fn(),
        login: vi.fn(),
        getCurrentUserByUid: vi.fn(),
        logout: vi.fn(() => of(undefined)),
        updateUser: vi.fn(),
    };
    const toast = { success: vi.fn(), error: vi.fn() };
    const signIn = { ensureRecordClaim: vi.fn(async () => false), createAccountRecord: vi.fn() };
    const auth = { currentUser: { uid: 'u1', getIdToken: vi.fn(async () => 't') } };

    beforeEach(() => {
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            providers: [
                AuthState,
                { provide: AuthService, useValue: authService },
                { provide: ToastService, useValue: toast },
                { provide: Auth, useValue: auth },
                { provide: SignInService, useValue: signIn },
                { provide: Router, useValue: { navigate: vi.fn() } },
            ],
        });
    });

    it('signs in someone with an ArcCMS record', async () => {
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
        const store = TestBed.inject(AuthState);
        store.login({ email: 'a@x.com', password: 'pw' });
        await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith(english('member.auth.logged_in')));
        expect(authService.logout).not.toHaveBeenCalled();
        expect(store.error()).toBe('');
    });

    it('loads the record itself, so the page moves on even when no auth change fires', async () => {
        // Signing in again as whoever is already signed in (right after a sign-up)
        // fires no onAuthStateChanged; the store used to wait for one for ever.
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
        const store = TestBed.inject(AuthState);
        store.login({ email: 'a@x.com', password: 'pw' });
        await vi.waitFor(() => expect(store.currentUser()).toMatchObject({ id: 'rec-1', uid: 'u1' }));
        expect(signIn.ensureRecordClaim).toHaveBeenCalledWith('rec-1', 'user');
        expect(store.isLoading()).toBe(false);
    });

    it('signs out a valid account with no ArcCMS record, with a reason', async () => {
        authService.login.mockReturnValue(of({ uid: 'host-user' }));
        authService.getCurrentUserByUid.mockReturnValue(of(null));
        // The server refuses to finish a sign-up for another app's (older) login.
        signIn.createAccountRecord.mockRejectedValue({ code: 'functions/permission-denied', message: 'no access' });
        const store = TestBed.inject(AuthState);
        store.login({ email: 'h@x.com', password: 'pw' });
        await vi.waitFor(() => expect(authService.logout).toHaveBeenCalled());
        expect(signIn.createAccountRecord).toHaveBeenCalledWith('Member', { finish: true });
        expect(toast.success).not.toHaveBeenCalled();
        expect(store.error()).toBe(english('member.auth.no_access'));
        expect(store.errorCode()).toBe(NO_ACCESS_CODE);
        expect(store.isSuccess()).toBe(false);
        // For the page, when its language changes (F52).
        TestBed.inject(TranslocoService).setActiveLang('hi');
        expect(store.errorSay()!()).toBe(TestBed.inject(TranslocoService).translate('member.auth.no_access', {}, 'hi'));
        expect(store.errorSay()!()).not.toBe(store.error());
    });

    it('keeps text that came as it is, with no other way to say it, even when there is none (F52)', async () => {
        const store = TestBed.inject(AuthState);
        authService.updateUser.mockRejectedValueOnce(new Error('permission-denied'));
        await store.updateUserProfile('rec-1', { name: 'Ada' });
        expect([store.error(), store.errorSay()]).toEqual(['permission-denied', null]);
        // An error with no message must not throw in its own handler.
        authService.updateUser.mockRejectedValueOnce({ code: 'unknown' });
        await expect(store.updateUserProfile('rec-1', { name: 'Ada' })).resolves.toBeUndefined();
        expect([store.error(), store.errorSay(), store.isLoading()]).toEqual(['', null, false]);
    });

    it('says a wrong password, a blocked account and an unfinished sign-up again in another language (F52)', async () => {
        const store = TestBed.inject(AuthState);
        const transloco = TestBed.inject(TranslocoService);
        const both = (key: string) => [english(key), transloco.translate<string>(key, {}, 'hi')];
        const shown = () => {
            transloco.setActiveLang('en');
            const now = store.errorSay()!();
            transloco.setActiveLang('hi');
            return [now, store.errorSay()!()];
        };
        authService.login.mockReturnValue(throwError(() => ({ code: 'auth/wrong-password' })));
        store.login({ email: 'a@x.com', password: 'pw' });
        const wrong = new ConstantVariables().firebaseAuthErrors.find((item) => item.code === 'auth/wrong-password')!.key;
        expect(shown()).toEqual(both(wrong));

        authService.login.mockReturnValue(of({ uid: 'u1' }));
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', isActive: false }));
        store.login({ email: 'a@x.com', password: 'pw' });
        expect(shown()).toEqual(both('member.auth.blocked'));

        authService.register.mockReturnValue(of({ delete: vi.fn(async () => undefined) }));
        signIn.createAccountRecord.mockRejectedValue({ code: 'functions/invalid-argument', message: 'Please enter your name.', say: () => transloco.translate('member.auth.server_error.name_required') });
        store.signup({ name: '', email: 'a@x.com', password: 'pw' });
        await vi.waitFor(() => expect(store.isLoading()).toBe(false));
        expect(shown()).toEqual(both('member.auth.server_error.name_required'));
    });

    it('says to sign up again when the server removed a sign-up that never finished (page reloaded mid sign-up)', async () => {
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        authService.getCurrentUserByUid.mockReturnValue(of(null));
        signIn.createAccountRecord.mockRejectedValue({
            code: 'functions/failed-precondition', message: 'server words', details: { reason: 'signup-again' },
        });
        const store = TestBed.inject(AuthState);
        store.login({ email: 'a@x.com', password: 'pw' });
        await vi.waitFor(() => expect(authService.logout).toHaveBeenCalled());
        expect(store.error()).toBe(english('member.auth.server_error.signup_again'));
        expect(store.errorCode()).toBe(SIGNUP_AGAIN_CODE);
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('sign-up stays busy until the record exists, so nobody presses Create Account twice', async () => {
        let finish!: () => void;
        signIn.createAccountRecord.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
        authService.register.mockReturnValue(of({ uid: 'u1', delete: vi.fn() }));
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Asha', email: 'a@x.com', password: 'longenough' });
        await Promise.resolve();
        expect(store.isLoading()).toBe(true);
        finish();
        await vi.waitFor(() => expect(store.currentUser()).toMatchObject({ id: 'rec-1' }));
        expect(store.isLoading()).toBe(false);
    });

    it('passes the setup wizard\'s first-admin mark to the server, and only that', async () => {
        signIn.createAccountRecord.mockResolvedValue({ id: 'rec-1', created: true });
        authService.register.mockReturnValue(of({ uid: 'u1', delete: vi.fn() }));
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Site Owner', email: 'o@x.com', password: 'longenough', firstAdmin: true });
        await vi.waitFor(() => expect(signIn.createAccountRecord).toHaveBeenCalledWith('Site Owner', { firstAdmin: true }));
        store.signup({ name: 'Asha', email: 'a@x.com', password: 'longenough', username: 'asha_r' });
        await vi.waitFor(() => expect(signIn.createAccountRecord).toHaveBeenCalledWith('Asha', { username: 'asha_r' }));
    });

    it('finishes a sign-up whose record was never made, at the next sign-in (review F)', async () => {
        authService.login.mockReturnValue(of({ uid: 'u1', displayName: 'Asha Rao' }));
        authService.getCurrentUserByUid.mockReturnValue(of(null));
        signIn.createAccountRecord.mockImplementation(async () => {
            authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
            return { id: 'rec-1', created: true };
        });
        const store = TestBed.inject(AuthState);
        store.login({ email: 'a@x.com', password: 'pw' });
        await vi.waitFor(() => expect(store.currentUser()).toMatchObject({ id: 'rec-1' }));
        expect(signIn.createAccountRecord).toHaveBeenCalledWith('Asha Rao', { finish: true });
        expect(authService.logout).not.toHaveBeenCalled();
    });

    it('keeps the new sign-in when creating the record keeps failing, and says to sign in (review F)', async () => {
        const del = vi.fn();
        // Only the two retry waits pass at once; the store's other timers keep their length.
        onTestFinished(() => vi.unstubAllGlobals());
        const realSetTimeout = globalThis.setTimeout;
        const waits: number[] = [];
        vi.stubGlobal('setTimeout', (fn: () => void, ms?: number) => {
            if (ms === 1500 || ms === 4000) {
                waits.push(ms);
                return realSetTimeout(fn, 0);
            }
            return realSetTimeout(fn, ms);
        });
        signIn.createAccountRecord.mockRejectedValue({ code: 'functions/unavailable', message: 'down' });
        authService.register.mockReturnValue(of({ uid: 'u1', delete: del }));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Asha', email: 'a@x.com', password: 'longenough' });
        await vi.waitFor(() => expect(store.error()).toBe(english('member.auth.unfinished_signup')), { timeout: 8000 });
        expect(signIn.createAccountRecord).toHaveBeenCalledTimes(3);
        expect(waits).toEqual([1500, 4000]);
        expect(del).not.toHaveBeenCalled();
    }, 10000);

    it('removes the new sign-in when the server refused and wrote nothing', async () => {
        const del = vi.fn().mockResolvedValue(undefined);
        signIn.createAccountRecord.mockRejectedValue({ code: 'functions/failed-precondition', message: "New accounts can't be created on this site right now." });
        authService.register.mockReturnValue(of({ uid: 'u1', delete: del }));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Asha', email: 'a@x.com', password: 'longenough' });
        await vi.waitFor(() => expect(del).toHaveBeenCalled());
        expect(signIn.createAccountRecord).toHaveBeenCalledTimes(1);
        expect(store.error()).toBe("New accounts can't be created on this site right now.");
    });

    it('finishes the setup wizard\'s first admin when an earlier try left the sign-in without a record', async () => {
        authService.register.mockReturnValue(throwError(() => ({ code: 'auth/email-already-in-use' })));
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        signIn.createAccountRecord.mockResolvedValue({ id: 'rec-1', created: true });
        authService.getCurrentUserByUid.mockReturnValue(of({ id: 'rec-1', uid: 'u1', role: 'user' }));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Site Owner', email: 'o@x.com', password: 'longenough', firstAdmin: true });
        await vi.waitFor(() => expect(store.isSuccess()).toBe(true));
        expect(authService.login).toHaveBeenCalledWith('o@x.com', 'longenough');
        expect(signIn.createAccountRecord).toHaveBeenCalledWith('Site Owner', { firstAdmin: true, finish: true });
        expect(store.error()).toBe('');
    });

    it('tells the first admin with another password that the email started setting up before', async () => {
        authService.register.mockReturnValue(throwError(() => ({ code: 'auth/email-already-in-use' })));
        authService.login.mockReturnValue(throwError(() => ({ code: 'auth/invalid-credential' })));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Site Owner', email: 'o@x.com', password: 'other-one', firstAdmin: true });
        await vi.waitFor(() => expect(store.error()).toBe(english('member.auth.setup_started')));
        expect(signIn.createAccountRecord).not.toHaveBeenCalled();
        expect(store.isLoading()).toBe(false);
    });

    it('signs the first admin out again when the server refuses to finish, so the next try starts clean', async () => {
        authService.register.mockReturnValue(throwError(() => ({ code: 'auth/email-already-in-use' })));
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        signIn.createAccountRecord.mockRejectedValue({ code: 'functions/permission-denied', message: 'This site already has an administrator' });
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Site Owner', email: 'o@x.com', password: 'longenough', firstAdmin: true });
        await vi.waitFor(() => expect(store.isLoading()).toBe(false));
        expect(authService.logout).toHaveBeenCalled();
        expect(store.isSuccess()).toBe(false);
        expect(store.error()).toBe('This site already has an administrator');
    });

    it('never leaves the first admin waiting when the finished account cannot be read', async () => {
        authService.register.mockReturnValue(throwError(() => ({ code: 'auth/email-already-in-use' })));
        authService.login.mockReturnValue(of({ uid: 'u1' }));
        signIn.createAccountRecord.mockResolvedValue({ id: 'rec-1', created: true });
        authService.getCurrentUserByUid.mockReturnValue(throwError(() => new Error('offline')));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Site Owner', email: 'o@x.com', password: 'longenough', firstAdmin: true });
        await vi.waitFor(() => expect(store.isLoading()).toBe(false));
        expect(store.isSuccess()).toBe(false);
    });

    it('leaves an ordinary sign-up with a taken email as it was: no sign-in tried', async () => {
        authService.register.mockReturnValue(throwError(() => ({ code: 'auth/email-already-in-use' })));
        const store = TestBed.inject(AuthState);
        store.signup({ name: 'Asha', email: 'a@x.com', password: 'longenough' });
        await vi.waitFor(() => expect(store.isLoading()).toBe(false));
        expect(authService.login).not.toHaveBeenCalled();
        expect(store.errorCode()).toBe('auth/email-already-in-use');
    });
});
