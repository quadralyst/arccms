/**
 * What a signed-in person still has to do (specs/usernames-terms-dark-spec.md, U-D4, T-D3, T-D4),
 * and dark mode's rules (D-D1 to D-D4).
 */
import { describe, it, expect } from 'vitest';
import { GOOGLE_TERMS_WINDOW_MS, needsSignUpTerms, needsTermsUpdate, needsUsername } from './continue-step';
import { readAppearance, themeFor, THEME_START_SCRIPT, APPEARANCE_KEY } from '../theme/theme';
import { termsPopupAllowedAt } from '../terms/terms-update.component';

describe('needsUsername', () => {
    it('asks only while usernames are required, of people without one', () => {
        expect(needsUsername({ username: '' }, 'required')).toBe(true);
        expect(needsUsername({ username: 'ann' }, 'required')).toBe(false);
        expect(needsUsername({}, 'optional')).toBe(false);
        expect(needsUsername({}, 'off')).toBe(false);
        expect(needsUsername(null, 'required')).toBe(false);
    });

    it('never asks a locked app account or a blocked one', () => {
        expect(needsUsername({ by: 'app' }, 'required')).toBe(false);
        expect(needsUsername({ by: 'app', selfService: true }, 'required')).toBe(true);
        expect(needsUsername({ isActive: false }, 'required')).toBe(false);
    });

    it('never asks an admin, so the setup wizard\'s first admin signs in with their email', () => {
        expect(needsUsername({ role: 'admin' }, 'required')).toBe(false);
        expect(needsUsername({ role: 'admin', username: '' }, 'required')).toBe(false);
        expect(needsUsername({ role: 'user' }, 'required')).toBe(true);
    });
});

describe('needsSignUpTerms', () => {
    const now = Date.UTC(2026, 11, 1);
    const settings = { termsVersion: 'v2' };
    it('asks a new Google account with no version accepted', () => {
        expect(needsSignUpTerms({ by: 'google' }, settings, true, now)).toBe(true);
        expect(needsSignUpTerms({ by: 'google', createdAt: new Date(now - 1000) }, settings, false, now)).toBe(true);
        expect(needsSignUpTerms({ by: 'google', createdAt: new Date(now - GOOGLE_TERMS_WINDOW_MS - 1) }, settings, false, now)).toBe(false);
    });

    it('asks nothing without a version, of email sign-ups, or once accepted', () => {
        expect(needsSignUpTerms({ by: 'google' }, {}, true, now)).toBe(false);
        expect(needsSignUpTerms({ by: 'email' }, settings, true, now)).toBe(false);
        expect(needsSignUpTerms({ by: 'google', termsAccepted: { version: 'v1' } }, settings, true, now)).toBe(false);
    });
});

describe('needsTermsUpdate', () => {
    it('asks again only when the admin said so, and the version differs', () => {
        const ask = { termsVersion: 'v2', termsAskExisting: true };
        expect(needsTermsUpdate({ termsAccepted: { version: 'v1' } }, ask)).toBe(true);
        expect(needsTermsUpdate({}, ask)).toBe(true);
        expect(needsTermsUpdate({ termsAccepted: { version: 'v2' } }, ask)).toBe(false);
        expect(needsTermsUpdate({ termsAccepted: { version: 'v1' } }, { termsVersion: 'v2' })).toBe(false);
        expect(needsTermsUpdate({ by: 'app' }, ask)).toBe(false);
        expect(needsTermsUpdate({ isActive: false }, ask)).toBe(false);
    });

    it('never shows in the admin area or on sign-in', () => {
        expect(termsPopupAllowedAt('/user/dashboard')).toBe(true);
        expect(termsPopupAllowedAt('/')).toBe(true);
        expect(termsPopupAllowedAt('/admin/users')).toBe(false);
        expect(termsPopupAllowedAt('/signup?redirect=/x')).toBe(false);
        expect(termsPopupAllowedAt('/onboarding')).toBe(false);
        expect(termsPopupAllowedAt('/administrator-notes')).toBe(true);
    });
});

describe('dark mode', () => {
    it('reads a choice, and the theme it shows', () => {
        expect(readAppearance('dark')).toBe('dark');
        expect(readAppearance('nonsense')).toBe('system');
        expect(themeFor('system', true)).toBe('dark');
        expect(themeFor('system', false)).toBe('light');
        expect(themeFor('light', true)).toBe('light');
    });

    it('the start script sets the same attributes from the same key', () => {
        document.documentElement.removeAttribute('data-arc-theme');
        localStorage.setItem(APPEARANCE_KEY, 'dark');
        new Function(THEME_START_SCRIPT)();
        expect(document.documentElement.getAttribute('data-arc-theme')).toBe('dark');
        expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
        localStorage.removeItem(APPEARANCE_KEY);
        document.documentElement.removeAttribute('data-arc-theme');
        document.documentElement.removeAttribute('data-bs-theme');
        document.documentElement.style.colorScheme = '';
    });
});
