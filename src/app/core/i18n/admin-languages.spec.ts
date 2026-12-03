/**
 * The admin languages an app keeps (src/custom/admin-languages.ts,
 * docs/app/admin-languages.html): all of Arc CMS's for an empty list, only English
 * for ['en'], and a mistake stops the build with the reason.
 */
import { describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';

import { AdminLanguageError, ARC_ADMIN_LANGUAGES, resolveAdminLanguages } from './admin-languages';

// The test setup has loaded admin-languages.ts already (with the shipped, empty list),
// so the app's choice needs a fresh copy of it and of what reads it.
vi.doMock('../../../custom/admin-languages', () => ({ CUSTOM_ADMIN_LANGUAGES: ['en'] }));
vi.resetModules();
const { ADMIN_LANGUAGE_CACHE_KEY, ADMIN_LANGUAGE_CODES, ADMIN_LANGUAGES, cachedAdminLanguage, isAdminLanguage } = await import('./admin-languages');
const { AdminLanguagePickerComponent } = await import('../../../shared/components/admin-language-picker/admin-language-picker.component');
const { AdminLanguageService } = await import('./admin-language.service');
const { LanguageAreaService } = await import('./member-language.service');

describe('resolveAdminLanguages', () => {
    it('keeps every language Arc CMS ships for an empty or missing list', () => {
        expect(resolveAdminLanguages([])).toEqual([...ARC_ADMIN_LANGUAGES]);
        expect(resolveAdminLanguages(undefined).map((l) => l.code)).toEqual(['en', 'hi']);
    });

    it("keeps only the app's, in Arc CMS's order", () => {
        expect(resolveAdminLanguages(['en']).map((l) => l.code)).toEqual(['en']);
        expect(resolveAdminLanguages(['hi', 'en']).map((l) => l.code)).toEqual(['en', 'hi']);
    });

    it('refuses a language Arc CMS has no admin translation for, naming the ones it has', () => {
        expect(() => resolveAdminLanguages(['en', 'de'])).toThrow(AdminLanguageError);
        expect(() => resolveAdminLanguages(['en', 'de'])).toThrow(/no admin translation for "de"\. Admin languages: en, hi/);
    });

    it('refuses a list without English, which fills what a translation lacks', () => {
        expect(() => resolveAdminLanguages(['hi'])).toThrow(/keep 'en' in the list/);
    });

    it('refuses something that is not a list', () => {
        expect(() => resolveAdminLanguages('en' as never)).toThrow(/must be a list/);
    });
});

describe("an app that keeps English only (CUSTOM_ADMIN_LANGUAGES: ['en'])", () => {
    it('has English as its only admin language', () => {
        expect(ADMIN_LANGUAGES.map((l) => l.code)).toEqual(['en']);
        expect(ADMIN_LANGUAGE_CODES).toEqual(['en']);
        expect(isAdminLanguage('hi')).toBe(false);
    });

    it('opens in English for an admin who had chosen Hindi on this device', () => {
        localStorage.setItem(ADMIN_LANGUAGE_CACHE_KEY, 'hi');
        expect(cachedAdminLanguage()).toBe('en');
        localStorage.removeItem(ADMIN_LANGUAGE_CACHE_KEY);
    });

    it('shows no language picker', () => {
        TestBed.configureTestingModule({
            imports: [AdminLanguagePickerComponent],
            providers: [
                { provide: AdminLanguageService, useValue: { languages: ADMIN_LANGUAGES, activeLang: signal('en'), use: vi.fn() } },
                { provide: LanguageAreaService, useValue: { inAdmin: signal(true) } },
            ],
        });
        const fixture = TestBed.createComponent(AdminLanguagePickerComponent);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.lang-btn')).toBeNull();
    });
});
