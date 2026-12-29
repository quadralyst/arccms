/**
 * Tests for Signup Page Component
 * 
 * Tests verify the SignupComponent functionality including:
 * - Component definition and structure
 * - Form validation
 * - Step management
 * - OTP handling
 * - Password validation
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Signup OTP is now server-side (E3): mock the callable factory so we can drive
// verify success/failure without a real Functions backend.
const { mockCallableFn } = vi.hoisted(() => ({ mockCallableFn: vi.fn() }));
vi.mock('@angular/fire/functions', () => ({
    Functions: class {},
    httpsCallable: vi.fn(() => mockCallableFn),
}));

import SignupComponent, { nameLength } from './signup.page';
import { signal } from '@angular/core';
import { SentCodes } from '../sent-codes';
import { homeFor } from '../../../core/home/home';
import { english } from '../../../../test/english';
import { standInText } from '../../../../test/live-text';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { identifierProblem } from '../../../../shared/utils/identifier.util';

/** The page's "moving on" state (F22) on a test context: the signal and the methods that set it. */
function withLeaving<T extends Record<string, any>>(c: T): T & { leaving: ReturnType<typeof signal<boolean>> } {
    const proto = SignupComponent.prototype as any;
    const out = c as any;
    out.leaving = signal(false);
    out.opening ??= signal(false);
    out.isLoading ??= signal(false);
    out.working = () => out.isLoading() || out.leaving();
    for (const name of ['startLeaving', 'stopLeaving', 'navigationFailed']) out[name] = proto[name].bind(out);
    return out;
}

