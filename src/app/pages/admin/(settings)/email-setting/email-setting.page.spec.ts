import { provideZonelessChangeDetection, signal } from '@angular/core';
import { SiteBrandService } from '../../../../core/brand/site-brand';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { Firestore } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { MatDialog } from '@angular/material/dialog';
import EmailSettingPageComponent from './email-setting.page';
import { EmailSettingService } from './email-setting.service';
import { of, throwError } from 'rxjs';
import { DEFAULT_EMAIL_SETTINGS } from './email-setting.model';
import { TestConnectionDialogComponent } from './test-connection-dialog.component';
import { IEmailProviderComponent } from './providers/email-provider-base';
import { FormGroup, FormControl } from '@angular/forms';

describe('EmailSettingPageComponent', () => {
    let component: EmailSettingPageComponent;
    let fixture: ComponentFixture<EmailSettingPageComponent>;
    let mockEmailSettingService: any;
    let mockDialog: any;
    let mockDialogRef: any;

    beforeEach(async () => {
        mockEmailSettingService = {
            getEmailSettings: vi.fn().mockReturnValue(of(DEFAULT_EMAIL_SETTINGS)),
            saveEmailSettings: vi.fn().mockResolvedValue(undefined),
            testEmailConnection: vi.fn().mockResolvedValue({ success: true, message: 'Connected' }),
        };

        mockDialogRef = {
            afterClosed: vi.fn().mockReturnValue(of({
                testEmail: 'test@example.com',
                subject: 'Test Subject',
                message: 'Test Message'
            })),
        };

        mockDialog = {
            open: vi.fn().mockReturnValue(mockDialogRef),
        };

        await TestBed.configureTestingModule({
            imports: [
                EmailSettingPageComponent,
                NoopAnimationsModule,
            ],
            providers: [
                provideRouter([]),
                { provide: Firestore, useValue: {} },
                { provide: Functions, useValue: {} },
                { provide: EmailSettingService, useValue: mockEmailSettingService },
                { provide: MatDialog, useValue: mockDialog },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(EmailSettingPageComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should handle invalid activeProvider gracefully', () => {
        mockEmailSettingService.getEmailSettings.mockReturnValue(of({
            ...DEFAULT_EMAIL_SETTINGS,
            isEnabled: true, // force form rendering
            activeProvider: 'invalid-provider' as any
        }));
        
        const localFixture = TestBed.createComponent(EmailSettingPageComponent);
        const localComponent = localFixture.componentInstance;
        
        // This should run without throwing a RuntimeError
        localFixture.detectChanges();
        
        expect(localComponent.emailForm).toBeDefined();
        const group = localComponent.getActiveProviderRateLimitGroup();
        expect(group).toBeDefined();
        expect(group instanceof FormGroup).toBe(true);
    });

    it('should have a form with shared fields', () => {
        expect(component.emailForm).toBeDefined();
        expect(component.emailForm.get('isEnabled')).toBeDefined();
        expect(component.emailForm.get('activeProvider')).toBeDefined();
        expect(component.emailForm.get('senderEmail')).toBeDefined();
        expect(component.emailForm.get('senderName')).toBeDefined();
        expect(component.emailForm.get('bccEmail')).toBeDefined();
    });

    it('should not have provider sub-groups in the parent form', () => {
        expect(component.emailForm.get('smtp')).toBeNull();
        expect(component.emailForm.get('gmail')).toBeNull();
        expect(component.emailForm.get('resend')).toBeNull();
    });

    it('should load settings on init', () => {
        expect(mockEmailSettingService.getEmailSettings).toHaveBeenCalled();
    });

    it('shows an error instead of a form of defaults when the settings cannot be read', () => {
        mockEmailSettingService.getEmailSettings.mockReturnValue(throwError(() => new Error('permission-denied')));
        const localFixture = TestBed.createComponent(EmailSettingPageComponent);
        localFixture.detectChanges();
        const el: HTMLElement = localFixture.nativeElement;
        expect(localFixture.componentInstance.loadError()).toBe(true);
        expect(el.querySelector('form')).toBeNull();
        expect(el.textContent).toContain('Email settings could not be loaded');

        // Try again reads once more and shows the settings when it works.
        mockEmailSettingService.getEmailSettings.mockReturnValue(of(DEFAULT_EMAIL_SETTINGS));
        localFixture.componentInstance.loadSettings();
        expect(localFixture.componentInstance.loadError()).toBe(false);
    });

    it('should seed provider form cache from loaded settings', () => {
        expect(component.providerFormCache['smtp']).toEqual(DEFAULT_EMAIL_SETTINGS.smtp);
        expect(component.providerFormCache['gmail']).toEqual(DEFAULT_EMAIL_SETTINGS.gmail);
        expect(component.providerFormCache['resend']).toEqual(DEFAULT_EMAIL_SETTINGS.resend);
    });

    it('should have four providers available (incl. Debug Provider)', () => {
        expect(component.providers.length).toBe(4);
    });

    it('should start with provider list hidden', () => {
        expect(component.showProviderList()).toBe(false);
    });

    it('should show provider list when toggled', () => {
        component.showProviderList.set(true);
        expect(component.showProviderList()).toBe(true);
    });

    it('should start with test not passed', () => {
        expect(component.testPassed()).toBe(false);
    });

    it('startConfiguring reveals the form without enabling email', () => {
        component.startConfiguring();
        expect(component.configuring()).toBe(true);
        expect(component.emailEnabled()).toBe(false);
    });

    it('does not enable email when no valid provider is configured', () => {
        // No provider component wired up → isProviderConfigValid() is false.
        component.toggleEmail(true);
        expect(component.emailEnabled()).toBe(false);
        expect(component.emailForm.get('isEnabled')?.value).toBe(false);
        expect(mockEmailSettingService.saveEmailSettings).not.toHaveBeenCalled();
    });

    it('enables email when a valid provider is configured', () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({ test: new FormControl('') }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);
        component.toggleEmail(true);
        expect(component.emailEnabled()).toBe(true);
        expect(component.emailForm.get('isEnabled')?.value).toBe(true);
        expect(mockEmailSettingService.saveEmailSettings).toHaveBeenCalled();
    });

    it('coerces isEnabled to false when persisting without a valid provider config', async () => {
        component.emailForm.patchValue({ isEnabled: true });
        // No valid provider component → isProviderConfigValid() false. onSubmit(true)
        // is the toggle/persist path (bypasses the "test first" guard).
        await component.onSubmit(true);
        const saved = mockEmailSettingService.saveEmailSettings.mock.calls.at(-1)?.[0];
        expect(saved.isEnabled).toBe(false);
        expect(component.emailEnabled()).toBe(false);
    });

    describe('saving with a provider turns email on', () => {
        const validProvider = (): IEmailProviderComponent => ({
            formGroup: new FormGroup({ test: new FormControl('') }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        });
        const lastSaved = () => mockEmailSettingService.saveEmailSettings.mock.calls.at(-1)?.[0];

        beforeEach(() => {
            component.emailForm.patchValue({ activeProvider: 'debug_log', isEnabled: false });
            component.emailEnabled.set(false);
            component.onProviderComponentReady(validProvider());
        });

        it('turns email on when Save follows Configure Email', async () => {
            component.startConfiguring();
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(true);
            expect(component.emailEnabled()).toBe(true);
        });

        it('turns email on when Save follows choosing a provider', async () => {
            component.selectProvider('debug_log');
            component.onProviderComponentReady(validProvider());
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(true);
            expect(component.emailEnabled()).toBe(true);
        });

        it('does not turn email on for a save nobody started from configuring', async () => {
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(false);
            expect(component.emailEnabled()).toBe(false);
        });

        it('does not turn email on for a feature-switch save', async () => {
            component.startConfiguring();
            await component.onSubmit(true);
            expect(lastSaved().isEnabled).toBe(false);
            expect(component.emailEnabled()).toBe(false);
        });

        it('does not turn email back on after the admin switched it off', async () => {
            component.startConfiguring();
            component.emailEnabled.set(true);
            component.toggleEmail(false);
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(false);
            expect(component.emailEnabled()).toBe(false);
        });

        it('leaves email off when the provider is not valid', async () => {
            component.onProviderComponentReady({ ...validProvider(), isConfigValid: vi.fn().mockReturnValue(false) });
            component.startConfiguring();
            component.testPassed.set(true);
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(false);
            expect(component.emailEnabled()).toBe(false);
        });

        it('shows email off again when the save fails', async () => {
            mockEmailSettingService.saveEmailSettings.mockRejectedValueOnce(new Error('denied'));
            component.startConfiguring();
            await component.onSubmit();
            expect(component.emailEnabled()).toBe(false);
            expect(component.emailForm.get('isEnabled')?.value).toBe(false);
        });

        it('saves once and only the first save turns it on', async () => {
            component.startConfiguring();
            await component.onSubmit();
            component.emailForm.patchValue({ isEnabled: false });
            component.emailEnabled.set(false);
            await component.onSubmit();
            expect(lastSaved().isEnabled).toBe(false);
        });
    });

    it('should get selected provider info', () => {
        const provider = component.getSelectedProvider();
        expect(provider.id).toBe('smtp');
        expect(provider.name).toBe('SMTP');
    });

    it('should reset test passed when provider changes', () => {
        component.testPassed.set(true);
        component.selectProvider('resend');
        expect(component.testPassed()).toBe(false);
    });

    it('should delegate isProviderConfigValid to active provider component', () => {
        // No active component yet
        expect(component.isProviderConfigValid()).toBe(false);

        // Set a mock provider component
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({ test: new FormControl('') }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);
        expect(component.isProviderConfigValid()).toBe(true);
    });

    it('should not allow save without passing test', async () => {
        component.testPassed.set(false);
        await component.onSubmit();
        expect(mockEmailSettingService.saveEmailSettings).not.toHaveBeenCalled();
    });

    it('should allow save after test passes', async () => {
        component.testPassed.set(true);
        await component.onSubmit();
        expect(mockEmailSettingService.saveEmailSettings).toHaveBeenCalled();
    });

    describe('the site address', () => {
        const type = (value: string) => component.emailForm.patchValue({ liveUrl: value });

        it('has a field, and is saved as a full address', async () => {
            component.startConfiguring();
            fixture.detectChanges();
            expect(fixture.nativeElement.querySelector('input[formControlName="liveUrl"]')).not.toBeNull();
            type('example.com/');
            component.testPassed.set(true);
            await component.onSubmit();
            expect(mockEmailSettingService.saveEmailSettings.mock.calls[0][0].liveUrl).toBe('https://example.com');
        });

        it('does not save one that opens nothing', async () => {
            type('http://example.com');
            component.testPassed.set(true);
            await component.onSubmit();
            expect(mockEmailSettingService.saveEmailSettings).not.toHaveBeenCalled();
            expect(component.emailForm.get('liveUrl')?.touched).toBe(true);
        });

        it('keeps the saved one when a switch is saved while another is half typed', async () => {
            type('https://example.com');
            component.testPassed.set(true);
            await component.onSubmit();
            type('https://exam ple');
            await component.onSubmit(true);
            expect(mockEmailSettingService.saveEmailSettings.mock.calls[1][0].liveUrl).toBe('https://example.com');
        });

        it('offers the address the page is open on only when that is a public one', () => {
            expect(component.addressSuggestion()).toBe('');
        });
    });

    it('should build settings with all provider cache data on save', async () => {
        component.providerFormCache = {
            smtp: { host: 'smtp.test.com', user: 'u', password: 'p', port: 587, secure: false },
            gmail: { user: 'g@gmail.com', password: 'gp' },
            resend: { apiKey: 'rk' },
        };
        component.testPassed.set(true);
        await component.onSubmit();

        const savedSettings = mockEmailSettingService.saveEmailSettings.mock.calls[0][0];
        expect(savedSettings.smtp.host).toBe('smtp.test.com');
        expect(savedSettings.gmail.user).toBe('g@gmail.com');
        expect(savedSettings.resend.apiKey).toBe('rk');
    });

    it('should lock senderEmail when Gmail is selected', () => {
        component.selectProvider('gmail');
        expect(component.gmailSenderLocked()).toBe(true);
    });

    it('should unlock senderEmail when switching away from Gmail', () => {
        component.selectProvider('gmail');
        expect(component.gmailSenderLocked()).toBe(true);

        component.selectProvider('smtp');
        expect(component.gmailSenderLocked()).toBe(false);
    });

    it('should sync senderEmail when Gmail user changes', () => {
        component.onGmailUserChanged('myemail@gmail.com');
        expect(component.emailForm.get('senderEmail')?.value).toBe('myemail@gmail.com');
    });

    it('should cache provider form data when switching providers', () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('cached-host'),
                user: new FormControl('cached-user'),
                password: new FormControl('cached-pass'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);

        // Switch away from smtp - should cache current form data
        component.selectProvider('resend');

        expect(component.providerFormCache['smtp']).toEqual({
            host: 'cached-host',
            user: 'cached-user',
            password: 'cached-pass',
        });
    });

    it('should open test connection dialog and call service on success', async () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('smtp.example.com'),
                user: new FormControl('user@example.com'),
                password: new FormControl('secret123'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);

        await component.testConnection();

        expect(mockDialog.open).toHaveBeenCalledWith(TestConnectionDialogComponent, { width: '400px' });
        expect(mockEmailSettingService.testEmailConnection).toHaveBeenCalled();
        expect(component.testPassed()).toBe(true);
        expect(component.isTesting()).toBe(false);
    });

    it('should send the credentials nested under `config`, as the callable destructures them', async () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('smtp.example.com'),
                user: new FormControl('user@example.com'),
                password: new FormControl('secret123'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);

        await component.testConnection();

        const payload = mockEmailSettingService.testEmailConnection.mock.calls[0][0];
        expect(payload.config).toBeDefined();
        expect(payload.activeProvider).toBe(payload.config.activeProvider);
        expect(payload.testEmail).toBe('test@example.com');
        // Credentials belong inside `config`, never spread across the top level.
        expect(payload.password).toBeUndefined();
        expect(payload.apiKey).toBeUndefined();
    });

    it('should report failure without marking the test passed', async () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('smtp.example.com'),
                user: new FormControl('user@example.com'),
                password: new FormControl('wrong'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);
        mockEmailSettingService.testEmailConnection.mockResolvedValue({
            success: false,
            message: 'Invalid login',
        });

        await component.testConnection();

        expect(component.testPassed()).toBe(false);
        expect(component.isTesting()).toBe(false);
    });

    it('should clear the testing flag when the callable rejects', async () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('smtp.example.com'),
                user: new FormControl('user@example.com'),
                password: new FormControl('secret123'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);
        mockEmailSettingService.testEmailConnection.mockRejectedValue(new Error('unauthenticated'));

        await component.testConnection();

        expect(component.testPassed()).toBe(false);
        expect(component.isTesting()).toBe(false);
    });

    it('should not call service if dialog is cancelled', async () => {
        const mockProviderComponent: IEmailProviderComponent = {
            formGroup: new FormGroup({
                host: new FormControl('smtp.example.com'),
                user: new FormControl('user@example.com'),
                password: new FormControl('secret123'),
            }),
            isConfigValid: vi.fn().mockReturnValue(true),
            getSenderEmailConstraint: vi.fn().mockReturnValue(null),
        };
        component.onProviderComponentReady(mockProviderComponent);
        mockDialogRef.afterClosed.mockReturnValue(of(undefined));

        await component.testConnection();

        expect(mockDialog.open).toHaveBeenCalled();
        expect(mockEmailSettingService.testEmailConnection).not.toHaveBeenCalled();
    });

    it('should handle null or missing providerRateLimits gracefully', () => {
        // Create a fresh page component where getEmailSettings returns null/undefined providerRateLimits
        mockEmailSettingService.getEmailSettings.mockReturnValue(of({
            ...DEFAULT_EMAIL_SETTINGS,
            isEnabled: true, // force form rendering
            providerRateLimits: null
        }));
        
        const localFixture = TestBed.createComponent(EmailSettingPageComponent);
        const localComponent = localFixture.componentInstance;
        
        // This should not throw RuntimeError and the rate limit group should still be defined
        localFixture.detectChanges();
        
        expect(localComponent.emailForm).toBeDefined();
        const group = localComponent.getActiveProviderRateLimitGroup();
        expect(group).toBeDefined();
        expect(group instanceof FormGroup).toBe(true);
    });

    it('should handle invalid activeProvider gracefully', () => {
        mockEmailSettingService.getEmailSettings.mockReturnValue(of({
            ...DEFAULT_EMAIL_SETTINGS,
            isEnabled: true, // force form rendering
            activeProvider: 'invalid-provider' as any
        }));
        
        const localFixture = TestBed.createComponent(EmailSettingPageComponent);
        const localComponent = localFixture.componentInstance;
        
        // This should run without throwing a RuntimeError
        localFixture.detectChanges();
        
        expect(localComponent.emailForm).toBeDefined();
        const group = localComponent.getActiveProviderRateLimitGroup();
        expect(group).toBeDefined();
        expect(group instanceof FormGroup).toBe(true);
    });
});

