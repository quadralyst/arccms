import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { FormBuilder, FormControl, FormGroup, FormsModule, Validators } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleChange, MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { roleGuard } from '../../../../guards/role.guard';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { UserSettingService } from './user-setting.service';
import { AVAILABLE_ROLES, emailPinOn, IUserSettings, newDeviceCodeOn, phoneSignInOn } from './user-setting.model';
import { roleLabel } from '../../users/user.model';
import { SIGN_IN_FIXED, SIGN_IN_NEW_ACCOUNTS } from '../../../../core/sign-in/sign-in-strength';
import { EmailConfigStatusService } from '../../../../../shared/services/email-config-status.service';
import { PhoneSignInCheck, PhoneSignInCheckService } from './phone-sign-in-check.service';
import { isOn } from '../../../../core/features/features';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';

export const routeMeta: RouteMeta = {
    title: 'Sign-up and roles',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.settings.hub.user.label', allowedRoles: ['admin'] },
};

@Component({
    standalone: true,
    imports: [
        LoaderComponent, CommonModule,
        FormsModule,
        MatCardModule,
        MatIconModule,
        MatSlideToggleModule,
        MatSelectModule,
        MatFormFieldModule,
        MatProgressSpinnerModule,
        MatButtonModule,
        TranslocoPipe, RouterLink],
    templateUrl: './user-setting.page.html',
    styleUrl: './user-setting.page.scss',
})
export default class UserSettingPageComponent extends BaseComponent implements OnInit {
    private userSettingService = inject(UserSettingService);
    private phoneCheckService = inject(PhoneSignInCheckService);
    private emailStatus = inject(EmailConfigStatusService);
    private fb = inject(FormBuilder);
    /** The sign-in choices the app fixed in src/custom/sign-in.ts: shown, not changeable here. */
    readonly fixed = SIGN_IN_FIXED;
    /** The app takes new accounts by mobile number only (src/custom/sign-in.ts): shown, not changeable here. */
    readonly phoneOnly: boolean = SIGN_IN_NEW_ACCOUNTS === 'phone';
    /** Email PIN sign-in sends its codes by email: without email set up it cannot work. */
    readonly emailConfigured = this.emailStatus.isEmailConfigured;
    /** What the email sign-in select shows: back to Password when turning PIN on is refused. */
    readonly emailChoice = signal<'password' | 'pin'>('password');

    userSettingsForm!: FormGroup;
    isLoading = signal(true);
    isSaving = signal(false);
    availableRoles = AVAILABLE_ROLES;
    readonly smsOn = isOn('sms');
    isUserSettingEnabled = signal(false);
    userSettings: IUserSettings | null = null;
    /** The last phone sign-in check (null before one ran): the Google Cloud setup and the SMS provider. */
    phoneCheck = signal<PhoneSignInCheck | null>(null);
    checkingPhone = signal(false);
    /** The terms version, its "What has changed" note, and whether to ask members again (T-D1). */
    termsVersion = signal('');
    termsMessage = signal('');
    termsAsk = signal(false);

    ngOnInit(): void {
        this.initForm();
        this.loadSettings();
    }

    private initForm(): void {
        this.userSettingsForm = this.fb.group({
            isSignupEnabled: [false],
            defaultRole: ['', [Validators.required]],
        });
    }

    private loadSettings(): void {
        this.isLoading.set(true);
        this.userSettingService.getSettings().subscribe({
            next: (settings) => {
                this.userSettings = settings;
                this.emailChoice.set(emailPinOn(settings) ? 'pin' : 'password');
                this.isUserSettingEnabled.set(settings.isSignupEnabled);
                this.userSettingsForm.patchValue(settings);
                this.termsVersion.set(settings.termsVersion ?? '');
                this.termsMessage.set(settings.termsMessage ?? '');
                this.termsAsk.set(settings.termsAskExisting === true);
                this.isLoading.set(false);
                // Already on: say now if people cannot finish signing in, not after they try.
                if ((this.smsOn && settings.phoneSignIn) || emailPinOn(settings)) void this.runPhoneCheck();
            },
            error: (error) => {
                console.error('Failed to load user settings:', error);
                this.notify.error('admin.settings.load_failed');
                this.isLoading.set(false);
            },
        });
    }

