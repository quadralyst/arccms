import { ChangeDetectionStrategy, Component, computed, inject, PLATFORM_ID, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom } from 'rxjs';
import { TranslocoPipe } from '@jsverse/transloco';
import { AuthState } from '../../pages/(auth)/auth.store';
import { readSignInError, SignInService } from '../../pages/(auth)/sign-in.service';
import { readStoredSignInSettings, UserSettingService } from '../../pages/admin/(settings)/user-setting/user-setting.service';
import type { IUserSettings } from '../../pages/admin/(settings)/user-setting/user-setting.model';
import { needsTermsUpdate } from '../sign-in/continue-step';
import { SitePagesService } from '../site/site-pages.service';
import { legalNoticeWithPages } from '../../../shared/constants/legal-notice';
import { injectLiveText } from '../i18n/live-text';

/** Pages where the popup never shows: the admin area, and the sign-in and set-up pages. */
export function termsPopupAllowedAt(url: string): boolean {
    const path = url.split(/[?#]/)[0];
    return !/^\/(admin|signup|onboarding)(\/|$)/.test(path);
}

/**
 * New terms (specs/usernames-terms-dark-spec.md, T-D4): when the admin asked members who
 * accepted an earlier version to accept the current one (Settings, Sign-up and roles), a
 * signed-in member whose accepted version differs sees this popup on any page outside the
 * admin area: what has changed, a link to the terms, Accept and continue, or Sign out.
 * Nothing behind it can be used until one of the two. App accounts are never asked.
 */
@Component({
    selector: 'arc-terms-update',
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (shown()) {
        <div class="arc-terms-backdrop">
            <div class="arc-terms-dialog card shadow" role="dialog" aria-modal="true" aria-labelledby="arc-terms-title">
                <div class="card-body p-4">
                    <h2 class="h5 mb-2" id="arc-terms-title">{{ 'member.terms.title' | transloco }}</h2>
                    <p class="text-body-secondary mb-3">{{ 'member.terms.body' | transloco }}</p>
                    @if (message()) {
                    <h3 class="h6 mb-1">{{ 'member.terms.changed' | transloco }}</h3>
                    <p class="arc-terms-message mb-3">{{ message() }}</p>
                    }
                    @if (termsUrl()) {
                    <p class="mb-3"><a [href]="termsUrl()" target="_blank" rel="noopener">{{ 'member.terms.read' | transloco }}</a></p>
                    }
                    @if (error()) {
                    <div class="alert alert-danger py-2" role="alert">{{ error() }}</div>
                    }
                    <button type="button" class="btn btn-primary w-100" [disabled]="saving()" (click)="accept()">
                        {{ 'member.terms.accept' | transloco }}
                        <span [hidden]="!saving()" class="spinner-border spinner-border-sm ms-2" role="status"></span>
                    </button>
                    <div class="text-center mt-2">
                        <button type="button" class="btn btn-link btn-sm" [disabled]="saving()" (click)="signOut()">{{ 'member.terms.sign_out' | transloco }}</button>
                    </div>
                </div>
            </div>
        </div>
        }
    `,
    styles: [`
        .arc-terms-backdrop {
            position: fixed; inset: 0; z-index: 1090; display: flex; align-items: center; justify-content: center;
            padding: 16px; background: rgba(0, 0, 0, 0.5);
        }
        .arc-terms-dialog { width: 100%; max-width: 440px; max-height: calc(100dvh - 32px); overflow: auto; }
        .arc-terms-message { white-space: pre-line; }
    `],
})
export class TermsUpdateComponent {
    private authState = inject(AuthState);
    private signIn = inject(SignInService);
    private userSettings = inject(UserSettingService);
    private router = inject(Router);
    private sitePages = inject(SitePagesService);

    private readonly settings = signal<IUserSettings | null>(null);
    private readonly url = signal('/');
    readonly saving = signal(false);
    readonly error = injectLiveText();

    readonly message = computed(() => this.settings()?.termsMessage?.trim() ?? '');
    readonly termsUrl = computed(() => legalNoticeWithPages(this.sitePages.pages()).termsUrl);
    readonly shown = computed(() =>
        termsPopupAllowedAt(this.url()) && needsTermsUpdate(this.authState.currentUser(), this.settings()));

    constructor() {
        if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
        this.url.set(this.router.url);
        this.router.events.pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed()).subscribe((e) => this.url.set(e.urlAfterRedirects));
        // The browser's copy at once, then the server's: a version set since the last visit asks too.
        this.settings.set(readStoredSignInSettings());
        void this.authState.recordReady().then((record) => {
            if (!record) return;
            void this.userSettings.readSettings().then((s) => this.settings.set(s), () => undefined);
            void this.sitePages.load();
        });
    }

    async accept(): Promise<void> {
        const version = this.settings()?.termsVersion?.trim();
        if (!version || this.saving()) return;
        this.saving.set(true);
        this.error.set('');
        try {
            await this.signIn.acceptTerms(version);
            await this.authState.refreshCurrentUser();
        } catch (err) {
            const failed = readSignInError(err);
            // The version changed meanwhile: read the settings again, so the popup shows the new one.
            if (failed.reason === 'terms-changed') this.settings.set(await this.userSettings.readSettings().catch(() => this.settings()));
            this.error.set(failed.say);
        } finally {
            this.saving.set(false);
        }
    }

    async signOut(): Promise<void> {
        await firstValueFrom(this.authState.logout()).catch(() => undefined);
        void this.router.navigateByUrl('/');
    }
}
