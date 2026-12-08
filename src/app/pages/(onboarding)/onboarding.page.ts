import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import {
    Component,
    DestroyRef,
    effect,
    inject,
    OnInit,
    signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
    AbstractControl,
    FormBuilder,
    FormGroup,
    ReactiveFormsModule,
    ValidationErrors,
    Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { take, firstValueFrom } from 'rxjs';
import { Auth } from '@angular/fire/auth';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AuthState } from '../(auth)/auth.store';
import { NotifyService } from '../../../shared/services/notify.service';
import { ConstantVariables } from '../../../shared/constants/common-constants';
import { OnboardingSetupService } from './onboarding-setup.service';
import { EmailSettingService } from '../admin/(settings)/email-setting/email-setting.service';
import { TestConnectionDialogComponent } from '../admin/(settings)/email-setting/test-connection-dialog.component';
import {
    EMAIL_PROVIDERS,
    EmailProvider,
    IEmailProviderInfo,
    IEmailSettings,
    DEFAULT_EMAIL_SETTINGS,
    PROVIDER_DEFAULT_LIMITS,
} from '../admin/(settings)/email-setting/email-setting.model';
import { environment } from '../../../environments/environment';
import { useAdminOverlay } from '../../core/brand/admin-overlay';
import { APP_BRAND, ARC_CMS_NAME } from '../../core/brand/site-brand';
import { LegalNoticeComponent } from '../../../shared/components/legal-notice/legal-notice.component';
import { newPasswordValidator, passwordProblemOf } from '../../../shared/utils/password-validator';
import { minPasswordLength } from '../../../shared/utils/password-rule';
import { injectT } from '../../core/i18n/inject-t';
import { sentenceParts } from '../../core/i18n/sentence-parts';
import { TranslationKey } from '../../core/i18n/translation-keys';
import { DEFAULT_CONTENT_TYPES } from './onboarding-defaults';

export const routeMeta: RouteMeta = {
    title: 'Setup',
};

@Component({
    selector: 'arc-onboarding',
    standalone: true,
    imports: [ReactiveFormsModule, CommonModule, MatDialogModule, RouterLink, LegalNoticeComponent, TranslocoPipe],
    templateUrl: './onboarding.page.html',
    styleUrls: ['./onboarding.page.scss'],
})
export default class OnboardingComponent implements OnInit {
    /** What is being set up: the app's name (src/custom/brand.ts), else Arc CMS. */
    readonly productName = APP_BRAND.name || ARC_CMS_NAME;
    /** The content type setup creates: a name stored in the CMS, so data, not UI text. */
    readonly firstContentType = DEFAULT_CONTENT_TYPES[0]?.name ?? '';
    private auth = inject(Auth);
    authStore = inject(AuthState);
    private router = inject(Router);
    private fb = inject(FormBuilder);
    private notify = inject(NotifyService);
    private transloco = inject(TranslocoService);
    private t = injectT();
    private setupService = inject(OnboardingSetupService);
    private emailSettingService = inject(EmailSettingService);
    private dialog = inject(MatDialog);
    private destroyRef = inject(DestroyRef);
    constantVariables = inject(ConstantVariables);

    currentYear = new Date().getFullYear();
    projectId = environment.firebaseConfig?.projectId || '';
    isLoading = signal(false);
    isSubmitted = signal(false);
    errorMessage = signal('');
    showPassword = signal(false);
    showConfirmPassword = signal(false);
    currentStep = signal<1 | 2 | 3 | 4 | 5>(1);

    // Step 3 signals
    isSavingSiteInfo = signal(false);

    // Step 4 signals
    providers = EMAIL_PROVIDERS;
    selectedProvider = signal<EmailProvider>('gmail');
    isSavingEmail = signal(false);
    isTesting = signal(false);
    testPassed = signal(false);
    showSmtpPassword = signal(false);
    showGmailPassword = signal(false);
    showApiKey = signal(false);
    gmailSenderLocked = signal(true); // Gmail is the default provider