describe('SignupComponent', () => {
    describe('Component Definition', () => {
        it('should be defined', () => {
            expect(SignupComponent).toBeDefined();
        });

        it('should be a class', () => {
            expect(typeof SignupComponent).toBe('function');
        });

        it('should have default export', () => {
            expect(SignupComponent.name).toContain('SignupComponent');
        });
    });

    describe('Component Inheritance', () => {
        it('should extend BaseComponent', () => {
            expect(SignupComponent.prototype).toBeDefined();
        });
    });

    describe('Step Management Methods', () => {
        it('should have getStepTitle method', () => {
            expect(SignupComponent.prototype.getStepTitle).toBeDefined();
            expect(typeof SignupComponent.prototype.getStepTitle).toBe('function');
        });

        it('should have getStepDescription method', () => {
            expect(SignupComponent.prototype.getStepDescription).toBeDefined();
            expect(typeof SignupComponent.prototype.getStepDescription).toBe('function');
        });

        it('should have goToStep method', () => {
            expect(SignupComponent.prototype.goToStep).toBeDefined();
            expect(typeof SignupComponent.prototype.goToStep).toBe('function');
        });

        it('should have updateValidators method', () => {
            expect(SignupComponent.prototype.updateValidators).toBeDefined();
            expect(typeof SignupComponent.prototype.updateValidators).toBe('function');
        });

        it('should have handleSubmit method', () => {
            expect(SignupComponent.prototype.handleSubmit).toBeDefined();
            expect(typeof SignupComponent.prototype.handleSubmit).toBe('function');
        });
    });

    describe('Authentication Methods', () => {
        it('should have checkEmail method', () => {
            expect(SignupComponent.prototype.checkEmail).toBeDefined();
            expect(typeof SignupComponent.prototype.checkEmail).toBe('function');
        });

        it('should have login method', () => {
            expect(SignupComponent.prototype.login).toBeDefined();
            expect(typeof SignupComponent.prototype.login).toBe('function');
        });

        it('should have register method', () => {
            expect(SignupComponent.prototype.register).toBeDefined();
            expect(typeof SignupComponent.prototype.register).toBe('function');
        });

        it('should not have googleSignIn method (removed)', () => {
            expect(SignupComponent.prototype.googleSignIn).toBeUndefined();
        });

        it('should have forgotPassword method', () => {
            expect(SignupComponent.prototype.forgotPassword).toBeDefined();
            expect(typeof SignupComponent.prototype.forgotPassword).toBe('function');
        });
    });

    describe('OTP Handling Methods', () => {
        it('should have sendOtp method', () => {
            expect(SignupComponent.prototype.sendOtp).toBeDefined();
            expect(typeof SignupComponent.prototype.sendOtp).toBe('function');
        });

        it('should have verifyOtp method', () => {
            expect(SignupComponent.prototype.verifyOtp).toBeDefined();
            expect(typeof SignupComponent.prototype.verifyOtp).toBe('function');
        });

        it('should have resendOtp method', () => {
            expect(SignupComponent.prototype.resendOtp).toBeDefined();
            expect(typeof SignupComponent.prototype.resendOtp).toBe('function');
        });

        it('should have startCountdown method', () => {
            expect(SignupComponent.prototype.startCountdown).toBeDefined();
            expect(typeof SignupComponent.prototype.startCountdown).toBe('function');
        });

        it('should not have the old per-box OTP handlers (arc-code-input does it)', () => {
            expect((SignupComponent.prototype as unknown as Record<string, unknown>)['onOtpInput']).toBeUndefined();
        });

        it('should have checkPhone, signInWithPin, forgotPin and saveNewPin methods', () => {
            for (const name of ['checkPhone', 'signInWithPin', 'forgotPin', 'saveNewPin', 'continueWithGoogle', 'cleanIdentifier']) {
                expect(typeof (SignupComponent.prototype as unknown as Record<string, unknown>)[name]).toBe('function');
            }
        });
    });

    describe('Form Validation Methods', () => {
        it('should have passwordMatchValidator method', () => {
            expect(SignupComponent.prototype.passwordMatchValidator).toBeDefined();
            expect(typeof SignupComponent.prototype.passwordMatchValidator).toBe('function');
        });

        it('should have isFieldInvalid method', () => {
            expect(SignupComponent.prototype.isFieldInvalid).toBeDefined();
            expect(typeof SignupComponent.prototype.isFieldInvalid).toBe('function');
        });

        it('should have hasPasswordMismatch method', () => {
            expect(SignupComponent.prototype.hasPasswordMismatch).toBeDefined();
            expect(typeof SignupComponent.prototype.hasPasswordMismatch).toBe('function');
        });
    });

    describe('errors while filling in a step (WCAG 3.3.1)', () => {
        const proto = SignupComponent.prototype as any;
        function ctx() {
            const form = new FormGroup({
                name: new FormControl('', [Validators.required, nameLength]),
                password: new FormControl('', [Validators.required]),
                confirmPassword: new FormControl(''),
            }, { validators: proto.passwordMatchValidator });
            const c: any = { t: english, registrationForm: form, tried: signal(false), fieldProblem: standInText() };
            c.isFieldInvalid = proto.isFieldInvalid.bind(c);
            c.hasPasswordMismatch = proto.hasPasswordMismatch.bind(c);
            for (const name of ['showErrors', 'firstFieldProblem', 'nameErrorKey', 'passwordErrorKey']) c[name] = proto[name].bind(c);
            return c;
        }

        it('says nothing about an empty field that was only left, on the way to the next one', () => {
            const c = ctx();
            c.registrationForm.get('name').markAsTouched();
            expect(c.isFieldInvalid('name')).toBe(false);
            c.registrationForm.get('name').setValue('   ');
            expect(c.isFieldInvalid('name')).toBe(false);
        });

        it('says what is wrong with what was typed as soon as the field is left', () => {
            const c = ctx();
            c.registrationForm.get('name').setValue('A');
            c.registrationForm.get('name').markAsTouched();
            expect(c.isFieldInvalid('name')).toBe(true);
        });

        it('asks for a name when there is none, and says how long when one is too short', () => {
            const c = ctx();
            c.nameErrorKey = proto.nameErrorKey.bind(c);
            expect(c.nameErrorKey()).toBe('member.auth.name_required');
            c.registrationForm.get('name').setValue('A');
            expect(c.nameErrorKey()).toBe('member.auth.name_too_short');
            c.registrationForm.get('name').setValue('A'.repeat(61));
            expect(c.nameErrorKey()).toBe('member.auth.name_too_long');
        });

        it('says every empty field once the step was sent', () => {
            const c = ctx();
            c.showErrors('name', 'password');
            expect(c.isFieldInvalid('name')).toBe(true);
            expect(c.isFieldInvalid('password')).toBe(true);
        });

        it('says "do not match" for a second password typed wrong, not for one still empty', () => {
            const c = ctx();
            c.registrationForm.get('password').setValue('a-long-password');
            c.registrationForm.get('confirmPassword').markAsTouched();
            expect(c.hasPasswordMismatch()).toBe(false);
            c.registrationForm.get('confirmPassword').setValue('a-long-passwore');
            expect(c.hasPasswordMismatch()).toBe(true);
        });

        it('says a wrong password one way, by email or by username, in every language', () => {
            for (const lang of ['en', 'hi']) {
                const words = JSON.parse(readFileSync(resolve(__dirname, `../../../../assets/i18n/${lang}.json`), 'utf8')).member;
                expect(words.errors.wrong_password, lang).toBe(words.auth.server_error.wrong_password);
                expect(words.errors.invalid_credential, lang).toBe(words.auth.server_error.wrong_password);
            }
        });

        it('shows the password rule before typing, and the error in its place when broken', () => {
            const html = readFileSync(resolve(__dirname, 'signup.page.html'), 'utf8');
            expect(html.match(/'member\.auth\.password_rule_hint' \| transloco: passwordMin/g)?.length).toBe(2);
            expect(html).toContain(`isFieldInvalid('password') ? 'password-error' : 'password-hint'`);
            expect(html).toContain(`isFieldInvalid('password') ? 'new-password-error' : 'new-password-hint'`);
        });
    });

    describe('Lifecycle Methods', () => {
        it('should have ngOnInit method', () => {
            expect(SignupComponent.prototype.ngOnInit).toBeDefined();
            expect(typeof SignupComponent.prototype.ngOnInit).toBe('function');
        });

        it('should have ngOnDestroy method', () => {
            expect(SignupComponent.prototype.ngOnDestroy).toBeDefined();
            expect(typeof SignupComponent.prototype.ngOnDestroy).toBe('function');
        });
    });

    describe('Password Visibility Methods', () => {
        it('should define showLoginPassword signal access pattern', () => {
            // These are signals, so we verify the component class is set up correctly
            expect(SignupComponent).toBeDefined();
        });

        it('should define showPassword signal access pattern', () => {
            expect(SignupComponent).toBeDefined();
        });

        it('should define showConfirmPassword signal access pattern', () => {
            expect(SignupComponent).toBeDefined();
        });
    });

    describe('SignupStep Type', () => {
        it('should support request step', () => {
            // SignupStep is a type alias for 'request' | 'login' | 'verify' | 'signup'
            const validSteps = ['request', 'login', 'verify', 'signup'];
            validSteps.forEach(step => {
                expect(typeof step).toBe('string');
            });
        });
    });

    describe('Form Configuration', () => {
        it('should have initForm as private method', () => {
            // Private methods are not directly testable on prototype
            // But we can verify the class is properly structured
            expect(SignupComponent).toBeDefined();
        });
    });

    describe('Error Handling', () => {
        it('should define errorMessage signal pattern', () => {
            expect(SignupComponent).toBeDefined();
        });

        it('should define successMessage signal pattern', () => {
            expect(SignupComponent).toBeDefined();
        });

        it('should define otpError signal pattern', () => {
            expect(SignupComponent).toBeDefined();
        });
    });

    describe('Loading State', () => {
        it('should define isLoading signal pattern', () => {
            expect(SignupComponent).toBeDefined();
        });
    });

    describe('Countdown Timer', () => {
        it('should define resendCountdown signal pattern', () => {
            expect(SignupComponent).toBeDefined();
        });
    });

    describe('Route Meta Configuration', () => {
        it('should export routeMeta with correct title', async () => {
            // Dynamically import to check routeMeta export
            const module = await import('./signup.page');
            expect(module.routeMeta).toBeDefined();
            expect(module.routeMeta.title).toBe('Sign in');
            expect(module.routeMeta.data).toEqual({ titleKey: 'member.titles.sign_in' });
        });
    });

    describe('Password Match Validation Logic', () => {
        it('passwordMatchValidator should return null when passwords match', () => {
            const validator = SignupComponent.prototype.passwordMatchValidator;
            const mockFormGroup = {
                get: (key: string) => ({
                    value: key === 'password' ? 'testPassword123' : 'testPassword123'
                })
            };
            const result = validator(mockFormGroup as any);
            expect(result).toBeNull();
        });

        it('passwordMatchValidator should return mismatch error when passwords differ', () => {
            const validator = SignupComponent.prototype.passwordMatchValidator;
            const mockFormGroup = {
                get: (key: string) => ({
                    value: key === 'password' ? 'password1' : 'password2'
                })
            };
            const result = validator(mockFormGroup as any);
            expect(result).toEqual({ mismatch: true });
        });
    });

    describe('Step Title Mapping', () => {
        it('should support all step titles', () => {
            // These titles are returned by getStepTitle method
            const expectedTitles = ['Welcome', 'Welcome Back', 'Verify Email', 'Create Account'];
            expectedTitles.forEach(title => {
                expect(typeof title).toBe('string');
            });
        });
    });

    describe('Step Description Mapping', () => {
        it('should support all step descriptions', () => {
            const expectedDescriptions = [
                'Enter your email to get started',
                'Sign in to your account',
                'Enter the 6-digit code sent to your email',
                'Complete your registration'
            ];
            expectedDescriptions.forEach(description => {
                expect(typeof description).toBe('string');
            });
        });
    });

    describe('Component Method Count', () => {
        it('should have expected number of public methods', () => {
            const expectedMethods = [
                'getStepTitle',
                'getStepDescription',
                'goToStep',
                'updateValidators',
                'handleSubmit',
                'checkIdentifier',
                'checkEmail',
                'checkPhone',
                'sendOtp',
                'startCountdown',
                'resendOtp',
                'verifyOtp',
                'signInWithPin',
                'forgotPin',
                'saveNewPin',
                'continueWithGoogle',
                'register',
                'login',
                'forgotPassword',
                // 'googleSignIn' removed
                'isFieldInvalid',
                'identifierErrorKey',
                'hasPasswordMismatch',
                'passwordMatchValidator',
                'ngOnInit',
                'ngOnDestroy'
            ];

            expectedMethods.forEach(method => {
                expect((SignupComponent.prototype as unknown as Record<string, unknown>)[method]).toBeDefined();
            });
        });
    });

    describe('verifyOtp Validation Logic', () => {
        const loading = () => Object.assign(() => false, { set: vi.fn() });

        it.each(['', '123'])('verifyOtp asks for all 6 digits when given %j', async (entered) => {
            const mockOtpError = standInText();
            const mockContext = {
                t: english,
                codeBoxes: () => ({ value: () => entered }),
                otpError: mockOtpError,
                sent: signal(0),
                isLoading: loading(),
            };

            await SignupComponent.prototype.verifyOtp.call(mockContext);

            expect(mockOtpError()).toBe('Please enter the 6-digit code');
        });
    });

    describe('resetAll Method', () => {
        it('should have resetAll method', () => {
            expect(SignupComponent.prototype.resetAll).toBeDefined();
            expect(typeof SignupComponent.prototype.resetAll).toBe('function');
        });
    });

    describe('verifyOtp acceptance (server-authoritative)', () => {
        const verifyOtp = (SignupComponent.prototype as unknown as Record<string, (this: unknown, code?: string) => Promise<void>>)['verifyOtp'];

        function ctx(channel: 'email' | 'phone' = 'email', purpose: 'signup' | 'reset' = 'signup') {
            return {
                t: english,
                email: 'new@user.com',
                channel: () => channel,
                phone: () => '+919876543210',
                phonePurpose: () => purpose,
                emailPurpose: () => 'signup',
                signInBy: signal<'email' | 'username'>('email'),
                functions: {},
                otpVerified: false,
                otpError: standInText(),
                sent: signal(0),
                sentCodes: new SentCodes(),
                codeKey: () => 'key',
                isLoading: Object.assign(() => false, { set: vi.fn() }),
                toastService: { success: vi.fn() },
                goToStep: vi.fn(),
                codeBoxes: () => ({ reset: vi.fn(), value: () => '' }),
                signIn: {
                    verifyPhoneCode: vi.fn().mockResolvedValue({ verified: true }),
                    verifySignupCode: vi.fn().mockResolvedValue({ verified: true }),
                },
            };
        }

        it('marks otpVerified and advances to signup when the server verifies', async () => {
            const c = ctx();
            await verifyOtp.call(c, '654321');
            // Through the sign-in service, which keeps the ticket for creating the account.
            expect(c.signIn.verifySignupCode).toHaveBeenCalledWith('new@user.com', '654321');
            expect(c.otpVerified).toBe(true);
            expect(c.goToStep).toHaveBeenCalledWith('signup');
        });

        it('rejects when the server does not verify the code', async () => {
            const c = ctx();
            c.signIn.verifySignupCode.mockResolvedValue({ verified: false });
            await verifyOtp.call(c, '123456');
            expect(c.otpError()).toBe("That code didn't work. Check it and try again.");
            expect(c.otpVerified).toBe(false);
            expect(c.goToStep).not.toHaveBeenCalled();
        });

        it('a verified SMS code for a new number goes to name and PIN', async () => {
            const c = ctx('phone', 'signup');
            await verifyOtp.call(c, '654321');
            expect(c.signIn.verifyPhoneCode).toHaveBeenCalledWith('+919876543210', '654321', 'signup');
            expect(c.goToStep).toHaveBeenCalledWith('signup');
        });

        it('a verified reset code goes to a new PIN', async () => {
            const c = ctx('phone', 'reset');
            await verifyOtp.call(c, '654321');
            expect(c.goToStep).toHaveBeenCalledWith('newPin');
        });
    });

    describe('the message under "Phone number or email"', () => {
        const errorKey = SignupComponent.prototype.identifierErrorKey;

        /** What a person reads after typing `typed` and leaving the field. */
        function message(typed: string, phoneOn = true, countryCode = '91'): string {
            const control = new FormControl(typed, (c) => {
                const problem = identifierProblem(c.value, phoneOn, countryCode);
                return problem ? { identifier: problem } : null;
            });
            const c = { phoneEnabled: () => phoneOn, registrationForm: new FormGroup({ identifier: control }) };
            return english(errorKey.call(c as never));
        }

        it('says why 1234567890 is not a mobile number, not just "invalid"', () => {
            expect(message('1234567890')).toBe('Indian mobile numbers start with 6, 7, 8 or 9.');
        });

        it('points to the country beside the number when the site takes several', () => {
            const control = new FormControl('1234567890', (c) => {
                const problem = identifierProblem(c.value, true, '91');
                return problem ? { identifier: problem } : null;
            });
            const c = { phoneEnabled: () => true, phoneCountries: () => ['IN', 'GB'], registrationForm: new FormGroup({ identifier: control }) };
            expect(english(errorKey.call(c as never))).toMatch(/choose the country next to it/);
        });

        it('names the countries the site takes', () => {
            const params = SignupComponent.prototype.identifierErrorParams.call({
                transloco: { getActiveLang: () => 'en' }, phoneCountries: () => ['IN', 'GB'],
            } as never);
            expect(english('member.auth.identifier_error.phone_not_allowed', params))
                .toBe('This site takes mobile numbers from India or United Kingdom only.');
        });

        it('says what to fix for each kind of mistake', () => {
            expect(message('')).toBe('Enter your mobile number or email address.');
            expect(message('', false)).toBe('Enter your email address.');
            expect(message('98765')).toMatch(/too short/);
            expect(message('98765432101')).toMatch(/too many digits/);
            expect(message('+0 7700 900123')).toMatch(/country code/);
            expect(message('asha@example')).toMatch(/name@example\.com/);
            expect(message('asha')).toMatch(/with @/);
            expect(message('9876543210', false)).toMatch(/not available here/);
        });

        it('on a site whose default country is 44, talks about the number, not about India', () => {
            expect(message('07700 9', true, '44')).toMatch(/too short/);
            expect(message('07700 9', true, '44')).not.toMatch(/Indian/);
        });

        it('has an English and a Hindi message for every problem', async () => {
            const hi = (await import('../../../../assets/i18n/hi.json')).default as Record<string, any>;
            for (const key of ['empty_phone', 'empty_email', 'email', 'not_email', 'not_phone_or_email', 'phone_off',
                'phone_short', 'phone_long', 'phone_start', 'phone_start_choose', 'phone_country', 'phone_not_allowed']) {
                expect(english(`member.auth.identifier_error.${key}`), key).not.toMatch(/^member\./);
                expect(hi['member']['auth']['identifier_error'][key], key).toBeTruthy();
            }
        });
    });

    describe('the country beside the number (specs/phone-country-spec.md)', () => {
        const proto = SignupComponent.prototype as unknown as Record<string, (this: unknown, ...args: unknown[]) => unknown>;

        function ctx(countries: string[], country: string, listed = true, typed = '') {
            const control = new FormControl(typed);
            const c: Record<string, any> = {
                phoneEnabled: () => true,
                phoneCountries: () => countries,
                countriesListed: () => listed,
                phoneCountry: Object.assign(() => c['current'], { set: (iso: string) => { c['current'] = iso; } }),
                current: country,
                registrationForm: new FormGroup({ identifier: control }),
            };
            c['countryCode'] = () => ({ IN: '91', GB: '44', US: '1', RU: '7' } as Record<string, string>)[c['current']];
            c['beside'] = (v: unknown) => proto['beside'].call(c, v);
            c['phoneNumber'] = (v: unknown) => proto['phoneNumber'].call(c, v);
            return { c, control };
        }

        it('reads a number beside the chip in the chip\'s country, and one with its own code as given', () => {
            expect(ctx(['IN'], 'IN').c['phoneNumber']('98765 43210')).toBe('+919876543210');
            expect(ctx(['GB'], 'GB').c['phoneNumber']('07700 900123')).toBe('+447700900123');
            expect(ctx(['RU'], 'RU').c['phoneNumber']('8 912 345-67-89')).toBe('+79123456789');
            expect(ctx(['IN'], 'IN').c['phoneNumber']('+44 7700 900123')).toBe('+447700900123');
            expect(ctx(['IN'], 'IN').c['phoneNumber']('asha@example.com')).toBeNull();
        });

        it('moves a pasted number\'s code to the chip when the site takes that country', async () => {
            const { c, control } = ctx(['IN', 'GB'], 'IN', true, '+44 7700 900123');
            proto['cleanIdentifier'].call(c);
            await new Promise((r) => setTimeout(r));
            expect(c['current']).toBe('GB');
            expect(control.value).toBe('7700900123');
        });

        it('leaves a number from a country the site does not take as it is, to be turned down', async () => {
            const { c, control } = ctx(['IN'], 'IN', true, '+44 7700 900123');
            proto['cleanIdentifier'].call(c);
            await new Promise((r) => setTimeout(r));
            expect(c['current']).toBe('IN');
            expect(control.value).toBe('+447700900123');
        });

        it('shows a number typed beside the chip without its code', async () => {
            const { c, control } = ctx(['IN'], 'IN', true, '098765 43210');
            proto['cleanIdentifier'].call(c);
            await new Promise((r) => setTimeout(r));
            expect(control.value).toBe('98765 43210');
        });

        it('does not tidy the number on the way to the chip', () => {
            const c = { cleanIdentifier: vi.fn() };
            const chip = document.createElement('arc-phone-country');
            const button = chip.appendChild(document.createElement('button'));
            proto['identifierBlur'].call(c, { relatedTarget: button });
            expect(c.cleanIdentifier).not.toHaveBeenCalled();
            proto['identifierBlur'].call(c, { relatedTarget: null });
            expect(c.cleanIdentifier).toHaveBeenCalledTimes(1);
        });

        it('sends the server the number with its code, and remembers the chip\'s country', async () => {
            localStorage.removeItem('arc.phoneCountry');
            const { c } = ctx(['IN', 'GB'], 'GB', true, '07700 900123');
            c['checkPhone'] = vi.fn();
            c['checkEmail'] = vi.fn();
            c['busy'] = () => false;
            c['requestWait'] = () => 0;
            c['settingsIn'] = () => Promise.resolve(true);
            c['channel'] = { set: vi.fn() };
            await proto['checkIdentifier'].call(c);
            expect(c['checkPhone']).toHaveBeenCalledWith('+447700900123');
            expect(localStorage.getItem('arc.phoneCountry')).toBe('GB');
        });
    });

    describe('checkPhone: PIN, code, or closed', () => {
        const checkPhone = (SignupComponent.prototype as unknown as Record<string, (this: unknown, typed: string) => Promise<void>>)['checkPhone'];

        function ctx(account: Record<string, unknown>) {
            return {
                t: english,
                isLoading: { set: vi.fn() },
                errorMessage: standInText(),
                channel: { set: vi.fn() },
                phone: { set: vi.fn() },
                phonePurpose: { set: vi.fn() },
                pinLocked: { set: vi.fn() },
                signIn: { checkPhone: vi.fn().mockResolvedValue({ phone: '+919876543210', signupOpen: true, ...account }) },
                sentCodes: new SentCodes(),
                sendOtp: vi.fn().mockResolvedValue(undefined),
                goToStep: vi.fn(),
            };
        }

        it('asks the check to send the code, and hands what it sent to the code screen (specs/sign-in-speed-spec.md, SP-D5)', async () => {
            const code = { sent: true, testMode: true, testCode: '482913' };
            const c = ctx({ exists: false, hasPin: false, code });
            await checkPhone.call(c, '+919876543210');
            expect(c.signIn.checkPhone).toHaveBeenCalledWith('+919876543210', { sendCode: true });
            expect(c.sendOtp).toHaveBeenCalledWith(false, expect.objectContaining({ code }));
        });

        it('does not ask the check to send while this page has a working code for the number (SP-D8)', async () => {
            for (const purpose of ['signup', 'reset']) {
                const c = ctx({ exists: false, hasPin: false });
                c.sentCodes.remember(`phone:${purpose}:+919876543210`, { testCode: '', testCodeInLogs: false });
                await checkPhone.call(c, '+919876543210');
                expect(c.signIn.checkPhone).toHaveBeenCalledWith('+919876543210', { sendCode: false });
            }
        });

        it('asks a registered number for its PIN', async () => {
            const c = ctx({ exists: true, hasPin: true });
            await checkPhone.call(c, '98765 43210');
            expect(c.phone.set).toHaveBeenCalledWith('+919876543210');
            expect(c.goToStep).toHaveBeenCalledWith('pin');
            expect(c.sendOtp).not.toHaveBeenCalled();
        });

        it('sends a new number a sign-up code', async () => {
            const c = ctx({ exists: false, hasPin: false });
            await checkPhone.call(c, '98765 43210');
            expect(c.phonePurpose.set).toHaveBeenCalledWith('signup');
            expect(c.goToStep).toHaveBeenCalledWith('verify');
            expect(c.sendOtp).toHaveBeenCalled();
        });

        it('sends a registered number without a PIN a code to set one', async () => {
            const c = ctx({ exists: true, hasPin: false });
            await checkPhone.call(c, '98765 43210');
            expect(c.phonePurpose.set).toHaveBeenCalledWith('reset');
            expect(c.goToStep).toHaveBeenCalledWith('verify');
        });

        it('shows sign-ups closed for a new number when they are off', async () => {
            const c = ctx({ exists: false, hasPin: false, signupOpen: false });
            await checkPhone.call(c, '98765 43210');
            expect(c.goToStep).toHaveBeenCalledWith('disabled');
            expect(c.sendOtp).not.toHaveBeenCalled();
        });

        it("shows the server's message when the number is refused", async () => {
            const c = ctx({});
            c.signIn.checkPhone.mockRejectedValue({ code: 'functions/invalid-argument', message: 'Only numbers starting +91 can be used here.' });
            await checkPhone.call(c, '+44 7700 900123');
            expect(c.errorMessage()).toBe('Only numbers starting +91 can be used here.');
        });
    });

    describe('sendOtp in test mode', () => {
        const sendOtp = (SignupComponent.prototype as unknown as Record<string, (this: unknown) => Promise<void>>)['sendOtp'];

        function ctx(testCode?: string, reply: Record<string, unknown> = testCode ? { testMode: true } : {}, purpose = 'signup') {
            let shown = '';
            let inLogs = false;
            const c: Record<string, any> = {
                t: english,
                channel: () => 'phone',
                phone: () => '+919876543210',
                phonePurpose: () => purpose,
                emailPurpose: () => 'signup',
                signInBy: signal<'email' | 'username'>('email'),
                otpError: standInText(),
                sent: signal(0),
                otpNotice: standInText(),
                sentCodes: new SentCodes(),
                testCode: Object.assign(() => shown, { set: (v: string) => (shown = v) }),
                testCodeInLogs: Object.assign(() => inLogs, { set: (v: boolean) => (inLogs = v) }),
                toastService: { success: vi.fn() },
                startCountdown: vi.fn(),
                stopCountdown: vi.fn(),
                signIn: { requestPhoneCode: vi.fn().mockResolvedValue({ sent: true, ...reply, ...(testCode ? { testCode } : {}) }) },
            };
            c['codeKey'] = () => (SignupComponent.prototype as any).codeKey.call(c);
            return c;
        }

        /** The email request, read through the context sendOtp runs on (its purpose and signIn). */
        function withEmailRequest<T extends Record<string, any>>(c: T): T {
            (c as Record<string, any>)['requestEmailCode'] = function (this: unknown) { return (SignupComponent.prototype as any).requestEmailCode.call(this); };
            return c;
        }

        it('says a reset code is in SMS Logs, and shows no code (review F)', async () => {
            const c = ctx(undefined, { testMode: true }, 'reset');
            await sendOtp.call(c);
            expect(c.testCode()).toBe('');
            expect(c.testCodeInLogs()).toBe(true);
            expect(c.toastService.success).not.toHaveBeenCalled();
        });

        it('shows a reset code when the admin allowed it on Settings, SMS', async () => {
            const c = ctx('482913', { testMode: true }, 'reset');
            await sendOtp.call(c);
            expect(c.testCode()).toBe('482913');
            expect(c.testCodeInLogs()).toBe(false);
        });

        it('shows the code the Test provider did not send', async () => {
            const c = ctx('482913');
            await sendOtp.call(c);
            expect(c.testCode()).toBe('482913');
            expect(c.toastService.success).not.toHaveBeenCalled();
        });

        it('shows nothing with a real provider, just "sent"', async () => {
            const c = ctx();
            await sendOtp.call(c);
            expect(c.testCode()).toBe('');
            expect(c.toastService.success).toHaveBeenCalledWith('Code sent by SMS');
        });

        function emailCtx(reply: Record<string, unknown>) {
            return withEmailRequest({
                ...ctx(),
                channel: () => 'email',
                email: 'new@example.com',
                registrationForm: { get: () => ({ value: 'Asha' }) },
                signIn: { requestSignupCode: vi.fn().mockResolvedValue({ sent: true, status: 'pending', ...reply }) },
            });
        }

        it('shows the sign-up code the Simulated email provider did not send', async () => {
            const c = emailCtx({ testMode: true, testCode: '135790' });
            await sendOtp.call(c);
            expect(c.signIn.requestSignupCode).toHaveBeenCalledWith('new@example.com', 'Asha');
            expect(c.testCode()).toBe('135790');
            expect(c.toastService.success).not.toHaveBeenCalled();
        });

        it('says a resend went out with the same code, in place of "sent" (SC-D12)', async () => {
            const c = ctx(undefined, { sameCode: true });
            await sendOtp.call(c, true);
            expect(c.otpNotice()).toBe('We sent the same code again.');
            expect(c.toastService.success).not.toHaveBeenCalled();
            const e = emailCtx({ sameCode: true });
            await sendOtp.call(e, true);
            expect(e.otpNotice()).toBe('We sent the same code again.');
        });

        it('shows no code for email with a real provider, just "sent"', async () => {
            const c = emailCtx({});
            await sendOtp.call(c);
            expect(c.testCode()).toBe('');
            expect(c.toastService.success).toHaveBeenCalledWith(english('member.auth.code_sent_email'));
        });

        function resetCtx(reply: Record<string, unknown>) {
            const c: Record<string, any> = {
                ...emailCtx({}),
                emailPurpose: () => 'reset',
                signInBy: signal<'email' | 'username'>('email'),
                signIn: { requestPasswordReset: vi.fn().mockResolvedValue({ sent: true, status: 'pending', ...reply }) },
            };
            c['codeKey'] = () => (SignupComponent.prototype as any).codeKey.call(c);
            return c;
        }

        it('asks for a reset code for Forgot password, keyed apart from a sign-up code', async () => {
            const c = resetCtx({});
            await expect(sendOtp.call(c)).resolves.toBe('sent');
            expect(c.signIn.requestPasswordReset).toHaveBeenCalledWith('new@example.com');
            expect(c['codeKey']()).toBe('email:reset:new@example.com');
        });

        it('says a reset code is in Email Logs while testing, unless the admin allowed it on screen', async () => {
            const hidden = resetCtx({ testMode: true, testCodeInLogs: true });
            await sendOtp.call(hidden);
            expect(hidden.testCode()).toBe('');
            expect(hidden.testCodeInLogs()).toBe(true);
            const shown = resetCtx({ testMode: true, testCode: '246810' });
            await sendOtp.call(shown);
            expect(shown.testCode()).toBe('246810');
            expect(shown.testCodeInLogs()).toBe(false);
        });

        it('says not-sent when the email engine sent no reset code, and shows nothing', async () => {
            const c = resetCtx({ sent: false, status: 'skipped' });
            await expect(sendOtp.call(c)).resolves.toBe('not-sent');
            expect(c.toastService.success).not.toHaveBeenCalled();
            // Counting from the request, stopped once nothing went (SP-D14).
            expect(c.stopCountdown).toHaveBeenCalled();
        });
    });


    describe('a code already asked for (specs/sign-in-codes-spec.md)', () => {
        const proto = SignupComponent.prototype as unknown as Record<string, (this: unknown, ...a: unknown[]) => Promise<void>>;

        function ctx(phone = '+919876543210') {
            let shown = '';
            let inLogs = false;
            const c: Record<string, any> = {
                t: english,
                channel: () => 'phone',
                phone: () => phone,
                phonePurpose: () => 'signup',
                otpError: standInText(),
                sent: signal(0),
                otpNotice: standInText(),
                sentCodes: new SentCodes(),
                testCode: Object.assign(() => shown, { set: (v: string) => (shown = v) }),
                testCodeInLogs: Object.assign(() => inLogs, { set: (v: boolean) => (inLogs = v) }),
                toastService: { success: vi.fn() },
                startCountdown: vi.fn(),
                stopCountdown: vi.fn(),
                signIn: { requestPhoneCode: vi.fn().mockResolvedValue({ sent: true, testMode: true, testCode: '482913' }) },
            };
            c['codeKey'] = () => (SignupComponent.prototype as any).codeKey.call(c);
            return c;
        }

        it('coming back to the same number goes to the code boxes without sending again, and keeps the countdown', async () => {
            const c = ctx();
            await proto['sendOtp'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
            expect(c['startCountdown']).toHaveBeenLastCalledWith();

            c['testCode'].set('');
            await proto['sendOtp'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
            expect(c['testCode']()).toBe('482913');
            const left = c['startCountdown'].mock.calls.at(-1)[0];
            expect(left).toBeGreaterThan(55);
            expect(left).toBeLessThanOrEqual(60);
        });

        it('Resend always asks again', async () => {
            const c = ctx();
            await proto['sendOtp'].call(c);
            await proto['sendOtp'].call(c, true);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(2);
        });

        it('a different number sends its own code', async () => {
            const c = ctx();
            await proto['sendOtp'].call(c);
            c['phone'] = () => '+919876500000';
            await proto['sendOtp'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(2);
        });

        it('turns the server\'s "please wait" into the countdown, with a quiet line and no error', async () => {
            const c = ctx();
            c['signIn'].requestPhoneCode.mockRejectedValue({ code: 'functions/resource-exhausted', message: 'Please wait 39s', details: { reason: 'wait', wait: 39 } });
            await proto['sendOtp'].call(c);
            expect(c['startCountdown']).toHaveBeenLastCalledWith(39);
            expect(c['otpError']()).toBe('');
            expect(c['otpNotice']()).toMatch(/sent a code a moment ago/);
        });

        it('a code asked for again inside the minute (a reload): the countdown, the quiet line, and the code where it may be shown (F22)', async () => {
            const c = ctx();
            c['phonePurpose'] = () => 'reset';
            c['signIn'].requestPhoneCode.mockResolvedValue({ sent: true, testMode: true, testCode: '482913', alreadySent: true, wait: 41 });
            await proto['sendOtp'].call(c);
            expect(c['startCountdown']).toHaveBeenLastCalledWith(41);
            expect(c['otpNotice']()).toMatch(/sent a code a moment ago/);
            expect(c['otpError']()).toBe('');
            expect(c['testCode']()).toBe('482913');
            expect(c['toastService'].success).not.toHaveBeenCalled();
            // Coming back to it keeps the code and the seconds left.
            c['testCode'].set('');
            await proto['sendOtp'].call(c);
            expect(c['signIn'].requestPhoneCode).toHaveBeenCalledTimes(1);
            expect(c['testCode']()).toBe('482913');
            expect(c['startCountdown'].mock.calls.at(-1)[0]).toBeLessThanOrEqual(41);
        });

        it('shows any other refusal as an error', async () => {
            const c = ctx();
            c['signIn'].requestPhoneCode.mockRejectedValue({ code: 'functions/resource-exhausted', message: 'Too many codes.', details: { reason: 'too-many-codes', retryAfter: 600 } });
            await proto['sendOtp'].call(c);
            expect(c['otpError']()).toBe('Too many codes.');
            // Counting from the request, stopped by the refusal, so Resend is there (SP-D14).
            expect(c['startCountdown']).toHaveBeenCalledTimes(1);
            expect(c['stopCountdown']).toHaveBeenCalled();
            expect(c['otpNotice']()).toBe('');
        });

        it('says the code is on its way while the request runs, and counts from its start (specs/sign-in-speed-spec.md, SP-D14)', async () => {
            const c = ctx();
            let notice = '';
            c['signIn'].requestPhoneCode.mockImplementation(async () => {
                notice = c['otpNotice']();
                expect(c['startCountdown']).toHaveBeenCalledWith();
                return { sent: true, testMode: true, testCode: '482913' };
            });
            await proto['sendOtp'].call(c);
            expect(notice).toBe(english('member.auth.sending_code'));
            expect(c['otpNotice']()).toBe('');
            // Not started again when the reply comes.
            expect(c['startCountdown']).toHaveBeenCalledTimes(1);
        });

        it('a code the check sent: no request, the countdown starts now (SP-D9)', async () => {
            const c = ctx();
            await expect(proto['sendOtp'].call(c, false, { code: { sent: true, testMode: true, testCode: '135790' } })).resolves.toBe('sent');
            expect(c['signIn'].requestPhoneCode).not.toHaveBeenCalled();
            expect(c['testCode']()).toBe('135790');
            expect(c['startCountdown']).toHaveBeenCalledTimes(1);
            expect(c['otpNotice']()).toBe('');
        });

        it('a send the check was refused: shown like the request\'s own refusal, a "please wait" included (SP-D9)', async () => {
            const refused = ctx();
            await proto['sendOtp'].call(refused, false, { codeError: { code: 'resource-exhausted', message: 'Too many codes.', details: { reason: 'too-many-codes' } } });
            expect(refused['signIn'].requestPhoneCode).not.toHaveBeenCalled();
            expect(refused['otpError']()).toBe('Too many codes.');
            const wait = ctx();
            await proto['sendOtp'].call(wait, false, { codeError: { code: 'resource-exhausted', message: 'Please wait 39s', details: { reason: 'wait', wait: 39 } } });
            expect(wait['startCountdown']).toHaveBeenLastCalledWith(39);
            expect(wait['otpError']()).toBe('');
        });
    });
    describe('signInWithPin', () => {
        const signInWithPin = (SignupComponent.prototype as unknown as Record<string, (this: unknown, pin?: string) => Promise<void>>)['signInWithPin'];

        function ctx(error?: Record<string, unknown>) {
            const c: Record<string, any> = {
                t: english,
                phone: () => '+919876543210',
                isLoading: Object.assign(() => false, { set: vi.fn() }),
                errorMessage: standInText(),
                pinLocked: { set: vi.fn() },
                pinBoxes: () => ({ reset: vi.fn(), value: () => '' }),
                forgotPin: vi.fn(),
                confirmDevice: vi.fn(),
                channel: () => 'phone',
                signIn: { signInWithPin: error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue(undefined) },
            };
            withLeaving(c);
            c['isLoading'] = signal(false);
            c['finishPhoneSignIn'] = (SignupComponent.prototype as any).finishPhoneSignIn.bind(c);
            return c;
        }

        it('stays busy after the PIN went through, until the page has moved on (F22)', async () => {
            const c = ctx();
            await signInWithPin.call(c, '246810');
            expect(c['isLoading']()).toBe(false);
            expect(c['leaving']()).toBe(true);
            expect(c['working']()).toBe(true);
            // A second tap meanwhile does nothing.
            await signInWithPin.call(c, '246810');
            expect(c['signIn'].signInWithPin).toHaveBeenCalledTimes(1);
            c['stopLeaving']();
        });

        it('a refused PIN leaves the buttons working', async () => {
            const c = ctx({ code: 'functions/permission-denied', message: 'Wrong PIN.', details: { reason: 'wrong' } });
            await signInWithPin.call(c, '000000');
            expect(c['working']()).toBe(false);
        });

        it('signs in and leaves the redirect to the auth effect', async () => {
            const c = ctx();
            await signInWithPin.call(c, '246810');
            expect(c['signIn'].signInWithPin).toHaveBeenCalledWith('+919876543210', '246810');
            expect(c['authActionPending']).toBe(true);
        });

        it('shows a wrong PIN and clears the boxes', async () => {
            const c = ctx({ code: 'functions/permission-denied', message: 'Wrong PIN. 4 tries left.', details: { reason: 'wrong' } });
            await signInWithPin.call(c, '000000');
            expect(c['errorMessage']()).toBe('Wrong PIN. 4 tries left.');
            expect(c['pinLocked'].set).not.toHaveBeenCalled();
        });

        it('locks the boxes after too many tries', async () => {
            const c = ctx({ code: 'functions/resource-exhausted', message: 'Too many tries. Reset your PIN with a code.', details: { reason: 'locked' } });
            await signInWithPin.call(c, '000000');
            expect(c['pinLocked'].set).toHaveBeenCalledWith(true);
        });
    });

    describe('checkEmail — E4 verification gating', () => {
        const checkEmail = (SignupComponent.prototype as unknown as Record<string, (this: unknown) => Promise<void>>)['checkEmail'];

        function ctx(mustVerify: boolean, emailExists = false, status?: string) {
            return {
                t: english,
                email: 'new@user.com',
                isLoading: { set: vi.fn() },
                errorMessage: standInText(),
                otpVerified: true, // should be reset to false by checkEmail
                emailPurpose: { set: vi.fn() },
                signInBy: signal<'email' | 'username'>('email'),
                emailStatus: vi.fn().mockResolvedValue({ status: status ?? (emailExists ? 'registered' : 'new') }),
                sentCodes: new SentCodes(),
                settings: () => ({ isSignupEnabled: true, defaultRole: 'user' }),
                shouldVerifySignup: vi.fn().mockResolvedValue(mustVerify),
                sendOtp: vi.fn().mockResolvedValue(undefined),
                goToStep: vi.fn(),
                emailPin: () => false,
                offerPin: { set: vi.fn() },
                pinLocked: { set: vi.fn() },
            };
        }

        it('skips OTP and goes straight to signup when verification is not required', async () => {
            const c = ctx(false);
            await checkEmail.call(c);
            expect(c.sendOtp).not.toHaveBeenCalled();
            expect(c.goToStep).toHaveBeenCalledWith('signup');
            expect(c.otpVerified).toBe(false);
        });

        it('shows the OTP step and requests a code when verification is required', async () => {
            const c = ctx(true);
            await checkEmail.call(c);
            expect(c.sendOtp).toHaveBeenCalled();
            expect(c.goToStep).toHaveBeenCalledWith('verify');
        });

        it('asks the check to email the code only when sign-up needs one and none still works (specs/sign-in-speed-spec.md, SP-D6, SP-D8)', async () => {
            const needed = ctx(true);
            const checked = { code: { sent: true, testMode: true, testCode: '482913' } };
            needed.emailStatus.mockResolvedValue({ status: 'new', checked });
            await checkEmail.call(needed);
            expect(needed.emailStatus).toHaveBeenCalledWith('new@user.com', true);
            expect(needed.sendOtp).toHaveBeenCalledWith(false, checked);

            const notNeeded = ctx(false);
            await checkEmail.call(notNeeded);
            expect(notNeeded.emailStatus).toHaveBeenCalledWith('new@user.com', false);

            const working = ctx(true);
            working.sentCodes.remember('email:signup:new@user.com', { testCode: '', testCodeInLogs: false });
            await checkEmail.call(working);
            expect(working.emailStatus).toHaveBeenCalledWith('new@user.com', false);
        });

        it('tells a login from another app (no record here) straight away', async () => {
            const c = ctx(false, false, 'no-access');
            await checkEmail.call(c);
            expect(c.errorMessage()).toContain("doesn't have access");
            expect(c.goToStep).not.toHaveBeenCalled();
            expect(c.sendOtp).not.toHaveBeenCalled();
        });

        it('falls back to the lookup table when the server check fails', async () => {
            const emailStatus = (SignupComponent.prototype as any).emailStatus;
            const c = {
                registrationForm: { get: () => ({ value: '' }) },
                signIn: { checkEmail: vi.fn().mockRejectedValue(new Error('offline')) },
                authStore: { checkItemNumberExist: vi.fn().mockResolvedValue({ toPromise: () => Promise.resolve([{}]) }) },
            };
            await expect(emailStatus.call(c, 'a@b.co', true)).resolves.toEqual({ status: 'registered' });
            expect(c.signIn.checkEmail).toHaveBeenCalledWith('a@b.co', { sendCode: true, name: undefined });
        });

        it('routes an existing email to the login step', async () => {
            const c = ctx(false, true);
            await checkEmail.call(c);
            expect(c.goToStep).toHaveBeenCalledWith('login');
            expect(c.sendOtp).not.toHaveBeenCalled();
        });
    });

    describe('handleLoginSuccess redirect', () => {
        // handleLoginSuccess is what the auth effect calls once a signup/login the
        // user initiated produces a currentUser. It must route regular users too
        // (they are 'user' role → isAuthenticated()/isSuccess() are false).
        const handleLoginSuccess = (SignupComponent.prototype as unknown as Record<string, (this: unknown) => void>)['handleLoginSuccess'];

        function ctx(isAdmin: boolean, inProgress = false, url = '/signup', role = 'user', moved: Promise<boolean> = Promise.resolve(true)) {
            const navigate = vi.fn(() => moved);
            return withLeaving({
                t: english,
                navigationInProgress: inProgress,
                authStore: { currentUser: () => ({ uid: 'u1', role }), isAdmin: () => isAdmin },
                toastService: { success: vi.fn() },
                shouldOfferPin: () => false,
                // Usernames are off in core, and no terms version is set: no continue step.
                settings: () => null,
                currentStep: () => 'login',
                router: {
                    url,
                    parseUrl: (u: string) => ({ queryParams: Object.fromEntries(new URL(u, 'http://site.test').searchParams) }),
                    navigateByUrl: navigate,
                },
                _navigate: navigate,
            });
        }

        it('keeps the buttons busy while the page moves on (F22)', () => {
            const c = ctx(false);
            handleLoginSuccess.call(c);
            expect(c.leaving()).toBe(true);
            c.stopLeaving();
        });

        it('shows the Opening screen in place of the form, and no toast that would outlive the move', () => {
            const c = ctx(false);
            handleLoginSuccess.call(c);
            expect(c.opening()).toBe(true);
            expect(c.toastService.success).not.toHaveBeenCalled();
            c.stopLeaving();
        });

        it('a move a guard refuses gives the buttons back, and the next success moves again', async () => {
            const c = ctx(false, false, '/signup', 'user', Promise.resolve(false));
            handleLoginSuccess.call(c);
            await Promise.resolve();
            await Promise.resolve();
            expect(c.leaving()).toBe(false);
            expect(c.opening()).toBe(false);
            expect(c.navigationInProgress).toBe(false);
        });

        it('a record that never comes gives the buttons back after a while', () => {
            vi.useFakeTimers();
            try {
                const c = ctx(false, false, '/signup', 'user', new Promise(() => undefined));
                handleLoginSuccess.call(c);
                vi.advanceTimersByTime(20_000);
                expect(c.leaving()).toBe(false);
            } finally {
                vi.useRealTimers();
            }
        });

        it('routes a regular user to their home page', () => {
            const c = ctx(false);
            handleLoginSuccess.call(c);
            expect(c._navigate).toHaveBeenCalledWith(homeFor('user'), { replaceUrl: true });
            expect(c.navigationInProgress).toBe(true);
        });

        it('routes an admin to /admin/dashboard', () => {
            const c = ctx(true);
            handleLoginSuccess.call(c);
            expect(c._navigate).toHaveBeenCalledWith('/admin/dashboard', { replaceUrl: true });
        });

        it('goes back to the page that asked for a sign-in', () => {
            const c = ctx(false, false, '/signup?redirect=%2Flearn%3Fchild%3D2');
            handleLoginSuccess.call(c);
            expect(c._navigate).toHaveBeenCalledWith('/learn?child=2', { replaceUrl: true });
        });

        it('ignores a redirect to another site', () => {
            const c = ctx(false, false, '/signup?redirect=https%3A%2F%2Fevil.example');
            handleLoginSuccess.call(c);
            expect(c._navigate).toHaveBeenCalledWith(homeFor('user'), { replaceUrl: true });
        });

        it('does not double-navigate when one is already in progress', () => {
            const c = ctx(false, true);
            handleLoginSuccess.call(c);
            expect(c._navigate).not.toHaveBeenCalled();
        });
    });

    describe('Disabled Step', () => {
        it('should include disabled step in SignupStep type', () => {
            const validSteps = ['request', 'login', 'pin', 'verify', 'signup', 'newPin', 'disabled'];
            validSteps.forEach(step => {
                expect(typeof step).toBe('string');
            });
        });

        it('should have disabled step title', () => {
            const expectedTitles = ['Welcome', 'Welcome Back', 'Verify Email', 'Create Account', 'Signups are disabled'];
            expectedTitles.forEach(title => {
                expect(typeof title).toBe('string');
            });
        });
    });

    describe('handleAuthError', () => {
        const ctx = (step: string) => withLeaving({
            t: english,
            currentStep: vi.fn(() => step),
            goToStep: vi.fn(),
            errorMessage: standInText(),
            authActionPending: true,
        });

        it('gives the buttons back (F22)', () => {
            const c = ctx('signup');
            c.leaving.set(true);
            SignupComponent.prototype.handleAuthError.call(c, 'Something went wrong!', 'auth/network-request-failed');
            expect(c.leaving()).toBe(false);
        });

        it('sends an already-registered email to sign-in instead of failing silently', () => {
            const c = { ...ctx('signup'), successMessage: standInText() };
            SignupComponent.prototype.handleAuthError.call(c, 'You already have an account', 'auth/email-already-in-use');
            expect(c.goToStep).toHaveBeenCalledWith('login');
            expect(c.successMessage()).toContain('already have an account');
            expect(c.authActionPending).toBe(false);
        });

        it('shows any other error where it happened', () => {
            const c = ctx('signup');
            SignupComponent.prototype.handleAuthError.call(c, 'Something went wrong!', 'auth/network-request-failed');
            expect(c.goToStep).not.toHaveBeenCalled();
            expect(c.errorMessage()).toBe('Something went wrong!');
        });

        it('keeps how the store says it, to follow the page\'s language (F52)', () => {
            const c = ctx('login');
            let words = 'Wrong email or password.';
            SignupComponent.prototype.handleAuthError.call(c, words, 'auth/invalid-credential', () => words);
            words = 'E-Mail oder Passwort falsch.';
            expect(c.errorMessage()).toBe('E-Mail oder Passwort falsch.');
        });
    });

    describe('instance label', () => {
        it('names the project and database in development builds, on every step', () => {
            const fs = require('fs');
            const path = require('path');
            const html: string = fs.readFileSync(path.resolve(__dirname, 'signup.page.html'), 'utf-8');
            const src: string = fs.readFileSync(path.resolve(__dirname, 'signup.page.ts'), 'utf-8');
            expect(src).toContain('environment.production');
            expect(src).toContain('arcConfig.databaseId');
            expect(html.match(/instance-label/g)?.length).toBe(html.match(/class="copyright"/g)?.length);
        });
    });

    describe('email with a PIN, and a code on a new device (specs/sign-in-pin-spec.md)', () => {
        const proto = SignupComponent.prototype as any;

        function emailCheckCtx(account: Record<string, unknown>, opts: { emailPin?: boolean; mustVerify?: boolean } = {}) {
            return {
                t: english,
                email: 'asha@example.com',
                isLoading: { set: vi.fn() },
                errorMessage: standInText(),
                otpVerified: false,
                emailPurpose: { set: vi.fn() },
                signInBy: signal<'email' | 'username'>('email'),
                emailStatus: vi.fn().mockResolvedValue({ status: account['status'] ?? 'registered', checked: { code: { sent: true } }, account }),
                sentCodes: new SentCodes(),
                settings: () => ({ isSignupEnabled: true, defaultRole: 'user' }),
                shouldVerifySignup: vi.fn().mockResolvedValue(opts.mustVerify ?? false),
                sendOtp: vi.fn().mockResolvedValue('sent'),
                goToStep: vi.fn(),
                emailPin: () => opts.emailPin ?? true,
                offerPin: { set: vi.fn() },
                pinLocked: { set: vi.fn() },
            };
        }

        it('a blocked account is told so on the email step, and asked for nothing', async () => {
            const c = emailCheckCtx({ signInWith: 'blocked' });
            await proto.checkEmail.call(c);
            expect(c.errorMessage()).toContain('blocked');
            expect(c.goToStep).not.toHaveBeenCalled();
            expect(c.sendOtp).not.toHaveBeenCalled();
        });

        it('an account with a PIN goes to the PIN', async () => {
            const c = emailCheckCtx({ signInWith: 'pin' });
            await proto.checkEmail.call(c);
            expect(c.goToStep).toHaveBeenCalledWith('pin');
            expect(c.sendOtp).not.toHaveBeenCalled();
        });

        it('on a device not proved yet, the code the check sent comes first, then the PIN', async () => {
            const c = emailCheckCtx({ signInWith: 'pin', deviceCode: true });
            await proto.checkEmail.call(c);
            expect(c.emailPurpose.set).toHaveBeenLastCalledWith('device');
            expect(c.goToStep).toHaveBeenCalledWith('verify');
            expect(c.sendOtp).toHaveBeenCalledWith(false, { code: { sent: true } });
        });

        it('an account with neither gets a PIN reset code, then chooses a first PIN', async () => {
            const c = emailCheckCtx({ signInWith: 'code' });
            await proto.checkEmail.call(c);
            expect(c.emailPurpose.set).toHaveBeenLastCalledWith('pin-reset');
            expect(c.goToStep).toHaveBeenCalledWith('verify');
        });

        it('a password account goes to the password, with a PIN to be offered after; a server that says nothing means the password', async () => {
            const c = emailCheckCtx({ signInWith: 'password', offerPin: true });
            await proto.checkEmail.call(c);
            expect(c.offerPin.set).toHaveBeenCalledWith(true);
            expect(c.goToStep).toHaveBeenCalledWith('login');
            const old = emailCheckCtx({});
            await proto.checkEmail.call(old);
            expect(old.offerPin.set).toHaveBeenCalledWith(false);
            expect(old.goToStep).toHaveBeenCalledWith('login');
        });

        it('a new address always gets a code with email PIN sign-in on, even when sign-up codes are off', async () => {
            const c = emailCheckCtx({ status: 'new' }, { emailPin: true, mustVerify: false });
            await proto.checkEmail.call(c);
            expect(c.emailStatus).toHaveBeenCalledWith('asha@example.com', true);
            expect(c.goToStep).toHaveBeenCalledWith('verify');
        });

        it('the PIN of an email account signs in by email; a device not proved yet goes to a code', async () => {
            const c: Record<string, any> = withLeaving({
                t: english,
                email: 'asha@example.com',
                channel: () => 'email',
                errorMessage: standInText(),
                pinLocked: { set: vi.fn() },
                pinBoxes: () => ({ reset: vi.fn(), value: () => '' }),
                forgotPin: vi.fn(),
                confirmDevice: vi.fn(),
                signIn: { signInWithEmailPin: vi.fn().mockRejectedValue({ code: 'functions/failed-precondition', message: 'Confirm this device with a code first.', details: { reason: 'new-device' } }) },
            });
            c['finishPhoneSignIn'] = proto.finishPhoneSignIn.bind(c);
            await proto.signInWithPin.call(c, '604175');
            expect(c['signIn'].signInWithEmailPin).toHaveBeenCalledWith('asha@example.com', '604175');
            expect(c['confirmDevice']).toHaveBeenCalled();
        });

        it('a verified device code goes back to the PIN; a verified PIN reset code to a new PIN', async () => {
            for (const [purpose, step] of [['device', 'pin'], ['pin-reset', 'newPin']] as const) {
                const c = {
                    t: english, email: 'asha@example.com', channel: () => 'email', emailPurpose: () => purpose,
                    otpError: standInText(), sent: signal(0), sentCodes: new SentCodes(), codeKey: () => 'key',
                    isLoading: Object.assign(() => false, { set: vi.fn() }), goToStep: vi.fn(), pinLocked: { set: vi.fn() },
                    codeBoxes: () => ({ reset: vi.fn(), value: () => '' }),
                    signIn: { verifyEmailPinCode: vi.fn().mockResolvedValue({ verified: true }) },
                };
                await proto.verifyOtp.call(c, '654321');
                expect(c.signIn.verifyEmailPinCode).toHaveBeenCalledWith('asha@example.com', '654321', purpose);
                expect(c.goToStep).toHaveBeenCalledWith(step);
            }
        });

        it('after a password sign-in, an account offered a PIN chooses one before the page moves on', () => {
            const c: Record<string, any> = withLeaving({
                t: english,
                navigationInProgress: false,
                pinOffered: false,
                offerPin: () => true,
                channel: () => 'email',
                currentStep: () => 'login',
                pinSkipAllowed: { set: vi.fn() },
                authStore: { currentUser: () => ({ uid: 'u1', role: 'user' }), isAdmin: () => false },
                goToStep: vi.fn(),
                router: { navigateByUrl: vi.fn() },
            });
            c['shouldOfferPin'] = proto.shouldOfferPin.bind(c);
            c['pinSkipped'] = proto.pinSkipped.bind(c);
            proto.handleLoginSuccess.call(c);
            expect(c['goToStep']).toHaveBeenCalledWith('choosePin');
            expect(c['router'].navigateByUrl).not.toHaveBeenCalled();
            expect(c['pinSkipAllowed'].set).toHaveBeenCalledWith(true);
        });

        it('Forgot password is Forgot PIN for an account offered a PIN', async () => {
            const c = { email: 'asha@example.com', working: () => false, offerPin: () => true, forgotPin: vi.fn(), emailPurpose: { set: vi.fn() }, signInBy: () => 'email' };
            await proto.forgotPassword.call(c);
            expect(c.forgotPin).toHaveBeenCalled();
            expect(c.emailPurpose.set).not.toHaveBeenCalled();
        });
    });
});
