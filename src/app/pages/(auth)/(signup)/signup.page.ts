/**
 * Signup Page Component
 *
 * One flow for email and phone; only the channel differs:
 * 1. Request - "Phone number or email" (pasted text is cleaned up at once), or Google
 * 2. Registered: email → password (login), phone → 6-digit PIN (pin). With email PIN
 *    sign-in on, an email account with a PIN gets the PIN too, and one with a password
 *    is asked to choose a PIN after it (choosePin); the server says which each account
 *    has (specs/sign-in-pin-spec.md). With "Ask for a code on a new device" on, a PIN on
 *    a device not proved yet comes after a code (verify, purpose `device`).
 * 3. New: a code by email or SMS (verify), then name and a password or PIN (signup)
 *    With `newAccounts: 'phone'` (src/custom/sign-in.ts) only a number makes a new account:
 *    the first field asks for a mobile number, and an email still signs in an account it has.
 * Forgot PIN (or an account with no PIN yet): a code by SMS or email (verify), then a new PIN (newPin).
 */

import { RouteMeta } from '@analogjs/router';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectorRef,
  DestroyRef,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  isDevMode,
  Injector,
  OnInit,
  PLATFORM_ID,
  signal,
  type Type,
  untracked,
  viewChild,
} from '@angular/core';
import { AbstractControl, FormBuilder, FormGroup, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationSkipped, RouterModule } from '@angular/router';
import { Auth, type AuthCredential } from '@angular/fire/auth';
import { filter, firstValueFrom, take } from 'rxjs';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { AuthState, NO_ACCESS_KEY } from '../auth.store';
import { BLOCKED_KEY } from '../auth-messages';
import { TranslocoPipe } from '@jsverse/transloco';
import { injectLiveText, PageLanguage, type Say } from '../../../core/i18n/live-text';
import { VisitTracker } from '../../../core/visit/visit-tracker';
import { sentenceParts } from '../../../core/i18n/sentence-parts';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { AuthService } from '../auth.service';
import { ConstantVariables } from '../../../../shared/constants/common-constants';
import { readStoredSignInSettings, UserSettingService } from '../../admin/(settings)/user-setting/user-setting.service';
import { emailPinOn, IUserSettings, phoneCountrySettings, phoneSignInOn } from '../../admin/(settings)/user-setting/user-setting.model';
import { OnboardingSetupService } from '../../(onboarding)/onboarding-setup.service';
import { EmailConfigStatusService } from '../../../../shared/services/email-config-status.service';
import { LegalNoticeComponent } from '../../../../shared/components/legal-notice/legal-notice.component';
import { CodeInputComponent } from '../../../../shared/components/code-input/code-input.component';
import { NewPinInputComponent } from '../../../../shared/components/new-pin-input/new-pin-input.component';
import { newPasswordValidator, passwordProblemOf } from '../../../../shared/utils/password-validator';
import { minPasswordLength } from '../../../../shared/utils/password-rule';
import { SIGN_IN_NEW_ACCOUNTS, SIGN_IN_STRENGTH, SIGN_IN_USERNAMES } from '../../../core/sign-in/sign-in-strength';
import { cleanUsername, looksLikeUsername, usernameProblem } from '../../../../shared/utils/username-rule';
import { UsernameInputComponent } from '../../../../shared/components/username-input/username-input.component';
import { ReferralCodeInputComponent } from '../../../../shared/components/referral-code-input/referral-code-input.component';
import { ReferralService } from '../../../core/referrals/referrals.service';
import { forgetReferralCode, rememberedReferralCode } from '../../../core/referrals/referral-code';
import { isOn } from '../../../core/features/features';
import { needsUsername, needsSignUpTerms } from '../../../core/sign-in/continue-step';
import {
  classifyIdentifier, formatPhone, hasCountryCode, identifierProblem, looksLikePhone, withoutTrunk, type IdentifierProblem,
} from '../../../../shared/utils/identifier.util';
import { codesOf, countryByIso, DEFAULT_COUNTRY, startingCountry } from '../../../../shared/data/countries';
import { chipPhone, countryListText, rememberCountry, rememberedCountry, tidyChipNumber } from '../../../../shared/utils/phone-country';
import { PhoneCountryComponent } from '../../../../shared/components/phone-country/phone-country.component';
import { WaitLineComponent } from '../../../../shared/components/wait-line/wait-line.component';
import { BusyLabelComponent } from '../../../../shared/components/wait-line/busy-label.component';
import { readSignInError, refusal, SignInService, type CheckedCode, type CodeReply, type EmailAccount, type SignInError } from '../sign-in.service';
import { RESEND_SECONDS, SentCodes, sentCodeKey } from '../sent-codes';
import { StepHistory } from './step-history';
import { ClockCountdown } from '../../../core/sign-in/clock-countdown';
import { trackKeyboard } from '../../../core/layout/keyboard-viewport';
import { environment } from '../../../../environments/environment';
import { arcConfig } from '../../../core/config/arc-config';
import { homeFor, safeRedirect } from '../../../core/home/home';
import { signInSheet, useSiteStyles } from '../../../core/site/site-styles';
import { SignInPanelComponent } from '../../page.parts/sign-in-panel.component';
import { SiteBrandService } from '../../../core/brand/site-brand';
import { SIGN_IN_IMAGE } from '../../../core/brand/app-brand-files';
import { MemberLanguagePickerComponent } from '../../../../shared/components/member-language-picker/member-language-picker.component';
import { readSignedIn } from '../../../core/site/signed-in-hint';
import { runPageHook, type SignInPageMoment } from '../../../core/sign-in/page-hooks';
import { SignInPageNow, type SignInStep } from '../../../core/sign-in/page-now';
import { CUSTOM_SIGN_IN_PAGE } from '../../../../custom/sign-in-page';

export const routeMeta: RouteMeta = {
  title: 'Sign in',
  data: { titleKey: 'member.titles.sign_in' },
};

type SignupStep = SignInStep;

/** Where this browser keeps that a person skipped "Choose a PIN" once (specs/sign-in-pin-spec.md). */
const PIN_OFFER_SKIPPED = 'arc-pin-offer-skipped:';
type Channel = 'email' | 'phone';

/**
 * How long a held Continue waits for the sign-in settings before it says they
 * could not be loaded. Firestore gives up sooner when it knows it is offline.
 */
export const SETTINGS_WAIT_MS = 20_000;

/**
 * How long "Opening…" waits for a signed-in person's record before it shows the
 * form after all (a record that never answers).
 */
export const SIGNED_IN_WAIT_MS = 20_000;

/**
 * How long the buttons stay busy after a sign-in went through, waiting for the
 * page to move on, before they work again (a record that never answers).
 */
export const LEAVING_LIMIT_MS = 20_000;

/**
 * How long a sign-in that went through waits for the browser to take this visit's
 * steps off its history before it moves on anyway (StepHistory).
 */
export const FIRST_ENTRY_WAIT_MS = 3_000;

/**
 * Once the browser is back on the first entry, how long to wait for the router to say it
 * skipped that popstate before moving on anyway (StepHistory).
 */
export const ROUTER_SKIP_WAIT_MS = 500;

/**
 * Whether a move from one step to the next takes the place of the step it leaves, so
 * back skips it: a code step once its code is used, the details step (its code is
 * used too), and a new PIN or password sent back to an expired code.
 */
export function replacesStep(from: string, to: string): boolean {
  if (from === 'verify' || from === 'signup') return true;
  return to === 'verify' && (from === 'newPin' || from === 'newPassword');
}

/** The longest name the server takes (functions/src/auth/phoneAuth.ts, readName), counted as it counts: no spaces around it, one between words. */
export const NAME_MAX = 60;

/** The name's length as the server will read it: 2 to NAME_MAX. */
export function nameLength(control: AbstractControl): ValidationErrors | null {
  const length = String(control.value ?? '').trim().replace(/\s+/g, ' ').length;
  return length > NAME_MAX ? { nameTooLong: true } : length < 2 ? { nameTooShort: true } : null;
}

/** A field nothing was typed in (spaces count as nothing): its error waits for the step to be sent. */
export function emptyField(control: AbstractControl): boolean {
  return !String(control.value ?? '').trim();
}

/** The project line under the footer's copyright, for developers running `npm run dev` only; '' otherwise. */
export function instanceLabelFor(devServer: boolean, production: boolean, projectId: string, databaseId: string): string {
  return devServer && !production ? `${projectId} · ${databaseId} database` : '';
}

@Component({
  selector: 'arc-signup',
  standalone: true,
  imports: [ReactiveFormsModule, CommonModule, RouterModule, TranslocoPipe, LegalNoticeComponent, CodeInputComponent, NewPinInputComponent, SignInPanelComponent, MemberLanguagePickerComponent, PhoneCountryComponent, WaitLineComponent, BusyLabelComponent, UsernameInputComponent, ReferralCodeInputComponent],
  providers: [SignInPageNow],
  templateUrl: './signup.page.html',
  styleUrls: ['./signup.page.scss'],
})
export default class SignupComponent extends BaseComponent implements OnInit {
  override constantVariables = inject(ConstantVariables);
  private platformId = inject(PLATFORM_ID);
  private visitTracker = inject(VisitTracker);
  currentYear = new Date().getFullYear();

  /**
   * The site's own name and logo (core/brand/site-brand.ts), so the page is the site's
   * and not Arc CMS's. Nothing until they are in, so Arc CMS's logo never flashes.
   */
  private siteBrand = inject(SiteBrandService);
  readonly brandName = computed(() => this.siteBrand.brand()?.name ?? '');
  readonly brandLogo = computed(() => this.siteBrand.brand()?.logo ?? '');
  /** The app's image for the brand panel (src/custom/sign-in-image.*), in place of the panel's text; '' for none. */
  readonly signInImage = SIGN_IN_IMAGE;
  authStore = inject(AuthState);
  private authService = inject(AuthService);
  private setupService = inject(OnboardingSetupService);
  private userSettingService = inject(UserSettingService);
  private emailConfigStatus = inject(EmailConfigStatusService);
  private signIn = inject(SignInService);
  private auth = inject(Auth);
  currentStep = signal<SignupStep>('request');

  /**
   * Someone is signed in on this device and their record is on its way: the page
   * shows the logo and a spinner ("Opening…") instead of the form, then forwards
   * them. Firebase Auth answers from the device well before the record arrives.
   */
  readonly opening = signal(false);
  /** The step on screen was sent once: its empty fields say so now (isFieldInvalid). */
  readonly tried = signal(false);
  private openingTimer: ReturnType<typeof setTimeout> | undefined;
  private openingSettled = false;