    // Step 5 signals
    isCompleting = signal(false);
    setupFailed = signal(false);
    // True once we have given up waiting for the `admin` custom claim to reach
    // the ID token. Every remaining step writes something isAdmin() guards
    // (Settings/site, Settings/integrations, Settings/email, the default form),
    // and the connection-test callable refuses a claimless caller, so each of
    // those entry points re-checks through `ensureAdminClaim()` before acting.
    adminClaimPending = signal(false);
    /**
     * Setup was started, but nobody is signed in. The wizard cannot continue
     * without the admin's session (every later step writes admin-only data),
     * and it has no sign-in form, so it says so and links to /signup.
     */
    needsSignIn = signal(false);

    // Forms
    onboardingForm!: FormGroup;
    siteInfoForm!: FormGroup;
    emailForm!: FormGroup;

    // Re-entry guard for the post-signup effect
    private signupHandled = false;
    private signupTimeoutId: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        // The dialog layer takes the admin's colours while the wizard is open.
        useAdminOverlay();
        this.initForm();
        this.initSiteInfoForm();
        this.initEmailForm();
        this.setupGmailSenderSync();

        effect(() => {
            const loading = this.authStore.isLoading();
            const success = this.authStore.isSuccess();
            const error = this.authStore.error();
            const currentUser = this.authStore.currentUser();

            this.isLoading.set(loading);

            if (error) {
                this.errorMessage.set(error);
                this.isSubmitted.set(false);
            }

            // After signup succeeds, claim admin, then wait for the claim and
            // advance to step 3. `isSubmitted` rather than only `isSuccess`: the
            // account is created as role 'user', and the auth listener reports
            // isSuccess false for that role, so it can race the signup's own flag.
            if ((success || this.isSubmitted()) && currentUser && !error && !this.signupHandled) {
                this.signupHandled = true;
                this.notify.success('admin.onboarding.toasts.account_created');
                // claimFirstAdmin also marks setup as started, so an abandoned
                // wizard is detected and only this admin may resume it.
                this.claimAdmin().then(() => this.checkAdminClaim(0));
            }
        });

