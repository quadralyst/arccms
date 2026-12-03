/**
 * Profile Page Component
 *
 * Displays and manages user profile information.
 * Allows users to update their photo, name and password. Email, phone and
 * Google are managed in the Sign-in methods card (sign-in-methods.component.ts).
 * A locked app account (docs/app/app-accounts.html) sees all of it read-only:
 * no photo or name change, no sign-in methods, no password, no delete.
 */

import { RouteMeta } from '@analogjs/router';
import { ChangeDetectionStrategy, Component, Injector, computed, inject, signal, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatDialog } from '@angular/material/dialog';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { AuthState } from '../auth.store';
import MediaManagerComponent from '../../admin/(media)/media.page';
import { mediaPickerDialogConfig } from '../../admin/(media)/media-picker-dialog';
import { FileUploadService } from '../../../../shared/services/file-upload.service';
import { readSignInError, SignInService } from '../sign-in.service';
import { FreshCodeService } from '../../../core/sign-in/fresh-code.service';
import { ConfirmationPopupComponent } from '../../../../shared/components/confirmation-popup/confirmation-popup.component';
import { firstValueFrom } from 'rxjs';
import { SignInMethodsComponent } from './sign-in-methods.component';
import { TranslocoPipe } from '@jsverse/transloco';
import { injectLiveText, type Say } from '../../../core/i18n/live-text';
import { isLockedAppAccount } from '../../../core/app-accounts/app-account-lock';
import { newPasswordValidator, passwordProblemOf } from '../../../../shared/utils/password-validator';
import { minPasswordLength } from '../../../../shared/utils/password-rule';
import { SIGN_IN_STRENGTH } from '../../../core/sign-in/sign-in-strength';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { ArcZones } from '../../../core/time/arc-zones.service';
import { ZonePickerComponent } from '../../../../shared/components/zone-picker/zone-picker.component';
import { readStoredSignInSettings, UserSettingService } from '../../admin/(settings)/user-setting/user-setting.service';
import { emailPinOn } from '../../admin/(settings)/user-setting/user-setting.model';
import { OWN_ACCOUNT } from '../../../core/sign-in/own-account';
import { SIGN_IN_USERNAMES } from '../../../core/sign-in/sign-in-strength';
import { UsernameInputComponent } from '../../../../shared/components/username-input/username-input.component';
import { ThemeService } from '../../../core/theme/theme.service';
import { readAppearance } from '../../../core/theme/theme';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';

/** The fresh code's purpose for deleting your own account (functions/src/auth/freshCode.ts). */
export const DELETE_ACCOUNT_PURPOSE = 'delete-account';

export const routeMeta: RouteMeta = {
  title: 'Profile',
  data: { titleKey: 'member.titles.profile' },
};

