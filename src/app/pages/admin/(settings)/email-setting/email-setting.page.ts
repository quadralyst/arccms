import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { firstValueFrom, Subscription } from 'rxjs';
import { roleGuard } from '../../../../guards/role.guard';

export const routeMeta: RouteMeta = {
    title: 'Email sending',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.settings.hub.email.label', allowedRoles: ['admin'] },
};
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatRadioModule } from '@angular/material/radio';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { EmailSettingService } from './email-setting.service';
import { TestConnectionDialogComponent } from './test-connection-dialog.component';
import { DEFAULT_EMAIL_FEATURES, EMAIL_FEATURE_META, EMAIL_PROVIDERS, EmailProvider, IEmailProviderInfo, IEmailSettings, PROVIDER_DEFAULT_LIMITS, siteAddress, suggestedSender } from './email-setting.model';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { SiteBrandService } from '../../../../core/brand/site-brand';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';
import { IEmailProviderComponent } from './providers/email-provider-base';
import { SmtpProviderComponent } from './providers/smtp-provider.component';
import { GmailProviderComponent } from './providers/gmail-provider.component';
import { ResendProviderComponent } from './providers/resend-provider.component';
import { DebugProviderComponent } from './providers/debug-provider.component';

@Component({
    standalone: true,
    imports: [
        LoaderComponent, CommonModule,
        ReactiveFormsModule,
        MatCardModule,
        MatFormFieldModule,
        MatInputModule,
        MatButtonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatTooltipModule,
        MatSlideToggleModule,
        MatRadioModule,
        SmtpProviderComponent,
        GmailProviderComponent,
        ResendProviderComponent,
        DebugProviderComponent, TranslocoPipe],
    templateUrl: './email-setting.page.html',
    styleUrls: ['./email-setting.page.scss'],
})
export default class EmailSettingPageComponent extends BaseComponent implements OnInit {
    private fb = inject(FormBuilder);
    private siteBrand = inject(SiteBrandService);
    /** The site's name, offered while the sender field is blank or still says "Arc CMS". */
    private readonly senderValue = signal('');
    private savedAddress = '';
    private readonly addressValue = signal('');
    /** The address this page is open on, offered while the field is blank. Never a local one. */
    readonly addressSuggestion = computed(() => {
        const here = typeof window === 'undefined' ? '' : window.location.origin;
        return !this.addressValue().trim() && /^https:\/\/[^/:]*\./.test(here) ? here : '';
    });
    readonly senderSuggestion = computed(() => suggestedSender(this.senderValue(), this.siteBrand.brand()));
    private emailSettingService = inject(EmailSettingService);
    private dialog = inject(MatDialog);
    private destroyRef = inject(DestroyRef);

    emailForm!: FormGroup;
    providers = EMAIL_PROVIDERS;
    featureMeta = EMAIL_FEATURE_META;

    emailEnabled = signal(false);
    /** True while the admin is configuring a provider but email is not yet enabled. */
    configuring = signal(false);
    /**
     * Set when the admin starts configuring, or picks a provider, while email is
     * off. The next Save then also turns email on, so choosing a provider and
     * saving is enough. Switching email off by hand clears it, so a later Save
     * does not turn it back on.
     */
    private enableOnSave = signal(false);
    showProviderList = signal(false);
    isLoading = signal(true);
    /** The settings could not be read: show the error, never an editable form of defaults. */
    loadError = signal(false);
    isSaving = signal(false);
    isTesting = signal(false);
    testPassed = signal(false);
    gmailSenderLocked = signal(false);

    /** Reference to the currently active provider component */
    activeProviderComponent = signal<IEmailProviderComponent | null>(null);

    /** Cached provider form data so switching back restores previous values */
    providerFormCache: Partial<Record<EmailProvider, any>> = {};

    /** Subscription to the active provider's form changes; cleaned up on provider switch */
    private providerFormSub: Subscription | null = null;

    ngOnInit(): void {
        void this.siteBrand.load();
        this.initForm();
        this.setupFormChangeListener();
        this.loadSettings();
    }

