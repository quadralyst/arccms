/**
 * Tests for MiscSettingsPage
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MiscSettingsPage } from './misc-settings.page';
import { Firestore, doc, getDoc, setDoc } from '@angular/fire/firestore';
import { IMiscSettings, DEFAULT_MISC_SETTINGS } from './misc-settings.model';
import { MediaOwnerService } from '../../../../../shared/services/media-owner.service';

vi.mock('@angular/fire/firestore', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@angular/fire/firestore')>()),
    doc: vi.fn((_db: unknown, ...path: string[]) => ({ path: path.join('/') })),
    setDoc: vi.fn(async () => undefined),
    getDoc: vi.fn(async () => ({ exists: () => false })),
}));

describe('MiscSettingsPage', () => {
    let component: MiscSettingsPage;
    let fixture: ComponentFixture<MiscSettingsPage>;
    let firestoreMock: any;
    const mediaOwner = { forget: vi.fn() };

    const mockSettings: IMiscSettings = {
        showPoweredBy: true,
        mediaMaxFileSize: 10,
        mediaMaxSize: 1200,
        mediaConvertToWebp: true,
    };

    beforeEach(async () => {
        firestoreMock = {};

        await TestBed.configureTestingModule({
            imports: [MiscSettingsPage],
            providers: [
                { provide: Firestore, useValue: firestoreMock },
                { provide: MediaOwnerService, useValue: mediaOwner },
            ]
        }).compileComponents();

        fixture = TestBed.createComponent(MiscSettingsPage);
        component = fixture.componentInstance;

        // Mock loadSettings to avoid actual Firestore call in ngOnInit
        vi.spyOn(component, 'loadSettings').mockImplementation(async () => {
            component.settings.set(mockSettings);
        });

        fixture.detectChanges();
    });

    it('should create', () => {
        expect(component).toBeTruthy();
    });

    it('should load settings on init', () => {
        expect(component.loadSettings).toHaveBeenCalled();
        expect(component.settings()).toEqual(mockSettings);
    });

    it('should update field', () => {
        component.updateField('showPoweredBy', false);
        expect(component.settings().showPoweredBy).toBe(false);
        expect(component.brandingSaveMessage()).toBe('');
        expect(component.mediaSaveMessage()).toBe('');
    });

    it('should update media field', () => {
        component.updateField('mediaMaxFileSize', 20);
        expect(component.settings().mediaMaxFileSize).toBe(20);
    });

    describe('saveBranding', () => {
        it('should save branding settings', async () => {
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            await component.saveBranding();

            expect(component.isSavingBranding()).toBe(false);
            consoleSpy.mockRestore();
        });

        it('remembers the line\'s setting in this browser after saving, so the footer is right at once', async () => {
            const { readFileSync } = await import('node:fs');
            const source = readFileSync(`${__dirname}/misc-settings.page.ts`, 'utf8');
            const save = source.slice(source.indexOf('async saveBranding'), source.indexOf('async saveMediaSettings'));
            expect(save.indexOf('rememberPoweredBy(this.settings().showPoweredBy ?? true)')).toBeGreaterThan(save.indexOf('setDoc('));
        });
    });

    describe('saveMediaSettings', () => {
        it('should save media settings', async () => {
            const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

            await component.saveMediaSettings();

            expect(component.isSavingMedia()).toBe(false);
            consoleSpy.mockRestore();
        });
    });

    // specs/private-media-spec.md, PM-D3.
    describe('Private media per user', () => {
        const toggle = () => fixture.nativeElement.querySelector('#mediaPrivatePerUser') as HTMLInputElement;

        it('is off by default, as every existing site keeps its shared library', () => {
            expect(DEFAULT_MISC_SETTINGS.mediaPrivatePerUser).toBe(false);
            expect(toggle()).toBeTruthy();
            expect(toggle().checked).toBe(false);
            expect(fixture.nativeElement.textContent).toContain('Private media per user');
            expect(fixture.nativeElement.textContent).toContain('Admins still see everything');
        });

        it('is saved with the media settings, and this browser reads it again at once', async () => {
            toggle().click();
            expect(component.settings().mediaPrivatePerUser).toBe(true);
            await component.saveMediaSettings();
            expect(setDoc).toHaveBeenCalledWith({ path: 'Settings/misc' }, expect.objectContaining({ mediaPrivatePerUser: true }), { merge: true });
            expect(mediaOwner.forget).toHaveBeenCalled();
        });

        it('is left as stored when the page could not read it, so a save never turns it off unseen', async () => {
            vi.mocked(component.loadSettings).mockRestore();
            vi.spyOn(console, 'error').mockImplementation(() => {});
            vi.mocked(getDoc).mockRejectedValueOnce(new Error('offline'));
            await component.loadSettings();
            await component.saveMediaSettings();
            expect(vi.mocked(setDoc).mock.lastCall![1]).not.toHaveProperty('mediaPrivatePerUser');
            vi.mocked(getDoc).mockResolvedValueOnce({ exists: () => true, data: () => ({ mediaPrivatePerUser: true }) } as any);
            await component.loadSettings();
            await component.saveMediaSettings();
            expect(vi.mocked(setDoc).mock.lastCall![1]).toMatchObject({ mediaPrivatePerUser: true });
        });

        it('saves off as false, never as a missing or odd value', async () => {
            component.updateField('mediaPrivatePerUser', undefined);
            await component.saveMediaSettings();
            expect(setDoc).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ mediaPrivatePerUser: false }), { merge: true });
        });
    });
});
