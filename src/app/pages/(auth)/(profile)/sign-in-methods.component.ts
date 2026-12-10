/**
 * Profile, "Sign-in methods": the account's email, phone number and Google,
 * each added or changed with a verification code.
 *
 * One small inline flow per row: enter the email or number, get a code, and
 * (only when the account has none yet) choose a password or PIN. When the
 * email or number is on another account, one line says so and the same
 * button moves it here once the code is verified.
 */
import { ChangeDetectionStrategy, Component, computed, inject, OnDestroy, OnInit, signal, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { injectT } from '../../../core/i18n/inject-t';
import { injectLiveText, type Say } from '../../../core/i18n/live-text';
import { sentenceParts } from '../../../core/i18n/sentence-parts';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthState } from '../auth.store';
import { FreshCodeService } from '../../../core/sign-in/fresh-code.service';
import { readSignInError, refusal, SignInService, type LinkCheck } from '../sign-in.service';
import { RESEND_SECONDS, SentCodes } from '../sent-codes';
import { ClockCountdown } from '../../../core/sign-in/clock-countdown';
import { CodeInputComponent } from '../../../../shared/components/code-input/code-input.component';
import { NewPinInputComponent } from '../../../../shared/components/new-pin-input/new-pin-input.component';
import { ToastService } from '../../../../shared/services/toast.service';
import { readStoredSignInSettings, UserSettingService } from '../../admin/(settings)/user-setting/user-setting.service';
import { emailPinOn, IUserSettings, phoneCountrySettings, phoneSignInOn } from '../../admin/(settings)/user-setting/user-setting.model';
import { classifyIdentifier, DEFAULT_COUNTRY_CODE, formatPhone, hasCountryCode, identifierProblem, withoutTrunk } from '../../../../shared/utils/identifier.util';
import { codesOf, countryByIso, DEFAULT_COUNTRY, startingCountry } from '../../../../shared/data/countries';
import { chipPhone, countryListText, rememberCountry, rememberedCountry, tidyChipNumber } from '../../../../shared/utils/phone-country';
import { PhoneCountryComponent } from '../../../../shared/components/phone-country/phone-country.component';
import { minPasswordLength, passwordProblem } from '../../../../shared/utils/password-rule';
import { SIGN_IN_STRENGTH } from '../../../core/sign-in/sign-in-strength';

type Kind = 'email' | 'phone';
type Step = 'enter' | 'code' | 'secret';

interface Flow {
    kind: Kind;
    step: Step;
    /** What the person typed, cleaned. */
    typed: string;
    /** The server's check: the canonical value, whose it is, and what is still missing. */
    check: LinkCheck | null;
    /** The fresh-code proof the link takes, asked for before the new value's code goes out. */
    proof?: string;
}

/** The fresh code purposes linkEmail and linkPhone take (functions/src/auth/linkIdentifiers.ts). */
const LINK_FRESH_PURPOSE = { email: 'link-email', phone: 'link-phone' } as const;
/** The fresh code that stands in for a forgotten or locked PIN (functions/src/auth/setPin.ts). */
const RESET_PIN_PURPOSE = 'reset-pin';