describe('EmailSettingPageComponent: the sender', () => {
    function render(saved: string) {
        const service = {
            getEmailSettings: vi.fn().mockReturnValue(of({ ...DEFAULT_EMAIL_SETTINGS, isEnabled: true, activeProvider: 'debug_log', senderName: saved })),
            saveEmailSettings: vi.fn().mockResolvedValue(undefined),
        };
        TestBed.configureTestingModule({
            imports: [EmailSettingPageComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: Firestore, useValue: {} },
                { provide: Functions, useValue: {} },
                { provide: EmailSettingService, useValue: service },
                { provide: MatDialog, useValue: { open: vi.fn() } },
                { provide: SiteBrandService, useValue: { brand: signal({ name: 'Acme Studio', logo: '', arc: false }), name: signal('Acme Studio'), load: () => Promise.resolve() } },
            ],
        });
        const fixture = TestBed.createComponent(EmailSettingPageComponent);
        fixture.detectChanges();
        return { page: fixture.componentInstance, service, fixture };
    }
    const savedSender = (service: { saveEmailSettings: ReturnType<typeof vi.fn> }) => service.saveEmailSettings.mock.calls.at(-1)?.[0].senderName;

    it('shows what emails go out as, and a save for something else leaves it alone', async () => {
        const { page, service } = render('Arc CMS');
        expect(page.emailForm.get('senderName')?.value).toBe('Arc CMS');
        page.onFeatureToggleChange();
        await vi.waitFor(() => expect(service.saveEmailSettings).toHaveBeenCalled());
        expect(savedSender(service)).toBe('Arc CMS');
    });

    it('offers the site\'s name in place of the old default, and takes it only when asked', () => {
        const { page } = render('Arc CMS');
        page.emailForm.get('senderName')?.setValue('Arc CMS');
        expect(page.senderSuggestion()).toBe('Acme Studio');
        page.useSuggestedSender();
        expect(page.emailForm.get('senderName')?.value).toBe('Acme Studio');
        expect(page.emailForm.get('senderName')?.dirty).toBe(true);
        expect(page.senderSuggestion()).toBe('');
    });

    it('draws the offer, and takes it away once it is taken, with no zone to prompt a redraw', async () => {
        TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
        const { fixture } = render('Arc CMS');
        fixture.autoDetectChanges();
        await fixture.whenStable();
        const offer = () => fixture.nativeElement.querySelector('mat-hint button') as HTMLButtonElement | null;
        expect(offer()?.textContent).toContain('Use Acme Studio');

        offer()!.click();
        await fixture.whenStable();
        expect((fixture.nativeElement.querySelector('input[formcontrolname=senderName]') as HTMLInputElement).value).toBe('Acme Studio');
        expect(offer()).toBeNull();
    });

    it('never saves a blank sender: it saves the name the field offers', async () => {
        const { page, service } = render('');
        expect(page.emailForm.get('senderName')?.value).toBe('');
        page.onFeatureToggleChange();
        await vi.waitFor(() => expect(service.saveEmailSettings).toHaveBeenCalled());
        expect(savedSender(service)).toBe('Acme Studio');
    });

    it('keeps a name someone chose', async () => {
        const { page, service } = render('Team Acme');
        page.onFeatureToggleChange();
        await vi.waitFor(() => expect(service.saveEmailSettings).toHaveBeenCalled());
        expect(savedSender(service)).toBe('Team Acme');
    });
});