@Component({
  selector: 'arc-profile',
  standalone: true,
  imports: [ReactiveFormsModule, TranslocoPipe, SignInMethodsComponent, ZonePickerComponent, UsernameInputComponent, ArcTimePipe],
  templateUrl: './profile.page.html',
  styleUrls: ['./profile.page.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class ProfileComponent extends BaseComponent {
  authStore = inject(AuthState);
  private dialog = inject(MatDialog);
  private fileUpload = inject(FileUploadService);
  private signIn = inject(SignInService);
  /** The person's own time zone, kept on this device (docs/app/clock-and-zones.html). */
  zones = inject(ArcZones);

  /** Light, dark or the device's, while the app has dark mode. */
  theme = inject(ThemeService);
  /** Usernames are on (src/custom/sign-in.ts), and may be left empty while optional. */
  readonly usernamesOn = SIGN_IN_USERNAMES.mode !== 'off';
  readonly usernameOptional = SIGN_IN_USERNAMES.mode === 'optional';
  isEditingUsername = signal(false);
  isSavingUsername = signal(false);
  usernameDraft = signal('');
  private usernameBox = viewChild<UsernameInputComponent>('usernameBox');

  // Section editing states
  isEditingName = signal(false);
  isChangingPassword = signal(false);

  // Feedback, in the page's language when it changes (core/i18n/live-text.ts)
  errorMsg = injectLiveText();
  successMsg = injectLiveText();

  // Per-section loading
  isSavingName = signal(false);
  isSavingPassword = signal(false);

  // Password visibility toggles
  showCurrentPassword = signal(false);
  showNewPassword = signal(false);
  showConfirmPassword = signal(false);

  // Form controls
  nameControl = new FormControl('', [Validators.required, Validators.maxLength(50)]);

  passwordForm = new FormGroup({
    currentPassword: new FormControl('', [Validators.required]),
    // Not too easy to guess, nor the person's own name or email (F22).
    newPassword: new FormControl('', [Validators.required, newPasswordValidator(() => ({ email: this.currentUser()?.email, name: this.currentUser()?.name }))]),
    confirmPassword: new FormControl('', [Validators.required]),
  });

  currentUser = computed(() => this.authStore.currentUser());

  /** The shortest new password, for the messages that say it (src/custom/sign-in.ts). */
  readonly passwordMin = { min: minPasswordLength(SIGN_IN_STRENGTH) };

  /** Why the new password was refused, for its message. */
  newPasswordErrorKey(): TranslationKey {
    return `member.auth.password_error.${passwordProblemOf(this.passwordForm.get('newPassword')) ?? 'short'}` as TranslationKey;
  }

  /** An app account its app manages: everything here is read-only (the server refuses changes too). */
  locked = computed(() => isLockedAppAccount(this.currentUser()));
  /** When the password last changed; null until the server has written it (a pending write reads as null). */
  passwordChangedAt = computed(() => this.currentUser()?.passwordChangedAt ?? null);

  /** Only an admin's own profile names the role: a member's says nothing about roles or status (RF6 6.10). */
  isAdmin(): boolean {
    return this.currentUser()?.role === 'admin';
  }

  /**
   * The site signs email accounts in with a PIN (specs/sign-in-pin-spec.md). Firebase keeps
   * the email's password entry on an account whose password was taken off, so the browser
   * cannot tell; the rule is the server's (emailPinRules.ts keepsPassword).
   */
  private readonly emailPin = signal(emailPinOn(readStoredSignInSettings()));
  private readonly userSettings = inject(UserSettingService);

  /**
   * Only accounts that sign in with email and password can change a password. While the
   * site uses email PINs, a member's account (not an admin's, nor a login another app owns
   * or shares) has no password to change: it signs in with its PIN.
   */
  hasPassword(): boolean {
    const user = this.currentUser() as { role?: string; authOwner?: string } | null | undefined;
    const ownLogin = !user?.authOwner || user.authOwner === 'arccms';
    if (this.emailPin() && user?.role !== 'admin' && ownLogin) return false;
    return this.signIn.hasPassword();
  }

  get hasPasswordMismatch(): boolean {
    const newPw = this.passwordForm.get('newPassword')?.value;
    const confirmPw = this.passwordForm.get('confirmPassword')?.value;
    return !!(newPw && confirmPw && newPw !== confirmPw && this.passwordForm.get('confirmPassword')?.touched);
  }

  /**
   * The site's sign-in settings are in. The cards below depend on them (the phone and Google
   * rows of Sign-in methods, whether there is a password to change), so the page draws them
   * all at once when they are, and a placeholder until then. Drawn as each one learned its
   * part, they arrived one after another and pushed each other down. With a copy kept in this
   * browser there is nothing to wait for. Without one, a failed read or no answer in 5 seconds
   * ends the wait too, and the page opens with what it knows.
   */
  readonly settingsReady = signal(readStoredSignInSettings() !== null);

  constructor() {
    super();
    this.userSettings.readSettings().then(
      (settings) => {
        this.emailPin.set(emailPinOn(settings));
        this.settingsReady.set(true);
      },
      () => this.settingsReady.set(true),
    );
    if (!this.settingsReady()) setTimeout(() => this.settingsReady.set(true), 5000);
  }

  editUsername(): void {
    this.usernameDraft.set(this.currentUser()?.username ?? '');
    this.isEditingUsername.set(true);
  }

  /** Save the username: the same check as sign-up, then the record is read again. */
  async saveUsername(): Promise<void> {
    const box = this.usernameBox();
    if (!box || this.isSavingUsername()) return;
    if (!(await box.ready())) return;
    this.clearMessages();
    this.isSavingUsername.set(true);
    try {
      await this.signIn.setUsername(box.name());
      await this.authStore.refreshCurrentUser();
      this.isEditingUsername.set(false);
      this.successMsg.set(() => this.t('member.profile.username_saved'));
    } catch (err) {
      this.errorMsg.set(readSignInError(err).say);
    } finally {
      this.isSavingUsername.set(false);
    }
  }

  chooseAppearance(value: string): void {
    void this.theme.choose(readAppearance(value));
  }

  getInitials(name: string): string {
    if (!name || !name.trim()) return '?';
    return name
      .trim()
      .split(' ')
      .filter(Boolean)
      .map((n) => n[0])
      .join('')
      .toUpperCase()
      .substring(0, 2);
  }

  // --- Photo ---

  async onAvatarFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const user = this.currentUser();
    if (!file || !user?.uid) return;

    this.clearMessages();
    try {
      const url = await this.fileUpload.uploadAvatar(user.uid, file);
      await this.authStore.updateUserProfile(user.id, { photo: url });
      if (this.authStore.isSuccess()) {
        this.successMsg.set(() => this.t('member.profile.photo_updated'));
      } else {
        this.errorMsg.set(this.storeError(() => this.t('member.profile.photo_update_failed')));
      }
    } catch (err) {
      this.errorMsg.set(err instanceof Error ? err.message : () => this.t('member.profile.photo_upload_failed'));
    }
  }

  /**
   * Admins pick from the media library. Everyone else uploads a file to their
   * own `avatars/{uid}/` folder: the media library and its storage paths are
   * staff-only in the rules.
   */
  openPhotoSelector(fileInput?: HTMLInputElement): void {
    if (this.locked()) return;
    if (this.currentUser()?.role !== 'admin') {
      fileInput?.click();
      return;
    }
    const dialogRef = this.dialog.open(MediaManagerComponent, mediaPickerDialogConfig({ isDialogOpen: true, title: this.t('member.profile.photo_picker') }));

    dialogRef.afterClosed().subscribe(async (result: { mediaUrl: string; type: string } | null) => {
      if (result?.type === 'submit' && result.mediaUrl) {
        const user = this.currentUser();
        if (!user) return;

        this.clearMessages();
        await this.authStore.updateUserProfile(user.id, { photo: result.mediaUrl });

        if (this.authStore.isSuccess()) {
          this.successMsg.set(() => this.t('member.profile.photo_updated'));
        } else {
          this.errorMsg.set(this.storeError(() => this.t('member.profile.photo_update_failed')));
        }
      }
    });
  }

  async removePhoto(): Promise<void> {
    const user = this.currentUser();
    if (!user) return;

    this.clearMessages();
    await this.authStore.updateUserProfile(user.id, { photo: '' });

    if (this.authStore.isSuccess()) {
      this.successMsg.set(() => this.t('member.profile.photo_removed'));
    } else {
      this.errorMsg.set(this.storeError(() => this.t('member.profile.photo_remove_failed')));
    }
  }

  // --- Name ---

  editName(): void {
    if (this.locked()) return;
    this.isEditingName.set(true);
    this.nameControl.setValue(this.currentUser()?.name || '');
    this.clearMessages();
  }

  cancelEditName(): void {
    this.isEditingName.set(false);
    this.clearMessages();
  }

  async saveName(): Promise<void> {
    if (this.nameControl.invalid) {
      this.errorMsg.set(() => this.t('member.profile.name_invalid_short'));
      return;
    }

    const user = this.currentUser();
    if (!user) return;

    this.isSavingName.set(true);
    this.clearMessages();

    try {
      await this.authStore.updateUserProfile(user.id, {
        name: this.nameControl.value || '',
      });

      if (this.authStore.isSuccess()) {
        this.successMsg.set(() => this.t('member.profile.name_updated'));
        this.isEditingName.set(false);
      } else {
        this.errorMsg.set(this.storeError(() => this.t('member.profile.name_update_failed')));
      }
    } catch (error) {
      this.errorMsg.set(() => this.t('member.profile.name_update_error'));
    } finally {
      this.isSavingName.set(false);
    }
  }

  // --- Password ---

  startChangePassword(): void {
    this.isChangingPassword.set(true);
    this.passwordForm.reset();
    this.clearMessages();
  }

  cancelChangePassword(): void {
    this.isChangingPassword.set(false);
    this.passwordForm.reset();
    this.clearMessages();
  }

  async savePassword(): Promise<void> {
    if (this.passwordForm.invalid) {
      this.passwordForm.markAllAsTouched();
      return;
    }

    if (this.hasPasswordMismatch) {
      this.errorMsg.set(() => this.t('member.profile.passwords_mismatch'));
      return;
    }

    this.isSavingPassword.set(true);
    this.clearMessages();

    try {
      await this.authStore.changePassword({
        currentPassword: this.passwordForm.get('currentPassword')!.value!,
        newPassword: this.passwordForm.get('newPassword')!.value!,
      });

      if (this.authStore.isSuccess()) {
        this.successMsg.set(() => this.t('member.profile.password_changed'));
        this.isChangingPassword.set(false);
        this.passwordForm.reset();
      } else {
        this.errorMsg.set(this.storeError(() => this.t('member.profile.password_change_failed')));
      }
    } catch (error) {
      this.errorMsg.set(() => this.t('member.profile.password_change_error'));
    } finally {
      this.isSavingPassword.set(false);
    }
  }

  // --- Delete account ---

  isDeleting = signal(false);
  /** The server wants a fresh sign-in before deleting: an account with no address or number for a code. */
  deleteNeedsSignIn = signal(false);
  /** Read only when deleting, so the page itself needs neither. */
  private readonly injector = inject(Injector);

  /**
   * Admins are removed by another admin, under Users; a locked app account by its app;
   * nobody here when the app chose selfDelete: false (src/custom/own-account.ts).
   */
  canDeleteAccount(): boolean {
    return OWN_ACCOUNT.selfDelete && this.currentUser()?.role !== 'admin' && !this.locked();
  }

  /** Deletes the account and everything stored under it (docs/app/account-contract.html). */
  async deleteAccount(): Promise<void> {
    const confirmed = await firstValueFrom(this.dialog.open(ConfirmationPopupComponent, {
      width: '400px',
      data: {
        dialogType: this.t('member.profile.delete_title'),
        // A fixed sentence from the translation files, with no user data in it.
        dialogMessage: this.sanitizer.bypassSecurityTrustHtml(this.t('member.profile.delete_confirm_body')),
        btnText: this.t('member.profile.delete_my_account'),
        panelType: 'warn',
      },
    }).afterClosed());
    if (!confirmed) return;

    this.clearMessages();
    this.isDeleting.set(true);
    try {
      try {
        await this.signIn.deleteMyAccount();
      } catch (err) {
        // Signed in more than 10 minutes ago: a code to the person's own email or phone
        // proves it is them, with no sign-out (docs/app/fresh-code.html).
        if (readSignInError(err).reason !== 'fresh-code-required') throw err;
        const proof = await this.injector.get(FreshCodeService).confirm({ purpose: DELETE_ACCOUNT_PURPOSE });
        if (!proof) return;
        await this.signIn.deleteMyAccount(proof);
      }
      await firstValueFrom(this.authStore.logout());
      this.toastService.success(this.t('member.profile.account_deleted'));
      await this.router.navigate(['/'], { replaceUrl: true });
    } catch (err) {
      const error = readSignInError(err);
      this.deleteNeedsSignIn.set(error.reason === 'recent-sign-in');
      this.errorMsg.set(error.say);
    } finally {
      this.isDeleting.set(false);
    }
  }

  /** Sign out, to sign in again before deleting. */
  async signInAgain(): Promise<void> {
    await firstValueFrom(this.authStore.logout());
    await this.router.navigate(['/signup']);
  }

  // --- Utilities ---

  /** What the store says went wrong, else the page's own words. */
  private storeError(otherwise: () => string): Say {
    const error = this.authStore.error();
    return error ? this.authStore.errorSay() ?? error : otherwise;
  }

  clearMessages(): void {
    this.errorMsg.set('');
    this.successMsg.set('');
  }

  goBack(): void {
    this.location.back();
  }
}