        // Clean up timeout if component is destroyed during the 3-second wait
        this.destroyRef.onDestroy(() => {
            if (this.signupTimeoutId !== null) {
                clearTimeout(this.signupTimeoutId);
            }
        });
    }

    ngOnInit() {
        // Asked of the server, never the device's answer: see getOnboardingState().
        this.setupService.getOnboardingState({ fromServer: true }).pipe(take(1)).subscribe((state) => {
            // Finished, or the server could not be reached to confirm it is not:
            // the site, never the wizard on a guess. A fresh install opened offline
            // gets the wizard on its next start, when the server answers.
            if (state === 'complete' || state === 'unknown') {
                this.router.navigate(['/']);
            } else if (state === 'in-progress') {
                // Re-entry: admin account exists but wizard wasn't finished
                this.signupHandled = true; // prevent effect from re-firing
                this.setupService.resumeAccess().pipe(take(1)).subscribe((access) => {
                    if (access === 'other') {
                        // Someone else started setup; it is theirs to finish.
                        this.router.navigate(['/']);
                        return;
                    }
                    if (access === 'signed-out') {
                        this.needsSignIn.set(true);
                        return;
                    }
                    // The admin claim may never have been granted (claimFirstAdmin
                    // failed last time), so the first admin-only step re-checks it
                    // and retries the claim through ensureAdminClaim().
                    this.adminClaimPending.set(true);
                    this.currentStep.set(3);
                });
            }
            // 'first-run': stay on step 1 and create the admin account.
        });
    }

    async checkAdminClaim(attempts: number = 0): Promise<void> {
        if (await this.hasAdminClaim()) {
            this.adminClaimPending.set(false);
            this.currentStep.set(3);
            this.errorMessage.set('');
            return;
        }

        if (attempts < 10) {
            this.signupTimeoutId = setTimeout(() => this.checkAdminClaim(attempts + 1), 2000);
        } else {
            // Giving up used to be silent, which is how an admin reached step 5
            // with a claimless token and got a bare "setup failed" out of a
            // permission error they had no way to interpret. Record it instead.
            this.adminClaimPending.set(true);
            this.currentStep.set(3);
            this.errorMessage.set('');
        }
    }

    /**
     * Ask the server to make this account the first admin. Failure is logged,
     * not thrown: the callers go on to check the token, and report a missing
     * claim in words the admin can act on.
     */
    private async claimAdmin(): Promise<void> {
        try {
            await this.setupService.claimFirstAdmin();
        } catch (err) {
            console.warn('claimFirstAdmin failed:', err);
        }
    }

    /**
     * Force-refresh the ID token and report whether it carries `arccms_role: admin`.
     * The refresh is the point: the claim is set server-side by
     * `claimFirstAdmin` after signup, and a cached token will not show it.
     */
    private async hasAdminClaim(): Promise<boolean> {
        try {
            const tokenResult = await this.auth?.currentUser?.getIdTokenResult(true);
            return tokenResult?.claims?.['arccms_role'] === 'admin';
        } catch (err) {
            console.warn('Token refresh failed (non-fatal):', err);
            return false;
        }
    }

    /**
     * Gate for every step that touches an admin-only resource.
     *
     * `checkAdminClaim` gives up after ten attempts and lets the wizard advance
     * with `adminClaimPending` set, so from step 3 on the visitor may be holding a
     * claimless token. Each of those steps now writes something `isAdmin()` guards
     * (`Settings/site`, `Settings/integrations`, `Settings/email`), and the
     * connection-test callable rejects a claimless caller outright.
     *
     * So try one more forced token refresh at the point of use. The claim usually
     * has landed by then; the wizard only got here because the *first* few polls
     * were too early. If it still is not there, say so plainly rather than letting
     * the caller report a generic failure for a permission error.
     */
    private async ensureAdminClaim(): Promise<boolean> {
        // Signed out (the session ended mid-wizard): no claim can arrive, and
        // "still propagating" would send the admin waiting for nothing.
        if (!this.auth?.currentUser) {
            this.needsSignIn.set(true);
            return false;
        }
        if (!this.adminClaimPending()) return true;

        if (await this.hasAdminClaim()) {
            this.adminClaimPending.set(false);
            return true;
        }

        // Still no claim: the claim call itself may have failed. Retry it once.
        await this.claimAdmin();
        if (await this.hasAdminClaim()) {
            this.adminClaimPending.set(false);
            return true;
        }

        this.errorMessage.set(this.t('admin.onboarding.errors.claim_pending'));
        return false;
    }

    // ─── Step 1-2: Admin Account (existing logic) ───

    private initForm(): void {
        this.onboardingForm = this.fb.group(
            {
                name: ['', [Validators.required, Validators.minLength(2)]],
                email: ['', [Validators.required, Validators.email]],
                confirmEmail: ['', [Validators.required, Validators.email]],
                // The first admin always gets the strict rule (F22), whatever the app's
                // strength (src/custom/sign-in.ts, specs/sign-in-strength-spec.md SS-D7).
                password: ['', [Validators.required, newPasswordValidator(() => ({ email: this.onboardingForm?.value.email, name: this.onboardingForm?.value.name }), 'strict')]],
                confirmPassword: ['', [Validators.required]],
            },
            { validators: [this.passwordMatchValidator, this.emailMatchValidator] }
        );
    }

    /** Why the password was refused, in the admin's language (the first admin always gets the strict rule). */
    passwordError(): string {
        const problem = passwordProblemOf(this.onboardingForm.get('password')) ?? 'short';
        return this.t(`member.auth.password_error.${problem}` as TranslationKey, { min: minPasswordLength('strict') });
    }

    /** A sentence split around its value, for the template to style or link the value. */
    parts(key: TranslationKey, params: Record<string, unknown> = {}): [string, string] {
        return sentenceParts((k, p) => this.transloco.translate(k, p), key, params);
    }

    /** The translation key of one of an email provider's texts. */
    providerKey(id: IEmailProviderInfo['id'], text: 'name' | 'description' | 'best_for' | 'free_tier'): TranslationKey {
        return `admin.onboarding.email.providers.${id}.${text}` as TranslationKey;
    }

    private passwordMatchValidator(g: AbstractControl): ValidationErrors | null {
        return g.get('password')?.value === g.get('confirmPassword')?.value
            ? null
            : { passwordMismatch: true };
    }

    private emailMatchValidator(g: AbstractControl): ValidationErrors | null {
        return g.get('email')?.value?.trim().toLowerCase() ===
            g.get('confirmEmail')?.value?.trim().toLowerCase()
            ? null
            : { emailMismatch: true };
    }

    isFieldInvalid(fieldName: string, form?: FormGroup): boolean {
        const f = form || this.onboardingForm;
        const control = f.get(fieldName);
        return !!(control && control.invalid && control.touched);
    }

    hasPasswordMismatch(): boolean {
        return !!(
            this.onboardingForm.errors?.['passwordMismatch'] &&
            this.onboardingForm.get('confirmPassword')?.touched
        );
    }

    hasEmailMismatch(): boolean {
        return !!(
            this.onboardingForm.errors?.['emailMismatch'] &&
            this.onboardingForm.get('confirmEmail')?.touched
        );
    }

    goToStep2(): void {
        const step1Fields = ['name', 'email', 'confirmEmail'];
        step1Fields.forEach(field => this.onboardingForm.get(field)?.markAsTouched());

        const step1Valid = step1Fields.every(f => this.onboardingForm.get(f)?.valid);
        if (!step1Valid || this.hasEmailMismatch()) {
            return;
        }
        this.currentStep.set(2);
    }

    goBack(): void {
        this.errorMessage.set('');
        this.onboardingForm.get('password')?.reset();
        this.onboardingForm.get('confirmPassword')?.reset();
        this.currentStep.set(1);
    }

    register() {
        if (this.onboardingForm.invalid || this.hasPasswordMismatch() || this.hasEmailMismatch()) {
            ['password', 'confirmPassword'].forEach(f =>
                this.onboardingForm.get(f)?.markAsTouched()
            );
            return;
        }

        this.errorMessage.set('');
        this.isSubmitted.set(true);
        this.authStore.clearList();

        const formData = {
            name: this.onboardingForm.get('name')?.value?.trim(),
            email: this.onboardingForm.get('email')?.value?.trim().toLowerCase(),
            password: this.onboardingForm.get('password')?.value,
            // Not ADMIN: the rules refuse a self-written admin role. The wizard
            // claims admin through the claimFirstAdmin callable once this
            // account exists (see the effect in the constructor).
            role: 'user',
            status: 'Active',
            isActive: true,
            emailVerified: true,
            isOnBoardingComplete: true,
            // Never a username, whatever the app chooses: the first admin signs in with
            // their email (docs/app/sign-in.html#usernames).
            firstAdmin: true,
        };

        this.authStore.signup(formData);
    }

    // ─── Step 3: Site Info ───

    private initSiteInfoForm(): void {
        this.siteInfoForm = this.fb.group({
            siteName: ['', [Validators.required, Validators.minLength(2)]],
            siteUrl: [typeof window !== 'undefined' ? window.location.origin : '', [Validators.required]],
        });
    }

    async saveSiteInfo(): Promise<void> {
        if (this.siteInfoForm.invalid) {
            Object.keys(this.siteInfoForm.controls).forEach(key =>
                this.siteInfoForm.get(key)?.markAsTouched()
            );
            return;
        }

        this.isSavingSiteInfo.set(true);
        this.errorMessage.set('');

        try {
            if (!(await this.ensureAdminClaim())) return;

            const { siteName, siteUrl } = this.siteInfoForm.value;
            await this.setupService.saveSiteInfo(siteName.trim(), siteUrl.trim());
            await this.setupService.saveDefaultSettings();
            this.errorMessage.set('');
            this.currentStep.set(4);
        } catch (error) {
            console.error('Failed to save site info:', error);
            this.errorMessage.set(this.t('admin.onboarding.errors.site_failed'));
            this.notify.error('admin.onboarding.errors.site_failed');
        } finally {
            this.isSavingSiteInfo.set(false);
        }
    }

    // ─── Step 4: Email Setup ───

    private initEmailForm(): void {
        this.emailForm = this.fb.group({
            senderEmail: ['', [Validators.required, Validators.email]],
            senderName: [''],
            replyToEmail: ['', [Validators.email]],
            smtp: this.fb.group({
                host: [''],
                port: [587],
                secure: [false],
                user: [''],
                password: [''],
            }),
            gmail: this.fb.group({
                user: [''],
                password: [''],
            }),
            resend: this.fb.group({
                apiKey: [''],
            }),
        });
    }

    private setupGmailSenderSync(): void {
        // When Gmail user field changes, sync senderEmail
        this.emailForm.get('gmail.user')!.valueChanges
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(value => {
                if (this.selectedProvider() === 'gmail') {
                    this.emailForm.patchValue({ senderEmail: value || '' });
                }
            });
    }

    selectProvider(event: Event): void {
        const value = (event.target as HTMLSelectElement).value as EmailProvider;
        this.selectedProvider.set(value);
        this.testPassed.set(false);
        this.gmailSenderLocked.set(value === 'gmail');

        // When switching to Gmail, sync senderEmail from Gmail user field
        if (value === 'gmail') {
            const gmailUser = this.emailForm.get('gmail.user')?.value;
            if (gmailUser) {
                this.emailForm.patchValue({ senderEmail: gmailUser });
            }
        }
    }

    getSelectedProviderInfo() {
        return this.providers.find(p => p.id === this.selectedProvider()) || this.providers[0]; // Gmail default
    }

    isProviderConfigValid(): boolean {
        const provider = this.selectedProvider();
        const providerGroup = this.emailForm.get(provider);
        if (!providerGroup) return false;

        switch (provider) {
            case 'smtp':
                return !!providerGroup.get('host')?.value && !!providerGroup.get('user')?.value && !!providerGroup.get('password')?.value;
            case 'gmail':
                return !!providerGroup.get('user')?.value && !!providerGroup.get('password')?.value;
            case 'resend':
                return !!providerGroup.get('apiKey')?.value;
            default:
                return false;
        }
    }

    async testConnection(): Promise<void> {
        if (!this.isProviderConfigValid()) {
            this.notify.error('admin.onboarding.errors.fill_provider');
            return;
        }

        const dialogRef = this.dialog.open(TestConnectionDialogComponent, {
            width: '400px',
        });

        const dialogResult = await firstValueFrom(dialogRef.afterClosed());
        if (!dialogResult || !dialogResult.testEmail) {
            return;
        }

        this.isTesting.set(true);
        this.testPassed.set(false);

        try {
            // The callable requires a signed-in caller. If the admin claim never
            // landed, refresh the token here rather than letting it come back as
            // an opaque `unauthenticated`.
            if (!(await this.ensureAdminClaim())) {
                this.notify.error('admin.onboarding.errors.claim_pending');
                return;
            }

            const settings = this.buildEmailSettings();
            // The callable returns its verdict directly: no document to poll.
            const result = await this.emailSettingService.testEmailConnection({
                config: settings,
                activeProvider: settings.activeProvider,
                testEmail: dialogResult.testEmail,
                subject: dialogResult.subject,
                message: dialogResult.message,
            });

            if (result.success) {
                this.testPassed.set(true);
                this.notify.success('admin.onboarding.toasts.test_sent');
            } else {
                // The server's reason is technical (an SMTP reply, a provider code):
                // the console keeps it, the admin reads a plain sentence.
                console.error('Connection test refused:', result.message);
                this.notify.error('admin.onboarding.errors.test_failed');
            }
        } catch (error) {
            console.error('Connection test failed:', error);
            this.notify.error('admin.onboarding.errors.test_failed');
        } finally {
            this.isTesting.set(false);
        }
    }

    private buildEmailSettings(): IEmailSettings {
        const formValue = this.emailForm.value;
        return {
            ...DEFAULT_EMAIL_SETTINGS,
            isEnabled: true,
            activeProvider: this.selectedProvider(),
            senderEmail: formValue.senderEmail,
            senderName: formValue.senderName || this.siteInfoForm.get('siteName')?.value || '',
            replyToEmail: formValue.replyToEmail || formValue.senderEmail,
            smtp: formValue.smtp,
            gmail: formValue.gmail,
            resend: formValue.resend,
            providerRateLimits: { ...PROVIDER_DEFAULT_LIMITS },
            autoPurge: { enabled: true, retentionDays: 60 },
        };
    }

    async saveEmailAndContinue(): Promise<void> {
        if (!this.testPassed()) {
            this.notify.error('admin.onboarding.errors.test_first');
            return;
        }

        this.isSavingEmail.set(true);
        this.errorMessage.set('');

        try {
            if (!(await this.ensureAdminClaim())) return;

            const settings = this.buildEmailSettings();
            await this.setupService.saveEmailConfig(settings);
            this.errorMessage.set('');
            this.currentStep.set(5);
        } catch (error) {
            console.error('Failed to save email settings:', error);
            this.errorMessage.set(this.t('admin.onboarding.errors.email_failed'));
            this.notify.error('admin.onboarding.errors.email_failed');
        } finally {
            this.isSavingEmail.set(false);
        }
    }

    async skipEmail(): Promise<void> {
        this.isSavingEmail.set(true);
        this.errorMessage.set('');

        try {
            if (!(await this.ensureAdminClaim())) return;

            await this.setupService.saveEmailSkipped(this.siteInfoForm?.get('siteName')?.value || '');
            this.currentStep.set(5);
            this.errorMessage.set('');
        } catch (error) {
            console.error('Failed to save email settings:', error);
            this.errorMessage.set(this.t('admin.onboarding.errors.skip_failed'));
            this.notify.error('admin.onboarding.errors.skip_failed');
        } finally {
            this.isSavingEmail.set(false);
        }
    }

    // ─── Step 5: Review & Complete ───

    async completeSetup(): Promise<void> {
        this.isCompleting.set(true);
        this.errorMessage.set('');
        this.setupFailed.set(false);

        try {
            // Last chance for the claim: onUserRoleChange may well have landed
            // while the admin worked through steps 3 and 4.
            this.adminClaimPending.set(!(await this.hasAdminClaim()));

            const { waitlistCreated } = await this.setupService.completeSetup();
            if (waitlistCreated) {
                this.notify.success('admin.onboarding.toasts.setup_done', { name: this.productName });
            } else {
                this.notify.warning('admin.onboarding.toasts.setup_done_no_form');
            }
            this.router.navigate(['/admin/dashboard'], { replaceUrl: true });
        } catch (error) {
            console.error('Failed to complete setup:', error);
            this.errorMessage.set(this.t('admin.onboarding.errors.setup_failed'));
            this.notify.error('admin.onboarding.toasts.setup_failed');
            this.setupFailed.set(true);
        } finally {
            this.isCompleting.set(false);
        }
    }

    async skipSetupAndGo(): Promise<void> {
        // Skip is offered after completeSetup() failed. Still try for the
        // defaults, each on its own: the failure may have been the one thing a
        // retry cannot fix, and a site with no content type and no signup form
        // is a worse start than one with whichever of them could be made.
        for (const create of [
            () => this.setupService.createDefaultContentTypes(),
            () => this.setupService.createDefaultWaitlist(),
        ]) {
            try {
                await create();
            } catch (err) {
                console.warn('Default could not be created on skip (non-fatal):', err);
            }
        }
        try {
            await this.setupService.markOnboardingComplete();
        } catch (err) {
            console.warn('Failed to mark onboarding complete (non-fatal):', err);
        }
        this.router.navigate(['/admin/dashboard'], { replaceUrl: true });
    }

    // ─── Progress helpers ───

    get totalSteps(): number {
        return 5;
    }

    get progressPercent(): number {
        return (this.currentStep() / this.totalSteps) * 100;
    }
}
