/**
 * Waitlist Component
 * 
 * Parent container for the waitlist signup flow.
 * Supports both standalone mode (full page) and child mode (embedded).
 */

import { animate, query, style, transition, trigger } from '@angular/animations';
import { CommonModule } from '@angular/common';
import {
    ChangeDetectorRef,
    Component,
    Input,
    OnInit,
    OnChanges,
    SimpleChanges,
    inject,
    signal,
} from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { BaseComponent } from '../../../shared/components/base/base.component';
import { VisitTracker } from '../../core/visit/visit-tracker';
import { WaitlistService } from './waitlist.service';
import { IWaitlist, StepType, DEFAULT_UI_CONFIG } from './waitlist.model';
import { GaTrackingService } from '../../../shared/services/ga-tracking.service';
import { EmailConfigStatusService } from '../../../shared/services/email-config-status.service';
import type { TranslationKey } from '../../core/i18n/translation-keys';
import { signupErrorKey } from './signup-error';

@Component({
    selector: 'arc-waitlist',
    templateUrl: './waitlist.component.html',
    styleUrls: ['./waitlist.component.scss'],
    standalone: true,
    imports: [CommonModule, ReactiveFormsModule, TranslocoPipe],
    animations: [
        trigger('stepSlider', [
            transition('signup => verify', [
                style({ position: 'relative' }),
                query(':enter', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        transform: 'translateX(100%)',
                        opacity: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(-100%)',
                        opacity: 0,
                    })),
                ], { optional: true }),
                query(':enter', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(0%)',
                        opacity: 1,
                    })),
                ], { optional: true }),
            ]),
            transition('verify => success', [
                style({ position: 'relative' }),
                query(':enter', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        transform: 'translateX(100%)',
                        opacity: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(-100%)',
                        opacity: 0,
                    })),
                ], { optional: true }),
                query(':enter', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(0%)',
                        opacity: 1,
                    })),
                ], { optional: true }),
            ]),
            transition('* => signup', [
                style({ position: 'relative' }),
                query(':enter', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        transform: 'translateX(-100%)',
                        opacity: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(100%)',
                        opacity: 0,
                    })),
                ], { optional: true }),
                query(':enter', [
                    animate('500ms ease-in-out', style({
                        transform: 'translateX(0%)',
                        opacity: 1,
                    })),
                ], { optional: true }),
            ]),
            transition('* => *', [
                style({ position: 'relative' }),
                query(':enter', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                        transform: 'translateY(50px)',
                        opacity: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    style({
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        right: 0,
                    }),
                ], { optional: true }),
                query(':leave', [
                    animate('400ms ease-in-out', style({
                        transform: 'translateY(-50px)',
                        opacity: 0,
                    })),
                ], { optional: true }),
                query(':enter', [
                    animate('400ms ease-in-out', style({
                        transform: 'translateY(0)',
                        opacity: 1,
                    })),
                ], { optional: true }),
            ]),
        ]),
    ],
})
export class WaitlistComponent extends BaseComponent implements OnInit, OnChanges {
    @Input() waitlistIdInput: string | null = null;

    private waitlistService = inject(WaitlistService);
    private fb = inject(FormBuilder);
    private route = inject(ActivatedRoute);
    private cdr = inject(ChangeDetectorRef);
    private gaTracking = inject(GaTrackingService);
    private emailConfigService = inject(EmailConfigStatusService);
    private visitTracker = inject(VisitTracker);

    // Form properties
    signupForm!: FormGroup;
    otpForm!: FormGroup;

    // State management
    currentStep: StepType = 'signup';
    loading = false;
    /**
     * What went wrong, as a translation key in the member's language (signup-error.ts),
     * never the server's English. Shown under the form on the step it happened in.
     */
    error: TranslationKey | '' = '';
    /** A good-news line on the code step, such as "New code sent". */
    notice: TranslationKey | '' = '';
    childLoaded = false;

    // Waitlist properties
    currentWaitlistId: string | null = null;
    theme = 'light';
    title = DEFAULT_UI_CONFIG.title;
    description = DEFAULT_UI_CONFIG.description;
    buttonText = DEFAULT_UI_CONFIG.buttonText;
    totalSignups = 0;

    // User data
    userData: { email?: string; firstName?: string } = {};
    /** What joinForm gave for this signup: the later steps take it. Never a member id. */
    ticket = '';

    waitlist = signal<IWaitlist | null>(null);