    private initForm(): void {
        this.emailForm = this.fb.group({
            isEnabled: [false],
            activeProvider: ['smtp'],
            senderEmail: ['', [Validators.email]],
            senderName: [''],
            replyToEmail: ['', Validators.email],
            bccEmail: ['', [Validators.email]],
            rateLimit: this.fb.group({
                maxEmails: [1, [Validators.required, Validators.min(1)]],
                interval: ['second'],
            }),
            providerRateLimits: this.fb.group({
                smtp: this.fb.group({
                    perSecond: [1, [Validators.required, Validators.min(1)]],
                    perHour: [null as number | null],
                    perDay: [null as number | null],
                }),
                gmail: this.fb.group({
                    perSecond: [1, [Validators.required, Validators.min(1)]],
                    perHour: [null as number | null],
                    perDay: [500],
                }),
                resend: this.fb.group({
                    perSecond: [2, [Validators.required, Validators.min(1)]],
                    perHour: [null as number | null],
                    perDay: [100],
                }),
            }),
            autoPurge: this.fb.group({
                enabled: [true],
                retentionDays: [60, [Validators.required, Validators.min(1), Validators.max(365)]],
            }),
            features: this.fb.group({
                waitlistEmails: [DEFAULT_EMAIL_FEATURES.waitlistEmails],
                authEmails: [DEFAULT_EMAIL_FEATURES.authEmails],
                paymentEmails: [DEFAULT_EMAIL_FEATURES.paymentEmails],
                notificationEmails: [DEFAULT_EMAIL_FEATURES.notificationEmails],
                broadcasts: [DEFAULT_EMAIL_FEATURES.broadcasts],
                drips: [DEFAULT_EMAIL_FEATURES.drips],
                adminAlerts: [DEFAULT_EMAIL_FEATURES.adminAlerts],
                appEmails: [DEFAULT_EMAIL_FEATURES.appEmails],
            }),
            requireSignupVerification: [false],
            showResetLinks: [false],
            trackingPixelUrl: [''],
            liveUrl: ['', (control: AbstractControl) => (siteAddress(control.value) === null ? { siteAddress: true } : null)],
        });
    }

    /** The features FormGroup: used by the template's toggle rows. */
    get featuresGroup(): FormGroup {
        return this.emailForm.get('features') as FormGroup;
    }

    private setupFormChangeListener(): void {
        this.emailForm.valueChanges
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(() => {
                this.senderValue.set(this.emailForm.get('senderName')?.value ?? '');
                this.addressValue.set(this.emailForm.get('liveUrl')?.value ?? '');
                if (this.testPassed()) {
                    this.testPassed.set(false);
                }
            });
    }

    loadSettings(): void {
        this.isLoading.set(true);
        this.loadError.set(false);
        this.emailSettingService.getEmailSettings().subscribe({
            next: (settings) => {
                // Migrate legacy rateLimit to providerRateLimits if needed
                if (!settings.providerRateLimits && settings.rateLimit) {
                    const legacy = settings.rateLimit;
                    const perSecond = legacy.interval === 'second' ? legacy.maxEmails
                        : legacy.interval === 'minute' ? Math.max(1, Math.round(legacy.maxEmails / 60))
                        : 1;
                    const provider = settings.activeProvider || 'smtp';
                    settings.providerRateLimits = {
                        ...PROVIDER_DEFAULT_LIMITS,
                        [provider]: { ...PROVIDER_DEFAULT_LIMITS[provider], perSecond },
                    };
                }

                // Seed provider form cache from settings
                this.providerFormCache = {
                    smtp: settings.smtp,
                    gmail: settings.gmail,
                    resend: settings.resend,
                };

                // Patch shared form fields (provider sub-groups are no longer in the form)
                this.emailForm.patchValue({
                    isEnabled: settings.isEnabled,
                    activeProvider: settings.activeProvider,
                    senderEmail: settings.senderEmail,
                    senderName: settings.senderName,
                    replyToEmail: settings.replyToEmail,
                    bccEmail: settings.bccEmail,
                    rateLimit: settings.rateLimit,
                    providerRateLimits: settings.providerRateLimits,
                    autoPurge: settings.autoPurge,
                    features: { ...DEFAULT_EMAIL_FEATURES, ...(settings.features || {}) },
                    requireSignupVerification: settings.requireSignupVerification ?? false,
                    showResetLinks: settings.showResetLinks === true,
                    trackingPixelUrl: settings.trackingPixelUrl ?? '',
                    liveUrl: settings.liveUrl ?? '',
                });

                this.savedAddress = settings.liveUrl ?? '';
                this.emailEnabled.set(settings.isEnabled);

                // Set Gmail lock if Gmail is the active provider
                if (settings.activeProvider === 'gmail') {
                    this.gmailSenderLocked.set(true);
                }

                this.emailForm.markAsPristine();
                this.isLoading.set(false);
            },
            error: (error) => {
                console.error('Failed to load email settings:', error);
                this.loadError.set(true);
                this.isLoading.set(false);
            },
        });
    }