  isLoading = signal(false);
  /**
   * A sign-in or sign-up went through and the page is on its way to the next one:
   * every button stays busy until it has moved, so nothing can be tapped twice in
   * between (F22). Cleared when the attempt fails or the move is refused.
   */
  readonly leaving = signal(false);
  private leavingTimer: ReturnType<typeof setTimeout> | undefined;
  /** A step is running or the page is moving on: the buttons are busy. */
  readonly working = computed(() => this.isLoading() || this.leaving());
  /** The messages on the steps follow the page's language when it changes (core/i18n/live-text.ts). */
  private readonly pageLanguage = inject(PageLanguage);
  errorMessage = injectLiveText();
  successMessage = injectLiveText();
  otpError = injectLiveText();
  /** A quiet line under the code boxes: a code was sent a moment ago (SC-D2). */
  otpNotice = injectLiveText();
  /**
   * The resend countdown and the first step's wait, by the clock (core/sign-in/clock-countdown.ts):
   * right after a visit to the SMS app or a tab in the background, whose timers the
   * browser slows (RF6, 6.11).
   */
  private readonly resendClock = new ClockCountdown();
  private readonly requestWaitClock = new ClockCountdown();
  readonly resendCountdown = this.resendClock.left;
  /**
   * The server's "please wait" for the number on the first step: the seconds left,
   * counting down, with Continue greyed out until 0 (F41). It belongs to what was
   * typed, so another number or address ends it.
   */
  readonly requestWait = this.requestWaitClock.left;
  private requestWaitFor = '';
  /** The wait in words, the number going down with it. */
  readonly requestWaitMessage = computed(() => {
    this.pageLanguage.version();
    const wait = this.requestWait();
    return wait > 0 ? this.t('member.auth.server_error.wait', { wait }) : '';
  });
  /** How many times a step was sent, and what is wrong with its fields when it was. */
  private readonly sent = signal(0);
  private readonly fieldProblem = injectLiveText();
  /** The app's own component on this page (src/custom/sign-in-page.ts), once it is loaded. */
  readonly companion = signal<Type<unknown> | null>(null);
  showLoginPassword = signal(false);
  showPassword = signal(false);
  showConfirmPassword = signal(false);
  showPin = signal(false);

  /**
   * The site's sign-in settings (Settings/users): null until they are in, from
   * this browser's copy of the last ones read or from the server. Continue never
   * acts before they are in (checkIdentifier).
   */
  readonly settings = signal<IUserSettings | null>(null);
  /** The settings could not be read and this browser has no copy of them. */
  readonly settingsFailed = signal(false);
  /**
   * Whether the box asks for an email or a phone number is known: the settings are
   * in, or could not be read (then it asks for an email, as before). Until then the
   * label, the line above and the placeholder keep their room but say nothing, so a
   * first visit never shows "Email" on a site with phone sign-in on (F22).
   */
  readonly methodsKnown = computed(() => this.settings() !== null || this.settingsFailed());
  /** Continue was tapped before the settings were in: it runs once they are. */
  readonly continueHeld = signal(false);
  /** Continue and the box are busy: a step is running, or a tap waits for the settings. */
  readonly busy = computed(() => this.working() || this.continueHeld());
  /** Google's own window is open: the person is busy there, not the server. */
  private readonly inGoogle = signal(false);
  /**
   * The page waits on the server: the line under the step's button or boxes says
   * "Checking…" at once, "Still checking…" after 4 s and "No answer yet" after 12 s
   * (docs/app/sign-in.html#waiting).
   */
  readonly checking = computed(() => this.busy() && !this.inGoogle());
  /** Once a sign-in went through, the wait is for the next page: "Opening…". */
  readonly waitWords = computed(() => (this.leaving() ? 'member.auth.opening' : ''));
  /** The read under way; true once the settings are in, false when they could not be read. */
  private settingsLoad: Promise<boolean> | null = null;

  /** Which sign-in methods the site offers besides email (Settings, Users). */
  phoneEnabled = signal(false);
  googleEnabled = signal(false);
  /** New email accounts sign in with a code, then a PIN (Settings, Users, or the app's choice). */
  emailPin = signal(false);
  /**
   * The registered email may have a PIN: the server offered one after the password
   * (`offerPin`). Then the password step's Forgot password is Forgot PIN, and a
   * password sign-in is followed by "Choose a PIN".
   */
  offerPin = signal(false);
  /** "Choose a PIN" was shown on this page already: the next move goes on. */
  private pinOffered = false;
  /** This browser saw the person skip "Choose a PIN" once: no "Not now" the second time. */
  readonly pinSkipAllowed = signal(true);

  /** Email or phone: decided at the request step. */
  channel = signal<Channel>('email');
  /** Usernames are on (src/custom/sign-in.ts): the first field takes one too. */
  readonly usernamesOn = SIGN_IN_USERNAMES.mode !== 'off';
  /**
   * New accounts use a mobile number only (src/custom/sign-in.ts): the first field asks for
   * one, and an email there signs in an account it has, but never starts a sign-up.
   */
  readonly phoneOnly: boolean = SIGN_IN_NEW_ACCOUNTS === 'phone';
  /** A password step reached with a username rather than an email (specs/usernames-terms-dark-spec.md). */
  readonly signInBy = signal<'email' | 'username'>('email');
  /** The username the password step signs in with, as typed. */
  readonly username = signal('');
  /** Where a reset code for a username went, partly hidden: `a•••@example.com`. */
  readonly resetTo = signal('');
  /** The username typed on the sign-up step and the continue step. */
  readonly newUsername = signal('');
  /** What the continue step asks for: a username, and the terms (a new Google account). */
  readonly continueNeedsUsername = signal(false);
  readonly continueNeedsTerms = signal(false);
  /** A Google sign-in on this page made a new account. */
  private googleCreated = false;
  /** The continue step is a new person's: a new Google account, which no sign-up step asked anything. */
  readonly continueIsNew = signal(false);
  /** Referrals, when the app has them (docs/app/referrals.html). */
  private readonly referrals = isOn('referrals') ? inject(ReferralService) : null;
  /** A new person who came without an invitation link is asked for a code, if they have one. */
  readonly asksForCode = signal(false);
  readonly referralCode = signal('');
  private referralBox = viewChild(ReferralCodeInputComponent);
  private signupUsername = viewChild<UsernameInputComponent>('signupUsername');
  private continueUsername = viewChild<UsernameInputComponent>('continueUsername');
  /** The number in E.164, as the server read it. */
  phone = signal('');
  /**
   * The countries a number can be from (Settings, SMS, copied to Settings/users) and
   * the one the chip beside the number shows (specs/phone-country-spec.md).
   * `countriesListed` is false for a copy from before countries were stored: a
   * number with its own `+code` is then left to the server.
   */
  phoneCountries = signal<string[]>([DEFAULT_COUNTRY]);
  countriesListed = signal(false);
  phoneCountry = signal(DEFAULT_COUNTRY);
  /** A country chosen on the chip by the person, which fresh settings must not undo. */
  private chipPicked = false;
  /** The chip's calling code: how a number typed without one is read. */
  countryCode = computed(() => countryByIso(this.phoneCountry())?.code ?? '91');
  /** What is in the sign-in box, for showing the chip as it changes. */
  identifierValue = signal('');
  /** The chip shows beside a number typed without its own code (PC-D1). */
  chipShown = computed(() => this.phoneEnabled() && looksLikePhone(this.identifierValue()) && !hasCountryCode(this.identifierValue()));
  phoneDisplay = computed(() => formatPhone(this.phone(), this.countryCode()));
  /** What the SMS code is for: a new account, a new PIN, or this device before the PIN. */
  phonePurpose = signal<'signup' | 'reset' | 'device'>('signup');
  /** What the email code is for: a new account, a new password (Forgot password), this device before the PIN, or a new PIN. */
  emailPurpose = signal<'signup' | 'reset' | 'device' | 'pin-reset'>('signup');
  /** The PIN locked after too many wrong tries. */
  pinLocked = signal(false);
  /** Test SMS provider or Simulated email provider: the code that was not sent, shown under the boxes. */
  testCode = signal('');
  /** A reset code while testing, not shown: nothing was sent and the code is only in SMS Logs or Email Logs. */
  testCodeInLogs = signal(false);
  /**
   * For developers only: which Firebase project and database this page signs in to, so
   * nobody signs in to the wrong install by mistake. Shown while running `npm run dev`;
   * empty in every build, so a deployed dev site that testers and clients use never shows it.
   */
  readonly instanceLabel = instanceLabelFor(isDevMode(), environment.production, environment.firebaseConfig.projectId, arcConfig.databaseId);

  /**
   * The steps in the browser's history: the phone's back button goes one step back in
   * the flow, and on the first step it leaves the page (RF6, 6.4). Null on the server.
   */
  private readonly stepHistory: StepHistory<SignupStep> | null;
  /** A back being shown: goToStep leaves the history as the browser already has it. */
  private steppingBack = false;
  /** The page went past an earlier visit's entries: the popstate it causes is its own. */
  private skippingBelow = false;

  private codeBoxes = viewChild<CodeInputComponent>('codeBoxes');
  private pinBoxes = viewChild<CodeInputComponent>('pinBoxes');
  /** The new PIN, typed twice, on the sign-up, new-PIN and Choose PIN steps (one at a time). */
  private newPinField = viewChild<NewPinInputComponent>('newPinField');
  private nameBox = viewChild<ElementRef<HTMLInputElement>>('nameBox');
  private injector = inject(Injector);
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private destroyRef = inject(DestroyRef);

  /** True only when the user actually completed the OTP step (email verification). */
  private otpVerified = false;
  /** A Google sign-in that hit an existing email account: linked after the password. */
  private pendingGoogleCredential: AuthCredential | null = null;

  registrationForm!: FormGroup;
  private fb = inject(FormBuilder);
  private cdr = inject(ChangeDetectorRef);

  constructor() {
    super();
    this.tellCompanion();
    // The site's styles: src/custom/site/sign-in.css when the app has one, else its
    // site.css. The tab is the title strategy's (core/brand/brand-title.strategy.ts):
    // "Sign in", then the site's name once it is in.
    useSiteStyles([signInSheet()]);
    // In the browser only: a server render may read another database than the browser's.
    if (isPlatformBrowser(this.platformId)) {
      this.siteBrand.load().catch(() => undefined);
      // The card stays above a phone's keyboard while a field is focused (core/layout/keyboard-viewport.ts).
      afterNextRender(() => this.destroyRef.onDestroy(trackKeyboard(this.host.nativeElement)), { injector: this.injector });
      this.stepHistory = new StepHistory<SignupStep>('request', window.history);
      const href = window.location.href;
      const popped = (event: PopStateEvent) => {
        // Another address is the router's to show; this page is on its way out.
        if (window.location.href === href) this.onPopState(event.state);
        else this.skippingBelow = false;
      };
      window.addEventListener('popstate', popped);
      this.destroyRef.onDestroy(() => window.removeEventListener('popstate', popped));
    } else {
      this.stepHistory = null;
    }
    this.initForm();

    // Track auth state changes
    effect(() => {
      const loading = this.authStore.isLoading();
      const success = this.authStore.isSuccess();
      const authenticated = this.authStore.isAuthenticated();
      const error = this.authStore.error();
      const currentUser = this.authStore.currentUser();

      // Update loading state based on authStore
      this.isLoading.set(loading);

      // Handle error
      if (error) {
        untracked(() => this.handleAuthError(error, this.authStore.errorCode(), this.authStore.errorSay()));
      }

      // Redirect once a signup/login the user just initiated has produced a
      // currentUser. Gated on currentUser (NOT isAuthenticated/isSuccess, which are
      // false for the default 'user' role) so regular users are redirected too.
      void success;
      void authenticated;
      if (this.authActionPending && currentUser && !loading) {
        this.authActionPending = false;
        this.handleLoginSuccess();
      }
    });
  }