    get isUsedAsChild(): boolean {
        return !!this.waitlistIdInput;
    }

    get isStandalone(): boolean {
        return !this.waitlistIdInput;
    }

    ngOnInit(): void {
        this.initializeForms();
        this.determineWaitlistId();
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['waitlistIdInput']) {
            this.determineWaitlistId();
        }
    }

    private initializeForms(): void {
        this.signupForm = this.fb.group({
            firstName: ['', Validators.required],
            email: ['', [Validators.required, Validators.email]],
        });

        this.otpForm = this.fb.group({
            otpCode: ['', [Validators.required, Validators.minLength(6), Validators.maxLength(6)]],
        });
    }

    private determineWaitlistId(): void {
        this.route.paramMap.subscribe((params) => {
            const routeWaitlistId = params.get('waitlistId');

            let finalWaitlistId = this.waitlistIdInput || routeWaitlistId;

            if (!finalWaitlistId && this.isStandalone) {
                finalWaitlistId = 'default';
            }

            if (finalWaitlistId && finalWaitlistId !== this.currentWaitlistId) {
                this.currentWaitlistId = finalWaitlistId;
                this.loadWaitlist(finalWaitlistId);
            } else if (!finalWaitlistId) {
                this.error = 'member.signup_form.errors.no_form';
                this.currentStep = 'error';
            }
        });
    }

    async loadWaitlist(waitlistId: string): Promise<void> {
        try {
            // First try to get by ID
            let waitlistData = await this.waitlistService.getWaitlist(waitlistId);

            // If not found by ID, try to get by Slug
            if (!waitlistData) {
                waitlistData = await this.waitlistService.getWaitlistBySlug(waitlistId);
            }

            if (waitlistData) {
                this.currentWaitlistId = waitlistData.id; // Update current ID in case we found it by slug
                this.waitlist.set(waitlistData);
                this.title = waitlistData.uiConfig?.title || this.title;
                this.description = waitlistData.uiConfig?.description || this.description;
                this.buttonText = waitlistData.uiConfig?.buttonText || this.buttonText;
                this.totalSignups = waitlistData.totalSignups || 0;
                // Track waitlist view
                this.gaTracking.trackWaitlistView(waitlistData.id, waitlistData.name);
            } else {
                await this.createDefaultWaitlist(waitlistId);
            }
        } catch (error) {
            console.error('Error loading waitlist:', error);
            // Only show the error screen if the user hasn't already progressed past signup.
            // loadWaitlist() can run concurrently with onSignup() — if it fails after the
            // user has already moved to 'verify' or 'success', don't clobber their step.
            if (this.currentStep === 'signup') {
                this.error = 'member.signup_form.errors.load_failed';
                this.currentStep = 'error';
            }
        }
    }

    private async createDefaultWaitlist(waitlistId: string): Promise<void> {
        try {
            const formattedTitle = waitlistId
                .split('-')
                .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
                .join(' ');

            const data: Partial<IWaitlist> = {
                name: formattedTitle,
                slug: waitlistId,
                description: this.description,
                isActive: true,
                totalSignups: 0,
                uiConfig: {
                    ...DEFAULT_UI_CONFIG,
                    title: formattedTitle,
                },
            };

            // Use createWaitlistWithId to ensure ID matches slug and prevent duplicates
            await this.waitlistService.createWaitlistWithId(waitlistId, data);
            await this.loadWaitlist(waitlistId);
        } catch (error) {
            console.error('Error creating waitlist:', error);
        }
    }

    async onSignupSubmit(): Promise<void> {
        await this.onSignup({});
    }

    /** The first focus in the form: a form start for visit details. */
    onFormStarted(): void {
        this.visitTracker.signupStarted();
    }

    async onSignup(formData: Record<string, unknown>): Promise<void> {
        if (this.signupForm.valid && !this.loading) {
            this.loading = true;
            this.error = '';
            // Track signup submit
            this.gaTracking.trackWaitlistSignupSubmit(this.currentWaitlistId!);

            // A failure keeps the form and what was typed, with a line under it (RF6 6.1).
            let step: 'join' | 'confirm' = 'join';
            try {
                const formValue = this.signupForm.value;
                const { firstName, email } = formValue;

                if (!email) {
                    throw new Error('Email is required');
                }

                if (!this.currentWaitlistId) {
                    throw new Error('Waitlist ID is missing');
                }

                let finalFirstName = firstName;
                if (!finalFirstName || finalFirstName.trim() === '') {
                    finalFirstName = this.waitlistService.getFirstNameFromEmail(email);
                }

                const result = await this.waitlistService.joinWaitlist(this.currentWaitlistId, {
                    ...formData,
                    firstName: finalFirstName.trim(),
                    email: email.trim(),
                    signupMetadata: await this.visitTracker.collect(email.trim()).catch(() => ({})),
                });

                this.userData = { email: email.trim(), firstName: finalFirstName.trim() };
                this.ticket = result.ticket || '';

                // Check if OTP should be skipped (email not configured)
                const shouldSkipOtp = !this.emailConfigService.isEmailConfigured();

                if (shouldSkipOtp) {
                    // Skip OTP: confirm the user immediately
                    step = 'confirm';
                    const confirmation = await this.waitlistService.confirmWithoutOtp(this.currentWaitlistId!, this.ticket);
                    this.finish(!!confirmation.alreadyConfirmed);
                } else {
                    this.notice = '';
                    this.currentStep = 'verify';
                }
            } catch (error) {
                console.error('Error initiating signup:', error);
                this.error = signupErrorKey(error, step);
            } finally {
                this.loading = false;
                this.cdr.detectChanges();
            }
        }
    }

    async onVerifyOtp(): Promise<void> {
        if (this.otpForm.valid && !this.loading) {
            this.loading = true;
            try {
                const { otpCode } = this.otpForm.value;
                const result = await this.waitlistService.verifyAndConfirm(
                    this.currentWaitlistId!,
                    this.ticket,
                    otpCode,
                );

                if (result.success) {
                    this.gaTracking.trackWaitlistOtpVerify(this.currentWaitlistId!, true);
                    this.finish(!!result.alreadyConfirmed);
                } else {
                    // Track failed OTP verification
                    this.gaTracking.trackWaitlistOtpVerify(this.currentWaitlistId!, false);
                    this.gaTracking.trackWaitlistError(
                        this.currentWaitlistId!,
                        'otp_verification_failed',
                        result.message || 'Invalid code'
                    );
                    this.notice = '';
                    this.error = signupErrorKey(result.error, result.failedStep ?? 'verify');
                }
            } catch (error) {
                console.error('Error verifying OTP:', error);
                this.error = signupErrorKey(error, 'confirm');
            } finally {
                this.loading = false;
                this.cdr.detectChanges();
            }
        }
    }

    /** A confirmed signup: a tick and a line, or "already on the list". */
    private finish(alreadyConfirmed: boolean): void {
        if (alreadyConfirmed) {
            this.gaTracking.trackWaitlistExistingUser(this.currentWaitlistId!);
            this.currentStep = 'existing-user';
        } else {
            // No user id goes to analytics: the page holds only the signup's ticket,
            // which must not leave it.
            this.gaTracking.trackWaitlistSignupComplete(this.currentWaitlistId!);
            this.currentStep = 'success';
        }
    }

    async resendOtp(): Promise<void> {
        if (!this.loading) {
            this.loading = true;
            this.error = '';
            this.notice = '';
            try {
                const result = await this.waitlistService.resendVerificationCode(
                    this.currentWaitlistId!,
                    this.ticket,
                );
                if (result.success) this.notice = 'member.signup_form.code_resent';
                else this.error = signupErrorKey(result.error, 'resend');
            } catch (error) {
                console.error('Error resending OTP:', error);
                this.error = signupErrorKey(error, 'resend');
            } finally {
                this.loading = false;
                this.cdr.detectChanges();
            }
        }
    }

    goBack(): void {
        this.currentStep = 'signup';
        this.error = '';
        this.notice = '';
        this.otpForm.reset();
        this.router.navigate([]);
        this.cdr.detectChanges();
    }

    resetToSignup(): void {
        this.currentStep = 'signup';
        this.error = '';
        this.notice = '';
        this.signupForm.reset();
        this.otpForm.reset();
        this.userData = {};
        this.ticket = '';
        this.cdr.detectChanges();
    }

    retry(): void {
        this.error = '';
        this.currentStep = 'signup';
        this.cdr.detectChanges();
    }

    onChildLoaded(): void {
        this.childLoaded = true;
        this.cdr.detectChanges();
    }

    onChildUnloaded(): void {
        this.childLoaded = false;
        this.cdr.detectChanges();
    }
}
