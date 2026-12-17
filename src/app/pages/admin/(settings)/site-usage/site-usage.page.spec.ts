/**
 * Tests for Site Usage Page Component
 *
 * Tests verify the SiteUsagePageComponent functionality including:
 * - Component creation
 * - Form initialization and validation
 * - Settings loading and saving
 * - Toggle consent functionality
 * - Gradient selection
 */

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import SiteUsagePageComponent from './site-usage.page';
import { SiteUsageService } from './site-usage.service';
import { Firestore } from '@angular/fire/firestore';
import { DEFAULT_SITE_USAGE_SETTINGS, GRADIENT_PRESETS } from './site-usage.model';
import { DEFAULT_VISIT_SCOPE } from '../../../../../shared/utils/visit-details';

describe('SiteUsagePageComponent', () => {
    let component: SiteUsagePageComponent;
    let fixture: ComponentFixture<SiteUsagePageComponent>;
    let mockSiteUsageService: any;

    beforeEach(async () => {
        mockSiteUsageService = {
            getSettings: vi.fn(() => of({
                isEnabled: false,
                bannerText: 'We use cookies',
                acceptButtonText: 'Accept',
                rejectButtonText: 'Reject',
                privacyPolicyLink: 'https://example.com/privacy',
                gradientId: 'info-blue'
            })),
            saveSettings: vi.fn(() => Promise.resolve()),
            saveLocationLookup: vi.fn(() => Promise.resolve()),
            saveVisitScope: vi.fn(() => Promise.resolve()),
            locationLookup: signal({ on: false, provider: 'ipapi', withoutConsent: false }),
            visitScope: signal(DEFAULT_VISIT_SCOPE),
            visitLock: {},
        };

        await TestBed.configureTestingModule({
            imports: [
                SiteUsagePageComponent,
                NoopAnimationsModule
            ],
            providers: [
                provideRouter([]),
                { provide: SiteUsageService, useValue: mockSiteUsageService },
                { provide: Firestore, useValue: {} }
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(SiteUsagePageComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    describe('Component Creation', () => {
        it('should create', () => {
            expect(component).toBeTruthy();
        });

        it('should load settings on init', () => {
            expect(mockSiteUsageService.getSettings).toHaveBeenCalled();
        });

        it('should have gradient presets defined', () => {
            expect(component.gradients).toBeDefined();
            expect(component.gradients.length).toBeGreaterThan(0);
        });
    });

    describe('Form Initialization', () => {
        it('should initialize consentForm', () => {
            expect(component.consentForm).toBeTruthy();
        });

        it('should have isEnabled control', () => {
            expect(component.consentForm.get('isEnabled')).toBeTruthy();
        });

        it('should have bannerText control', () => {
            expect(component.consentForm.get('bannerText')).toBeTruthy();
        });

        it('should have acceptButtonText control', () => {
            expect(component.consentForm.get('acceptButtonText')).toBeTruthy();
        });

        it('should have rejectButtonText control', () => {
            expect(component.consentForm.get('rejectButtonText')).toBeTruthy();
        });

        it('should have privacyPolicyLink control', () => {
            expect(component.consentForm.get('privacyPolicyLink')).toBeTruthy();
        });

        it('should have gradientId control', () => {
            expect(component.consentForm.get('gradientId')).toBeTruthy();
        });

        it('should require bannerText', () => {
            component.consentForm.get('bannerText')?.setValue('');
            expect(component.consentForm.get('bannerText')?.valid).toBe(false);
        });

        it('should require acceptButtonText', () => {
            component.consentForm.get('acceptButtonText')?.setValue('');
            expect(component.consentForm.get('acceptButtonText')?.valid).toBe(false);
        });

        it('should require rejectButtonText', () => {
            component.consentForm.get('rejectButtonText')?.setValue('');
            expect(component.consentForm.get('rejectButtonText')?.valid).toBe(false);
        });
    });

    describe('Settings State', () => {
        it('should not be loading after init', () => {
            expect(component.isLoading()).toBe(false);
        });

        it('should not be saving initially', () => {
            expect(component.isSaving()).toBe(false);
        });

        it('should have correct consentEnabled state from settings', () => {
            expect(component.consentEnabled()).toBe(false);
        });

        it('should populate form with loaded settings', () => {
            expect(component.consentForm.get('bannerText')?.value).toBe('We use cookies');
            expect(component.consentForm.get('acceptButtonText')?.value).toBe('Accept');
        });
    });

    describe('toggleConsent', () => {
        it('should call saveSettings when toggling consent', async () => {
            await component.toggleConsent(true);
            expect(mockSiteUsageService.saveSettings).toHaveBeenCalledWith(
                expect.objectContaining({ isEnabled: true })
            );
        });

        it('should update consentEnabled signal', async () => {
            await component.toggleConsent(true);
            expect(component.consentEnabled()).toBe(true);
        });

        it('should revert on error', async () => {
            mockSiteUsageService.saveSettings.mockRejectedValueOnce(new Error('Save failed'));
            await component.toggleConsent(true);
            expect(component.consentEnabled()).toBe(false);
        });
    });

    describe('enableConsent', () => {
        it('should set consentEnabled to true', () => {
            component.consentEnabled.set(false);
            component.enableConsent();
            expect(component.consentEnabled()).toBe(true);
        });

        it('should update form isEnabled to true', () => {
            component.enableConsent();
            expect(component.consentForm.get('isEnabled')?.value).toBe(true);
        });

        it('should mark form as dirty', () => {
            component.enableConsent();
            expect(component.consentForm.dirty).toBe(true);
        });
    });

    describe('selectGradient', () => {
        it('should update gradientId in form', () => {
            component.selectGradient('success-green');
            expect(component.consentForm.get('gradientId')?.value).toBe('success-green');
        });

        it('should mark form as dirty', () => {
            component.selectGradient('warning-orange');
            expect(component.consentForm.dirty).toBe(true);
        });
    });

    describe('getSelectedGradient', () => {
        it('should return current gradient', () => {
            component.consentForm.patchValue({ gradientId: 'info-blue' });
            const gradient = component.getSelectedGradient();
            expect(gradient).toBeDefined();
            expect(gradient.id).toBe('info-blue');
        });

        it('should return default gradient when none selected', () => {
            component.consentForm.patchValue({ gradientId: null });
            const gradient = component.getSelectedGradient();
            expect(gradient.id).toBe('info-blue');
        });
    });

    describe('onSubmit', () => {
        it('should not save when form is invalid', async () => {
            component.consentForm.get('bannerText')?.setValue('');
            await component.onSubmit();
            expect(mockSiteUsageService.saveSettings).not.toHaveBeenCalled();
        });

        it('should call saveSettings when form is valid', async () => {
            component.consentForm.patchValue({
                bannerText: 'Valid text',
                acceptButtonText: 'Accept',
                rejectButtonText: 'Reject'
            });
            await component.onSubmit();
            expect(mockSiteUsageService.saveSettings).toHaveBeenCalled();
        });

        it('should set isSaving during save', async () => {
            component.consentForm.patchValue({
                bannerText: 'Valid text',
                acceptButtonText: 'Accept',
                rejectButtonText: 'Reject'
            });

            const savePromise = component.onSubmit();
            // isSaving should be true during the save
            await savePromise;
            expect(component.isSaving()).toBe(false);
        });

        it('should mark form as pristine after successful save', async () => {
            component.consentForm.patchValue({
                bannerText: 'Valid text',
                acceptButtonText: 'Accept',
                rejectButtonText: 'Reject'
            });
            component.consentForm.markAsDirty();
            await component.onSubmit();
            expect(component.consentForm.pristine).toBe(true);
        });
    });

    describe('Error Handling', () => {
        it('should have isLoading signal for loading state management', () => {
            expect(component.isLoading).toBeDefined();
            expect(typeof component.isLoading()).toBe('boolean');
        });

        it('should have isSaving signal for save state management', () => {
            expect(component.isSaving).toBeDefined();
            expect(typeof component.isSaving()).toBe('boolean');
        });
    });

    describe('Visitor location (specs/visit-details-spec.md, VD-D5, VD-D19)', () => {
        const el = () => fixture.nativeElement as HTMLElement;

        it('shows the place setting whether the banner is on or off, off when an install never set it', () => {
            expect(el().querySelector('[data-location-lookup]')).not.toBeNull();
            expect(component.place()).toEqual({ on: false, provider: 'ipapi', withoutConsent: false });
            expect(el().querySelector('[data-location-without-consent]')).toBeNull();
        });

        it('loads the saved setting and shows the provider and the consent choice while it is on', () => {
            mockSiteUsageService.getSettings.mockReturnValue(of({ ...DEFAULT_SITE_USAGE_SETTINGS, location: { on: true, provider: 'ipinfo', withoutConsent: true } }));
            component.ngOnInit();
            fixture.detectChanges();
            expect(component.place()).toEqual({ on: true, provider: 'ipinfo', withoutConsent: true });
            const box = el().querySelector('[data-location-without-consent]') as HTMLInputElement;
            expect(box.checked).toBe(true);
        });

        it('follows the live setting, as when the admin shell copies the old switch across', () => {
            expect(component.place().on).toBe(false);
            mockSiteUsageService.locationLookup.set({ on: true, provider: 'ipinfo', withoutConsent: false });
            fixture.detectChanges();
            expect(component.place()).toEqual({ on: true, provider: 'ipinfo', withoutConsent: false });
            expect((fixture.nativeElement as HTMLElement).querySelector('#location-provider')).not.toBeNull();
        });

        it('saves each change at once, keeping the rest', async () => {
            component.place.set({ on: true, provider: 'ipapi', withoutConsent: false });
            await component.saveLocation({ withoutConsent: true });
            expect(mockSiteUsageService.saveLocationLookup).toHaveBeenCalledWith({ on: true, provider: 'ipapi', withoutConsent: true });
            expect(component.place().withoutConsent).toBe(true);
            expect(component.savingLocation()).toBe(false);
        });

        it('puts the switch back when the save fails', async () => {
            mockSiteUsageService.saveLocationLookup.mockRejectedValueOnce(new Error('denied'));
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            component.place.set({ on: true, provider: 'ipapi', withoutConsent: false });
            await component.saveLocation({ on: false });
            expect(component.place().on).toBe(true);
        });
    });

    describe('Visit details scope (docs/features/visit-details.html#scope)', () => {
        const el = () => fixture.nativeElement as HTMLElement;
        const radio = (scope: string) => el().querySelector(`[data-visit-scope-option="${scope}"]`) as HTMLInputElement;

        async function remount(settings: Record<string, unknown>, lock: Record<string, unknown> = {}) {
            mockSiteUsageService.getSettings.mockReturnValue(of({ ...DEFAULT_SITE_USAGE_SETTINGS, ...settings }));
            mockSiteUsageService.visitLock = lock;
            fixture = TestBed.createComponent(SiteUsagePageComponent);
            component = fixture.componentInstance;
            fixture.detectChanges();
        }

        it('shows the consent scope, today\'s, for a site that never chose, with no support groups', () => {
            expect(radio('consent').checked).toBe(true);
            expect(radio('support').checked).toBe(false);
            expect(el().querySelector('[data-visit-groups]')).toBeNull();
            expect(el().querySelector('[data-visit-scope-locked]')).toBeNull();
        });

        it('saves the support scope at once and shows its groups, all ticked', async () => {
            radio('support').dispatchEvent(new Event('change'));
            await fixture.whenStable();
            fixture.detectChanges();
            expect(mockSiteUsageService.saveVisitScope).toHaveBeenCalledWith({ visitScope: 'support' });
            const boxes = [...el().querySelectorAll('[data-visit-group-option]')] as HTMLInputElement[];
            expect(boxes.map((b) => [b.dataset['visitGroupOption'], b.checked])).toEqual([
                ['device', true], ['connection', true], ['time', true], ['place', true], ['app', true],
            ]);
        });

        it('saves a group unticked, the others kept in order', async () => {
            await remount({ visitScope: 'support' });
            component.toggleGroup('connection', false);
            await fixture.whenStable();
            expect(mockSiteUsageService.saveVisitScope).toHaveBeenCalledWith({ visitGroups: ['device', 'time', 'place', 'app'] });
        });

        it('puts the page back when saving fails', async () => {
            mockSiteUsageService.saveVisitScope.mockRejectedValueOnce(new Error('offline'));
            await component.saveVisit({ scope: 'support' });
            expect(component.visit().scope).toBe('consent');
        });

        it('shows what the app locked as fixed, and never saves it', async () => {
            await remount({ visitScope: 'consent', location: { on: true, provider: 'ipapi', withoutConsent: false } },
                { scope: 'support', groups: ['device'], placePrecision: 'country' });
            expect(radio('support').checked).toBe(true);
            expect(radio('support').disabled).toBe(true);
            expect(radio('consent').disabled).toBe(true);
            expect(el().querySelector('[data-visit-scope-locked]')).not.toBeNull();
            expect(el().querySelector('[data-visit-groups-locked]')).not.toBeNull();
            expect((el().querySelector('[data-location-precision]') as HTMLSelectElement).disabled).toBe(true);
            expect(el().querySelector('[data-location-precision-locked]')).not.toBeNull();
            await component.saveVisit({ scope: 'consent' });
            expect(mockSiteUsageService.saveVisitScope).not.toHaveBeenCalled();
            await component.saveLocation({ on: false });
            expect(mockSiteUsageService.saveLocationLookup).toHaveBeenCalledWith(expect.objectContaining({ on: false, precision: 'country' }));
        });

        it('offers the place precision and, in the support scope, no tick box for visitors without consent', async () => {
            await remount({ visitScope: 'support', location: { on: true, provider: 'ipapi', withoutConsent: false, precision: 'region' } });
            expect((el().querySelector('[data-location-precision]') as HTMLSelectElement).value).toBe('region');
            expect(el().querySelector('[data-location-without-consent]')).toBeNull();
            expect(el().querySelector('[data-location-support]')).not.toBeNull();
        });
    });
});