  /**
   * Show a failed sign-up or sign-in. A sign-up refused because the email is
   * already registered goes to the sign-in step instead: the "is this email
   * new?" check reads Firestore (email_lookup), but the account lives in
   * Firebase Auth, and the two disagree whenever the lookup entry was never
   * written (its trigger failed, the database was replaced) or the Auth pool is
   * shared with another app. Auth is the truth, so ask for the password.
   * `say`: how the store says the error, to follow the page's language.
   */
  handleAuthError(error: string, code: string, say: (() => string) | null = null): void {
    this.authActionPending = false; // a failed attempt must not redirect later
    this.stopLeaving();
    if (code === 'auth/email-already-in-use' && this.currentStep() === 'signup') {
      this.goToStep('login');
      this.successMessage.set(() => this.t('member.auth.existing_account_password'));
      return;
    }
    this.errorMessage.set(say ?? error);
  }

  ngOnInit() {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }
    // A sign-up may start here: counts as starting a form for visit details.
    this.visitTracker.signupStarted();

    // The sign-in settings, from this browser's copy at once when it has one, and
    // from the server alongside the onboarding check rather than after it.
    const kept = readStoredSignInSettings();
    if (kept) this.applySettings(kept);
    void this.loadSettings();

    this.readInvitation();

    // Debug mode: bypass onboarding redirect for deployment verification
    if (new URLSearchParams(window.location.search).has('debug')) {
      return;
    }

    this.watchSignedIn();

    // Someone already signed in goes on to their page once their record is in
    // (AuthState's one shared read, from the device's copy when it has one). The
    // read starts now, alongside the setup check below rather than after it.
    const record = this.authStore.recordReady();
    record.catch(() => undefined);

