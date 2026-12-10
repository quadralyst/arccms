import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { SignInMethodsComponent } from './sign-in-methods.component';
import { english } from '../../../../test/english';
import { standInText } from '../../../../test/live-text';
import { SentCodes } from '../sent-codes';
import { NEVER, of } from 'rxjs';
import { AuthState } from '../auth.store';
import { refusal, SignInService } from '../sign-in.service';
import { FreshCodeService } from '../../../core/sign-in/fresh-code.service';
import { ToastService } from '../../../../shared/services/toast.service';
import { SIGN_IN_SETTINGS_CACHE_KEY, UserSettingService } from '../../admin/(settings)/user-setting/user-setting.service';

const proto = SignInMethodsComponent.prototype as unknown as Record<string, (this: unknown, ...args: unknown[]) => Promise<void>>;

/** A stand-in for the component: its signals plus mocked services. */
function ctx(check: Record<string, unknown> = { status: 'available' }, countryCode = '91', countries: string[] = [], listed = true) {
    const country = ({ '91': 'IN', '44': 'GB', '1': 'US' } as Record<string, string>)[countryCode];
    const c: Record<string, any> = {
        t: english,
        lang: () => 'en',
        countryCode: signal(countryCode),
        phoneCountries: signal(countries.length ? countries : [country]),
        countriesListed: signal(listed),
        phoneCountry: signal(country),
        flow: signal<any>(null),
        busy: signal(false),
        error: standInText(),
        message: standInText(),
        secret: signal(''),
        secretAgain: signal(''),
        // The two rows of a new PIN: what check() finds in them (the rows themselves are new-pin-input.component.spec.ts).
        newPinField: () => newPin,
        testCodeInLogs: signal(false),
        notice: standInText(),
        resendIn: signal(0),
        resendClock: { stop: vi.fn(), start: vi.fn() },
        sentCodes: new SentCodes(),
        startCountdown: vi.fn(),
        changingPin: signal(false),
        hasCurrentPin: signal(false),
        pinLoading: signal(false),
        pinLocked: signal(false),
        resetProof: signal<string | null>(null),
        currentPin: signal(''),
        currentPinBoxes: () => currentBoxes,
        codeBoxes: () => ({ reset: vi.fn(), value: () => '' }),
        toast: { success: vi.fn() },
        // No email or number yet: no fresh code (the tests below that need one set it).
        user: signal<any>({ email: '' }),
        freshCode: { confirm: vi.fn().mockResolvedValue('proof-1') },
        authStore: { refreshCurrentUser: vi.fn().mockResolvedValue(null), currentUser: () => ({ name: 'Asha Rao' }) },
        signIn: {
            checkForLink: vi.fn().mockResolvedValue({ kind: 'phone', value: '+919876543210', needsPin: false, ...check }),
            requestPhoneCode: vi.fn().mockResolvedValue({ sent: true }),
            requestEmailLinkCode: vi.fn().mockResolvedValue({ sent: true }),
            verifyPhoneCode: vi.fn().mockResolvedValue({ verified: true }),
            verifyEmailLinkCode: vi.fn().mockResolvedValue({ verified: true }),
            linkPhone: vi.fn().mockResolvedValue({ moved: false }),
            linkEmail: vi.fn().mockResolvedValue({ moved: false }),
            pinStatus: vi.fn().mockResolvedValue({ hasPin: false, locked: false }),
        },
    };
    for (const name of ['run', 'requestCode', 'finish', 'reset', 'typedPhone', 'phoneError', 'readNewPin', 'pinRefused', 'needsFreshCode', 'askFreshCode']) c[name] = (proto as any)[name].bind(c);
    return c;
}

/** The new-PIN rows in the stand-in: both hold `pin`, or `again` differs. */
let newPin: { check: ReturnType<typeof vi.fn>; restart: ReturnType<typeof vi.fn> };
/** The current PIN row in the stand-in. */
let currentBoxes = { reset: vi.fn(), focus: vi.fn() };
beforeEach(() => { currentBoxes = { reset: vi.fn(), focus: vi.fn() }; });

function rowsHold(pin: string, again = pin): void {
    newPin = {
        check: vi.fn(() => (again === pin ? { pin } : { problem: 'member.auth.pins_mismatch' })),
        restart: vi.fn(),
    };
}
beforeEach(() => rowsHold(''));

