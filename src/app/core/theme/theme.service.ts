import { DOCUMENT, effect, inject, Injectable, PLATFORM_ID, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { isOn } from '../features/features';
import { AuthState } from '../../pages/(auth)/auth.store';
import { APPEARANCE_KEY, readAppearance, themeFor, type Appearance, type Theme } from './theme';

/**
 * Light, dark or the device's look (docs/features/dark-mode.html), while the app has the
 * `dark-mode` feature. The choice is kept on the person's record (`appearance`), so it
 * follows them to their other devices, and in this browser, for the first paint and for
 * pages seen signed out. With the feature off, the page is always light and nothing is set.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
    private document = inject(DOCUMENT);
    private authState = inject(AuthState);
    private browser = isPlatformBrowser(inject(PLATFORM_ID));
    /** Dark mode is on for this app. */
    readonly enabled = isOn('dark-mode');
    readonly appearance = signal<Appearance>('system');
    readonly theme = signal<Theme>('light');
    private deviceDark = false;

    constructor() {
        if (!this.browser || !this.enabled) return;
        this.appearance.set(readAppearance(this.stored()));
        const query = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
        this.deviceDark = !!query?.matches;
        query?.addEventListener?.('change', (e) => {
            this.deviceDark = e.matches;
            this.apply();
        });
        // A signed-in person's choice on their record wins over this browser's copy.
        effect(() => {
            const chosen = this.authState.currentUser()?.appearance;
            if (chosen) this.use(readAppearance(chosen), false);
        });
        this.apply();
    }

    /** Choose a look: here at once, kept in this browser, and on the record when signed in. */
    async choose(appearance: Appearance): Promise<void> {
        this.use(appearance, true);
        const user = this.authState.currentUser();
        if (user?.id && user.appearance !== appearance) {
            await this.authState.updateUserProfile(user.id, { appearance });
        }
    }

    private use(appearance: Appearance, keep: boolean): void {
        this.appearance.set(appearance);
        if (keep || this.stored() !== appearance) {
            try {
                localStorage.setItem(APPEARANCE_KEY, appearance);
            } catch { /* nothing kept: the record still has it */ }
        }
        this.apply();
    }

    private stored(): string | null {
        try {
            return localStorage.getItem(APPEARANCE_KEY);
        } catch {
            return null;
        }
    }

    private apply(): void {
        const theme = themeFor(this.appearance(), this.deviceDark);
        this.theme.set(theme);
        const root = this.document.documentElement;
        root.setAttribute('data-bs-theme', theme);
        root.setAttribute('data-arc-theme', theme);
        root.style.colorScheme = theme;
    }
}