    getSelectedProvider() {
        const activeProvider = this.emailForm?.get('activeProvider')?.value || 'smtp';
        return this.providers.find(p => p.id === activeProvider) || this.providers[0];
    }

    getActiveProviderRateLimitGroup(): FormGroup {
        if (!this.emailForm) {
            return this.fb.group({
                perSecond: [1, [Validators.required, Validators.min(1)]],
                perHour: [null as number | null],
                perDay: [null as number | null],
            });
        }
        const rawProvider = this.emailForm.get('activeProvider')?.value;
        const provider = (rawProvider === 'smtp' || rawProvider === 'gmail' || rawProvider === 'resend')
            ? rawProvider
            : 'smtp';
        const group = this.emailForm.get(`providerRateLimits.${provider}`);
        return (group || this.emailForm.get('providerRateLimits.smtp')) as FormGroup;
    }

    /** Get initial data for a provider component (from cache) */
    getProviderData(providerId: EmailProvider): any {
        return this.providerFormCache[providerId];
    }

    /** Called by each provider component when it mounts */
    onProviderComponentReady(component: IEmailProviderComponent): void {
        this.activeProviderComponent.set(component);

        // Clean up previous provider's subscription before creating a new one
        this.providerFormSub?.unsubscribe();
        this.providerFormSub = component.formGroup.valueChanges.subscribe(() => {
            if (this.testPassed()) {
                this.testPassed.set(false);
            }
            this.emailForm.markAsDirty();
        });
    }

    /** Take the name the sender field offers. */
    useSuggestedSender(): void {
        const sender = this.emailForm.get('senderName');
        sender?.setValue(this.senderSuggestion());
        sender?.markAsDirty();
        this.emailForm.markAsDirty();
    }

    /** Take the address the site address field offers. */
    useSuggestedAddress(): void {
        this.emailForm.patchValue({ liveUrl: this.addressSuggestion() });
        this.emailForm.markAsDirty();
    }

    /** Called by Gmail provider when the user email field changes */
    onGmailUserChanged(email: string): void {
        this.emailForm.patchValue({ senderEmail: email });
    }

    selectProvider(providerId: EmailProvider): void {
        // Cache current provider's form data before switching
        const currentProvider = this.emailForm.get('activeProvider')?.value as EmailProvider;
        const currentComponent = this.activeProviderComponent();
        if (currentComponent) {
            this.providerFormCache[currentProvider] = currentComponent.formGroup.value;
        }

        this.emailForm.patchValue({ activeProvider: providerId });
        this.emailForm.markAsDirty();
        this.testPassed.set(false);
        if (!this.emailEnabled()) this.enableOnSave.set(true);
        this.activeProviderComponent.set(null);

        // Handle Gmail sender email lock
        this.gmailSenderLocked.set(providerId === 'gmail');
        if (providerId !== 'gmail') {
            // Unlock sender email - don't clear it, just make it editable
        }
    }

    /**
     * Reveal the provider configuration form WITHOUT enabling email. Email only
     * becomes enabled once a valid provider is configured (see toggleEmail).
     */
    startConfiguring(): void {
        this.configuring.set(true);
        this.enableOnSave.set(true);
    }

    /** The translation key of one of an email provider's texts (shared with onboarding's email step). */
    providerKey(id: IEmailProviderInfo['id'], text: 'name' | 'description' | 'free_tier'): TranslationKey {
        return `admin.onboarding.email.providers.${id}.${text}` as TranslationKey;
    }

    /** The translation key of an email type's name or line. */
    featureKey(key: string, text: 'label' | 'description'): TranslationKey {
        return `admin.settings.email.types.${key}.${text}` as TranslationKey;
    }

    toggleEmail(enabled: boolean): void {
        // Invariant: email cannot be enabled unless a valid provider is configured.
        if (enabled && !this.isProviderConfigValid()) {
            this.notify.warning('admin.settings.email.need_provider');
            this.emailEnabled.set(false);
            this.emailForm.patchValue({ isEnabled: false });
            this.configuring.set(true); // keep the form open so they can finish configuring
            return;
        }
        this.enableOnSave.set(false);
        this.emailEnabled.set(enabled);
        this.emailForm.patchValue({ isEnabled: enabled });
        this.emailForm.markAsDirty();
        this.onSubmit(true);
    }