describe('SignInMethodsComponent', () => {
    it('sends the code straight away for a free number', async () => {
        const c = ctx();
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
        await proto['sendCode'].call(c);
        expect(c['signIn'].requestPhoneCode).toHaveBeenCalledWith('+919876543210', 'link');
        expect(c['flow']().step).toBe('code');
    });

    it('says a number or email on another account is taken when the app keeps it there, and sends no code (F44)', async () => {
        const c = ctx({ status: 'taken' });
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
        await proto['sendCode'].call(c);
        expect(c['error']()).toBe('This number is on another account. Use a different number.');
        expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();
        expect(c['flow']().step).toBe('enter');
    });

    it('reads a number against the site\'s default country code (Settings, SMS)', async () => {
        const c = ctx({ value: '+447700900123' }, '44');
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '07700 900123', check: null });
        await proto['sendCode'].call(c);
        expect(c['error']()).toBe('');
        expect(c['signIn'].requestPhoneCode).toHaveBeenCalledWith('+447700900123', 'link');
    });

    it('checks the number with its country code, from the country beside the box', async () => {
        const c = ctx({ value: '+447700900123' }, '91', ['IN', 'GB']);
        c['phoneCountry'].set('GB');
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '07700 900123', check: null });
        await proto['sendCode'].call(c);
        expect(c['signIn'].checkForLink).toHaveBeenCalledWith('+447700900123');
    });

    it('turns down a number from a country the site does not take, naming the ones it does', async () => {
        const c = ctx();
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '+44 7700 900123', check: null });
        await proto['sendCode'].call(c);
        expect(c['error']()).toBe('This site takes mobile numbers from India only.');
        expect(c['signIn'].checkForLink).not.toHaveBeenCalled();
    });

    it('leaves a number with its own code to the server when the list is not known', async () => {
        const c = ctx({ value: '+447700900123' }, '91', [], false);
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '+44 7700 900123', check: null });
        await proto['sendCode'].call(c);
        expect(c['signIn'].checkForLink).toHaveBeenCalledWith('+447700900123');
    });

    it('moves a pasted number\'s code to the chip', async () => {
        const c = ctx({}, '91', ['IN', 'GB']);
        c['setTyped'] = (proto as any)['setTyped'].bind(c);
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '+44 7700 900123', check: null });
        (proto as any)['cleanTyped'].call(c);
        await new Promise((r) => setTimeout(r));
        expect(c['phoneCountry']()).toBe('GB');
        expect(c['flow']().typed).toBe('7700900123');
    });

    it('says what is wrong with a number, as the sign-in page does', async () => {
        const c = ctx();
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '1234567890', check: null });
        await proto['sendCode'].call(c);
        expect(c['error']()).toMatch(/start with 6, 7, 8 or 9/);
        expect(c['signIn'].checkForLink).not.toHaveBeenCalled();
    });

    it('says a number is on another account first, and sends the code on the next press', async () => {
        const c = ctx({ status: 'other' });
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
        await proto['sendCode'].call(c);
        expect(c['flow']().check.status).toBe('other');
        expect(c['flow']().step).toBe('enter');
        expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();

        await proto['sendCode'].call(c);
        expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
        expect(c['flow']().step).toBe('code');
    });

    it('with the Simulated email provider, says the code is in Email Logs', async () => {
        const c = ctx({ kind: 'email', value: 'new@example.com', needsPassword: false });
        c['signIn'].requestEmailLinkCode.mockResolvedValue({ sent: true, testMode: true });
        c['flow'].set({ kind: 'email', step: 'enter', typed: 'new@example.com', check: null });
        await proto['sendCode'].call(c);
        expect(c['signIn'].requestEmailLinkCode).toHaveBeenCalledWith('new@example.com');
        expect(c['testCodeInLogs']()).toBe(true);
    });

    it('says nothing about logs when the email really went out', async () => {
        const c = ctx({ kind: 'email', value: 'new@example.com', needsPassword: false });
        c['flow'].set({ kind: 'email', step: 'enter', typed: 'new@example.com', check: null });
        await proto['sendCode'].call(c);
        expect(c['testCodeInLogs']()).toBe(false);
    });

    it('refuses a number that is already yours without sending anything', async () => {
        const c = ctx({ status: 'yours' });
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
        await proto['sendCode'].call(c);
        expect(c['error']()).toBe('This number is already on your account.');
        expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();
    });

    it('keeps refusing on every press while the value is the same, and checks again once it changes', async () => {
        const refusals: [Record<string, unknown>, 'phone' | 'email', string, string][] = [
            [{ status: 'yours' }, 'phone', '98765 43210', 'This number is already on your account.'],
            [{ status: 'taken' }, 'phone', '98765 43210', 'This number is on another account. Use a different number.'],
            [{ kind: 'email', value: 'a@b.co', status: 'yours' }, 'email', 'a@b.co', 'This email is already on your account.'],
            [{ kind: 'email', value: 'a@b.co', status: 'taken' }, 'email', 'a@b.co', 'This email is on another account. Use a different email.'],
            [{ kind: 'email', value: 'a@b.co', status: 'blocked' }, 'email', 'a@b.co', 'This email is used by an account that cannot be moved here.'],
        ];
        for (const [check, kind, typed, says] of refusals) {
            const c = ctx(check);
            c['flow'].set({ kind, step: 'enter', typed, check: null });
            await proto['sendCode'].call(c);
            expect(c['error']()).toBe(says);
            c['error'].set('');
            await proto['sendCode'].call(c);
            expect(c['error']()).toBe(says);
            expect(c['signIn'].checkForLink).toHaveBeenCalledTimes(1);
            expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();
            expect(c['signIn'].requestEmailLinkCode).not.toHaveBeenCalled();
            expect(c['flow']().step).toBe('enter');
        }

        // A different value is checked afresh, and a free one gets its code.
        const c = ctx({ status: 'yours' });
        c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
        await proto['sendCode'].call(c);
        c['signIn'].checkForLink.mockResolvedValue({ kind: 'phone', value: '+919876543211', needsPin: false, status: 'available' });
        proto['setTyped'].call(c, '98765 43211');
        await proto['sendCode'].call(c);
        expect(c['signIn'].checkForLink).toHaveBeenCalledTimes(2);
        expect(c['signIn'].requestPhoneCode).toHaveBeenCalledWith('+919876543211', 'link');
    });

    it('asks for a PIN after the code when the account has none, then links with it', async () => {
        const c = ctx({ needsPin: true });
        c['flow'].set({ kind: 'phone', step: 'code', typed: '98765 43210', check: { kind: 'phone', value: '+919876543210', status: 'available', needsPin: true } });
        await proto['verifyCode'].call(c, '123456');
        expect(c['flow']().step).toBe('secret');

        // Typed twice: two that differ link nothing.
        rowsHold('246810', '246801');
        await proto['finish'].call(c);
        expect(c['signIn'].linkPhone).not.toHaveBeenCalled();
        expect(c['error']()).toBe(english('member.auth.pins_mismatch'));

        rowsHold('246810');
        await proto['finish'].call(c);
        expect(c['signIn'].linkPhone).toHaveBeenCalledWith('+919876543210', '246810', undefined);
        expect(c['message']()).toBe('Phone number saved.');
        expect(c['flow']()).toBeNull();
    });

    it('links an email right after the code when a password is already set, and says when it moved', async () => {
        const c = ctx();
        c['signIn'].linkEmail.mockResolvedValue({ moved: true });
        c['flow'].set({ kind: 'email', step: 'code', typed: 'a@b.co', check: { kind: 'email', value: 'a@b.co', status: 'other', needsPassword: false } });
        await proto['verifyCode'].call(c, '123456');
        expect(c['signIn'].verifyEmailLinkCode).toHaveBeenCalledWith('a@b.co', '123456');
        expect(c['signIn'].linkEmail).toHaveBeenCalledWith('a@b.co', undefined, undefined);
        expect(c['message']()).toBe('Email moved to this account.');
        expect(c['authStore'].refreshCurrentUser).toHaveBeenCalled();
    });

    describe('an account with a way in already confirms it is them first (fresh code)', () => {
        it('asks for the fresh code before any code goes to the new number, and links with its proof', async () => {
            const c = ctx();
            c['user'].set({ email: 'asha@example.com' });
            c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
            await proto['sendCode'].call(c);
            expect(c['freshCode'].confirm).toHaveBeenCalledWith({ purpose: 'link-phone' });
            expect(c['freshCode'].confirm.mock.invocationCallOrder[0]).toBeLessThan(c['signIn'].requestPhoneCode.mock.invocationCallOrder[0]);
            expect(c['flow']()).toMatchObject({ step: 'code', proof: 'proof-1' });

            await proto['verifyCode'].call(c, '123456');
            expect(c['signIn'].linkPhone).toHaveBeenCalledWith('+919876543210', undefined, 'proof-1');
            expect(c['message']()).toBe('Phone number saved.');
        });

        it('sends nothing to the new address when the fresh code is cancelled, and says why', async () => {
            const c = ctx({ kind: 'email', value: 'new@example.com' });
            c['user'].set({ email: '', phone: '+919811112222' });
            c['freshCode'].confirm.mockResolvedValue(null);
            c['flow'].set({ kind: 'email', step: 'enter', typed: 'new@example.com', check: null });
            await proto['sendCode'].call(c);
            expect(c['freshCode'].confirm).toHaveBeenCalledWith({ purpose: 'link-email' });
            expect(c['signIn'].requestEmailLinkCode).not.toHaveBeenCalled();
            expect(c['flow']().step).toBe('enter');
            expect(c['error']()).toBe(english('member.methods.fresh_code_needed'));
        });

        it('asks again and retries once when the server says the proof ran out', async () => {
            const c = ctx();
            c['signIn'].linkEmail
                .mockRejectedValueOnce({ code: 'functions/permission-denied', message: 'x', details: { reason: 'fresh-code-required' } })
                .mockResolvedValueOnce({ moved: false });
            c['freshCode'].confirm.mockResolvedValue('proof-2');
            c['flow'].set({ kind: 'email', step: 'code', typed: 'a@b.co', proof: 'proof-1', check: { kind: 'email', value: 'a@b.co', status: 'available', needsPassword: false } });
            await proto['finish'].call(c);
            expect(c['signIn'].linkEmail.mock.calls.map((call: unknown[]) => call[2])).toEqual(['proof-1', 'proof-2']);
            expect(c['message']()).toBe(english('member.methods.email_saved'));
        });
    });

    it('shows a wrong code in place and keeps the flow open', async () => {
        const c = ctx();
        c['signIn'].verifyPhoneCode.mockRejectedValue({ code: 'functions/invalid-argument', message: "That code didn't work." });
        c['flow'].set({ kind: 'phone', step: 'code', typed: '', check: { kind: 'phone', value: '+919876543210', status: 'available' } });
        await proto['verifyCode'].call(c, '000000');
        expect(c['error']()).toBe("That code didn't work.");
        expect(c['flow']().step).toBe('code');
    });

    it('refuses a first password that is too easy to guess, saying why, before asking the server (F22)', async () => {
        const c = ctx({ kind: 'email', value: 'asha.rao@example.com', status: 'available', needsPassword: true });
        c['flow'].set({ kind: 'email', step: 'secret', typed: '', check: { kind: 'email', value: 'asha.rao@example.com', status: 'available', needsPassword: true } });
        for (const [password, problem] of [['short', 'short'], ['Password123!', 'common'], ['Asha@2024', 'personal']]) {
            c['secret'].set(password);
            c['secretAgain'].set(password);
            await proto['finish'].call(c);
            expect(c['error']()).toBe(english(`member.auth.password_error.${problem}`));
        }
        expect(c['signIn'].linkEmail).not.toHaveBeenCalled();
    });

    it('links an email with a first password only once it is typed the same twice', async () => {
        const c = ctx({ kind: 'email', value: 'asha.rao@example.com', status: 'available', needsPassword: true });
        c['flow'].set({ kind: 'email', step: 'secret', typed: '', check: { kind: 'email', value: 'asha.rao@example.com', status: 'available', needsPassword: true } });
        c['secret'].set('river-lamp-2024');
        c['secretAgain'].set('river-lamp-2042');
        await proto['finish'].call(c);
        expect(c['signIn'].linkEmail).not.toHaveBeenCalled();
        expect(c['error']()).toBe(english('member.auth.passwords_mismatch'));

        c['secretAgain'].set('river-lamp-2024');
        await proto['finish'].call(c);
        expect(c['signIn'].linkEmail).toHaveBeenCalledWith('asha.rao@example.com', 'river-lamp-2024', undefined);
    });

    describe('a code already asked for (specs/sign-in-codes-spec.md)', () => {
        it('starting again with the same number goes to the code boxes without sending, and keeps the countdown', async () => {
            const c = ctx();
            c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
            await proto['sendCode'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
            expect(c['startCountdown']).toHaveBeenLastCalledWith(60);

            c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
            await proto['sendCode'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
            expect(c['flow']().step).toBe('code');
            expect(c['startCountdown'].mock.calls.at(-1)[0]).toBeGreaterThan(55);
        });

        it('turns "please wait" into the countdown with a quiet line, and goes to the code boxes', async () => {
            const c = ctx();
            c['signIn'].requestPhoneCode.mockRejectedValue({ code: 'functions/resource-exhausted', message: 'Please wait 39s', details: { reason: 'wait', wait: 39 } });
            c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
            await proto['sendCode'].call(c);
            expect(c['startCountdown']).toHaveBeenLastCalledWith(39);
            expect(c['notice']()).toMatch(/sent a code a moment ago/);
            expect(c['error']()).toBe('');
            expect(c['flow']().step).toBe('code');
        });

        it('a code asked for again inside the minute: the countdown and the quiet line, nothing new sent (F22)', async () => {
            const c = ctx();
            c['signIn'].requestPhoneCode.mockResolvedValue({ sent: true, alreadySent: true, wait: 33 });
            c['flow'].set({ kind: 'phone', step: 'enter', typed: '98765 43210', check: null });
            await proto['sendCode'].call(c);
            expect(c['startCountdown']).toHaveBeenLastCalledWith(33);
            expect(c['notice']()).toMatch(/sent a code a moment ago/);
            expect(c['flow']().step).toBe('code');
        });

        it('waits for the countdown before Resend', async () => {
            const c = ctx();
            c['resendIn'].set(20);
            c['flow'].set({ kind: 'phone', step: 'code', typed: '', check: { kind: 'phone', value: '+919876543210', status: 'available' } });
            await proto['resend'].call(c);
            expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();
        });

        it('says Resend sent the same code again (SC-D12)', async () => {
            const c = ctx();
            c['signIn'].requestPhoneCode.mockResolvedValue({ sent: true, sameCode: true });
            c['flow'].set({ kind: 'phone', step: 'code', typed: '', check: { kind: 'phone', value: '+919876543210', status: 'available' } });
            await proto['resend'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledWith('+919876543210', 'link');
            expect(c['notice']()).toBe('We sent the same code again.');
        });
    });

    it('saves a PIN, and says so when the email account\'s password went with it (specs/sign-in-pin-spec.md)', async () => {
        const c = ctx();
        rowsHold('604175');
        c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true, passwordRemoved: true });
        await proto['savePin'].call(c);
        expect(c['signIn'].setPin).toHaveBeenCalledWith('604175', undefined);
        expect(c['message']()).toBe('PIN saved. Sign in with it from now on: your password no longer works.');
        c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
        rowsHold('604175');
        await proto['savePin'].call(c);
        expect(c['message']()).toBe(english('member.methods.pin_changed'));
    });

    it('saves no PIN when the two rows differ, and empties both when the server finds it too easy', async () => {
        const c = ctx();
        c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
        rowsHold('604175', '604157');
        await proto['savePin'].call(c);
        expect(c['signIn'].setPin).not.toHaveBeenCalled();
        expect(c['error']()).toBe(english('member.auth.pins_mismatch'));

        rowsHold('111111');
        c['signIn'].setPin = vi.fn().mockRejectedValue({ code: 'functions/invalid-argument', message: 'Too easy.', details: { reason: 'weak-pin' } });
        await proto['savePin'].call(c);
        expect(c['error']()).toBe('Too easy.');
        expect(newPin.restart).toHaveBeenCalled();
    });

    it('changes the PIN from the email row when there is no number', async () => {
        const c = ctx();
        c['pinRow'] = signal('phone');
        await proto['startPinChange'].call(c, 'email');
        expect(c['pinRow']()).toBe('email');
        expect(c['changingPin']()).toBe(true);
    });

    describe('changing a PIN the account has', () => {
        it('asks for the current PIN when the account has one, and none for a first PIN', async () => {
            const c = ctx();
            c['pinRow'] = signal('phone');
            c['signIn'].pinStatus.mockResolvedValue({ hasPin: true, locked: false });
            await proto['startPinChange'].call(c, 'phone');
            expect(c['hasCurrentPin']()).toBe(true);
            expect(c['busy']()).toBe(false);

            c['signIn'].pinStatus.mockResolvedValue({ hasPin: false, locked: false });
            await proto['startPinChange'].call(c, 'phone');
            expect(c['hasCurrentPin']()).toBe(false);
        });

        it('waits for the answer without looking busy: Save neither spins nor saves meanwhile (QA, 9 Dec)', async () => {
            const c = ctx();
            c['pinRow'] = signal('phone');
            let answer!: (status: { hasPin: boolean; locked: boolean }) => void;
            c['signIn'].pinStatus.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
            c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
            rowsHold('604175');
            const started = proto['startPinChange'].call(c, 'phone');
            expect(c['pinLoading']()).toBe(true);
            expect(c['busy']()).toBe(false);
            await proto['savePin'].call(c);
            expect(c['signIn'].setPin).not.toHaveBeenCalled();
            answer({ hasPin: true, locked: false });
            await started;
            expect(c['pinLoading']()).toBe(false);
            expect(c['hasCurrentPin']()).toBe(true);
        });

        it('sends the current PIN with the new one, and saves nothing until it is typed', async () => {
            const c = ctx();
            c['hasCurrentPin'].set(true);
            c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['signIn'].setPin).not.toHaveBeenCalled();
            expect(c['error']()).toBe(english('member.auth.server_error.current_pin_required'));
            expect(currentBoxes.focus).toHaveBeenCalled();

            c['currentPin'].set('246810');
            await proto['savePin'].call(c);
            expect(c['signIn'].setPin).toHaveBeenCalledWith('604175', '246810');
            expect(c['message']()).toBe(english('member.methods.pin_changed'));
        });

        it('empties the current PIN after a wrong one, and shows the row when the server asks for it', async () => {
            const c = ctx();
            c['hasCurrentPin'].set(true);
            c['currentPin'].set('000000');
            c['signIn'].setPin = vi.fn().mockRejectedValue({ code: 'functions/permission-denied', message: 'Wrong PIN. 4 tries left.', details: { reason: 'wrong', remaining: 4 } });
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['error']()).toBe('Wrong PIN. 4 tries left.');
            expect(c['currentPin']()).toBe('');
            expect(currentBoxes.reset).toHaveBeenCalled();

            c['hasCurrentPin'].set(false);
            c['signIn'].setPin = vi.fn().mockRejectedValue({ code: 'functions/failed-precondition', message: 'Enter your current PIN.', details: { reason: 'current-pin-required' } });
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['hasCurrentPin']()).toBe(true);
        });
    });

    describe('a forgotten or locked PIN (QA, 9 Dec)', () => {
        const locked = { code: 'functions/resource-exhausted', message: 'Too many tries. Reset your PIN with a code.', details: { reason: 'locked' } };

        it('locked by a wrong try: the note offers a code, and Save does nothing until one is confirmed', async () => {
            const c = ctx();
            c['hasCurrentPin'].set(true);
            c['currentPin'].set('000000');
            c['signIn'].setPin = vi.fn().mockRejectedValue(locked);
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['pinLocked']()).toBe(true);
            // Not the sign-in page's words, which point at a Forgot PIN this page has no flow for
            expect(c['error']()).toBe('');
            expect(c['currentPin']()).toBe('');
            c['signIn'].setPin.mockClear();
            await proto['savePin'].call(c);
            expect(c['signIn'].setPin).not.toHaveBeenCalled();
        });

        it('knows it is locked as Change PIN opens', async () => {
            const c = ctx();
            c['pinRow'] = signal('phone');
            c['signIn'].pinStatus.mockResolvedValue({ hasPin: true, locked: true });
            await proto['startPinChange'].call(c, 'phone');
            expect(c['pinLocked']()).toBe(true);
        });

        it('a reset-pin code stands in for the current PIN, and the new PIN saves with its proof', async () => {
            const c = ctx();
            c['changingPin'].set(true);
            c['hasCurrentPin'].set(true);
            c['pinLocked'].set(true);
            c['freshCode'].confirm.mockResolvedValue('proof-1');
            await proto['resetPinWithCode'].call(c);
            expect(c['freshCode'].confirm).toHaveBeenCalledWith({ purpose: 'reset-pin' });
            expect(c['resetProof']()).toBe('proof-1');

            c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['signIn'].setPin).toHaveBeenCalledWith('604175', undefined, 'proof-1');
            expect(c['message']()).toBe(english('member.methods.pin_changed'));
            expect(c['pinLocked']()).toBe(false);
            expect(c['resetProof']()).toBeNull();
        });

        it('Forgot PIN works the same before any lock; a cancelled code changes nothing', async () => {
            const c = ctx();
            c['changingPin'].set(true);
            c['hasCurrentPin'].set(true);
            c['freshCode'].confirm.mockResolvedValue(null);
            await proto['resetPinWithCode'].call(c);
            expect(c['resetProof']()).toBeNull();
            expect(c['hasCurrentPin']()).toBe(true);

            c['freshCode'].confirm.mockResolvedValue('proof-2');
            await proto['resetPinWithCode'].call(c);
            c['signIn'].setPin = vi.fn().mockResolvedValue({ saved: true });
            rowsHold('604175');
            await proto['savePin'].call(c);
            // No current PIN asked for: the code stood in for it
            expect(c['signIn'].setPin).toHaveBeenCalledWith('604175', undefined, 'proof-2');
        });

        it('a proof that ran out goes back to asking for a code', async () => {
            const c = ctx();
            c['changingPin'].set(true);
            c['pinLocked'].set(true);
            c['resetProof'].set('proof-1');
            c['signIn'].setPin = vi.fn().mockRejectedValue({ code: 'functions/permission-denied', message: 'Please confirm with a fresh code first.', details: { reason: 'fresh-code-required' } });
            rowsHold('604175');
            await proto['savePin'].call(c);
            expect(c['resetProof']()).toBeNull();
            expect(c['pinLocked']()).toBe(true);
            expect(c['error']()).toBe(english('member.methods.fresh_code_needed'));
        });
    });
});

