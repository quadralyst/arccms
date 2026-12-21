/**
 * Phone, Google and linked sign-in from the browser: thin wrappers over the
 * callables in functions/src/auth, plus the Firebase calls that finish a
 * sign-in (a custom token for phone, the Google popup).
 */
import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import {
    Auth,
    GoogleAuthProvider,
    getAdditionalUserInfo,
    linkWithCredential,
    linkWithPopup,
    signInWithCustomToken,
    signInWithPopup,
    type AuthCredential,
    type UserCredential,
} from '@angular/fire/auth';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../core/config/arc-functions';
import { TranslocoService } from '@jsverse/transloco';
import { said, type Say } from '../../core/i18n/live-text';
import { genericErrorText, isOfflineError, offlineText } from './auth-messages';
import { minPasswordLength } from '../../../shared/utils/password-rule';
import { SIGN_IN_STRENGTH } from '../../core/sign-in/sign-in-strength';
import { deviceKey } from '../../core/sign-in/device-key';
import { VisitTracker } from '../../core/visit/visit-tracker';

export type PhoneOtpPurpose = 'signup' | 'reset' | 'link' | 'device';

export interface PhoneAccount extends CheckedCode {
    phone: string;
    exists: boolean;
    hasPin: boolean;
    signupOpen: boolean;
    /** This device was not proved yet: a code before the PIN ("Ask for a code on a new device"). */
    deviceCode?: boolean;
}

/** What a registered email signs in with (functions/src/auth/emailPin.ts): its password, its PIN, a code and then a first PIN, or nothing while the account is blocked. */
export type EmailSignInWith = 'password' | 'pin' | 'code' | 'blocked';

/** The sign-in page's first question for an email, answered. */
export interface EmailAccount extends CheckedCode {
    status: 'registered' | 'new' | 'no-access' | 'unfinished';
    signupOpen: boolean;
    /** `phone`: a new address cannot sign up, new accounts use a mobile number only (src/custom/sign-in.ts). */
    newAccounts?: 'phone';
    /** A registered address: what to ask for. Missing from a server deployed before email PINs: the password. */
    signInWith?: EmailSignInWith;
    deviceCode?: boolean;
    /** Offer a PIN after the password: the site signs email accounts in with one. */
    offerPin?: boolean;
}

/** The codes an email gets for PIN sign-in: the first PIN sign-in on a device, or Forgot PIN (or a first PIN). */
export type EmailPinPurpose = 'device' | 'pin-reset';

/** Whose password a reset is for: an email typed, or the address on file for a username. */
export type ResetBy = 'email' | 'username';

function resetTarget(value: string, by: ResetBy): { email: string } | { username: string } {
    return by === 'username' ? { username: value } : { email: value };
}

/** The live check of a username (checkUsername). */
export interface UsernameCheck {
    state: 'available' | 'taken' | 'invalid';
    suggestion?: string;
    problem?: string;
    /** The caller's own name. */
    own?: boolean;
}

/** What the first step learns about a username (checkUsernameAccount). */
export interface UsernameAccount {
    status: 'registered' | 'unknown';
    signInWith?: 'password' | 'other' | 'blocked';
}

/** `other`: on another account, and moves here; `taken`: on another account, which keeps it (src/custom/own-account.ts). */
export type LinkStatus = 'available' | 'yours' | 'other' | 'taken' | 'blocked';

export interface LinkCheck {
    kind: 'email' | 'phone';
    value: string;
    status: LinkStatus;
    needsPin?: boolean;
    needsPassword?: boolean;
}

/**
 * The functions a sign-in or sign-up calls, woken by `warmUp()` when the page
 * opens. Each answers a `{ warmUp: true }` call at once (functions/src/auth/warmUp.ts).
 */
export const SIGN_IN_FUNCTIONS = {
    email: ['checkEmailAccount', 'requestSignupOtp', 'verifySignupOtp', 'createAccountRecord'],
    /** With email PIN sign-in on (Settings, User Settings). */
    emailPin: ['completeEmailSignup', 'signInWithEmailPin', 'requestEmailPinCode', 'resetEmailPin'],
    phone: ['checkPhoneAccount', 'requestPhoneOtp', 'verifyPhoneOtp', 'completePhoneSignup', 'signInWithPin', 'resetPin'],
    google: ['ensureGoogleAccount'],
    /** With usernames on (src/custom/sign-in.ts). */
    usernames: ['checkUsername', 'checkUsernameAccount', 'signInWithUsername', 'setUsername'],
} as const;