    async toggleSignup(enabled: boolean): Promise<void> {
        this.isSaving.set(true);
        try {
            const updatedSettings = { ...this.userSettingsForm.value, isSignupEnabled: enabled };
            await this.userSettingService.saveSettings(updatedSettings);
            this.userSettings = { ...(this.userSettings ?? this.userSettingsForm.value), isSignupEnabled: enabled };
            this.notify.success(enabled ? 'admin.settings.user.signups_on' : 'admin.settings.user.signups_off');
        } catch (error) {
            console.error('Failed to update signup setting:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    async changeDefaultRole(role: string): Promise<void> {
        this.isSaving.set(true);
        try {
            const updatedSettings = { ...this.userSettingsForm.value, defaultRole: role };
            await this.userSettingService.saveSettings(updatedSettings);
            this.notify.success('admin.settings.user.default_role_set', { role: this.getRoleLabel(role) });
        } catch (error) {
            console.error('Failed to update default role:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    /**
     * Save the terms version, its note and whether to ask members again. With no version,
     * nothing is recorded and nobody is asked.
     */
    async saveTerms(): Promise<void> {
        const termsVersion = this.termsVersion().trim().slice(0, 40);
        const termsMessage = this.termsMessage().trim().slice(0, 600);
        const termsAskExisting = !!termsVersion && this.termsAsk();
        this.isSaving.set(true);
        try {
            const settings = { ...(this.userSettings ?? {}), ...this.userSettingsForm.value, termsVersion, termsMessage, termsAskExisting } as IUserSettings;
            await this.userSettingService.saveSettings(settings);
            this.userSettings = settings;
            this.termsAsk.set(termsAskExisting);
            this.toastService.openCustomSnackbar(this.t('admin.settings.user.terms_saved'), 'success', 'check_circle');
        } catch (error) {
            console.error('Failed to save the terms:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    /** Phone or Google sign-in on or off; saved on its own, like the other switches. */
    async toggleMethod(key: 'phoneSignIn' | 'googleSignIn', enabled: boolean): Promise<void> {
        this.isSaving.set(true);
        try {
            await this.userSettingService.saveSettings({ ...this.userSettingsForm.value, [key]: enabled });
            this.userSettings = { ...(this.userSettings ?? this.userSettingsForm.value), [key]: enabled };
            this.toastService.openCustomSnackbar(this.t('admin.settings.user.sign_in_saved'), 'success', 'check_circle');
        } catch (error) {
            console.error('Failed to update sign-in methods:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    /**
     * Phone sign-in on or off. Turning it on checks first that the server can sign people in
     * (the Token Creator role on the functions' service account): without it every phone
     * sign-in fails at the last step, so the switch stays off and the page shows the fix.
     * When the check itself cannot run, phone sign-in is turned on anyway, with a warning.
     */
    async togglePhoneSignIn(event: MatSlideToggleChange): Promise<void> {
        if (!event.checked) {
            this.phoneCheck.set(null);
            await this.toggleMethod('phoneSignIn', false);
            return;
        }
        const check = await this.runPhoneCheck();
        if (check && !check.ready) {
            event.source.checked = false;
            this.toastService.openCustomSnackbar(this.t('admin.settings.user.phone_setup_first'), 'error', 'error');
            return;
        }
        if (!check) this.toastService.openCustomSnackbar(this.t('admin.settings.user.phone_check_failed'), 'warning', 'warning');
        await this.toggleMethod('phoneSignIn', true);
    }

    /** Sign-ups are on, yet nobody can make an account: only a number does, and phone sign-in is off. */
    nobodyCanSignUp(): boolean {
        return this.phoneOnly && this.userSettings?.isSignupEnabled !== false && !phoneSignInOn(this.userSettings, this.smsOn);
    }

    /** Whether email accounts sign in with a PIN: the app's choice, else this page's. */
    emailPin(): boolean {
        return emailPinOn(this.userSettings);
    }

    newDeviceCode(): boolean {
        return newDeviceCodeOn(this.userSettings);
    }

    /**
     * Password or PIN for email accounts. A PIN signs in with a token the server makes,
     * as phone sign-in does, so turning it on runs the same check first, and it sends
     * codes by email, so email must be set up. Accounts keep what they have: the switch
     * only decides new sign-ups and whether password accounts are offered a PIN.
     */
    async changeEmailSignIn(value: 'password' | 'pin'): Promise<void> {
        this.emailChoice.set(value);
        if (value === 'pin') {
            const refused = (key: 'admin.settings.user.email_pin_needs_email' | 'admin.settings.user.phone_setup_first') => {
                this.toastService.openCustomSnackbar(this.t(key), 'error', 'error');
                this.emailChoice.set('password');
            };
            if (!this.emailConfigured()) return refused('admin.settings.user.email_pin_needs_email');
            const check = await this.runPhoneCheck();
            if (check && !check.ready) return refused('admin.settings.user.phone_setup_first');
            if (!check) this.toastService.openCustomSnackbar(this.t('admin.settings.user.phone_check_failed'), 'warning', 'warning');
        }
        await this.saveSignInChoice({ emailSignIn: value });
        this.emailChoice.set(this.emailPin() ? 'pin' : 'password');
    }

    async toggleNewDeviceCode(enabled: boolean): Promise<void> {
        await this.saveSignInChoice({ newDeviceCode: enabled });
    }

    private async saveSignInChoice(change: Pick<IUserSettings, 'emailSignIn' | 'newDeviceCode'>): Promise<void> {
        this.isSaving.set(true);
        try {
            await this.userSettingService.saveSettings({ ...this.userSettingsForm.value, ...change });
            this.userSettings = { ...(this.userSettings ?? this.userSettingsForm.value), ...change };
            this.toastService.openCustomSnackbar(this.t('admin.settings.user.sign_in_saved'), 'success', 'check_circle');
        } catch (error) {
            console.error('Failed to update sign-in methods:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    /** Run the check; null when it could not run. */
    async runPhoneCheck(): Promise<PhoneSignInCheck | null> {
        this.checkingPhone.set(true);
        try {
            const check = await this.phoneCheckService.check();
            this.phoneCheck.set(check);
            return check;
        } catch (error) {
            console.error('Phone sign-in check failed:', error);
            return null;
        } finally {
            this.checkingPhone.set(false);
        }
    }

    /** "Check again" after fixing the setup in Google Cloud. */
    async recheckPhone(): Promise<void> {
        const check = await this.runPhoneCheck();
        if (check?.ready) this.toastService.openCustomSnackbar(this.t('admin.settings.user.phone_setup_ready'), 'success', 'check_circle');
    }

    async copyPhoneFix(command: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(command);
            this.toastService.openCustomSnackbar(this.t('admin.settings.user.phone_setup_copied'), 'success', 'check_circle');
        } catch {
            // No clipboard (an insecure origin): the command is on screen to copy by hand.
        }
    }

    getRoleLabel(roleId: string | undefined | null): string {
        if (!roleId) return '';
        return roleLabel(roleId, (key) => this.t(key));
    }

    enableUserSetting(): void {
        this.isUserSettingEnabled.set(true);
        this.userSettingsForm.patchValue({ isSignupEnabled: true });
        this.userSettingsForm.markAsDirty();
    }
}