describe('SignInMethodsComponent: Change PIN on screen (QA, 9 Dec)', () => {
    const signIn = { hasGoogle: () => false, pinStatus: vi.fn() };
    const say = (lang: 'en' | 'hi', key: string) => TestBed.inject(TranslocoService).translate<string>(key, {}, lang);

    async function render() {
        TestBed.configureTestingModule({
            imports: [SignInMethodsComponent],
            providers: [
                provideRouter([]),
                { provide: SignInService, useValue: signIn },
                { provide: AuthState, useValue: { currentUser: signal({ email: '', phone: '+919876543210' }) } },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
                { provide: UserSettingService, useValue: { getSettings: () => of({ phoneSignIn: true, phoneCountries: ['IN'], phoneCountry: 'IN' }) } },
                { provide: FreshCodeService, useValue: { confirm: vi.fn() } },
            ],
        });
        const fixture = TestBed.createComponent(SignInMethodsComponent);
        fixture.detectChanges();
        await fixture.whenStable();
        const el = fixture.nativeElement as HTMLElement;
        const save = () => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(say('en', 'member.methods.save_pin')));
        return { fixture, card: fixture.componentInstance, el, save };
    }

    beforeEach(() => vi.clearAllMocks());

    it('holds the PIN rows while it asks, with Save idle and off, then shows them once', async () => {
        let answer!: (status: { hasPin: boolean; locked: boolean }) => void;
        signIn.pinStatus.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        const { fixture, card, el, save } = await render();
        const started = card.startPinChange('phone');
        fixture.detectChanges();
        expect(el.querySelector('.pin-loading')).not.toBeNull();
        expect(el.querySelector('arc-new-pin')).toBeNull();
        expect(save()?.disabled).toBe(true);
        expect(save()?.querySelector('.spinner-border')).toBeNull();

        answer({ hasPin: true, locked: false });
        await started;
        fixture.detectChanges();
        expect(el.querySelector('.pin-loading')).toBeNull();
        expect(el.querySelector('.current-pin-label')?.textContent?.trim()).toBe(say('en', 'member.methods.current_pin'));
        expect(el.querySelector('arc-new-pin')).not.toBeNull();
        expect(el.querySelector('.forgot-pin')?.textContent?.trim()).toBe(say('en', 'member.auth.forgot_pin'));
        expect(save()?.disabled).toBe(false);
    });

    it('a locked PIN says so in the page\'s language and offers a code, with no rows to type into', async () => {
        signIn.pinStatus.mockResolvedValue({ hasPin: true, locked: true });
        const { fixture, card, el, save } = await render();
        await card.startPinChange('phone');
        fixture.detectChanges();
        const note = () => el.querySelector('.pin-locked')?.textContent?.replace(/\s+/g, ' ').trim();
        expect(note()).toBe(`${say('en', 'member.methods.pin_locked')} ${say('en', 'member.methods.reset_pin_with_code')}`);
        TestBed.inject(TranslocoService).setActiveLang('hi');
        fixture.detectChanges();
        expect(note()).toBe(`${say('hi', 'member.methods.pin_locked')} ${say('hi', 'member.methods.reset_pin_with_code')}`);
        TestBed.inject(TranslocoService).setActiveLang('en');
        expect(el.querySelector('arc-new-pin')).toBeNull();
        expect(el.querySelector('arc-code-input')).toBeNull();
        expect(save()).toBeUndefined();
    });
});