    // Redirect to the onboarding wizard on first run, or when it was started
    // but never finished.
    this.setupService.shouldShowOnboarding().pipe(take(1)).subscribe((showOnboarding) => {
      if (showOnboarding) {
        this.router.navigate(['/onboarding']);
        return;
      }

      record.then(
        (user) => {
          if (user) this.handleLoginSuccess();
          // Nobody signed in, or no record for them (a deleted account): the form.
          else this.stopOpening();
        },
        () => this.stopOpening(),
      );
    });
  }

  /** The code of an invitation link (`?ref=`), else whether to ask for one. A setting that cannot be read asks for nothing. */
  private readInvitation(): void {
    if (!this.referrals) return;
    this.referrals.remember(new URLSearchParams(window.location.search).get('ref'));
    const kept = rememberedReferralCode();
    if (kept && !kept.typed) return;
    // Typed here before, in a sign-up that was not finished.
    if (kept) this.referralCode.set(kept.code);
    this.referrals.loadSettings().then(
      (settings) => this.asksForCode.set(settings.enabled && settings.askAtSignUp),
      () => undefined,
    );
  }

  /** The code in the box, kept for the account about to be made. False when it is wrong, which the box says. */
  private async referralCodeReady(): Promise<boolean> {
    const box = this.referralBox();
    if (!box) return true;
    this.isLoading.set(true);
    const ready = await box.ready();
    this.isLoading.set(false);
    if (!ready) return false;
    const code = box.code();
    if (code) this.referrals?.rememberTyped(code);
    else forgetReferralCode();
    return true;
  }

  /**
   * "Opening…" or the form, from what Firebase Auth knows on this device. The
   * signed-in hint (core/site/signed-in-hint.ts) picks the first frame, so neither
   * a signed-in nor a signed-out visit flashes the other; Auth's own answer then
   * settles it, and the record (AuthState.recordReady() in ngOnInit) forwards the person.
   */
  private watchSignedIn(): void {
    this.opening.set(readSignedIn());
    this.auth.authStateReady().then(
      () => {
        // Unless the record already answered (a deleted account): then the form stays.
        if (this.auth.currentUser && !this.openingSettled) this.opening.set(true);
        else this.stopOpening();
      },
      () => this.stopOpening(),
    );
    this.openingTimer = setTimeout(() => this.stopOpening(), SIGNED_IN_WAIT_MS);
  }

  /** Show the form. Not once the person is being forwarded. */
  private stopOpening(): void {
    this.openingSettled = true;
    clearTimeout(this.openingTimer);
    if (this.navigationInProgress) return;
    this.opening.set(false);
    if (!this.toldOpened) {
      this.toldOpened = true;
      runPageHook(CUSTOM_SIGN_IN_PAGE.opened, this.pageMoment());
      void this.loadCompanion();
    }
  }

  /** The app's component is an extra: one that does not load leaves the page as it is. */
  private async loadCompanion(): Promise<void> {
    try {
      this.companion.set((await CUSTOM_SIGN_IN_PAGE.companion?.()) ?? null);
    } catch (err) {
      console.error('src/custom/sign-in-page.ts: the companion did not load', err);
    }
  }

  /** What the app's component is told: the step and its words, never what was typed. */
  private tellCompanion(): void {
    const now = inject(SignInPageNow);
    now.step = this.currentStep.asReadonly();
    now.channel = computed(() => (this.currentStep() === 'request' ? undefined : this.channel()));
    now.problem = computed(() => this.otpError() || this.errorMessage() || this.requestWaitMessage() || this.fieldProblem());
    now.sent = this.sent.asReadonly();
    now.busy = this.busy;
  }

  /** The app's hooks were told the page opened, or that a sign-up is under way (src/custom/sign-in-page.ts). */
  private toldOpened = false;
  private toldSigningUp = false;

  /** What the app's hooks are given: a way to start its own functions, and the channel once known. */
  private pageMoment(): SignInPageMoment {
    const channel = this.currentStep() === 'request' ? undefined : this.channel();
    return {
      warm: (names) => this.signIn.warm(names.map((name) => `custom-${name}`)),
      ...(channel ? { channel } : {}),
    };
  }

  /**
   * The functions a step calls, woken as it opens: the page may have been open longer
   * than they stay started since it woke them (SignInService.warmUp).
   */
  private stepFunctions(step: SignupStep): string[] {
    const phone = this.channel() === 'phone';
    switch (step) {
      case 'pin': return phone ? ['signInWithPin', 'requestPhoneOtp'] : ['signInWithEmailPin', 'requestEmailPinCode'];
      case 'verify': return phone ? ['verifyPhoneOtp', 'requestPhoneOtp'] : ['verifySignupOtp'];
      case 'signup': return phone ? ['completePhoneSignup'] : this.emailPin() ? ['completeEmailSignup'] : this.usernamesOn ? ['createAccountRecord', 'checkUsername'] : ['createAccountRecord'];
      case 'newPin': return phone ? ['resetPin'] : ['resetEmailPin'];
      case 'newPassword': return ['resetPassword'];
      case 'login': return this.byUsername() ? ['signInWithUsername', 'requestPasswordReset'] : this.offerPin() ? ['requestPasswordReset', 'setPin'] : ['requestPasswordReset'];
      case 'choosePin': return ['setPin'];
      case 'continue': return ['setUsername', 'checkUsername', 'acceptTerms'];
      default: return [];
    }
  }

  /** A new account's code screen, or its details: a sign-up is under way. */
  private signingUp(step: SignupStep): boolean {
    if (step === 'signup') return true;
    if (step !== 'verify') return false;
    return this.channel() === 'phone' ? this.phonePurpose() === 'signup' : this.emailPurpose() === 'signup';
  }

  /**
   * Read the settings from the server. Resolves true once they are in (or this
   * browser's copy already is), false when they could not be read and there is no
   * copy, or the read took longer than SETTINGS_WAIT_MS.
   */
  private loadSettings(): Promise<boolean> {
    if (this.settingsLoad) return this.settingsLoad;
    this.settingsFailed.set(false);
    const read = this.userSettingService.readSettings().then((settings) => {
      this.applySettings(settings);
      return true;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The sign-in settings took too long')), SETTINGS_WAIT_MS);
    });
    const load = Promise.race([read, late])
      .catch((error) => {
        console.error('Could not load the sign-in settings:', error);
        if (this.settings()) return true;
        this.settingsFailed.set(true);
        return false;
      })
      .finally(() => {
        clearTimeout(timer);
        // A failed read is tried again on the next Continue.
        if (this.settingsLoad === load && !this.settings()) this.settingsLoad = null;
      });
    // A read that answers after the wait gave up still puts the settings in.
    read.catch(() => undefined);
    this.settingsLoad = load;
    return load;
  }

  /** Put the settings in: which sign-in methods are on, and the countries a number can be from. */
  private applySettings(settings: IUserSettings): void {
    this.settings.set(settings);
    this.settingsFailed.set(false);
    this.phoneEnabled.set(phoneSignInOn(settings));
    const countries = phoneCountrySettings(settings);
    this.phoneCountries.set(countries.countries);
    this.countriesListed.set(countries.listed);
    // The chip keeps a country the person already picked, if the site still takes it.
    const picked = this.phoneCountry();
    this.phoneCountry.set(
      this.chipPicked && countries.countries.includes(picked)
        ? picked
        : startingCountry(countries.countries, countries.country, rememberedCountry()),
    );
    this.googleEnabled.set(settings.googleSignIn === true);
    this.emailPin.set(emailPinOn(settings));
    this.updateValidators(this.currentStep());
    // Start the sign-in functions while the person types (each takes seconds to start).
    this.signIn.warmUp({ phone: this.phoneEnabled(), google: this.googleEnabled(), emailPin: this.emailPin(), usernames: this.usernamesOn });
  }

  /**
   * Wait for the settings before acting on Continue. While they load, Continue is
   * busy and the tap is held; when they cannot be loaded, the page says so.
   */
  private async settingsIn(): Promise<boolean> {
    if (this.settings()) return true;
    this.errorMessage.set('');
    this.continueHeld.set(true);
    try {
      const ready = await this.loadSettings();
      if (!ready) this.errorMessage.set(() => this.t('member.auth.settings_failed'));
      return ready;
    } finally {
      this.continueHeld.set(false);
    }
  }

  private initForm(): void {
    this.registrationForm = this.fb.group(
      {
        identifier: ['', [Validators.required]],
        loginPassword: [''],
        name: [''],
        password: [''],
        confirmPassword: [''],
      },
      { validators: this.passwordMatchValidator }
    );
    this.registrationForm.get('identifier')!.valueChanges.subscribe((value) => {
      this.identifierValue.set(String(value ?? ''));
      if (this.requestWait() > 0 && this.waitKey(value) !== this.requestWaitFor) this.stopRequestWait();
    });
    // What was wrong with the last try goes once something else is typed, so an old message is
    // never taken for the new text's.
    let typed = JSON.stringify(this.registrationForm.getRawValue());
    this.registrationForm.valueChanges.subscribe(() => {
      const now = JSON.stringify(this.registrationForm.getRawValue());
      if (now === typed) return;
      typed = now;
      this.fieldProblem.set('');
      if (!this.working()) this.errorMessage.set('');
    });
  }

  passwordMatchValidator(g: FormGroup) {
    return g.get('password')?.value === g.get('confirmPassword')?.value
      ? null
      : { mismatch: true };
  }

  /**
   * The request field accepts an email, and a phone number when phone sign-in is on.
   * The error names what is wrong ("too short", "starts with 6 to 9"), not just "invalid".
   */
  /** A new password: not too easy to guess, nor the person's own name or email (F22). */
  private passwordValidator = newPasswordValidator(() => ({ email: this.email, name: this.registrationForm?.get('name')?.value }));

  /** Why the new password was refused, for its message. */
  /** The shortest new password, for the messages that say it (src/custom/sign-in.ts). */
  readonly passwordMin = { min: minPasswordLength(SIGN_IN_STRENGTH) };

  /** An empty name asks for one; one too short or too long says how long it may be. */
  nameErrorKey(): TranslationKey {
    const name = this.registrationForm.get('name');
    if (name && emptyField(name)) return 'member.auth.name_required';
    return name?.errors?.['nameTooLong'] ? 'member.auth.name_too_long' : 'member.auth.name_too_short';
  }

  passwordErrorKey(): TranslationKey {
    return `member.auth.password_error.${passwordProblemOf(this.registrationForm.get('password')) ?? 'short'}` as TranslationKey;
  }

  private identifierValidator = (control: AbstractControl): ValidationErrors | null => {
    // Before the settings are in, whether a number is allowed is not known yet:
    // Continue waits for them and checks the box then (checkIdentifier).
    if (!this.settings()) return Validators.required(control) ? { identifier: 'empty' } : null;
    // A username: no @ and a letter (a number never has one). Its form is checked here.
    if (this.usernamesOn && looksLikeUsername(control.value)) return usernameProblem(control.value) ? { identifier: 'username' } : null;
    const allowed = this.countriesListed() ? codesOf(this.phoneCountries()) : undefined;
    const problem = identifierProblem(this.beside(control.value), this.phoneEnabled(), this.countryCode(), allowed);
    return problem ? { identifier: problem } : null;
  };

  /** The box's text read beside the chip: the chip country's own domestic prefix taken off. */
  private beside(value: unknown): string {
    return withoutTrunk(value, countryByIso(this.phoneCountry())?.trunk);
  }

  /** The number in the box with its country code (E.164), or null when it is not one. */
  phoneNumber(value: unknown): string | null {
    return chipPhone(value, countryByIso(this.phoneCountry()));
  }

  /** A country chosen from the chip: read the number again and go back to typing it. */
  countryChosen(): void {
    this.chipPicked = true;
    this.registrationForm.get('identifier')?.updateValueAndValidity();
    this.cleanIdentifier();
    if (isPlatformBrowser(this.platformId)) document.getElementById('identifier')?.focus();
  }

  /** The message under the request field, for what is wrong with it. */
  identifierErrorKey(): string {
    const problem: IdentifierProblem = this.registrationForm.get('identifier')?.errors?.['identifier'] ?? 'empty';
    if (problem === 'empty') {
      if (this.phoneOnly && this.phoneEnabled()) return 'member.auth.identifier_error.empty_mobile';
      return this.phoneEnabled() ? 'member.auth.identifier_error.empty_phone' : 'member.auth.identifier_error.empty_email';
    }
    // With several countries, an Indian-looking mistake may be a number from another one.
    if (problem === 'phone_start' && (this.phoneCountries?.() ?? []).length > 1) return 'member.auth.identifier_error.phone_start_choose';
    return `member.auth.identifier_error.${problem}`;
  }

  /** The countries the site takes, by name, for "This site takes numbers from India only." */
  identifierErrorParams(): Record<string, string> {
    return { countries: countryListText(this.phoneCountries(), this.transloco.getActiveLang()) };
  }

  /** The email the email steps work with. */
  get email(): string {
    return classifyIdentifier(this.registrationForm.get('identifier')?.value, this.countryCode()).value;
  }

  /** Where the code went, as the person reads it. */
  sentTo(): string {
    if (this.channel() === 'phone') return this.phoneDisplay();
    return this.signInBy() === 'username' && this.emailPurpose() === 'reset' ? this.resetTo() : this.email;
  }

  /** The password step signs in a username. */
  private byUsername(): boolean {
    return this.signInBy() === 'username';
  }

  /** A username may stay empty at sign-up (usernames optional). */
  readonly usernameOptional = SIGN_IN_USERNAMES.mode === 'optional';

  /** Who the continue step is for: the signed-in email, or number. */
  signedInAs(): string {
    const user = this.authStore.currentUser();
    return String(user?.email || user?.phone || '');
  }

  /** Who the password step signs in: the username, or the email. */
  signingInAs(): string {
    return this.signInBy() === 'username' ? this.username() : this.email;
  }

  /** The first field's label: what it asks for, from the methods that are on. */
  identifierLabelKey(): TranslationKey {
    const phone = this.phoneEnabled();
    if (this.phoneOnly && phone) return 'member.auth.identifier_label_mobile';
    if (this.usernamesOn) return phone ? 'member.auth.identifier_label_phone_username' : 'member.auth.identifier_label_email_username';
    return phone ? 'member.auth.identifier_label_phone' : 'member.auth.identifier_label_email';
  }

  /** The first field's example, for the same. */
  identifierPlaceholderKey(): TranslationKey {
    if (!this.phoneEnabled()) return this.usernamesOn ? 'member.auth.identifier_placeholder_email_username' : 'member.auth.identifier_placeholder_email';
    const india = this.countryCode() === '91';
    if (this.phoneOnly) return india ? 'member.auth.identifier_placeholder_mobile' : 'member.auth.identifier_placeholder_mobile_any';
    if (this.usernamesOn) return 'member.auth.identifier_placeholder_phone_username';
    return india ? 'member.auth.identifier_placeholder_phone' : 'member.auth.identifier_placeholder_phone_any';
  }

  getStepTitle(): string {
    const titles: Record<SignupStep, TranslationKey> = {
      request: 'member.auth.step_title_welcome',
      login: 'member.auth.step_title_welcome_back',
      pin: 'member.auth.step_title_welcome_back',
      verify: this.verifyTitle(),
      signup: 'member.auth.create_account',
      newPin: 'member.auth.step_title_new_pin',
      newPassword: 'member.auth.step_title_new_password',
      choosePin: 'member.auth.step_title_choose_pin',
      continue: this.continueNeedsUsername() ? 'member.auth.step_title_choose_username' : 'member.auth.step_title_almost_done',
      disabled: 'member.auth.step_title_closed',
    };
    return this.t(titles[this.currentStep()]);
  }

  /** The code step's title, for what the code is for. */
  private verifyTitle(): TranslationKey {
    const purpose = this.channel() === 'phone' ? this.phonePurpose() : this.emailPurpose();
    if (purpose === 'device') return 'member.auth.step_title_new_device';
    if (purpose === 'reset' && this.channel() === 'email') return 'member.auth.step_title_reset_password';
    if (purpose === 'reset' || purpose === 'pin-reset') return 'member.auth.step_title_set_pin';
    return this.channel() === 'phone' ? 'member.auth.step_title_verify_number' : 'member.auth.step_title_verify_email';
  }

  getStepDescription(): string {
    const titles: Record<SignupStep, TranslationKey> = {
      request: this.phoneOnly && this.phoneEnabled() ? 'member.auth.step_desc_start_mobile' : this.usernamesOn
        ? (this.phoneEnabled() ? 'member.auth.step_desc_start_phone_username' : 'member.auth.step_desc_start_email_username')
        : (this.phoneEnabled() ? 'member.auth.step_desc_start_phone' : 'member.auth.step_desc_start_email'),
      login: 'member.auth.step_desc_sign_in',
      pin: 'member.auth.enter_pin',
      verify: this.channel() === 'phone' ? 'member.auth.step_desc_code_phone' : 'member.auth.step_desc_code_email',
      signup: 'member.auth.step_desc_complete',
      newPin: 'member.auth.step_desc_new_pin',
      newPassword: 'member.auth.step_desc_new_password',
      choosePin: 'member.auth.step_desc_choose_pin',
      continue: this.continueNeedsUsername() ? 'member.auth.step_desc_choose_username' : 'member.auth.step_desc_accept_terms',
      disabled: 'member.auth.step_desc_closed',
    };
    return this.t(titles[this.currentStep()]);
  }

  /** A sentence split around its value, for the template to style the value (L-D15). */
  parts(key: TranslationKey): [string, string] {
    return sentenceParts((k, p) => this.t(k as TranslationKey, p), key);
  }

  goToStep(step: SignupStep) {
    const from = this.currentStep();
    this.currentStep.set(step);
    this.moveHistory(from, step);
    this.errorMessage.set('');
    this.fieldProblem.set('');
    this.successMessage.set('');
    this.otpError.set('');
    this.tried.set(false);
    this.updateValidators(step);
    if (isPlatformBrowser(this.platformId)) {
      this.signIn.warm(this.stepFunctions(step));
      if (!this.toldSigningUp && this.signingUp(step)) {
        this.toldSigningUp = true;
        runPageHook(CUSTOM_SIGN_IN_PAGE.signingUp, this.pageMoment());
      }
    }
    // The details step opens on its first field, the name; code and PIN boxes take
    // the cursor themselves (specs/sign-in-strength-spec.md, SS-D12).
    if (step === 'signup') afterNextRender(() => this.nameBox()?.nativeElement.focus(), { injector: this.injector });
  }

  /**
   * The history entry for a move (RF6, 6.4): back to the first step, or to the step
   * before, takes entries off; a step that replaces the one it leaves keeps its entry;
   * any other step adds one.
   */
  private moveHistory(from: SignupStep, to: SignupStep): void {
    const flow = this.stepHistory;
    if (!flow || this.steppingBack || from === to) return;
    if (to === 'request') {
      flow.backTo(0);
      return;
    }
    const before = flow.depth - 1;
    if (before >= 0 && flow.stepAt(before) === to) flow.backTo(before);
    else if (replacesStep(from, to)) flow.replace(to);
    else flow.push(to);
  }

  /** The browser's back (or forward) button, on this page's own address. */
  private onPopState(state: unknown): void {
    const flow = this.stepHistory;
    if (!flow || this.navigationInProgress) return;
    // The page's own skip below an earlier visit has landed.
    if (this.skippingBelow) {
      this.skippingBelow = false;
      return;
    }
    const landing = flow.landing(state);
    if ('below' in landing) {
      // An earlier visit's entry (after a reload mid-way, or back from another page): one
      // back press leaves sign-in, past that visit's steps, as it would from the first step.
      if (this.working()) {
        flow.stay();
        return;
      }
      if (flow.depth > 0) this.stepBack(0);
      this.skippingBelow = true;
      window.history.go(-landing.below);
      return;
    }
    const depth = landing.depth;
    if (depth === flow.depth) return;
    // Forward to a step left behind: back to the step on screen.
    if (depth > flow.depth) {
      window.history.go(flow.depth - depth);
      return;
    }
    this.stepBack(depth);
  }

  /** Back to the step at this depth, which the browser's history is already at. */
  private stepBack(depth: number): void {
    const flow = this.stepHistory!;
    const from = this.currentStep();
    if (this.working()) {
      // A step still running: it would move the page on anyway. Stay.
      flow.stay();
      return;
    }
    if (from === 'continue') {
      // Signed in already, with one thing left to do: back stays here.
      flow.stay();
      return;
    }
    if (from === 'choosePin') {
      // Signed in already: back is "Not now" where it is offered, else the step stays.
      if (!this.pinSkipAllowed()) {
        flow.stay();
        return;
      }
      flow.cutTo(depth);
      this.skipChoosingPin();
      return;
    }
    const to = flow.cutTo(depth);
    this.steppingBack = true;
    try {
      if (to === 'request') {
        this.changeIdentifier();
      } else {
        this.leaveCodeStep();
        this.goToStep(to);
      }
    } finally {
      this.steppingBack = false;
    }
  }

  updateValidators(step: SignupStep) {
    const controls = this.registrationForm.controls;

    // Clear all validators
    Object.keys(controls).forEach((key) => {
      controls[key].clearValidators();
      controls[key].updateValueAndValidity();
    });

    // Set validators based on step
    switch (step) {
      case 'request':
        controls['identifier'].setValidators([Validators.required, this.identifierValidator]);
        break;
      case 'login':
        // Any password set before signs in, whatever its length (F22).
        controls['loginPassword'].setValidators([Validators.required]);
        break;
      case 'signup':
        controls['name'].setValidators([Validators.required, nameLength]);
        if (this.channel() === 'email' && !this.emailPin()) {
          controls['password'].setValidators([Validators.required, this.passwordValidator]);
          controls['confirmPassword'].setValidators([Validators.required]);
        }
        break;
      case 'newPassword':
        controls['password'].setValidators([Validators.required, this.passwordValidator]);
        controls['confirmPassword'].setValidators([Validators.required]);
        break;
    }

    Object.keys(controls).forEach((key) => controls[key].updateValueAndValidity({ emitEvent: false }));
    this.registrationForm.updateValueAndValidity();
  }

  handleSubmit() {
    this.sent.update((n) => n + 1);
    switch (this.currentStep()) {
      case 'request':
        this.checkIdentifier();
        break;
      case 'login':
        this.login();
        break;
      case 'signup':
        this.register();
        break;
      case 'newPin':
        this.saveNewPin();
        break;
      case 'choosePin':
        void this.saveChosenPin();
        break;
      case 'continue':
        void this.saveContinue();
        break;
      case 'newPassword':
        void this.saveNewPassword();
        break;
    }
  }

  /**
   * Pasted or finished typing: show the cleaned-up value at once, a number
   * without spaces or +91, an email in lower case with no spaces.
   */
  cleanIdentifier(): void {
    // A paste lands in the field after the event, so read it on the next tick.
    setTimeout(() => {
      const control = this.registrationForm.get('identifier');
      const value = control?.value;
      // A number with its own code from a country the site takes moves that code
      // to the chip (PC-D10); one from elsewhere stays in full, to be turned down.
      const tidy = this.phoneEnabled()
        ? tidyChipNumber(value, countryByIso(this.phoneCountry()), this.countriesListed() ? this.phoneCountries() : null)
        : null;
      if (tidy) {
        if (tidy.country) this.phoneCountry.set(tidy.country.iso);
        if (value !== tidy.shown) control?.setValue(tidy.shown);
        control?.updateValueAndValidity();
        return;
      }
      const id = classifyIdentifier(value, this.countryCode());
      if (id.kind === 'email' && value !== id.display) control?.setValue(id.display);
    });
  }

  /**
   * Leaving the box tidies it, but not on the way to the country chip: the number
   * is then read in the country about to be chosen, not the one being changed.
   */
  identifierBlur(event: FocusEvent): void {
    if ((event.relatedTarget as Element | null)?.closest?.('arc-phone-country')) return;
    this.cleanIdentifier();
  }

  /** Autofill, like a paste, can bring a whole number with its code: tidy it at once. */
  identifierInput(event: Event): void {
    const kind = (event as InputEvent).inputType;
    if (!kind || kind === 'insertReplacementText' || kind === 'insertFromPaste') this.cleanIdentifier();
  }

  /** Step 1: decide between email and phone, and between signing in and signing up. */
  async checkIdentifier(): Promise<void> {
    if (this.busy() || this.requestWait() > 0) return;
    // Whether a number is allowed, and from where, is in the settings.
    if (!(await this.settingsIn())) return;
    const control = this.registrationForm.get('identifier');
    control?.updateValueAndValidity();
    if (control?.invalid) {
      this.showErrors('identifier');
      return;
    }
    if (this.usernamesOn && looksLikeUsername(control?.value)) {
      await this.checkUsernameAccount(cleanUsername(control?.value));
      return;
    }
    const phone = this.phoneNumber(control?.value);
    if (phone) {
      if (!hasCountryCode(control?.value)) rememberCountry(this.phoneCountry());
      await this.checkPhone(phone);
    } else {
      this.channel.set('email');
      await this.checkEmail();
    }
  }

  /**
   * A username on the first step (specs/usernames-terms-dark-spec.md): one with a password
   * goes to the password step; an unknown one is said here. A new account always starts
   * with an email, so an unknown name never leads to sign-up.
   */
  private async checkUsernameAccount(name: string): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      const account = await this.signIn.checkUsernameAccount(name);
      if (account.status !== 'registered') {
        this.errorMessage.set(() => this.t(this.phoneOnly ? 'member.auth.username_unknown_phone' : 'member.auth.username_unknown'));
      } else if (account.signInWith === 'blocked') {
        this.errorMessage.set(() => this.t(BLOCKED_KEY));
      } else if (account.signInWith !== 'password') {
        this.errorMessage.set(() => this.t('member.auth.username_no_password'));
      } else {
        this.channel.set('email');
        this.signInBy.set('username');
        this.username.set(name);
        this.offerPin.set(false);
        this.goToStep('login');
      }
    } catch (err) {
      this.errorMessage.set(readSignInError(err).say);
    } finally {
      this.isLoading.set(false);
    }
  }

  async checkEmail() {
    this.signInBy.set('email');
    this.isLoading.set(true);
    this.errorMessage.set('');
    this.otpVerified = false; // reset for a fresh flow
    this.emailPurpose.set('signup');

    const email = this.email;

    try {
      // E4 decides whether sign-up needs a code; when it does, the check emails a new
      // address its code in the same call, unless this page still has one that works
      // (specs/sign-in-speed-spec.md, SP-D6, SP-D8).
      // With email PIN sign-in on, a new address always gets a code: it is the only proof.
      const mustVerify = this.emailPin() || await this.shouldVerifySignup();
      const sendCode = mustVerify && !(['signup', 'device', 'pin-reset'] as const).some((p) => this.sentCodes.fresh(sentCodeKey('email', p, email)));
      const { status, checked, account } = await this.emailStatus(email, sendCode);

      // `unfinished`: a recent sign-up whose last step never answered; the
      // password step finishes it (auth.store login).
      // New accounts by mobile number only: nothing to finish, and no access reads as new.
      if (status === 'registered' || (status === 'unfinished' && !this.phoneOnly)) {
        // What this account has, from the server (specs/sign-in-pin-spec.md): a server
        // deployed before email PINs says nothing, which is the password.
        const how = account?.signInWith ?? 'password';
        this.offerPin.set(how === 'password' && !!account?.offerPin);
        if (how === 'blocked') {
          // Nothing to ask for: no step could end in anything but this.
          this.errorMessage.set(() => this.t(BLOCKED_KEY));
        } else if (how === 'pin' && account?.deviceCode) {
          this.emailPurpose.set('device');
          this.goToStep('verify');
          await this.sendOtp(false, checked);
        } else if (how === 'pin') {
          this.pinLocked.set(false);
          this.goToStep('pin');
        } else if (how === 'code') {
          this.emailPurpose.set('pin-reset');
          this.goToStep('verify');
          await this.sendOtp(false, checked);
        } else {
          this.goToStep('login');
        }
      } else if (status === 'no-access' && !this.phoneOnly) {
        this.errorMessage.set(() => this.t(NO_ACCESS_KEY));
      } else {
        const settings = this.settings();
        if (!settings) {
          // Not reached through Continue, which waits for them (settingsIn).
          this.errorMessage.set(() => this.t('member.auth.settings_failed'));
          return;
        }
        if (!settings.isSignupEnabled) {
          this.goToStep('disabled');
          return;
        }
        if (this.phoneOnly) {
          this.askForNumber();
          return;
        }

        // E4: require the OTP step only when email is configured AND the admin
        // enabled "require signup verification". Otherwise skip straight to account
        // creation (the account is then marked emailVerified: false — see register()).
        // Signup must never block just because email is on.
        if (mustVerify) {
          this.goToStep('verify');
          await this.sendOtp(false, checked);
        } else {
          this.goToStep('signup');
        }
      }
    } catch (error) {
      // No network says so, rather than blaming the email (RF6, 6.7).
      const failed = readSignInError(error);
      this.errorMessage.set(failed.reason === 'offline' ? failed.say : () => this.t('member.auth.check_email_failed'));
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * A new person who gave an email, or Google, where new accounts use a mobile number only:
   * told so on the first step. With phone sign-in off nobody can sign up, so they see what
   * the site shows while sign-ups are closed.
   */
  private askForNumber(): void {
    if (this.phoneEnabled()) this.errorMessage.set(() => this.t('member.auth.server_error.signup_phone_only'));
    else this.goToStep('disabled');
  }

  /**
   * Ask the server, which reads the user records themselves (see
   * functions/src/auth/emailAccount.ts). Should that call fail, fall back to the
   * `email_lookup` check, which can say "new" for a record whose lookup entry
   * was never written; the sign-up then lands on the password step instead.
   */
  private async emailStatus(
    email: string,
    sendCode: boolean,
  ): Promise<{ status: 'registered' | 'new' | 'no-access' | 'unfinished'; checked?: CheckedCode; account?: EmailAccount }> {
    try {
      const name = this.registrationForm.get('name')?.value || undefined;
      const reply = await this.signIn.checkEmail(email, { sendCode, name });
      return { status: reply.status, checked: reply, account: reply };
    } catch (err) {
      // With no network the lookup cannot answer either: say so (RF6, 6.7).
      if (readSignInError(err).reason === 'offline') throw err;
      const res = await (await this.authStore.checkItemNumberExist(email)).toPromise();
      return { status: res && res.length ? 'registered' : 'new' };
    }
  }

  /** A number: PIN when it has an account with one, otherwise an SMS code first. */
  async checkPhone(typed: string): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set('');
    this.channel.set('phone');
    try {
      // When the next screen is the code screen, the check sends the code in the same
      // call, unless this page still has one for the number that works (SP-D5, SP-D8).
      const sendCode = !(['signup', 'reset', 'device'] as const).some((p) => this.sentCodes.fresh(sentCodeKey('phone', p, typed)));
      const account = await this.signIn.checkPhone(typed, { sendCode });
      this.phone.set(account.phone);
      if (account.exists && account.hasPin && account.deviceCode) {
        // A device not proved yet: a code first, then the PIN (specs/sign-in-pin-spec.md).
        this.phonePurpose.set('device');
        this.goToStep('verify');
        await this.sendOtp(false, account);
        return;
      }
      if (account.exists && account.hasPin) {
        this.pinLocked.set(false);
        this.goToStep('pin');
        return;
      }
      if (!account.exists && !account.signupOpen) {
        this.goToStep('disabled');
        return;
      }
      this.phonePurpose.set(account.exists ? 'reset' : 'signup');
      this.goToStep('verify');
      await this.sendOtp(false, account);
    } catch (err) {
      const failed = readSignInError(err);
      const wait = Number(failed.details?.['wait']);
      // The number's last code was used under a minute ago: the check waits too (F41).
      if (failed.reason === 'wait' && wait > 0) this.startRequestWait(wait);
      else this.errorMessage.set(failed.say);
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * E4 gate: whether the OTP step is required (email configured AND the admin
   * toggle on). Waits for the config-status document to finish loading first so a
   * slow read can't wrongly skip verification.
   */
  private async shouldVerifySignup(): Promise<boolean> {
    await firstValueFrom(this.emailConfigStatus.isLoading$.pipe(filter((loading) => !loading), take(1)));
    return this.emailConfigStatus.shouldVerifySignup();
  }

  /**
   * Request a verification code from the server (E3). The code is generated,
   * hashed and delivered server-side (email pipeline or SMS), never in the client.
   */
  /**
   * The codes this page asked for, by channel, purpose and number or address
   * (specs/sign-in-codes-spec.md, SC-D1). Coming back to one while its code still
   * works goes to the code boxes without sending again, and the countdown carries on.
   */
  private readonly sentCodes = new SentCodes();

  private codeKey(): string {
    return this.channel() === 'phone'
      ? sentCodeKey('phone', this.phonePurpose(), this.phone())
      : sentCodeKey('email', this.emailPurpose(), this.signInBy() === 'username' ? `@${this.username().toLowerCase()}` : this.email);
  }

  /**
   * Ask for a code, unless one for this number or address still works (`resend`
   * asks anyway). A "please wait" from the server starts the countdown from the
   * seconds it gives, with a quiet line instead of an error (SC-D2). Says whether
   * a code is on its way, the email engine sent nothing (`not-sent`, a reset code
   * on a site without email), or the request failed (the error is in otpError).
   * `checked`: the check before this screen already sent it, or was refused
   * (specs/sign-in-speed-spec.md, SP-D9), so nothing is asked again.
   */
  async sendOtp(resend = false, checked?: CheckedCode): Promise<'sent' | 'not-sent' | 'failed'> {
    this.otpError.set('');
    this.otpNotice.set('');
    const key = this.codeKey();
    const known = this.sentCodes.fresh(key);
    if (!resend && known) {
      this.testCode.set(known.testCode);
      this.testCodeInLogs.set(known.testCodeInLogs);
      this.startCountdown(this.sentCodes.secondsLeft(key));
      return 'sent';
    }

    // The countdown runs from the moment the code is asked for, with a line saying it
    // is on its way, so Resend is not offered while it is still going (SP-D14).
    const sending = !checked?.code && !checked?.codeError;
    if (sending) {
      this.otpNotice.set(() => this.t('member.auth.sending_code'));
      this.startCountdown();
    }
    try {
      this.testCode.set('');
      const phone = this.channel() === 'phone';
      if (checked?.codeError) throw checked.codeError;
      const reply: CodeReply & { testCode?: string; testCodeInLogs?: boolean } = checked?.code ?? (phone
        ? await this.signIn.requestPhoneCode(this.phone(), this.phonePurpose())
        : await this.requestEmailCode());
      this.otpNotice.set('');
      if (!phone && this.emailPurpose() === 'reset' && reply.sent === false) {
        this.stopCountdown();
        return 'not-sent';
      }
      if (!phone && reply.sent === false) {
        // No email engine to send it (only reachable with email PIN sign-in, which needs one).
        this.stopCountdown();
        this.otpError.set(() => this.t('member.auth.server_error.email_failed'));
        return 'failed';
      }
      this.testCode.set(reply.testCode ?? '');
      this.testCodeInLogs.set((phone && !!reply.testMode && !reply.testCode) || !!reply.testCodeInLogs);
      const wait = Number(reply.wait);
      if (reply.alreadySent && wait > 0) {
        // Asked again under a minute after it went (a reload, another tab): nothing new was sent (F22).
        this.otpNotice.set(() => this.t('member.auth.code_already_sent'));
        this.sentCodes.remember(key, { testCode: this.testCode(), testCodeInLogs: this.testCodeInLogs() }, wait);
        this.startCountdown(wait);
        return 'sent';
      }
      if (reply.sameCode) this.otpNotice.set(() => this.t('member.auth.code_sent_again'));
      else if (!reply.testMode) this.toastService.success(this.t(phone ? 'member.auth.code_sent_sms' : 'member.auth.code_sent_email'));
      this.sentCodes.remember(key, { testCode: this.testCode(), testCodeInLogs: this.testCodeInLogs() });
      // Already counting since the send began; a code the check sent starts it now.
      if (!sending) this.startCountdown();
      return 'sent';
    } catch (error: any) {
      // Not sent: Resend is there at once, unless the server says to wait.
      this.otpNotice.set('');
      this.stopCountdown();
      const failed = readSignInError(error, () => this.t('member.auth.send_code_failed'));
      const wait = Number(failed.details?.['wait']);
      if (failed.reason === 'wait' && wait > 0) {
        // A code went out under a minute ago (this tab before a reload, or another one).
        this.sentCodes.remember(key, { testCode: known?.testCode ?? '', testCodeInLogs: known?.testCodeInLogs ?? false }, wait);
        this.otpNotice.set(() => this.t('member.auth.code_already_sent'));
        this.startCountdown(wait);
        return 'sent';
      }
      this.otpError.set(failed.say);
      return 'failed';
    }
  }

  /** Ask for the email code this step needs. */
  private requestEmailCode(): Promise<CodeReply & { testCode?: string; testCodeInLogs?: boolean }> {
    const purpose = this.emailPurpose();
    if (purpose === 'reset' && this.signInBy() === 'username') {
      return this.signIn.requestPasswordReset(this.username(), 'username').then((reply) => {
        this.resetTo.set(reply.to ?? '');
        return reply;
      });
    }
    if (purpose === 'reset') return this.signIn.requestPasswordReset(this.email);
    if (purpose === 'device' || purpose === 'pin-reset') return this.signIn.requestEmailPinCode(this.email, purpose);
    return this.signIn.requestSignupCode(this.email, this.registrationForm.get('name')?.value || undefined);
  }

  private stopCountdown(): void {
    this.resendClock.stop();
  }

  /** Resend comes back when the seconds are up, counted from now by the clock (RF6, 6.11). */
  startCountdown(seconds = RESEND_SECONDS) {
    this.resendClock.start(seconds);
  }

  /** The first step's wait: counts down by the clock, and at 0 the message goes and Continue is back. */
  private startRequestWait(seconds: number): void {
    this.errorMessage.set('');
    this.requestWaitFor = this.waitKey(this.registrationForm.get('identifier')?.value);
    this.requestWaitClock.start(seconds);
  }

  /** What a wait is for: the number as read, so tidying how it is written keeps the wait. */
  private waitKey(value: unknown): string {
    return this.phoneNumber(value) ?? String(value ?? '').trim().toLowerCase();
  }

  private stopRequestWait(): void {
    this.requestWaitClock.stop();
  }

  resendOtp() {
    if (this.resendCountdown() > 0) return;
    this.otpError.set('');
    this.codeBoxes()?.reset();
    void this.sendOtp(true);
  }

  /** Test mode: put the shown code in the boxes, which verifies it. */
  useTestCode(): void {
    this.codeBoxes()?.fill(this.testCode());
  }

  /** The code boxes: verify on the last digit, or on the Verify button. */
  async verifyOtp(code?: string): Promise<void> {
    const otp = code ?? this.codeBoxes()?.value() ?? '';
    if (this.isLoading()) return;

    this.sent.update((n) => n + 1);
    if (!otp || otp.length !== 6) {
      this.otpError.set(() => this.t('member.auth.enter_code'));
      return;
    }

    this.isLoading.set(true);
    this.otpError.set('');

    try {
      if (this.channel() === 'phone') {
        await this.signIn.verifyPhoneCode(this.phone(), otp, this.phonePurpose());
        this.sentCodes.forget(this.codeKey());
        const purpose = this.phonePurpose();
        this.goToStep(purpose === 'reset' ? 'newPin' : purpose === 'device' ? 'pin' : 'signup');
        return;
      }
      const emailPurpose = this.emailPurpose();
      if (emailPurpose === 'device' || emailPurpose === 'pin-reset') {
        // The ticket goes with the PIN that follows (SignInService).
        await this.signIn.verifyEmailPinCode(this.email, otp, emailPurpose);
        this.sentCodes.forget(this.codeKey());
        this.pinLocked.set(false);
        this.goToStep(emailPurpose === 'device' ? 'pin' : 'newPin');
        return;
      }
      if (this.emailPurpose() === 'reset') {
        if (this.signInBy() === 'username') await this.signIn.verifyResetCode(this.username(), otp, 'username');
        else await this.signIn.verifyResetCode(this.email, otp);
        this.sentCodes.forget(this.codeKey());
        this.goToStep('newPassword');
        return;
      }
      // Server-authoritative verification (E3): the server checks the hashed
      // code, expiry and attempt cap. Only a successful call marks the email verified.
      const result = await this.signIn.verifySignupCode(this.email, otp);
      if (result.verified) {
        this.sentCodes.forget(this.codeKey());
        this.otpVerified = true;
        this.toastService.success(this.t('member.auth.email_verified'));
        this.goToStep('signup');
      } else {
        this.otpError.set(() => this.t('member.auth.code_wrong'));
        this.codeBoxes()?.reset();
      }
    } catch (error: any) {
      const failed = readSignInError(error, () => this.t('member.auth.code_wrong_short'));
      // A spent code (expired, or too many tries): coming back sends a new one.
      if (failed.reason === 'code-expired' || failed.reason === 'code-tries') this.sentCodes.forget(this.codeKey());
      this.otpError.set(failed.say);
      this.codeBoxes()?.reset();
    } finally {
      this.isLoading.set(false);
    }
  }

  register() {
    if (this.channel() === 'phone' || this.emailPin()) {
      void this.registerWithPin();
      return;
    }
    // The name may have changed since the password was typed: check it against the name now.
    this.registrationForm.get('password')?.updateValueAndValidity();
    if (this.registrationForm.invalid || this.hasPasswordMismatch()) {
      this.showErrors(...Object.keys(this.registrationForm.controls));
      return;
    }

    this.errorMessage.set('');
    void this.registerWithUsername();
  }

  /** The username first, when the app has them: a taken or badly formed one stops Create account. */
  private async registerWithUsername(): Promise<void> {
    const box = this.signupUsername();
    if (box && !(await box.ready())) return;
    if (this.referralBox() && !(await this.referralCodeReady())) return;
    this.authStore.clearList(); // Clear previous error state

    const formData = {
      name: this.registrationForm.get('name')?.value,
      username: box?.name() || undefined,
      email: this.email,
      password: this.registrationForm.get('password')?.value,
      // Always 'user': the rules refuse any other self-written role. The
      // site's default role (Settings/users.defaultRole) is applied by the
      // onUserRoleChange Cloud Function right after this document is created.
      role: 'user',
      status: 'Active',
      isActive: true,
      // Verified only if the user actually completed the OTP step. When email is
      // disabled the OTP step is skipped, so this is false (unverified).
      emailVerified: this.otpVerified,
    };

    this.authActionPending = true;
    this.authStore.signup(formData);
  }

  /** New number, or a new email with email PIN sign-in on: name and PIN create the account on the server, which signs us in. */
  private async registerWithPin(): Promise<void> {
    const nameControl = this.registrationForm.get('name');
    if (nameControl?.invalid) {
      this.showErrors('name');
      return;
    }
    const pin = this.readNewPin();
    if (!pin) return;
    if (this.referralBox() && !(await this.referralCodeReady())) return;
    const failed = await this.finishPhoneSignIn(() => this.channel() === 'phone'
      ? this.signIn.completePhoneSignup(this.phone(), nameControl?.value, pin)
      : this.signIn.completeEmailSignup(this.email, nameControl?.value, pin));
    this.restartIfRefused(failed);
    // The code ran out while the name and PIN were typed: back to it, to ask for another.
    if (failed?.reason === 'code-expired') {
      this.goToStep('verify');
      this.otpError.set(failed.say);
    }
    if (failed?.reason === 'number-taken') await this.signInToAccountThere(pin, failed.say);
    // The email may have a PIN or a password: the check says which, and the step asks for it.
    if (failed?.reason === 'email-has-account') await this.checkEmail();
  }

  /**
   * Create account, and the number has an account already: most often the one an earlier press
   * made, whose answer never came back. The PIN just typed signs them in. When it is not that
   * account's PIN, the PIN step says there is an account and asks for its PIN.
   */
  private async signInToAccountThere(pin: string, thereIsOne: () => string): Promise<void> {
    this.pinLocked.set(false);
    this.goToStep('pin');
    const failed = await this.signInWithPin(pin);
    if (failed?.reason === 'wrong') this.errorMessage.set(thereIsOne);
  }

  /**
   * The new PIN, once both rows hold the same 6 digits. Otherwise the step says what
   * is missing; two that differ save nothing and both rows empty (F40).
   */
  private readNewPin(): string | null {
    const field = this.newPinField();
    if (!field) return null;
    const read = field.check();
    if ('problem' in read) {
      this.errorMessage.set(() => this.t(read.problem));
      return null;
    }
    return read.pin;
  }

  /** A PIN the server refused (too easy to guess): another one, typed twice again. */
  private restartIfRefused(failed: { reason?: string } | null): void {
    if (failed?.reason === 'weak-pin' || failed?.reason === 'pin-format') this.newPinField()?.restart();
  }

  /** Forgot PIN, or an account that never had one: the new PIN, typed twice. */
  async saveNewPin(): Promise<void> {
    if (this.working()) return;
    const pin = this.readNewPin();
    if (!pin) return;
    const failed = await this.finishPhoneSignIn(() => this.channel() === 'phone'
      ? this.signIn.resetPin(this.phone(), pin)
      : this.signIn.resetEmailPin(this.email, pin));
    this.restartIfRefused(failed);
  }

  /** The PIN boxes: sign in on the last digit, or on the Verify button. */
  async signInWithPin(pin?: string): Promise<SignInError | null> {
    const value = pin ?? this.pinBoxes()?.value() ?? '';
    if (this.working()) return null;
    if (value.length !== 6) {
      this.errorMessage.set(() => this.t('member.auth.enter_pin'));
      return null;
    }
    const failed = await this.finishPhoneSignIn(() => this.channel() === 'phone'
      ? this.signIn.signInWithPin(this.phone(), value)
      : this.signIn.signInWithEmailPin(this.email, value));
    if (failed?.reason === 'locked') this.pinLocked.set(true);
    if (failed?.reason === 'no-pin') this.forgotPin();
    if (failed?.reason === 'new-device') this.confirmDevice();
    if (failed) this.pinBoxes()?.reset();
    return failed;
  }

  /** A PIN on a device not proved yet (the device code ran out, or another tab): a code first. */
  private confirmDevice(): void {
    if (this.channel() === 'phone') this.phonePurpose.set('device');
    else this.emailPurpose.set('device');
    this.goToStep('verify');
    void this.sendOtp();
  }

  /** Run a phone sign-in call; the session it starts is picked up by the auth effect. */
  private async finishPhoneSignIn(action: () => Promise<void>) {
    this.isLoading.set(true);
    this.errorMessage.set('');
    this.authActionPending = true;
    try {
      await action();
      // Signed in: the auth effect moves the page on once the record is in.
      this.startLeaving();
      return null;
    } catch (err) {
      this.authActionPending = false;
      const error = readSignInError(err);
      this.errorMessage.set(error.say);
      return error;
    } finally {
      this.isLoading.set(false);
    }
  }

  /** Forgot PIN: a code by SMS or email, then a new PIN. */
  forgotPin(): void {
    if (this.channel() === 'phone') this.phonePurpose.set('reset');
    else this.emailPurpose.set('pin-reset');
    this.goToStep('verify');
    void this.sendOtp();
  }

  login() {
    if (this.registrationForm.get('loginPassword')?.invalid) {
      this.showErrors('loginPassword');
      return;
    }

    this.errorMessage.set('');
    this.authStore.clearList(); // Clear previous error state

    const password = this.registrationForm.get('loginPassword')?.value;

    if (this.signInBy() === 'username') {
      // The server checks the password and returns a token: the browser never learns the address.
      void this.finishPhoneSignIn(() => this.signIn.signInWithUsername(this.username(), password));
      return;
    }
    this.authActionPending = true;
    this.authStore.login({ email: this.email, password });
  }

  /**
   * Forgot password: a code by email, then a new password, on this page
   * (functions/src/auth/passwordReset.ts), as Forgot PIN is by SMS. A site whose
   * email engine sends nothing falls back to Firebase's own reset email.
   */
  async forgotPassword(): Promise<void> {
    const email = this.email;
    const byUsername = this.signInBy() === 'username';
    if ((!email && !byUsername) || this.working()) return;
    // With email PIN sign-in on, an account that may have a PIN chooses one instead
    // (specs/sign-in-pin-spec.md): the code, then a new PIN, and the password goes.
    if (this.offerPin()) {
      this.forgotPin();
      return;
    }
    this.errorMessage.set('');
    this.successMessage.set('');
    this.emailPurpose.set('reset');
    this.isLoading.set(true);
    try {
      const outcome = await this.sendOtp();
      if (outcome === 'sent') {
        this.goToStep('verify');
      } else if (outcome === 'not-sent' && !byUsername) {
        await this.firebaseResetEmail(email);
      } else {
        // Refused (another app's login, too many codes): said here, on the password step.
        this.errorMessage.set(this.otpError.source());
        this.otpError.set('');
      }
    } finally {
      this.isLoading.set(false);
    }
  }

  /** Firebase's reset email and page: only for a site whose email engine sends nothing. */
  private async firebaseResetEmail(email: string): Promise<void> {
    const res: any = await this.authStore.forgotPassword(email);
    if (res?.status === 200) {
      this.successMessage.set(() => this.t('member.auth.reset_link_sent', { email }));
    } else {
      this.errorMessage.set(() => this.t('member.auth.reset_failed'));
    }
  }

  /** After the reset code: the new password, then signed in with it. */
  async saveNewPassword(): Promise<void> {
    if (this.working()) return;
    const control = this.registrationForm.get('password');
    control?.updateValueAndValidity();
    if (control?.invalid) {
      this.showErrors('password');
      return;
    }
    const password = String(control?.value ?? '');
    // Typed twice: two that differ save nothing.
    if (this.hasPasswordMismatch() || String(this.registrationForm.get('confirmPassword')?.value ?? '') !== password) {
      this.showErrors('confirmPassword');
      return;
    }
    this.isLoading.set(true);
    this.errorMessage.set('');
    const byUsername = this.signInBy() === 'username';
    try {
      if (byUsername) await this.signIn.resetPassword(this.username(), password, 'username');
      else await this.signIn.resetPassword(this.email, password);
    } catch (err) {
      const failed = readSignInError(err);
      this.isLoading.set(false);
      if (failed.reason === 'code-expired') {
        // The code ran out before the password was saved: back to the code, to ask for another.
        this.goToStep('verify');
        this.otpError.set(failed.say);
        return;
      }
      this.errorMessage.set(failed.say);
      return;
    }
    this.toastService.success(this.t('member.auth.password_changed'));
    this.authStore.clearList();
    if (byUsername) {
      await this.finishPhoneSignIn(() => this.signIn.signInWithUsername(this.username(), password));
      return;
    }
    this.authActionPending = true;
    this.authStore.login({ email: this.email, password });
  }

  /** One tap. A first-timer gets an account from the Google profile. */
  async continueWithGoogle(): Promise<void> {
    if (this.working()) return;
    this.isLoading.set(true);
    this.errorMessage.set('');
    this.inGoogle.set(true);
    try {
      this.googleCreated = await this.signIn.signInWithGoogle();
      this.authActionPending = true;
      const user = await this.authStore.refreshCurrentUser();
      if (!user) throw refusal('no-record', () => this.t(NO_ACCESS_KEY));
      this.startLeaving();
    } catch (err) {
      this.authActionPending = false;
      await this.handleGoogleError(err);
    } finally {
      this.inGoogle.set(false);
      this.isLoading.set(false);
    }
  }

  private async handleGoogleError(err: unknown): Promise<void> {
    const code = String((err as { code?: string })?.code ?? '');
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
    if (code === 'auth/account-exists-with-different-credential') {
      // An email account already has this address: sign in with the password
      // once, and Google is connected to it.
      this.pendingGoogleCredential = this.signIn.googleCredentialFrom(err);
      const email = (err as { customData?: { email?: string } })?.customData?.email ?? '';
      this.registrationForm.get('identifier')?.setValue(email);
      this.channel.set('email');
      this.goToStep('login');
      this.successMessage.set(() => this.t('member.auth.existing_account_google'));
      return;
    }
    const error = readSignInError(err, () => this.t('member.auth.google_failed'));
    // Signed in to Google but no access here: do not stay half signed in.
    await firstValueFrom(this.authStore.logout()).catch(() => undefined);
    if (error.reason === 'signup-closed') {
      this.goToStep('disabled');
      return;
    }
    if (error.reason === 'signup-phone-only') {
      this.askForNumber();
      return;
    }
    if (error.reason === 'offline') this.errorMessage.set(error.say);
    else this.errorMessage.set(code.startsWith('auth/') ? () => this.t('member.auth.google_failed') : error.say);
  }

  /** Back to the first step, keeping what was typed. */
  changeIdentifier(): void {
    this.leaveCodeStep();
    this.signInBy.set('email');
    this.resetTo.set('');
    this.goToStep('request');
  }

  /**
   * Off the code step: its test code, notice and countdown go. The codes asked for stay
   * remembered (sentCodes): coming back to the same number or address carries on where
   * it was (SC-D1).
   */
  private leaveCodeStep(): void {
    this.testCode.set('');
    this.testCodeInLogs.set(false);
    this.otpNotice.set('');
    this.stopCountdown();
  }

  private navigationInProgress = false;
  /** Set when the user submits signup/login, so the auth effect only redirects
   *  after an action they initiated (not on passive currentUser changes). */
  private authActionPending = false;

  private handleLoginSuccess() {
    // Prevent duplicate navigation
    if (this.navigationInProgress) return;

    const user = this.authStore.currentUser();
    // Signed in with a password while the site uses email PINs: choose a PIN first (specs/sign-in-pin-spec.md).
    if (user && this.shouldOfferPin()) {
      this.pinOffered = true;
      this.stopLeaving();
      this.pinSkipAllowed.set(!this.pinSkipped(user.uid));
      this.goToStep('choosePin');
      return;
    }
    // Something left before the app opens: a username (usernames required) or, for a new
    // Google account, the terms its sign-up never showed (specs/usernames-terms-dark-spec.md).
    if (user) {
      const username = needsUsername(user, SIGN_IN_USERNAMES.mode);
      const terms = needsSignUpTerms(user, this.settings(), this.googleCreated);
      if (username || terms) {
        this.continueNeedsUsername.set(username);
        this.continueNeedsTerms.set(terms);
        this.continueIsNew.set(this.googleCreated);
        this.stopLeaving();
        this.opening.set(false);
        this.openingSettled = true;
        if (this.currentStep() !== 'continue') this.goToStep('continue');
        return;
      }
    }
    if (user) {
      this.navigationInProgress = true;
      if (this.pendingGoogleCredential) {
        const credential = this.pendingGoogleCredential;
        this.pendingGoogleCredential = null;
        void this.signIn?.linkCredential(credential).catch((err) => console.warn('Could not connect Google:', err));
      }
      // Back to the page that sent them here (/signup?redirect=/learn), else
      // their role's home page (src/custom/home.ts over Arc CMS's defaults).
      const role = this.authStore.isAdmin() ? 'admin' : user.role;
      const asked = safeRedirect(this.router.parseUrl(this.router.url).queryParams['redirect']);
      const route = asked ?? homeFor(role);

      // The page's Opening screen (the logo and a spinner) until the next page draws, in
      // place of the form: no toast, which outlived the move over the next page.
      this.opening.set(true);
      this.startLeaving();
      // A move a guard refuses leaves the page here: its buttons work again.
      const move = () => this.router.navigateByUrl(route, { replaceUrl: true }).then(
        (moved) => {
          if (!moved) this.navigationFailed();
        },
        () => this.navigationFailed(),
      );
      // The steps' history entries go first, so back from the next page leaves sign-in
      // rather than landing on its steps again (RF6, 6.4).
      if (this.stepHistory?.depth) void this.toFirstEntry().then(move);
      else void move();
    }
  }

  /**
   * Take this visit's steps off the browser's history, then move on once the router has
   * seen the browser get there. The router hears that popstate and skips it (the address
   * is the same); moving on after that makes the move the newer navigation, which that
   * popstate cannot cancel. Timers only as a last resort: ROUTER_SKIP_WAIT_MS once the
   * browser is there, FIRST_ENTRY_WAIT_MS in all.
   */
  private toFirstEntry(): Promise<void> {
    return new Promise((resolve) => {
      const timers: ReturnType<typeof setTimeout>[] = [];
      let settled: { unsubscribe(): void } | undefined;
      const done = () => {
        window.removeEventListener('popstate', landed);
        settled?.unsubscribe();
        timers.forEach(clearTimeout);
        resolve();
      };
      const landed = () => {
        window.removeEventListener('popstate', landed);
        settled = this.router.events
          .pipe(filter((e) => e instanceof NavigationSkipped || e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError), take(1))
          // The router's own move, if any, is over: ours comes after it.
          .subscribe(() => setTimeout(done));
        timers.push(setTimeout(done, ROUTER_SKIP_WAIT_MS));
      };
      window.addEventListener('popstate', landed);
      timers.push(setTimeout(done, FIRST_ENTRY_WAIT_MS));
      this.stepHistory!.backTo(0);
    });
  }

  /** A password sign-in on this page, for an account the server offered a PIN, not offered yet. */
  private shouldOfferPin(): boolean {
    return this.offerPin() && !this.pinOffered && this.channel() === 'email' && (this.currentStep() === 'login' || this.currentStep() === 'newPassword');
  }

  private pinSkipped(uid: string): boolean {
    try {
      return localStorage.getItem(PIN_OFFER_SKIPPED + uid) === '1';
    } catch {
      return false;
    }
  }

  /** "Choose a PIN" after the password: saved, the password goes (the server says so), then on to the page. */
  async saveChosenPin(): Promise<void> {
    if (this.working()) return;
    const pin = this.readNewPin();
    if (!pin) return;
    this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      await this.signIn.setPin(pin);
      this.toastService.success(this.t('member.auth.pin_chosen'));
    } catch (err) {
      const failed = readSignInError(err);
      this.errorMessage.set(failed.say);
      this.restartIfRefused(failed);
      return;
    } finally {
      this.isLoading.set(false);
    }
    this.handleLoginSuccess();
  }

  /** The continue step: the username and the terms it asked for, then on to the app. */
  async saveContinue(): Promise<void> {
    if (this.working()) return;
    const box = this.continueUsername();
    if (this.continueNeedsUsername() && box && !(await box.ready())) return;
    if (this.referralBox() && !(await this.referralCodeReady())) return;
    this.isLoading.set(true);
    this.errorMessage.set('');
    try {
      if (this.continueNeedsUsername() && box) await this.signIn.setUsername(box.name());
      const version = this.settings()?.termsVersion?.trim();
      if (this.continueNeedsTerms() && version) await this.signIn.acceptTerms(version);
      await this.authStore.refreshCurrentUser();
    } catch (err) {
      this.errorMessage.set(readSignInError(err).say);
      return;
    } finally {
      this.isLoading.set(false);
    }
    // Their account exists already, so the code goes now; nothing waits for it.
    const me = this.authStore.currentUser()?.id;
    if (me) void this.referrals?.claimRemembered(me);
    this.googleCreated = false;
    this.handleLoginSuccess();
  }

  /** Sign out from the continue step: nothing is lost, and it asks again next time. */
  async signOutFromContinue(): Promise<void> {
    await firstValueFrom(this.authStore.logout()).catch(() => undefined);
    this.continueNeedsUsername.set(false);
    this.continueNeedsTerms.set(false);
    this.goToStep('request');
  }

  /** "Not now", once on this device: the next password sign-in asks again, without it. */
  skipChoosingPin(): void {
    const uid = this.authStore.currentUser()?.uid;
    try {
      if (uid) localStorage.setItem(PIN_OFFER_SKIPPED + uid, '1');
    } catch { /* nothing kept: offered with "Not now" again */ }
    this.handleLoginSuccess();
  }

  private navigationFailed(): void {
    this.navigationInProgress = false;
    this.stopLeaving();
    this.opening.set(false);
    // The steps' entries came off before the move: the step on screen gets its entry
    // back, so back still goes to the first step rather than out of sign-in (RF6, 6.4).
    const flow = this.stepHistory;
    if (flow && flow.depth === 0 && this.currentStep() !== 'request') flow.push(this.currentStep());
  }

  /**
   * Busy from a sign-in that went through until the page has moved on. Should the
   * record never come (a sign-in with no account here), the buttons work again
   * after LEAVING_LIMIT_MS rather than stay busy for good.
   */
  private startLeaving(): void {
    this.leaving.set(true);
    clearTimeout(this.leavingTimer);
    this.leavingTimer = setTimeout(() => {
      this.leaving.set(false);
      // Never came through: the form again, its buttons working.
      if (!this.navigationInProgress) this.opening.set(false);
    }, LEAVING_LIMIT_MS);
  }

  private stopLeaving(): void {
    clearTimeout(this.leavingTimer);
    this.leaving.set(false);
  }

  /**
   * A field's error shows once it was left. An empty field says nothing until the step is
   * sent (`tried`): moving on to the next field is not a mistake (WCAG 3.3.1, 3.3.2).
   */
  isFieldInvalid(fieldName: string): boolean {
    const control = this.registrationForm.get(fieldName);
    if (!control || !control.invalid || !control.touched) return false;
    return this.tried() || !emptyField(control);
  }

  hasPasswordMismatch(): boolean {
    const again = this.registrationForm.get('confirmPassword');
    if (!this.registrationForm.errors?.['mismatch'] || !again?.touched) return false;
    return this.tried() || !!String(again.value ?? '');
  }

  /** The step's fields after it was sent: every error shows, empty fields included. */
  private showErrors(...names: string[]): void {
    this.tried.set(true);
    for (const name of names) this.registrationForm.get(name)?.markAsTouched();
    this.fieldProblem.set(this.firstFieldProblem());
  }

  /** The words beside the first field that is wrong on this step, for the app's companion. */
  private firstFieldProblem(): Say {
    const wrong = ['identifier', 'loginPassword', 'name', 'password'].find((name) => this.isFieldInvalid(name));
    switch (wrong) {
      case 'identifier': return () => this.t(this.identifierErrorKey() as TranslationKey, this.identifierErrorParams());
      case 'loginPassword': return () => this.t('member.auth.password_required');
      case 'name': return () => this.t(this.nameErrorKey());
      case 'password': return () => this.t(this.passwordErrorKey(), this.passwordMin);
      default: return this.hasPasswordMismatch() ? () => this.t('member.auth.passwords_mismatch') : '';
    }
  }

  ngOnDestroy() {
    this.resendClock.stop();
    this.requestWaitClock.stop();
    clearTimeout(this.openingTimer);
    clearTimeout(this.leavingTimer);
  }

  resetAll() {
    if (isPlatformBrowser(this.platformId)) {
      window.location.reload();
    }
  }
}