    isProviderConfigValid(): boolean {
        return this.activeProviderComponent()?.isConfigValid() ?? false;
    }

    /** True when the simulated Debug Provider is selected: it needs no connection test. */
    isDebugProvider(): boolean {
        return this.emailForm.get('activeProvider')?.value === 'debug_log';
    }

    /**
     * Persist a Features / verification toggle change immediately.
     * These are independent of provider-connection testing, so we save directly
     * (type=true bypasses the "test connection first" gate).
     */
    onFeatureToggleChange(): void {
        this.emailForm.markAsDirty();
        this.onSubmit(true);
    }

    /** Build the full IEmailSettings object from shared form + all provider caches */
    private buildSettings(): IEmailSettings {
        // Cache the active provider's current data
        const activeProvider = this.emailForm.get('activeProvider')?.value as EmailProvider;
        const activeComponent = this.activeProviderComponent();
        if (activeComponent) {
            this.providerFormCache[activeProvider] = activeComponent.formGroup.value;
        }

        return {
            ...this.emailForm.value,
            // Never saved blank: an email's From line needs a name, and the field offers this one.
            senderName: this.emailForm.value.senderName?.trim() || this.siteBrand.name(),
            // A switch saved while the address is half typed keeps the one that was there.
            liveUrl: siteAddress(this.emailForm.value.liveUrl) ?? this.savedAddress,
            smtp: this.providerFormCache['smtp'] ?? {},
            gmail: this.providerFormCache['gmail'] ?? {},
            resend: this.providerFormCache['resend'] ?? {},
        };
    }

    async onSubmit(type?: boolean): Promise<void> {
        // Enforce the invariant on every persist (defence-in-depth alongside
        // toggleEmail): never store isEnabled=true without a valid provider config.
        if (this.emailForm.get('isEnabled')?.value && !this.isProviderConfigValid()) {
            this.emailForm.patchValue({ isEnabled: false });
            this.emailEnabled.set(false);
        }

        if (!type && this.emailForm.get('liveUrl')?.invalid) {
            this.emailForm.get('liveUrl')?.markAsTouched();
            this.notify.warning('admin.settings.email.site_address_invalid');
            return;
        }

        // The simulated Debug Provider has no connection to test: never gate its save.
        if (!this.testPassed() && !type && !this.isDebugProvider()) {
            this.notify.warning('admin.settings.email.test_first');
            return;
        }

        // Save with a provider chosen turns email on (never for the toggle and
        // feature-switch saves, which pass `type`). Only reached once the test gate
        // above has passed and the provider is valid, so a save that returns early
        // never leaves the page showing email on.
        const turnsOn = !type && this.enableOnSave() && !this.emailForm.get('isEnabled')?.value
            && this.isProviderConfigValid();
        if (turnsOn) {
            this.emailForm.patchValue({ isEnabled: true });
            this.emailEnabled.set(true);
        }

        this.isSaving.set(true);
        try {
            const settings: IEmailSettings = this.buildSettings();
            await this.emailSettingService.saveEmailSettings(settings);
            this.savedAddress = settings.liveUrl ?? '';
            this.enableOnSave.set(false);
            this.notify.success(turnsOn ? 'admin.settings.email.saved_on' : 'common.messages.saved');
            this.emailForm.markAsPristine();
        } catch (error) {
            console.error('Failed to save email settings:', error);
            if (turnsOn) {
                this.emailForm.patchValue({ isEnabled: false });
                this.emailEnabled.set(false);
            }
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    async testConnection(): Promise<void> {
        if (!this.isProviderConfigValid()) {
            this.notify.warning('admin.settings.email.fill_provider');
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
            const settings: IEmailSettings = this.buildSettings();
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
                this.notify.success('admin.settings.email.test_sent');
            } else {
                // The provider's own words (an SMTP reply, say) stay in the console.
                console.error('Connection test failed:', result.message);
                this.notify.error('admin.settings.email.test_failed');
            }
        } catch (error) {
            console.error('Connection test failed:', error);
            this.notify.error('admin.settings.email.test_failed');
        } finally {
            this.isTesting.set(false);
        }
    }
}