describe('SignInMethodsComponent: a message follows the page\'s language (F52)', () => {
    const signIn = {
        hasGoogle: () => false,
        checkForLink: vi.fn(),
        requestPhoneCode: vi.fn(),
        verifyPhoneCode: vi.fn(),
        connectGoogle: vi.fn(),
    };
    const say = (lang: 'en' | 'hi', key: string, params: Record<string, unknown> = {}) => TestBed.inject(TranslocoService).translate<string>(key, params, lang);

    async function render() {
        TestBed.configureTestingModule({
            imports: [SignInMethodsComponent],
            providers: [
                provideRouter([]),
                { provide: SignInService, useValue: signIn },
                { provide: AuthState, useValue: { currentUser: signal({ email: '', phone: '' }) } },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
                { provide: UserSettingService, useValue: { getSettings: () => of({ phoneSignIn: true, googleSignIn: true, phoneCountries: ['IN'], phoneCountry: 'IN' }) } },
                { provide: FreshCodeService, useValue: { confirm: vi.fn() } },
            ],
        });
        const fixture = TestBed.createComponent(SignInMethodsComponent);
        fixture.detectChanges();
        // The site's settings are in (its countries).
        await fixture.whenStable();
        const speak = (lang: 'en' | 'hi') => {
            TestBed.inject(TranslocoService).setActiveLang(lang);
            fixture.detectChanges();
        };
        const text = (selector: string) => (fixture.nativeElement.querySelector(selector) as HTMLElement | null)?.textContent?.trim() ?? '';
        return { fixture, card: fixture.componentInstance, speak, text };
    }

    beforeEach(() => {
        vi.clearAllMocks();
        signIn.checkForLink.mockResolvedValue({ kind: 'phone', value: '+919876543210', status: 'available', needsPin: false });
    });

    it('what is wrong with the number, the countries it names included', async () => {
        const { card, speak, text } = await render();
        card.start('phone');
        card.setTyped('+44 7700 900123');
        await card.sendCode();
        speak('en');
        expect(text('[role=alert]')).toContain('India');
        speak('hi');
        expect(text('[role=alert]')).toBe(say('hi', 'member.auth.identifier_error.phone_not_allowed', { countries: 'भारत' }));
    });

    it('the quiet line under the code, a refused code, and the page\'s own refusal', async () => {
        signIn.requestPhoneCode.mockResolvedValue({ sent: true, alreadySent: true, wait: 40 });
        const { card, speak, text } = await render();
        card.start('phone');
        card.setTyped('98765 43210');
        await card.sendCode();
        speak('en');
        expect(text('.code-notice')).toBe(say('en', 'member.auth.code_already_sent'));
        speak('hi');
        expect(text('.code-notice')).toBe(say('hi', 'member.auth.code_already_sent'));

        signIn.verifyPhoneCode.mockRejectedValue(refusal('invalid-argument', () => TestBed.inject(TranslocoService).translate('member.auth.server_error.code_wrong')));
        await card.verifyCode('482913');
        speak('en');
        expect(text('[role=alert]')).toBe(say('en', 'member.auth.server_error.code_wrong'));
        speak('hi');
        expect(text('[role=alert]')).toBe(say('hi', 'member.auth.server_error.code_wrong'));

        card.cancel();
        signIn.checkForLink.mockResolvedValue({ kind: 'phone', value: '+919876543210', status: 'yours' });
        card.start('phone');
        card.setTyped('98765 43210');
        await card.sendCode();
        speak('en');
        expect(text('[role=alert]')).toBe(say('en', 'member.methods.already_yours_number'));
        speak('hi');
        expect(text('[role=alert]')).toBe(say('hi', 'member.methods.already_yours_number'));
    });

    it('what was saved', async () => {
        signIn.connectGoogle.mockResolvedValue(undefined);
        const { card, speak, text } = await render();
        await card.connectGoogle();
        speak('en');
        expect(text('.alert-success')).toBe(say('en', 'member.methods.google_connected'));
        speak('hi');
        expect(text('.alert-success')).toBe(say('hi', 'member.methods.google_connected'));
    });
});