/**
 * A function stays started for about 15 minutes after a call (not guaranteed), so
 * waking one more often than this is wasted; a page left open longer wakes it again
 * at its next step.
 */
export const WARM_UP_EVERY_MS = 5 * 60 * 1000;

/** A callable's error, as the page shows it. */
export interface SignInError {
    code: string;
    /** What went wrong, in the language the page shows now. */
    message: string;
    /** The same, said again in whatever language the page shows by then: for a message that stays on screen (core/i18n/live-text.ts). */
    say: () => string;
    reason?: string;
    /** The refusal's numbers, such as `wait` or `retryAfter` (specs/sign-in-codes-spec.md). */
    details?: Record<string, unknown>;
}

/**
 * Read a Firebase or callable error into something a page can show. With no
 * network it is "No internet connection" (reason `offline`), not a server error
 * or the fallback (RF6, 6.7).
 */
export function readSignInError(err: unknown, fallback: Say = genericErrorText): SignInError {
    const e = err as { code?: string; message?: string; say?: unknown; details?: Record<string, unknown> & { reason?: string } };
    const code = String(e?.code ?? '').replace(/^functions\//, '');
    const read = (say: () => string, reason: string | undefined): SignInError => ({ code, message: say(), say, reason, details: e?.details });
    if (isOfflineError(code, e?.details?.reason)) return read(offlineText, 'offline');
    if (!code || code === 'internal' || !e?.message) return read(() => said(fallback), e?.details?.reason);
    // A refusal in the member's language (inMemberLanguage), or a page's own (refusal); else the text as it came.
    const text = e.message;
    return read(typeof e.say === 'function' ? (e.say as () => string) : () => text, e.details?.reason);
}

/** A refusal of the page's own, thrown where a server's would be: `say` gives its words. */
export function refusal(code: string, say: () => string): { code: string; message: string; say: () => string } {
    return { code, message: say(), say };
}

/**
 * Say a server refusal in the member's language: every page shows `message`, and
 * `say` gives it again in another one, with the same numbers (readSignInError). An
 * error with no reason, or none the page has words for, keeps the server's text.
 */
export function inMemberLanguage(err: unknown, transloco: TranslocoService): void {
    const e = err as { message?: string; say?: () => string; details?: Record<string, unknown> } | undefined;
    if (!e || typeof e !== 'object') return;
    const now = Date.now();
    const translated = () => translateRefusal(e.details, (key, params) => transloco.translate(key, params), transloco.getActiveLang(), now);
    const text = translated();
    if (!text) return;
    try {
        e.say = () => translated() ?? text;
        e.message = text;
    } catch { /* a frozen error keeps the server's text */ }
}

/**
 * A sign-in refusal in the member's language (SC-D7): the server puts a reason and
 * its numbers in `details`, and `member.auth.server_error.<reason>` says it. Null
 * when there is no reason or no string for it, so the server's English stays.
 */
export function translateRefusal(
    details: { reason?: unknown; [key: string]: unknown } | undefined,
    translate: (key: string, params: Record<string, unknown>) => string,
    lang: string,
    now = Date.now(),
): string | null {
    const reason = typeof details?.reason === 'string' ? details.reason : '';
    if (!/^[a-z-]+$/.test(reason)) return null;
    // A new password refused (F22): the page's own words for why (password-rule.ts).
    const problem = reason === 'weak-password' && typeof details?.['problem'] === 'string' ? details['problem'] : '';
    const key = /^[a-z]+$/.test(problem)
        ? `member.auth.password_error.${problem}`
        : `member.auth.server_error.${reason.replace(/-/g, '_')}`;
    // The shortest password: the server says it; one that does not (deployed before
    // it did) means this app's own (src/custom/sign-in.ts).
    const params: Record<string, unknown> = { min: minPasswordLength(SIGN_IN_STRENGTH), ...details };
    const retryAfter = Number(details?.['retryAfter']);
    if (retryAfter > 0) {
        // A limit that lifts on another day (20 wrong codes a day) names the day too.
        const at = new Date(now + retryAfter * 1000);
        const sameDay = at.toDateString() === new Date(now).toDateString();
        const format: Intl.DateTimeFormatOptions = sameDay
            ? { hour: 'numeric', minute: '2-digit' }
            : { weekday: 'long', hour: 'numeric', minute: '2-digit' };
        params['time'] = new Intl.DateTimeFormat(lang, format).format(at);
    }
    const text = translate(key, params);
    return text && text !== key ? text : null;
}

/**
 * A code request's reply. `sameCode`: the code sent before still worked, so the
 * same one went again (specs/sign-in-codes-spec.md, SC-D9). `alreadySent`: the
 * same code was asked for under a minute after it went, so nothing new was sent,
 * and `wait` is the seconds before another may go (F22).
 */
export interface CodeReply {
    sent: boolean;
    testMode?: boolean;
    sameCode?: boolean;
    alreadySent?: boolean;
    wait?: number;
}

/**
 * A code the check sent itself, asked for with `sendCode` (specs/sign-in-speed-spec.md,
 * SP-D5 to SP-D9): `code` is what the request callable would have answered;
 * `codeError` is its refusal as that callable would have thrown it, in the member's
 * language, for the code screen to show. Neither: the check sent nothing.
 */
export interface CheckedCode {
    code?: CodeReply & { testCode?: string };
    codeError?: { code: string; message: string; say?: () => string; details?: Record<string, unknown> };
}

type CodeRefused = { codeRefused?: { code: string; message: string; details?: Record<string, unknown> } };

@Injectable({ providedIn: 'root' })
export class SignInService {
    private readonly auth = inject(Auth);
    private readonly functions = inject(Functions);
    private readonly injector = inject(Injector);
    private readonly transloco = inject(TranslocoService);
    private readonly visitTracker = inject(VisitTracker);

    /**
     * The visit details sent with a call that may create an account; the server keeps
     * them only when it does (specs/visit-details-spec.md). Never stops a sign-up.
     */
    private async visit(): Promise<Record<string, unknown>> {
        try {
            return { visit: await this.visitTracker.collect() };
        } catch {
            return {};
        }
    }

    /**
     * Tickets from verified codes, by purpose and number or address. The step
     * after a code (create the account, set a new PIN) sends its ticket back, so
     * only this browser can use the code it verified (review F).
     */
    private readonly tickets = new Map<string, string>();

    /** When each function was last woken, by name. */
    private readonly warmedAt = new Map<string, number>();

    /**
     * Start the functions this page's sign-in methods use, without waiting:
     * each one would otherwise take seconds to start on its first call, one
     * after another through the steps. A warm-up call does nothing on the
     * server, and a failed one changes nothing.
     */
    warmUp(methods: { phone: boolean; google: boolean; emailPin?: boolean; usernames?: boolean }): void {
        this.warm([
            ...SIGN_IN_FUNCTIONS.email,
            ...(methods.emailPin ? SIGN_IN_FUNCTIONS.emailPin : []),
            ...(methods.phone ? SIGN_IN_FUNCTIONS.phone : []),
            ...(methods.google ? SIGN_IN_FUNCTIONS.google : []),
            ...(methods.usernames ? SIGN_IN_FUNCTIONS.usernames : []),
        ]);
    }

    /**
     * Wake these functions (`custom-<name>` for the app's own), each at most once every
     * WARM_UP_EVERY_MS, and only online: a warm-up offline is not counted, so the next
     * one goes. Never waits, never throws.
     */
    warm(names: readonly string[]): void {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        const now = Date.now();
        for (const name of new Set(names)) {
            if (now - (this.warmedAt.get(name) ?? -Infinity) < WARM_UP_EVERY_MS) continue;
            this.warmedAt.set(name, now);
            this.call(name, { warmUp: true }).catch(() => undefined);
        }
    }

    private rememberTicket(key: string, reply: { ticket?: string }): void {
        if (reply?.ticket) this.tickets.set(key, reply.ticket);
    }

    private async call<T>(name: string, data: Record<string, unknown>): Promise<T> {
        try {
            const result = await runInInjectionContext(this.injector, () => arcCallable(this.functions, name)(data));
            return result.data as T;
        } catch (err) {
            inMemberLanguage(err, this.transloco);
            throw err;
        }
    }

    /** A check's reply, its `codeRefused` turned into the error the request callable would have thrown (SP-D9). */
    private withCodeError<T extends object>(reply: T & CodeRefused): Omit<T, 'codeRefused'> & CheckedCode {
        const { codeRefused, ...rest } = reply;
        if (!codeRefused) return rest;
        const codeError = { ...codeRefused };
        inMemberLanguage(codeError, this.transloco);
        return { ...rest, codeError };
    }

    // --- Email ---------------------------------------------------------------

    /**
     * Registered (password), new (sign up), a login with no access to this site,
     * or `unfinished`: a recent sign-up whose record was never made, which the
     * next password sign-in finishes.
     */
    async checkEmail(email: string, options: { sendCode?: boolean; name?: string } = {}): Promise<EmailAccount> {
        // `sendCode`: a new address is emailed its sign-up code in the same call (SP-D6), and a
        // registered one the device or PIN reset code its next screen needs.
        const send = options.sendCode ? { sendCode: true, language: this.emailLanguage(), ...(options.name ? { name: options.name } : {}) } : {};
        return this.withCodeError(await this.call<EmailAccount & CodeRefused>('checkEmailAccount', { email, deviceKey: deviceKey(), ...send }));
    }

    // --- Email with a PIN (specs/sign-in-pin-spec.md) --------------------------

    /** Email a device code or a PIN reset code. While testing, the code comes back only where reset codes may be shown. */
    requestEmailPinCode(email: string, purpose: EmailPinPurpose): Promise<CodeReply & { testCode?: string; testCodeInLogs?: boolean }> {
        return this.call('requestEmailPinCode', { email, purpose, language: this.emailLanguage() });
    }

    /** Check a device or PIN reset code; its ticket goes with the PIN that follows. */
    async verifyEmailPinCode(email: string, code: string, purpose: EmailPinPurpose): Promise<{ verified: boolean }> {
        const reply = await this.call<{ verified: boolean; ticket?: string }>('verifySignupOtp', { email, code, purpose });
        this.rememberTicket(`email:${purpose}:${email.trim().toLowerCase()}`, reply);
        return { verified: reply.verified };
    }

    /** A new address, after its sign-up code: name and PIN create the account, which signs in. */
    async completeEmailSignup(email: string, name: string, pin: string): Promise<void> {
        const key = `email:signup:${email.trim().toLowerCase()}`;
        const { token } = await this.call<{ token: string }>('completeEmailSignup', { email, name, pin, ticket: this.tickets.get(key), deviceKey: deviceKey(), ...(await this.visit()) });
        this.tickets.delete(key);
        await this.signInWithToken(token);
    }

    async signInWithEmailPin(email: string, pin: string): Promise<void> {
        const key = `email:device:${email.trim().toLowerCase()}`;
        const ticket = this.tickets.get(key);
        const { token } = await this.call<{ token: string }>('signInWithEmailPin', { email, pin, deviceKey: deviceKey(), ...(ticket ? { ticket } : {}) });
        this.tickets.delete(key);
        await this.signInWithToken(token);
    }

    /** Forgot PIN, or a first PIN, after the PIN reset code. */
    async resetEmailPin(email: string, pin: string): Promise<void> {
        const key = `email:pin-reset:${email.trim().toLowerCase()}`;
        const { token } = await this.call<{ token: string }>('resetEmailPin', { email, pin, ticket: this.tickets.get(key), deviceKey: deviceKey() });
        this.tickets.delete(key);
        await this.signInWithToken(token);
    }

    /**
     * Email sign-up, after the browser created the password sign-in: the server
     * writes the record and its claims (functions/src/auth/emailAccount.ts), and
     * the token is refreshed so it carries them. `firstAdmin`: the setup wizard's
     * account, which needs no username even while the app requires one.
     */
    async createAccountRecord(name: string, options: { finish?: boolean; username?: string; firstAdmin?: boolean } = {}): Promise<{ id: string; created: boolean }> {
        const email = (this.auth.currentUser?.email ?? '').trim().toLowerCase();
        const ticket = this.tickets.get(`email:signup:${email}`);
        const result = await this.call<{ id: string; created: boolean }>('createAccountRecord', {
            name, ...(ticket ? { ticket } : {}), ...(options.finish ? { finish: true } : {}),
            ...(options.username ? { username: options.username } : {}),
            ...(options.firstAdmin ? { firstAdmin: true } : await this.visit()),
        });
        this.tickets.delete(`email:signup:${email}`);
        await this.auth.currentUser?.getIdToken(true);
        return result;
    }

    /**
     * Email a sign-up code to this address. `testMode`: the Simulated email
     * provider, where nothing is sent, and the code comes back as `testCode`.
     * `sameCode`: the address's code still worked, so it went again. The email is
     * in the page's language when the app worded it in that language.
     */
    requestSignupCode(email: string, name?: string): Promise<CodeReply & { testCode?: string }> {
        return this.call('requestSignupOtp', { email, ...(name ? { name } : {}), language: this.emailLanguage() });
    }

    /**
     * The language the code emails are asked for in: the one the page shows, the
     * member's (specs/app-email-spec.md, AE-D5).
     */
    private emailLanguage(): string {
        return this.transloco.getActiveLang();
    }

    /**
     * Forgot password: email this address a reset code (functions/src/auth/passwordReset.ts).
     * `sent: false`: the email engine sent nothing (email off, no provider), and
     * Firebase's own reset email is the way left. While testing with the Simulated
     * provider the code comes back as `testCode` when an admin turned that on, and
     * `testCodeInLogs` says it is only in Email Logs.
     */
    requestPasswordReset(email: string, by: ResetBy = 'email'): Promise<CodeReply & { testCode?: string; testCodeInLogs?: boolean; to?: string }> {
        return this.call('requestPasswordReset', { ...resetTarget(email, by), language: this.emailLanguage() });
    }

    /** Check the reset code sent to this address (or to the address on file for a username). */
    async verifyResetCode(email: string, code: string, by: ResetBy = 'email'): Promise<{ verified: boolean }> {
        const reply = await this.call<{ verified: boolean; ticket?: string }>('verifySignupOtp', { ...resetTarget(email, by), code, purpose: 'reset' });
        this.rememberTicket(`${by}:reset:${email.trim().toLowerCase()}`, reply);
        return { verified: reply.verified };
    }

    /** The new password, with the ticket from checking the code. Signing in is the caller's next step. */
    async resetPassword(email: string, password: string, by: ResetBy = 'email'): Promise<void> {
        const key = `${by}:reset:${email.trim().toLowerCase()}`;
        await this.call('resetPassword', { ...resetTarget(email, by), password, ticket: this.tickets.get(key) });
        this.tickets.delete(key);
    }

    // --- Usernames (specs/usernames-terms-dark-spec.md) ------------------------

    /** The live check while a username is typed: `available`, `taken` (with a `suggestion`) or `invalid`. */
    checkUsername(username: string): Promise<UsernameCheck> {
        return this.call('checkUsername', { username });
    }

    /** The first step for a username: `registered` with what it signs in with, or `unknown`. Never an email. */
    checkUsernameAccount(username: string): Promise<UsernameAccount> {
        return this.call('checkUsernameAccount', { username });
    }

    /** Sign in with a username and password: the server checks the password and returns a token. */
    async signInWithUsername(username: string, password: string): Promise<void> {
        const { token } = await this.call<{ token: string }>('signInWithUsername', { username, password });
        await this.signInWithToken(token);
    }

    /** Signed in: choose or change your own username ('' takes it off while usernames are optional). */
    setUsername(username: string): Promise<{ username: string }> {
        return this.call('setUsername', { username });
    }

    /** Signed in: accept the terms version the page showed (functions/src/auth/terms.ts). */
    acceptTerms(version: string): Promise<{ accepted: boolean }> {
        return this.call('acceptTerms', { version });
    }

    /** Check the sign-up code sent to this address. */
    async verifySignupCode(email: string, code: string): Promise<{ verified: boolean }> {
        const reply = await this.call<{ verified: boolean; ticket?: string }>('verifySignupOtp', { email, code });
        this.rememberTicket(`email:signup:${email.trim().toLowerCase()}`, reply);
        return { verified: reply.verified };
    }

    // --- The account's claims and deletion (docs/app/account-contract.html) ------

    /**
     * Make sure the ID token carries this record's `arccms_uid` and its role as
     * `arccms_role`: asks the server to set the claims when the token lacks or
     * disagrees with them (an account made before a claim existed, or a role
     * changed since), then refreshes the token. Returns whether it had to.
     */
    async ensureRecordClaim(userDocId: string, role = ''): Promise<boolean> {
        const user = this.auth.currentUser;
        if (!user || !userDocId) return false;
        const { claims } = await user.getIdTokenResult();
        if (claims['arccms_uid'] === userDocId && (claims['arccms_role'] ?? '') === (role || '')) return false;
        await this.call('refreshMyClaims', {});
        await user.getIdToken(true);
        return true;
    }

    /**
     * Delete the signed-in account. `freshProof`: from the fresh code dialog, needed once
     * the sign-in is more than 10 minutes old (refused with `fresh-code-required`).
     */
    deleteMyAccount(freshProof?: string): Promise<{ deleted: boolean }> {
        return this.call('deleteMyAccount', freshProof ? { freshProof } : {});
    }

    // --- Phone ---------------------------------------------------------------

    /** `sendCode`: when the next screen is the code screen, the code goes in the same call (SP-D5). */
    async checkPhone(phone: string, options: { sendCode?: boolean } = {}): Promise<PhoneAccount> {
        return this.withCodeError(await this.call<PhoneAccount & CodeRefused>('checkPhoneAccount', {
            phone, deviceKey: deviceKey(), ...(options.sendCode ? { sendCode: true } : {}),
        }));
    }

    /**
     * `testMode`: the Test SMS provider, where nothing is sent. A sign-up code
     * then comes back as `testCode`, and so does a reset code when an admin turned
     * on "Show PIN reset codes on screen" (Settings, SMS); otherwise reset and link
     * codes are in SMS Logs only. `sameCode`: the number's code still worked, so
     * it went again.
     */
    requestPhoneCode(phone: string, purpose: PhoneOtpPurpose): Promise<CodeReply & { testCode?: string }> {
        return this.call('requestPhoneOtp', { phone, purpose });
    }

    async verifyPhoneCode(phone: string, code: string, purpose: PhoneOtpPurpose): Promise<{ verified: boolean }> {
        const reply = await this.call<{ verified: boolean; ticket?: string }>('verifyPhoneOtp', { phone, code, purpose });
        this.rememberTicket(`phone:${purpose}:${phone}`, reply);
        return { verified: reply.verified };
    }

    async completePhoneSignup(phone: string, name: string, pin: string): Promise<void> {
        const ticket = this.tickets.get(`phone:signup:${phone}`);
        const { token } = await this.call<{ token: string }>('completePhoneSignup', { phone, name, pin, ticket, deviceKey: deviceKey(), ...(await this.visit()) });
        this.tickets.delete(`phone:signup:${phone}`);
        await this.signInWithToken(token);
    }

    /** The PIN; on a device not proved yet, with the ticket from its device code. */
    async signInWithPin(phone: string, pin: string): Promise<void> {
        const ticket = this.tickets.get(`phone:device:${phone}`);
        const { token } = await this.call<{ token: string }>('signInWithPin', { phone, pin, deviceKey: deviceKey(), ...(ticket ? { ticket } : {}) });
        this.tickets.delete(`phone:device:${phone}`);
        await this.signInWithToken(token);
    }

    async resetPin(phone: string, pin: string): Promise<void> {
        const ticket = this.tickets.get(`phone:reset:${phone}`);
        const { token } = await this.call<{ token: string }>('resetPin', { phone, pin, ticket, deviceKey: deviceKey() });
        this.tickets.delete(`phone:reset:${phone}`);
        await this.signInWithToken(token);
    }

    /**
     * Signed in: choose or change the PIN. Changing one the account has needs it as
     * `currentPin` (a first PIN needs none), or, forgotten or locked, a fresh code's
     * `proof` for `reset-pin`. `passwordRemoved`: an email account's password went
     * with it (email PIN sign-in). A reset with a `proof` signs every other device out
     * and answers with a token that signs this one back in, which it does here.
     */
    async setPin(pin: string, currentPin?: string, proof?: string): Promise<{ saved: boolean; passwordRemoved?: boolean }> {
        const { token, ...result } = await this.call<{ saved: boolean; passwordRemoved?: boolean; token?: string }>('setPin', {
            pin, ...(currentPin ? { currentPin } : {}), ...(proof ? { proof } : {}), deviceKey: deviceKey(),
        });
        if (token) await this.signInWithToken(token);
        // The session still lists the password until it reloads.
        else if (result.passwordRemoved) await this.auth.currentUser?.reload().catch(() => undefined);
        return result;
    }

    /**
     * Signed in: whether the account has a PIN, so changing it asks for the current one,
     * and whether wrong tries locked it, so the profile offers a code straight away.
     */
    async pinStatus(): Promise<{ hasPin: boolean; locked: boolean }> {
        const { hasPin, locked } = await this.call<{ hasPin: boolean; locked?: boolean }>('setPin', { status: true });
        return { hasPin: hasPin === true, locked: hasPin === true && locked === true };
    }

    /** Signed in: remember this device for PIN sign-in, so "Ask for a code on a new device" asks nothing here. */
    rememberThisDevice(): Promise<{ remembered: boolean }> {
        return this.call('rememberThisDevice', { deviceKey: deviceKey() });
    }

    private signInWithToken(token: string): Promise<UserCredential> {
        return runInInjectionContext(this.injector, () => signInWithCustomToken(this.auth, token));
    }

    // --- Google --------------------------------------------------------------

    /**
     * Google popup, then make sure the person has a record, and a token carrying its claims.
     * Refused because new accounts use a mobile number only: the Google sign-in this popup
     * itself made is deleted, so it can be connected to the account they make with a number.
     */
    async signInWithGoogle(): Promise<boolean> {
        const result = await runInInjectionContext(this.injector, () => signInWithPopup(this.auth, new GoogleAuthProvider()));
        const { created } = await this.call<{ created?: boolean }>('ensureGoogleAccount', await this.visit()).catch(async (err) => {
            // Only one Firebase says is new: an older one may be another app's user.
            if (readSignInError(err).reason === 'signup-phone-only' && getAdditionalUserInfo(result)?.isNewUser) {
                await result.user.delete().catch(() => undefined);
            }
            throw err;
        });
        await this.auth.currentUser?.getIdToken(true);
        return created === true;
    }

    /** The Google credential from a failed popup, to link after the password sign-in. */
    googleCredentialFrom(err: unknown): AuthCredential | null {
        return GoogleAuthProvider.credentialFromError(err as never);
    }

    async linkCredential(credential: AuthCredential): Promise<void> {
        const user = this.auth.currentUser;
        if (user) await runInInjectionContext(this.injector, () => linkWithCredential(user, credential));
    }

    /** Profile: connect Google to the signed-in account. */
    async connectGoogle(): Promise<void> {
        const user = this.auth.currentUser;
        if (!user) throw { code: 'unauthenticated', message: this.injector.get(TranslocoService).translate('member.errors.sign_in_again') };
        await runInInjectionContext(this.injector, () => linkWithPopup(user, new GoogleAuthProvider()));
    }

    /** Whether the signed-in account has Google connected. */
    hasGoogle(): boolean {
        return this.hasProvider('google.com');
    }

    /** Whether the signed-in account has a password (email sign-in). */
    hasPassword(): boolean {
        return this.hasProvider('password');
    }

    private hasProvider(providerId: string): boolean {
        return !!this.auth.currentUser?.providerData.some((p) => p.providerId === providerId);
    }

    // --- Adding or moving an email or number ---------------------------------

    checkForLink(identifier: string): Promise<LinkCheck> {
        return this.call('checkIdentifierForLink', { identifier });
    }

    /** `testMode`: the Simulated email provider; the code is in Email Logs only. */
    requestEmailLinkCode(email: string): Promise<CodeReply> {
        return this.call('requestEmailLinkOtp', { email, language: this.emailLanguage() });
    }

    verifyEmailLinkCode(email: string, code: string): Promise<{ verified: boolean }> {
        return this.call('verifySignupOtp', { email, code, purpose: 'link' });
    }

    /** `freshProof`: from the fresh code dialog, needed when the account has a way in already. */
    async linkEmail(email: string, password?: string, freshProof?: string): Promise<{ moved: boolean }> {
        const result = await this.call<{ moved: boolean }>('linkEmail', { email, ...(password ? { password } : {}), ...(freshProof ? { freshProof } : {}) });
        // The session still carries the old address until the token refreshes.
        await this.auth.currentUser?.reload();
        await this.auth.currentUser?.getIdToken(true);
        return result;
    }

    /** `freshProof`: from the fresh code dialog, needed when the account has a way in already. */
    linkPhone(phone: string, pin?: string, freshProof?: string): Promise<{ moved: boolean }> {
        return this.call('linkPhone', { phone, ...(pin ? { pin } : {}), ...(freshProof ? { freshProof } : {}) });
    }
}