@Component({
    selector: 'arc-sign-in-methods',
    standalone: true,
    imports: [FormsModule, NgTemplateOutlet, TranslocoPipe, CodeInputComponent, NewPinInputComponent, PhoneCountryComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="card-title-row">
            <h2 class="section-title"><i class="fas fa-key me-2"></i> {{ 'member.methods.title' | transloco }}</h2>
        </div>

        @if (message()) {
            <div class="alert alert-success mt-3 mb-0 py-2">{{ message() }}</div>
        }

        <!-- Email -->
        <div class="info-row">
            <label>{{ 'member.methods.email' | transloco }}</label>
            @if (changingPin() && pinRow() === 'email') {
                <ng-container *ngTemplateOutlet="pinTpl" />
            } @else if (flow()?.kind !== 'email') {
                <div class="info-value">
                    <span [class.text-muted]="!user()?.email">{{ user()?.email || ('member.methods.not_added' | transloco) }}</span>
                    @if (user()?.email && user()?.emailVerified) {
                        <span class="verified-badge"><i class="fas fa-check-circle me-1"></i>{{ 'member.methods.verified' | transloco }}</span>
                    }
                    <!-- Email PIN sign-in on: the PIN is the email's when there is no number (specs/sign-in-pin-spec.md). -->
                    @if (emailPin() && user()?.email && !user()?.phone) {
                        <button class="btn btn-sm btn-link" (click)="startPinChange('email')" [disabled]="!!flow()">{{ 'member.methods.change_pin' | transloco }}</button>
                    }
                    <button class="btn btn-sm btn-outline-secondary" (click)="start('email')" [disabled]="!!flow()">
                        {{ (user()?.email ? 'member.methods.change' : 'member.methods.add') | transloco }}
                    </button>
                </div>
            } @else {
                <ng-container *ngTemplateOutlet="flowTpl" />
            }
        </div>

        <!-- Phone -->
        @if (phoneEnabled() || user()?.phone) {
            <div class="info-row">
                <label>{{ 'member.methods.phone' | transloco }}</label>
                @if (flow()?.kind !== 'phone' && !(changingPin() && pinRow() === 'phone')) {
                    <div class="info-value">
                        <span [class.text-muted]="!user()?.phone">{{ user()?.phone ? phoneShown() : ('member.methods.not_added' | transloco) }}</span>
                        @if (user()?.phone) {
                            <button class="btn btn-sm btn-link" (click)="startPinChange('phone')" [disabled]="!!flow()">{{ 'member.methods.change_pin' | transloco }}</button>
                        }
                        @if (phoneEnabled()) {
                            <button class="btn btn-sm btn-outline-secondary" (click)="start('phone')" [disabled]="!!flow()">
                                {{ (user()?.phone ? 'member.methods.change' : 'member.methods.add') | transloco }}
                            </button>
                        }
                    </div>
                } @else if (changingPin()) {
                    <ng-container *ngTemplateOutlet="pinTpl" />
                } @else {
                    <ng-container *ngTemplateOutlet="flowTpl" />
                }
            </div>
        }

        <!-- Google -->
        @if (googleEnabled()) {
            <div class="info-row">
                <label>{{ 'member.methods.google' | transloco }}</label>
                <div class="info-value">
                    <span [class.text-muted]="!googleConnected()">{{ (googleConnected() ? 'member.methods.connected' : 'member.methods.not_connected') | transloco }}</span>
                    @if (!googleConnected()) {
                        <button class="btn btn-sm btn-outline-secondary" (click)="connectGoogle()" [disabled]="!!flow() || busy()">{{ 'member.methods.connect' | transloco }}</button>
                    }
                </div>
            </div>
        }

        <ng-template #pinTpl>
            <div class="edit-form">
                @if (pinLoading()) {
                    <!-- Whether there is a PIN to ask for first: the rows wait for the answer, so nothing moves under the person. -->
                    <div class="small text-muted pin-loading" role="status">
                        <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>{{ 'member.methods.pin_checking' | transloco }}
                    </div>
                } @else if (resetProof()) {
                    <div class="small text-muted mb-2 pin-reset-ready" role="status">{{ 'member.methods.pin_reset_ready' | transloco }}</div>
                } @else if (pinLocked()) {
                    <!-- Too many wrong tries: the current PIN cannot be used, a code to their own email or number can. -->
                    <div class="small move-note pin-locked" role="alert">
                        {{ 'member.methods.pin_locked' | transloco }}
                        <button type="button" class="link-button ms-1" (click)="resetPinWithCode()" [disabled]="busy()">{{ 'member.methods.reset_pin_with_code' | transloco }}</button>
                    </div>
                } @else if (hasCurrentPin()) {
                    <!-- Changing a PIN the account has: that PIN first, then the new one typed twice -->
                    <div class="current-pin-label">{{ 'member.methods.current_pin' | transloco }}</div>
                    <arc-code-input #currentPinBoxes [label]="'member.methods.current_pin' | transloco" [masked]="true" [oneTimeCode]="false"
                        [disabled]="busy()" (changed)="currentPin.set($event)" (completed)="error.set('')" />
                    <div class="text-center mt-1 forgot-pin-row">
                        <button type="button" class="link-button small forgot-pin" (click)="resetPinWithCode()" [disabled]="busy()">{{ 'member.auth.forgot_pin' | transloco }}</button>
                    </div>
                }
                @if (!pinLoading() && (!pinLocked() || resetProof())) {
                    <arc-new-pin #newPinField [disabled]="busy()" [autofocus]="!hasCurrentPin() || !!resetProof()" (firstDone)="error.set('')" (completed)="savePin()" />
                }
                @if (error()) { <div class="text-danger small mt-2" role="alert">{{ error() }}</div> }
                <div class="edit-actions">
                    <button class="btn btn-sm btn-light" (click)="cancel()">{{ 'common.actions.cancel' | transloco }}</button>
                    @if (!pinLocked() || resetProof()) {
                        <button class="btn btn-sm btn-primary" (click)="savePin()" [disabled]="busy() || pinLoading()">
                            {{ 'member.methods.save_pin' | transloco }} @if (busy()) { <span class="spinner-border spinner-border-sm ms-1"></span> }
                        </button>
                    }
                </div>
            </div>
        </ng-template>

        <ng-template #flowTpl>
            @let f = flow()!;
            <div class="edit-form">
                @switch (f.step) {
                    @case ('enter') {
                        <!-- A number shows its country beside it (specs/phone-country-spec.md). -->
                        <label class="visually-hidden" for="method-value">{{ (f.kind === 'email' ? 'member.methods.email' : 'member.methods.phone') | transloco }}</label>
                        <div class="input-group flex-nowrap">
                            @if (f.kind === 'phone' && !hasOwnCode(f.typed)) {
                                <arc-phone-country [countries]="phoneCountries()" [(value)]="phoneCountry" (chosen)="countryChosen(numberBox)" />
                            }
                            <input #numberBox id="method-value" class="form-control" [type]="f.kind === 'email' ? 'email' : 'tel'"
                                [placeholder]="(f.kind === 'email' ? 'member.methods.email_placeholder' : phoneCountry() === 'IN' ? 'member.methods.phone_placeholder' : 'member.methods.phone_placeholder_any') | transloco"
                                [autocomplete]="f.kind === 'email' ? 'email' : hasOwnCode(f.typed) ? 'tel' : 'tel-national'"
                                [ngModel]="f.typed" (ngModelChange)="setTyped($event)"
                                (paste)="cleanTyped()" (blur)="typedBlur($event)" (keydown.enter)="sendCode()" />
                        </div>
                        @if (f.check?.status === 'other') {
                            <div class="small mt-2 move-note">
                                {{ (f.kind === 'email' ? 'member.methods.move_email' : 'member.methods.move_number') | transloco }}
                                <button type="button" class="link-button ms-1" (click)="signInElsewhere()">{{ 'member.methods.sign_in_elsewhere' | transloco }}</button>
                            </div>
                        }
                    }
                    @case ('code') {
                        @let sent = codeSentParts();
                        <div class="small text-muted mb-2">{{ sent[0] }}<strong>{{ shownValue() }}</strong>{{ sent[1] }}</div>
                        <arc-code-input #codeBoxes [label]="'member.auth.code_label' | transloco" [disabled]="busy()" [invalid]="!!error()"
                            (completed)="verifyCode($event)" />
                        @if (notice()) {
                            <div class="small text-muted mt-2 code-notice">{{ notice() }}</div>
                        }
                        @if (testCodeInLogs()) {
                            <div class="small text-muted mt-2">{{ (f.kind === 'email' ? 'member.auth.test_code_in_email_logs' : 'member.auth.test_code_in_logs') | transloco }}</div>
                        }
                    }
                    @case ('secret') {
                        @if (f.kind === 'phone') {
                            <div class="form-label small">{{ 'member.methods.choose_pin_number' | transloco }}</div>
                            <arc-new-pin #newPinField [disabled]="busy()" (firstDone)="error.set('')" (completed)="finish()" />
                        } @else {
                            <label class="form-label small" for="method-password">{{ 'member.methods.choose_password_email' | transloco }}</label>
                            <input id="method-password" class="form-control" type="password" autocomplete="new-password" [placeholder]="'member.methods.password_placeholder' | transloco: passwordMin"
                                [ngModel]="secret()" (ngModelChange)="secret.set($event)" (keydown.enter)="finish()" />
                            <!-- Typed twice, as every new password -->
                            <input class="form-control mt-2 password-again" type="password" autocomplete="new-password"
                                [placeholder]="'member.auth.password_again_label' | transloco" [attr.aria-label]="'member.auth.password_again_label' | transloco"
                                [ngModel]="secretAgain()" (ngModelChange)="secretAgain.set($event)" (keydown.enter)="finish()" />
                        }
                    }
                }
                @if (error()) { <div class="text-danger small mt-2" role="alert">{{ error() }}</div> }
                <div class="edit-actions">
                    <button class="btn btn-sm btn-light" (click)="cancel()">{{ 'common.actions.cancel' | transloco }}</button>
                    @switch (f.step) {
                        @case ('enter') {
                            <button class="btn btn-sm btn-primary" (click)="sendCode()" [disabled]="busy()">
                                {{ 'member.methods.send_code' | transloco }} @if (busy()) { <span class="spinner-border spinner-border-sm ms-1"></span> }
                            </button>
                        }
                        @case ('code') {
                            <button class="btn btn-sm btn-primary" (click)="verifyCode()" [disabled]="busy()">
                                {{ 'member.auth.verify' | transloco }} @if (busy()) { <span class="spinner-border spinner-border-sm ms-1"></span> }
                            </button>
                            <button class="btn btn-sm btn-link resend" (click)="resend()" [disabled]="busy() || resendIn() > 0">
                                {{ resendIn() > 0 ? ('member.auth.resend_in' | transloco: { value: resendIn() }) : ('member.auth.resend' | transloco) }}
                            </button>
                        }
                        @case ('secret') {
                            <button class="btn btn-sm btn-primary" (click)="finish()" [disabled]="busy()">
                                {{ 'member.profile.save' | transloco }} @if (busy()) { <span class="spinner-border spinner-border-sm ms-1"></span> }
                            </button>
                        }
                    }
                </div>
            </div>
        </ng-template>
    `,
    styles: [`
        :host { display: block; }
        .card-title-row { padding-bottom: 1rem; border-bottom: 1px solid light-dark(#eee, #2b2e32); }
        .section-title { font-size: 1.1rem; font-weight: 600; color: light-dark(#111827, #ccd0d4); margin: 0; }
        .info-row { padding: 1.25rem 0; border-bottom: 1px solid light-dark(#f0f0f0, #292d30); }
        .info-row:last-of-type { border-bottom: none; padding-bottom: 0; }
        .info-row > label { display: block; font-size: 0.85rem; font-weight: 500; color: light-dark(#4b5563, #9ba3aa); margin-bottom: 0.5rem; }
        .info-value { display: flex; align-items: center; gap: 0.75rem; flex-wrap: wrap; }
        .info-value > span:first-child { flex: 1; font-size: 1rem; color: light-dark(#111827, #ccd0d4); }
        .info-value > span.text-muted { color: light-dark(#9ca3af, #5e666e) !important; }
        .verified-badge { color: #10b981; font-size: 0.85rem; font-weight: 500; }
        .edit-form { margin-top: 0.5rem; }
        .edit-actions { display: flex; gap: 0.5rem; margin-top: 1rem; align-items: center; }
        .current-pin-label { font-size: 0.9rem; font-weight: 500; text-align: center; margin-bottom: 8px; }
        arc-code-input + arc-new-pin, .forgot-pin-row + arc-new-pin { margin-top: 16px; }
        .pin-loading { display: flex; align-items: center; padding: 0.5rem 0; }
        /* A link to look at, a button to the keyboard and screen readers (RF6). */
        .link-button { display: inline; padding: 0; border: 0; background: none; font: inherit; color: var(--bs-link-color); text-decoration: underline; cursor: pointer; }
        .link-button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; border-radius: 2px; }
        .move-note { color: #92400e; background: light-dark(#fffbeb, #26292c); border: 1px solid #fde68a; border-radius: 6px; padding: 0.5rem 0.75rem; }
        @media (max-width: 576px) { .form-control { font-size: 16px; } }
    `],
})
export class SignInMethodsComponent implements OnInit, OnDestroy {
    private readonly signIn = inject(SignInService);
    private readonly freshCode = inject(FreshCodeService);
    private readonly authStore = inject(AuthState);
    private readonly toast = inject(ToastService);
    private readonly settings = inject(UserSettingService);
    private readonly router = inject(Router);
    private readonly t = injectT();
    /** The shortest new password, for the messages that say it (src/custom/sign-in.ts). */
    readonly passwordMin = { min: minPasswordLength(SIGN_IN_STRENGTH) };
    private readonly transloco = inject(TranslocoService);
    private readonly lang = () => this.transloco.getActiveLang();

    readonly user = this.authStore.currentUser;
    /** Settings, SMS's default country code: how the saved number is shown. */
    readonly countryCode = signal(DEFAULT_COUNTRY_CODE);
    /** The countries a new number can be from, and the one beside the box (specs/phone-country-spec.md). */
    readonly phoneCountries = signal<string[]>([DEFAULT_COUNTRY]);
    readonly countriesListed = signal(false);
    readonly phoneCountry = signal(DEFAULT_COUNTRY);
    readonly phoneShown = computed(() => formatPhone(this.user()?.phone ?? '', this.countryCode()));

    readonly phoneEnabled = signal(false);
    readonly googleEnabled = signal(false);
    readonly googleConnected = signal(false);

    readonly flow = signal<Flow | null>(null);
    readonly changingPin = signal(false);
    /** The account has a PIN, so changing it asks for that one first. */
    readonly hasCurrentPin = signal(false);
    /** The current PIN as typed. */
    readonly currentPin = signal('');
    /** Asking the server whether there is a PIN: the rows wait, and Save waits with them. */
    readonly pinLoading = signal(false);
    /** Too many wrong tries locked the PIN: a code, not the current PIN, lets the person choose a new one. */
    readonly pinLocked = signal(false);
    /** A fresh code for `reset-pin` was confirmed: it stands in for the current PIN on Save. */
    readonly resetProof = signal<string | null>(null);
    /** Which row the PIN is changed from: the number's, or the email's when the site signs email in with a PIN. */
    readonly pinRow = signal<'email' | 'phone'>('phone');
    /** Email accounts sign in with a PIN on this site (Settings, User Settings, or the app). */
    readonly emailPin = signal(false);
    readonly busy = signal(false);
    readonly error = injectLiveText();
    readonly message = injectLiveText();
    /** The PIN or password being chosen. */
    readonly secret = signal('');
    /** The new password typed a second time, to catch a typo. */
    readonly secretAgain = signal('');
    /**
     * Test SMS provider or Simulated email provider: nothing went out, and the
     * code is only in SMS Logs or Email Logs, for admins (review F).
     */
    readonly testCodeInLogs = signal(false);
    /** A quiet line under the code boxes: a code was sent a moment ago (specs/sign-in-codes-spec.md, SC-D2). */
    readonly notice = injectLiveText();
    /** Seconds until Resend comes back, by the clock (core/sign-in/clock-countdown.ts, RF6). */
    private readonly resendClock = new ClockCountdown();
    readonly resendIn = this.resendClock.left;
    /** The codes asked for, so going back and forth never asks again too soon (SC-D1). */
    private readonly sentCodes = new SentCodes();

    private readonly codeBoxes = viewChild<CodeInputComponent>('codeBoxes');
    /** The new PIN, typed twice: Change PIN, or the PIN for a number added (one at a time). */
    private readonly newPinField = viewChild<NewPinInputComponent>('newPinField');
    private readonly currentPinBoxes = viewChild<CodeInputComponent>('currentPinBoxes');

    /** "Enter the 6-digit code sent to {value}", split so the value can be bold (L-D15). */
    codeSentParts(): [string, string] {
        return sentenceParts((k, p) => this.t(k as TranslationKey, p), 'member.methods.code_sent_to');
    }

    readonly shownValue = computed(() => {
        const f = this.flow();
        const value = f?.check?.value ?? '';
        return f?.kind === 'phone' ? formatPhone(value, this.countryCode()) : value;
    });

    ngOnInit(): void {
        this.googleConnected.set(this.signIn.hasGoogle());
        // The copy the browser kept of the site's settings (the profile page has just read
        // them), so the phone and Google rows are in the first paint. Waiting for the read
        // below added them a moment later and pushed the cards under this one down.
        const kept = readStoredSignInSettings();
        if (kept) this.applySettings(kept);
        firstValueFrom(this.settings.getSettings()).then((s) => this.applySettings(s)).catch(() => undefined);
    }

    private applySettings(s: IUserSettings): void {
        this.phoneEnabled.set(phoneSignInOn(s));
        const countries = phoneCountrySettings(s);
        this.countryCode.set(countryByIso(countries.country)!.code);
        this.phoneCountries.set(countries.countries);
        this.countriesListed.set(countries.listed);
        this.phoneCountry.set(startingCountry(countries.countries, countries.country, rememberedCountry()));
        this.googleEnabled.set(s.googleSignIn === true);
        this.emailPin.set(emailPinOn(s));
    }

    start(kind: Kind): void {
        this.reset();
        this.flow.set({ kind, step: 'enter', typed: '', check: null });
    }

    async startPinChange(row: 'email' | 'phone' = 'phone'): Promise<void> {
        this.reset();
        this.pinRow.set(row);
        this.changingPin.set(true);
        // Whether to ask for the current PIN, or offer a code when it is locked. Not busy: Save
        // shows its spinner only while a save runs. Unknown (no answer): the save says so, and
        // the row shows then.
        this.pinLoading.set(true);
        try {
            const status = await this.signIn.pinStatus();
            if (this.changingPin()) {
                this.hasCurrentPin.set(status.hasPin);
                this.pinLocked.set(status.locked);
            }
        } catch {
            // The save asks for it when there is one (current-pin-required).
        } finally {
            this.pinLoading.set(false);
        }
    }

    /**
     * Forgot PIN, or locked after too many wrong tries: a code to the person's own email or
     * number (the fresh code dialog) stands in for the current PIN, as Forgot PIN does on the
     * sign-in page. Cancelled: nothing changes.
     */
    async resetPinWithCode(): Promise<void> {
        if (this.busy()) return;
        this.error.set('');
        const proof = await this.freshCode.confirm({ purpose: RESET_PIN_PURPOSE });
        if (!proof || !this.changingPin()) return;
        this.currentPin.set('');
        this.resetProof.set(proof);
    }

    cancel(): void {
        this.reset();
    }

    private reset(): void {
        this.flow.set(null);
        this.changingPin.set(false);
        this.hasCurrentPin.set(false);
        this.currentPin.set('');
        this.pinLoading.set(false);
        this.pinLocked.set(false);
        this.resetProof.set(null);
        this.error.set('');
        this.message.set('');
        this.secret.set('');
        this.secretAgain.set('');
        this.testCodeInLogs.set(false);
        this.busy.set(false);
        // The codes asked for stay remembered: starting again with the same value carries on.
        this.notice.set('');
        this.resendClock.stop();
    }

    setTyped(typed: string): void {
        // A different value needs a fresh check (and a fresh "linked to another account").
        this.flow.update((f) => (f ? { ...f, typed, check: null } : f));
    }

    /** Pasted or finished typing: show the cleaned-up value. */
    cleanTyped(): void {
        setTimeout(() => {
            const f = this.flow();
            if (!f) return;
            if (f.kind === 'phone') {
                const tidy = tidyChipNumber(f.typed, countryByIso(this.phoneCountry()), this.countriesListed() ? this.phoneCountries() : null);
                if (tidy?.country) this.phoneCountry.set(tidy.country.iso);
                if (tidy && tidy.shown !== f.typed) this.setTyped(tidy.shown);
                return;
            }
            const id = classifyIdentifier(f.typed, this.countryCode());
            if (id.kind === f.kind && id.display !== f.typed) this.setTyped(id.display);
        });
    }

    hasOwnCode(typed: string): boolean {
        return hasCountryCode(typed);
    }

    /** Leaving the box tidies it, but not on the way to the country chip. */
    typedBlur(event: FocusEvent): void {
        if ((event.relatedTarget as Element | null)?.closest?.('arc-phone-country')) return;
        this.cleanTyped();
    }

    countryChosen(box: HTMLInputElement): void {
        this.cleanTyped();
        box.focus();
    }

    /** The number in the box with its country code, or null when it is not one. */
    private typedPhone(typed: string): string | null {
        return chipPhone(typed, countryByIso(this.phoneCountry()));
    }

    /** How to say what is wrong with the number typed, as on the sign-in page. */
    private phoneError(typed: string): () => string {
        const country = countryByIso(this.phoneCountry());
        const countries = this.phoneCountries();
        const allowed = this.countriesListed() ? codesOf(countries) : undefined;
        const problem = identifierProblem(withoutTrunk(typed, country?.trunk), true, country?.code, allowed);
        if (problem === 'phone_not_allowed') {
            return () => this.t('member.auth.identifier_error.phone_not_allowed', { countries: countryListText(countries, this.lang()) });
        }
        if (problem === 'phone_start' && countries.length > 1) return () => this.t('member.auth.identifier_error.phone_start_choose');
        return () => this.t(problem?.startsWith('phone_') ? `member.auth.identifier_error.${problem}` as TranslationKey : 'member.methods.invalid_phone');
    }

    /**
     * First press: check the value. Free: the code goes straight out. On another
     * account: one line says so, and the next press sends the code.
     */
    async sendCode(): Promise<void> {
        const f = this.flow();
        if (!f || this.busy()) return;
        const phone = f.kind === 'phone' ? this.typedPhone(f.typed) : null;
        const allowed = this.countriesListed() ? codesOf(this.phoneCountries()) : null;
        if (f.kind === 'phone' && (!phone || (allowed && !allowed.some((code) => phone.startsWith(`+${code}`))))) {
            // A number says what is wrong with it, as on the sign-in page.
            this.error.set(this.phoneError(f.typed));
            return;
        }
        if (f.kind === 'email' && classifyIdentifier(f.typed).kind !== 'email') {
            this.error.set(() => this.t('member.methods.invalid_email'));
            return;
        }
        if (phone && !hasCountryCode(f.typed)) rememberCountry(this.phoneCountry());
        await this.run(async () => {
            let check = f.check;
            const checkedNow = !check;
            if (!check) {
                check = await this.signIn.checkForLink(phone ?? f.typed);
                this.flow.set({ ...f, check });
            }
            // A refusal stands on every press until the value changes (setTyped clears
            // the check): pressing again must not send a code to a value turned down.
            if (check.status === 'yours') throw refusal('local', () => this.t(f.kind === 'email' ? 'member.methods.already_yours_email' : 'member.methods.already_yours_number'));
            if (check.status === 'blocked') throw refusal('local', () => this.t('member.methods.blocked_email'));
            // The app keeps an address or number on the account that has it (src/custom/own-account.ts).
            if (check.status === 'taken') throw refusal('local', () => this.t(f.kind === 'email' ? 'member.methods.taken_email' : 'member.methods.taken_number'));
            if (checkedNow && check.status === 'other') return; // shown; the next press sends the code
            // An account with a way in already confirms it is them first, on their own
            // email or number, before anything goes to the new one (docs/app/fresh-code.html).
            let proof = f.proof;
            if (!proof && this.needsFreshCode()) proof = await this.askFreshCode(f.kind);
            await this.requestCode(check);
            this.flow.set({ ...f, check, proof, step: 'code' });
        });
    }

    /** Whether the account has a way in already, so adding or changing one needs a fresh code (as the server decides). */
    private needsFreshCode(): boolean {
        const user = this.user();
        return !!(user?.email?.trim() || user?.phone?.trim());
    }

    /** The fresh code dialog's proof; cancelled, a refusal whose line says why. */
    private async askFreshCode(kind: Kind): Promise<string> {
        const proof = await this.freshCode.confirm({ purpose: LINK_FRESH_PURPOSE[kind] });
        if (!proof) throw refusal('local', () => this.t('member.methods.fresh_code_needed'));
        return proof;
    }

    ngOnDestroy(): void {
        this.resendClock.stop();
    }

    private startCountdown(seconds: number): void {
        this.resendClock.start(seconds);
    }

    async resend(): Promise<void> {
        const check = this.flow()?.check;
        if (!check || this.resendIn() > 0) return;
        await this.run(async () => {
            await this.requestCode(check, true);
            this.codeBoxes()?.reset();
            this.toast.success(this.t('member.methods.new_code'));
        });
    }

    /**
     * Send a code, unless one for this value still works (`resend` sends anyway).
     * The server's "please wait" starts the countdown with a quiet line instead
     * of an error (specs/sign-in-codes-spec.md, SC-D1, SC-D2).
     */
    private async requestCode(check: LinkCheck, resend = false): Promise<void> {
        const key = `${check.kind}:${check.value}`;
        this.notice.set('');
        const known = this.sentCodes.fresh(key);
        if (!resend && known) {
            this.testCodeInLogs.set(known.testCodeInLogs);
            this.startCountdown(this.sentCodes.secondsLeft(key));
            return;
        }
        this.testCodeInLogs.set(false);
        try {
            const reply = check.kind === 'email'
                ? await this.signIn.requestEmailLinkCode(check.value)
                : await this.signIn.requestPhoneCode(check.value, 'link');
            this.testCodeInLogs.set(!!reply.testMode);
            const wait = Number(reply.wait);
            if (reply.alreadySent && wait > 0) {
                // Asked again under a minute after it went: nothing new was sent (F22).
                this.notice.set(() => this.t('member.auth.code_already_sent'));
                this.sentCodes.remember(key, { testCode: '', testCodeInLogs: !!reply.testMode }, wait);
                this.startCountdown(wait);
                return;
            }
            if (reply.sameCode) this.notice.set(() => this.t('member.auth.code_sent_again'));
            this.sentCodes.remember(key, { testCode: '', testCodeInLogs: !!reply.testMode });
            this.startCountdown(RESEND_SECONDS);
        } catch (err) {
            const failed = readSignInError(err);
            const wait = Number(failed.details?.['wait']);
            if (failed.reason !== 'wait' || !(wait > 0)) throw err;
            this.sentCodes.remember(key, { testCode: '', testCodeInLogs: known?.testCodeInLogs ?? false }, wait);
            this.testCodeInLogs.set(known?.testCodeInLogs ?? false);
            this.notice.set(() => this.t('member.auth.code_already_sent'));
            this.startCountdown(wait);
        }
    }

    /** The code boxes: verify on the last digit, or on the Verify button. */
    async verifyCode(code?: string): Promise<void> {
        const f = this.flow();
        const value = code ?? this.codeBoxes()?.value() ?? '';
        if (!f?.check || this.busy()) return;
        if (value.length !== 6) {
            this.error.set(() => this.t('member.methods.enter_code'));
            return;
        }
        const check = f.check;
        const key = `${check.kind}:${check.value}`;
        const ok = await this.run(async () => {
            try {
                if (check.kind === 'email') await this.signIn.verifyEmailLinkCode(check.value, value);
                else await this.signIn.verifyPhoneCode(check.value, value, 'link');
            } catch (err) {
                // A spent code (expired, too many tries): the next try sends a new one.
                const reason = readSignInError(err).reason;
                if (reason === 'code-expired' || reason === 'code-tries') this.sentCodes.forget(key);
                throw err;
            }
        });
        if (ok) this.sentCodes.forget(key);
        if (!ok) {
            this.codeBoxes()?.reset();
            return;
        }
        const needsSecret = check.kind === 'phone' ? check.needsPin : check.needsPassword;
        if (needsSecret) this.flow.set({ ...f, step: 'secret' });
        else await this.finish();
    }

    /** Link the verified email or number (with the new PIN or password when one was needed). */
    async finish(): Promise<void> {
        const f = this.flow();
        const check = f?.check;
        if (!f || !check) return;
        let secret = this.secret();
        if (f.step === 'secret') {
            if (check.kind === 'phone') {
                // The PIN, typed twice: two that differ save nothing.
                const pin = this.readNewPin();
                if (!pin) return;
                secret = pin;
            } else {
                // A new password: not too easy to guess, nor their own name or email (F22),
                // under the app's strength (src/custom/sign-in.ts), and typed twice.
                const problem = passwordProblem(secret, { email: check.value, name: this.authStore.currentUser()?.name }, SIGN_IN_STRENGTH);
                if (problem) {
                    this.error.set(() => this.t(`member.auth.password_error.${problem}` as TranslationKey, this.passwordMin));
                    return;
                }
                if (this.secretAgain() !== secret) {
                    this.error.set(() => this.t('member.auth.passwords_mismatch'));
                    return;
                }
            }
        }

        await this.run(async () => {
            const link = (proof?: string) => (check.kind === 'email'
                ? this.signIn.linkEmail(check.value, secret || undefined, proof)
                : this.signIn.linkPhone(check.value, secret || undefined, proof));
            let result: { moved: boolean };
            try {
                result = await link(f.proof);
            } catch (err) {
                // The proof ran out (5 minutes) or was used by a try that failed: ask again, once.
                if (readSignInError(err).reason !== 'fresh-code-required') throw err;
                result = await link(await this.askFreshCode(check.kind));
            }
            await this.authStore.refreshCurrentUser();
            this.reset();
            // Whole sentences per case, so each language orders its own words (L-D15).
            const email = check.kind === 'email';
            const { moved } = result;
            this.message.set(() => this.t(moved
                ? (email ? 'member.methods.email_moved' : 'member.methods.phone_moved')
                : (email ? 'member.methods.email_saved' : 'member.methods.phone_saved')));
        }, check.kind === 'phone' && f.step === 'secret' ? (err) => this.pinRefused(err) : undefined);
    }

    /** Change PIN: the current PIN when the account has one, then the new PIN, typed twice. */
    async savePin(): Promise<void> {
        if (this.busy() || this.pinLoading()) return;
        const current = this.currentPin();
        const proof = this.resetProof();
        if (this.pinLocked() && !proof) return;
        if (this.hasCurrentPin() && !proof && current.length !== 6) {
            this.error.set(() => this.t('member.auth.server_error.current_pin_required'));
            this.currentPinBoxes()?.focus(0);
            return;
        }
        const pin = this.readNewPin();
        if (!pin) return;
        await this.run(async () => {
            const { passwordRemoved } = proof
                ? await this.signIn.setPin(pin, undefined, proof)
                : await this.signIn.setPin(pin, this.hasCurrentPin() ? current : undefined);
            this.reset();
            // An email account's password goes when it chooses a PIN (specs/sign-in-pin-spec.md).
            this.message.set(() => this.t(passwordRemoved ? 'member.methods.pin_saved_password_removed' : 'member.methods.pin_changed'));
        }, (err) => this.pinRefused(err));
    }

    /**
     * The new PIN, once both rows hold the same 6 digits. Otherwise the row says what is
     * missing; two that differ save nothing and both rows empty.
     */
    private readNewPin(): string | null {
        const field = this.newPinField();
        if (!field) return null;
        const read = field.check();
        if ('problem' in read) {
            this.error.set(() => this.t(read.problem));
            return null;
        }
        return read.pin;
    }

    /**
     * A refused PIN's message; one too easy to guess empties both rows, for another typed
     * twice. A wrong current PIN empties its row; one the page did not know about shows it.
     */
    private pinRefused(err: unknown): Say {
        const failed = readSignInError(err);
        if (failed.reason === 'weak-pin' || failed.reason === 'pin-format') this.newPinField()?.restart();
        if (failed.reason === 'wrong') {
            this.currentPin.set('');
            this.currentPinBoxes()?.reset();
        }
        if (failed.reason === 'current-pin-required') this.hasCurrentPin.set(true);
        // Locked: the note in place of the current PIN says so and offers a code (not the
        // sign-in page's words, which point at a Forgot PIN this page does not have).
        if (failed.reason === 'locked') {
            this.currentPin.set('');
            this.pinLocked.set(true);
            return '';
        }
        // The code's proof ran out (5 minutes) or was used: back to where they were, to ask again.
        if (failed.reason === 'fresh-code-required') {
            this.resetProof.set(null);
            return () => this.t('member.methods.fresh_code_needed');
        }
        return failed.say;
    }

    async connectGoogle(): Promise<void> {
        const ok = await this.run(() => this.signIn.connectGoogle(), (err) => {
            const code = String((err as { code?: string })?.code ?? '');
            if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
            if (code === 'auth/credential-already-in-use') return () => this.t('member.methods.google_in_use');
            return () => this.t('member.methods.google_failed');
        });
        if (ok) {
            this.googleConnected.set(true);
            this.message.set(() => this.t('member.methods.google_connected'));
        }
    }

    /** Sign out, to sign in to the account that has this email or number. */
    async signInElsewhere(): Promise<void> {
        await firstValueFrom(this.authStore.logout()).catch(() => undefined);
        await this.router.navigate(['/signup']);
    }

    /** Run a step with the busy flag and errors shown in place. Returns whether it worked. */
    private async run(action: () => Promise<unknown>, describe?: (err: unknown) => Say): Promise<boolean> {
        this.busy.set(true);
        this.error.set('');
        this.message.set('');
        try {
            await action();
            return true;
        } catch (err) {
            this.error.set(describe ? describe(err) : readSignInError(err).say);
            return false;
        } finally {
            this.busy.set(false);
        }
    }
}