describe('SignInMethodsComponent first paint', () => {
    it('has the phone and Google rows from the settings the browser kept, before the read answers', () => {
        // The profile page has just read the site's settings and kept them. Waiting for this
        // card's own read added the rows a moment later and pushed the cards under it down.
        localStorage.setItem(SIGN_IN_SETTINGS_CACHE_KEY, JSON.stringify({ isSignupEnabled: true, phoneSignIn: true, googleSignIn: true }));
        try {
            const c: Record<string, any> = {
                googleConnected: signal(false), phoneEnabled: signal(false), googleEnabled: signal(false), emailPin: signal(false),
                countryCode: signal('91'), phoneCountries: signal(['IN']), countriesListed: signal(false), phoneCountry: signal('IN'),
                signIn: { hasGoogle: () => false },
                settings: { getSettings: () => NEVER },
            };
            c['applySettings'] = (proto as any)['applySettings'].bind(c);
            (proto as any)['ngOnInit'].call(c);
            expect(c['phoneEnabled']()).toBe(true);
            expect(c['googleEnabled']()).toBe(true);
        } finally {
            localStorage.removeItem(SIGN_IN_SETTINGS_CACHE_KEY);
        }
    });
});


describe('Sign-in methods for screen readers and the keyboard (RF6, M2)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const source: string = require('fs').readFileSync(require('path').resolve(__dirname, 'sign-in-methods.component.ts'), 'utf8');

    it('labels the email or number box, linked to it', () => {
        expect(source).toContain('<label class="visually-hidden" for="method-value">');
        expect(source).toMatch(/<input #numberBox id="method-value"/);
        expect(source).toContain("(f.kind === 'email' ? 'member.methods.email' : 'member.methods.phone')");
    });

    it('labels the new password with its visible line, and the second box by name', () => {
        expect(source).toMatch(/<label class="form-label small" for="method-password">\{\{ 'member\.methods\.choose_password_email'/);
        expect(source).toMatch(/<input id="method-password"/);
        expect(source).toContain(`[attr.aria-label]="'member.auth.password_again_label' | transloco"`);
    });

    it('makes "Sign in to that account instead" a real button, not a link with no address', () => {
        expect(source).not.toMatch(/<a [^>]*role="button"/);
        expect(source).toMatch(/<button type="button" class="link-button ms-1" \(click\)="signInElsewhere\(\)">/);
    });

    it('reads errors out as they appear', () => {
        expect(source.match(/<div class="text-danger small mt-2" role="alert">/g)).toHaveLength(2);
        expect(source).toContain('<div class="small move-note pin-locked" role="alert">');
    });

    it('runs the Resend countdown by the clock', () => {
        expect(source).toContain('new ClockCountdown()');
        expect(source).not.toContain('setInterval');
    });
});
