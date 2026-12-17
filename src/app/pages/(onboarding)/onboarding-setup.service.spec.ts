import { TestBed } from '@angular/core/testing';
import { StandardPagesService } from '../admin/contents/standard-pages/standard-pages.service';
import { Firestore } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { Auth } from '@angular/fire/auth';
import { Observable, of } from 'rxjs';
import { AuthService } from '../(auth)/auth.service';
import { OnboardingSetupService, SETUP_COMPLETE_KEY } from './onboarding-setup.service';

// Mock firebase/firestore functions
const mockSetDoc = vi.fn().mockResolvedValue(undefined);
const mockGetDoc = vi.fn().mockResolvedValue({ exists: () => false, data: () => undefined });
// The setup flag: the server's copy, and the device's cached copy (not cached by default).
const mockGetDocFromServer = vi.fn().mockResolvedValue({ exists: () => false, data: () => undefined });
const mockGetDocFromCache = vi.fn().mockRejectedValue(new Error('not in the cache'));
// Empty by default: nothing has been seeded, so createDefaultContentTypes writes.
const mockGetDocs = vi.fn().mockResolvedValue({ empty: true });
// `doc()` is called both as doc(firestore, 'Settings', 'about') and as
// doc(colRef, slug); echo back whichever trailing segment was given so tests can
// assert that content types are keyed by slug.
const mockDoc = vi.fn((...args: any[]) =>
    ({ id: args.length > 2 ? args[2] : args.length > 1 ? args[1] : 'mock-doc-id' }));
const mockCollection = vi.fn().mockReturnValue('mock-collection-ref');
const mockQuery = vi.fn().mockReturnValue('mock-query');
const mockWhere = vi.fn().mockReturnValue('mock-where');
const mockServerTimestamp = vi.fn().mockReturnValue('server-timestamp');

vi.mock('@angular/fire/firestore', async () => {
    const actual = await vi.importActual('@angular/fire/firestore');
    return {
        ...actual,
        doc: (...args: any[]) => mockDoc(...args),
        collection: (...args: any[]) => mockCollection(...args),
        setDoc: (...args: any[]) => mockSetDoc(...args),
        getDoc: (...args: any[]) => mockGetDoc(...args),
        getDocFromServer: (...args: any[]) => mockGetDocFromServer(...args),
        getDocFromCache: (...args: any[]) => mockGetDocFromCache(...args),
        // The slug check reads from the server only; a cache-capable read fails the test.
        getDocs: () => { throw new Error('getDocs can answer from the offline cache'); },
        getDocsFromServer: (...args: any[]) => mockGetDocs(...args),
        query: (...args: any[]) => mockQuery(...args),
        where: (...args: any[]) => mockWhere(...args),
        serverTimestamp: () => mockServerTimestamp(),
    };
});

const mockCallable = vi.fn().mockResolvedValue({ data: { role: 'admin' } });
const mockHttpsCallable = vi.fn((..._args: any[]) => mockCallable);

vi.mock('@angular/fire/functions', async () => {
    const actual = await vi.importActual('@angular/fire/functions');
    return {
        ...actual,
        httpsCallable: (...args: any[]) => mockHttpsCallable(...args),
    };
});

const mockStandardPages = { ensure: vi.fn().mockResolvedValue({ createdType: true, createdPages: [], foreignType: false }) };

describe('OnboardingSetupService', () => {
    let service: OnboardingSetupService;
    const mockFirestore = {};
    const mockAuthService = { isFirstRun: vi.fn().mockReturnValue(of(false)) };
    // The Firebase Auth instance: who is signed in, once the session is restored.
    const mockAuth: { currentUser: { uid: string } | null; authStateReady: () => Promise<void> } = {
        currentUser: null,
        authStateReady: vi.fn().mockResolvedValue(undefined),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockGetDocs.mockResolvedValue({ empty: true });
        mockAuthService.isFirstRun.mockReturnValue(of(false));
        mockAuth.currentUser = null;
        // Reset, not just cleared: a one-time answer a test left unused must not reach the next.
        mockGetDocFromServer.mockReset().mockResolvedValue({ exists: () => false, data: () => undefined });
        mockGetDocFromCache.mockReset().mockRejectedValue(new Error('not in the cache'));
        localStorage.clear();

        TestBed.configureTestingModule({
            providers: [
                OnboardingSetupService,
                { provide: Firestore, useValue: mockFirestore },
                { provide: Functions, useValue: {} },
                { provide: AuthService, useValue: mockAuthService },
                { provide: Auth, useValue: mockAuth },
                { provide: StandardPagesService, useValue: mockStandardPages },
            ],
        });

        service = TestBed.inject(OnboardingSetupService);
        // No pause between server tries in tests.
        service.retryDelayMs = 0;
    });

    describe('claimFirstAdmin', () => {
        it('calls the claimFirstAdmin callable', async () => {
            await service.claimFirstAdmin();
            expect(mockHttpsCallable).toHaveBeenCalledWith(expect.anything(), 'arccms-claimFirstAdmin');
            expect(mockCallable).toHaveBeenCalled();
        });

        it('propagates a refusal so the caller can report it', async () => {
            mockCallable.mockRejectedValueOnce(new Error('This site already has an administrator.'));
            await expect(service.claimFirstAdmin()).rejects.toThrow('already has an administrator');
        });
    });

    describe('saveSiteInfo', () => {
        it('should write Settings/about and Settings/site', async () => {
            await service.saveSiteInfo('My Site', 'https://mysite.com');

            // about + site + the site's time zone
            expect(mockSetDoc).toHaveBeenCalledTimes(3);

            // Verify Settings/about
            const aboutCall = mockSetDoc.mock.calls[0];
            expect(aboutCall[1]).toEqual(expect.objectContaining({
                name: 'My Site',
                finalUrl: 'https://mysite.com',
                address: '',
            }));

            // Verify Settings/site
            const siteCall = mockSetDoc.mock.calls[1];
            expect(siteCall[1]).toEqual(expect.objectContaining({
                siteName: 'My Site',
                baseUrl: 'https://mysite.com',
            }));
        });

        it('should pass merge: true to setDoc', async () => {
            await service.saveSiteInfo('My Site', 'https://mysite.com');

            // Both calls should include { merge: true }
            expect(mockSetDoc.mock.calls[0][2]).toEqual({ merge: true });
            expect(mockSetDoc.mock.calls[1][2]).toEqual({ merge: true });
        });

        it('should write Settings/integrations when unsplash key provided', async () => {
            await service.saveSiteInfo('My Site', 'https://mysite.com', 'my-unsplash-key');

            // about + site + time zone + integrations = 4 calls
            expect(mockSetDoc).toHaveBeenCalledTimes(4);

            const integrationsCall = mockSetDoc.mock.calls[3];
            expect(integrationsCall[1]).toEqual(expect.objectContaining({
                unsplash: { accessKey: 'my-unsplash-key', secretKey: '' },
            }));
        });

        it('should not write integrations when unsplash key not provided', async () => {
            await service.saveSiteInfo('My Site', 'https://mysite.com');
            expect(mockSetDoc).toHaveBeenCalledTimes(3);
        });

        it("sets the site's time zone from the browser of the person setting it up (specs/clock-and-zones-spec.md, T-D9)", async () => {
            const resolved = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
                .mockReturnValue({ timeZone: 'Asia/Calcutta' } as Intl.ResolvedDateTimeFormatOptions);
            try {
                await service.saveSiteInfo('My Site', 'https://mysite.com');
            } finally {
                resolved.mockRestore();
            }
            expect(mockDoc).toHaveBeenCalledWith(expect.anything(), 'Settings', 'localization');
            const zoneCall = mockSetDoc.mock.calls[2];
            expect(zoneCall[1]).toEqual({ timeZone: 'Asia/Kolkata' });
            expect(zoneCall[2]).toEqual({ merge: true });
        });

        it('keeps a time zone already set when the wizard runs again', async () => {
            mockGetDoc.mockResolvedValueOnce({ exists: () => true, data: () => ({ timeZone: 'Europe/Zurich' }) });
            await service.saveSiteInfo('My Site', 'https://mysite.com');
            expect(mockSetDoc).toHaveBeenCalledTimes(2);
            expect(mockSetDoc.mock.calls.some((call: unknown[]) => (call[1] as Record<string, unknown>)?.['timeZone'])).toBe(false);
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('Firestore write failed'));
            await expect(service.saveSiteInfo('My Site', 'https://mysite.com')).rejects.toThrow('Firestore write failed');
        });
    });

    describe('saveDefaultSettings', () => {
        it('should write Settings/users, Settings/misc, and Settings/integrations', async () => {
            await service.saveDefaultSettings();

            expect(mockSetDoc).toHaveBeenCalledTimes(3);

            const usersCall = mockSetDoc.mock.calls[0];
            expect(usersCall[1]).toEqual(expect.objectContaining({
                isSignupEnabled: true,
                defaultRole: 'user',
            }));

            const miscCall = mockSetDoc.mock.calls[1];
            expect(miscCall[1]).toEqual(expect.objectContaining({
                showPoweredBy: true,
            }));

            // Visit details look up the visitor's place, only with consent (Cookie notice page).
            const siteUsageCall = mockSetDoc.mock.calls[2];
            expect(siteUsageCall[1]).toEqual({
                location: { on: true, provider: 'ipapi', withoutConsent: false },
            });
            expect(siteUsageCall[2]).toEqual({ merge: true });
        });

        it('should use serverTimestamp for users doc', async () => {
            await service.saveDefaultSettings();

            const usersData = mockSetDoc.mock.calls[0][1];
            expect(usersData.createdAt).toBe('server-timestamp');
            expect(usersData.updatedAt).toBe('server-timestamp');
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.saveDefaultSettings()).rejects.toThrow('fail');
        });
    });

    describe('saveEmailConfig', () => {
        it('should write Settings/email and Settings/email_status with isEnabled true', async () => {
            const settings: any = {
                isEnabled: true,
                activeProvider: 'gmail',
                senderEmail: 'test@gmail.com',
                senderName: 'Test',
                gmail: { user: 'test@gmail.com', password: 'pass' },
                smtp: { host: '', port: 587, secure: false, user: '', password: '' },
                resend: { apiKey: '' },
            };

            await service.saveEmailConfig(settings);

            expect(mockSetDoc).toHaveBeenCalledTimes(2);

            const emailCall = mockSetDoc.mock.calls[0];
            expect(emailCall[1]).toEqual(expect.objectContaining({
                isEnabled: true,
                activeProvider: 'gmail',
                senderEmail: 'test@gmail.com',
            }));

            const statusCall = mockSetDoc.mock.calls[1];
            expect(statusCall[1]).toEqual({ isEnabled: true, requireSignupVerification: false, debugMode: false });
        });

        it('should use serverTimestamp for email doc', async () => {
            const settings: any = {
                isEnabled: true,
                activeProvider: 'gmail',
                senderEmail: 'test@gmail.com',
            };
            await service.saveEmailConfig(settings);

            const emailData = mockSetDoc.mock.calls[0][1];
            expect(emailData.createdAt).toBe('server-timestamp');
            expect(emailData.updatedAt).toBe('server-timestamp');
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.saveEmailConfig({ isEnabled: true } as any)).rejects.toThrow('fail');
        });

        // E6: onboarding must apply the same "no enable without a valid provider"
        // coercion the Email Settings page uses.
        describe('E6 valid-provider guard', () => {
            it('enables email when the chosen provider config is valid (gmail)', async () => {
                await service.saveEmailConfig({
                    activeProvider: 'gmail',
                    gmail: { user: 'a@gmail.com', password: 'app-pass' },
                } as any);

                expect(mockSetDoc.mock.calls[0][1]).toEqual(expect.objectContaining({ isEnabled: true }));
                expect(mockSetDoc.mock.calls[1][1]).toEqual({ isEnabled: true, requireSignupVerification: false, debugMode: false });
            });

            it('enables email for a valid smtp config', async () => {
                await service.saveEmailConfig({
                    activeProvider: 'smtp',
                    smtp: { host: 'smtp.x.com', port: 587, secure: false, user: 'u', password: 'p' },
                } as any);
                expect(mockSetDoc.mock.calls[1][1]).toEqual({ isEnabled: true, requireSignupVerification: false, debugMode: false });
            });

            it('enables email for a valid resend config', async () => {
                await service.saveEmailConfig({
                    activeProvider: 'resend',
                    resend: { apiKey: 're_123' },
                } as any);
                expect(mockSetDoc.mock.calls[1][1]).toEqual({ isEnabled: true, requireSignupVerification: false, debugMode: false });
            });

            it('keeps email DISABLED when the provider config is incomplete', async () => {
                await service.saveEmailConfig({
                    activeProvider: 'gmail',
                    gmail: { user: 'a@gmail.com', password: '' }, // missing password
                } as any);

                expect(mockSetDoc.mock.calls[0][1]).toEqual(expect.objectContaining({ isEnabled: false }));
                expect(mockSetDoc.mock.calls[1][1]).toEqual({ isEnabled: false, requireSignupVerification: false, debugMode: false });
            });

            it('keeps email DISABLED when no provider is selected', async () => {
                await service.saveEmailConfig({ senderEmail: 'x@y.com' } as any);
                expect(mockSetDoc.mock.calls[1][1]).toEqual({ isEnabled: false, requireSignupVerification: false, debugMode: false });
            });
        });
    });

    describe('saveEmailSkipped', () => {
        it('should write Settings/email with isEnabled false', async () => {
            await service.saveEmailSkipped();

            expect(mockSetDoc).toHaveBeenCalledTimes(2);

            const emailCall = mockSetDoc.mock.calls[0];
            expect(emailCall[1]).toEqual(expect.objectContaining({
                isEnabled: false,
            }));

            const statusCall = mockSetDoc.mock.calls[1];
            expect(statusCall[1]).toEqual({ isEnabled: false, requireSignupVerification: false, debugMode: false });
        });

        it('saves the site\'s name as the sender, never Arc CMS', async () => {
            await service.saveEmailSkipped('Acme Studio');
            expect(mockSetDoc.mock.calls[0][1]).toEqual(expect.objectContaining({ senderName: 'Acme Studio' }));
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.saveEmailSkipped()).rejects.toThrow('fail');
        });
    });

    describe('createDefaultContentTypes', () => {
        it('should create Articles and nothing else', async () => {
            await service.createDefaultContentTypes();

            expect(mockSetDoc).toHaveBeenCalledTimes(1);

            const data = mockSetDoc.mock.calls[0][1];
            expect(data).toHaveProperty('slug', 'articles');
            expect(data).toHaveProperty('name', 'Articles');
            expect(data).toHaveProperty('fields');
            expect(data).toHaveProperty('createdBy', 'system');
        });

        it('should key the document by slug so a re-run cannot duplicate it', async () => {
            await service.createDefaultContentTypes();

            // doc(colRef, 'articles') — not doc(colRef) with an auto-ID.
            expect(mockDoc).toHaveBeenCalledWith('mock-collection-ref', 'articles');
            expect(mockSetDoc.mock.calls[0][1].id).toBe('articles');
        });

        it('should skip a content type whose slug already exists', async () => {
            // The install already has an "articles" type — possibly an auto-ID one
            // seeded by an older build, which is exactly why the check is a query.
            mockGetDocs.mockResolvedValue({ empty: false });

            await service.createDefaultContentTypes();

            expect(mockWhere).toHaveBeenCalledWith('slug', '==', 'articles');
            expect(mockSetDoc).not.toHaveBeenCalled();
        });

        it('should create nothing when the server cannot answer the slug check', async () => {
            // Offline: getDocsFromServer rejects instead of answering from the cache.
            mockGetDocs.mockRejectedValueOnce(new Error('unavailable'));

            await expect(service.createDefaultContentTypes()).rejects.toThrow('unavailable');
            expect(mockSetDoc).not.toHaveBeenCalled();
        });

        it('should be safe to call repeatedly (retry and re-entry)', async () => {
            await service.createDefaultContentTypes();
            expect(mockSetDoc).toHaveBeenCalledTimes(1);

            // Second pass: the type is there now, so nothing more is written.
            mockGetDocs.mockResolvedValue({ empty: false });
            await service.createDefaultContentTypes();
            expect(mockSetDoc).toHaveBeenCalledTimes(1);
        });

        it('should use serverTimestamp for content type timestamps', async () => {
            await service.createDefaultContentTypes();

            for (const call of mockSetDoc.mock.calls) {
                const data = call[1];
                expect(data.createdAt).toBe('server-timestamp');
                expect(data.modifiedAt).toBe('server-timestamp');
            }
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('write failed'));

            await expect(service.createDefaultContentTypes()).rejects.toThrow('write failed');
        });
    });

    describe('createDefaultWaitlist', () => {
        it('should create the default form under the shared id the landing pages use', async () => {
            await service.createDefaultWaitlist();

            expect(mockSetDoc).toHaveBeenCalledTimes(1);
            expect(mockDoc).toHaveBeenCalledWith(expect.anything(), 'Waitlists', 'waitlist-form');

            const data = mockSetDoc.mock.calls[0][1];
            expect(data).toEqual(expect.objectContaining({
                slug: 'waitlist-form',
                name: 'Waitlist',
                isActive: true,
                otpEnabled: true,
            }));
        });

        it('should use serverTimestamp for waitlist timestamps', async () => {
            await service.createDefaultWaitlist();

            const data = mockSetDoc.mock.calls[0][1];
            expect(data.createdAt).toBe('server-timestamp');
            expect(data.updatedAt).toBe('server-timestamp');
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.createDefaultWaitlist()).rejects.toThrow('fail');
        });
    });

    describe('completeSetup', () => {
        // SS6: the standard pages as drafts, best-effort.
        it('creates the standard pages, and finishes setup even when that fails', async () => {
            await service.completeSetup();
            expect(mockStandardPages.ensure).toHaveBeenCalledTimes(1);

            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            mockStandardPages.ensure.mockRejectedValueOnce(new Error('denied'));
            await expect(service.completeSetup()).resolves.toEqual({ waitlistCreated: true });
        });

        it('should create content types, waitlist, and mark onboarding complete', async () => {
            const result = await service.completeSetup();

            // 1 content type + 1 waitlist + 1 onboarding_status = 3
            expect(mockSetDoc).toHaveBeenCalledTimes(3);
            expect(result).toEqual({ waitlistCreated: true });
        });

        it('should not create waitlist if content types fail', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('content type failed'));

            await expect(service.completeSetup()).rejects.toThrow('content type failed');
            // Only 1 call was attempted before it threw
            expect(mockSetDoc).toHaveBeenCalledTimes(1);
        });

        it('should still mark onboarding complete when the waitlist write is denied', async () => {
            // The regression this guards: Waitlists is isAdmin()-gated, and a
            // denied create used to throw past markOnboardingComplete(), leaving
            // `completed: false` and trapping the admin in the wizard forever —
            // re-seeding content types on every lap.
            mockSetDoc
                .mockResolvedValueOnce(undefined)                                  // content type
                .mockRejectedValueOnce(new Error('permission-denied'))             // waitlist
                .mockResolvedValueOnce(undefined);                                 // onboarding_status

            const result = await service.completeSetup();

            expect(result).toEqual({ waitlistCreated: false });
            expect(mockSetDoc).toHaveBeenCalledTimes(3);

            const statusWrite = mockSetDoc.mock.calls[2][1];
            expect(statusWrite).toEqual({ completed: true, completedAt: 'server-timestamp' });
        });
    });

    describe('markOnboardingComplete', () => {
        it('should write Settings/onboarding_status with completed: true and merge', async () => {
            await service.markOnboardingComplete();

            expect(mockSetDoc).toHaveBeenCalledTimes(1);
            const data = mockSetDoc.mock.calls[0][1];
            expect(data).toEqual({
                completed: true,
                completedAt: 'server-timestamp',
            });
            expect(mockSetDoc.mock.calls[0][2]).toEqual({ merge: true });
        });

        it('should propagate Firestore errors', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.markOnboardingComplete()).rejects.toThrow('fail');
        });

        it('turns sign-ups off first on an admin-only install (CO6.6), once the admin exists', async () => {
            service.adminOnlySignIn = true;
            await service.markOnboardingComplete();

            expect(mockSetDoc).toHaveBeenCalledTimes(2);
            expect(mockSetDoc.mock.calls[0][1]).toEqual({ isSignupEnabled: false, updatedAt: 'server-timestamp' });
            expect(mockSetDoc.mock.calls[0][2]).toEqual({ merge: true });
            expect(mockSetDoc.mock.calls[1][1]).toEqual({ completed: true, completedAt: 'server-timestamp' });
        });
    });

    describe('getOnboardingState', () => {
        const read = () => new Promise<string>((resolve) => {
            service.getOnboardingState().subscribe(resolve);
        });
        const flag = (data: Record<string, unknown> | null) => ({ exists: () => !!data, data: () => data ?? undefined });
        const offline = Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' });

        it('should be complete when the server flag says completed: true', async () => {
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            expect(await read()).toBe('complete');
        });

        it('should be in-progress when the server flag says completed: false', async () => {
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: false }));
            expect(await read()).toBe('in-progress');
        });

        it('should trust the flag over isFirstRun', async () => {
            // email_lookup is filled by a Cloud Function after the fact, so an
            // undeployed trigger makes isFirstRun() claim "first run" forever. A
            // written flag outranks it.
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            mockAuthService.isFirstRun.mockReturnValue(of(true));

            expect(await read()).toBe('complete');
            expect(mockAuthService.isFirstRun).not.toHaveBeenCalled();
        });

        it('should fall back to isFirstRun when no flag has been written', async () => {
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            expect(await read()).toBe('first-run');
        });

        it('should be complete for a legacy install with no flag but existing users', async () => {
            mockAuthService.isFirstRun.mockReturnValue(of(false));
            expect(await read()).toBe('complete');
        });

        // The start this fixes: the server not reached yet, the flag not in the
        // device's cache, and a cached empty email_lookup read as "no members".
        it('is unknown, never first-run, when the server cannot be reached', async () => {
            mockGetDocFromServer.mockRejectedValue(offline);
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            expect(await read()).toBe('unknown');
            expect(mockAuthService.isFirstRun).not.toHaveBeenCalled();
        });

        it('is unknown when the member check cannot reach the server', async () => {
            mockAuthService.isFirstRun.mockReturnValue(new Observable((subscriber) => subscriber.error(offline)));
            expect(await read()).toBe('unknown');
        });

        it('asks the server again before giving up', async () => {
            mockGetDocFromServer.mockRejectedValueOnce(offline).mockResolvedValueOnce(flag({ completed: true }));
            expect(await read()).toBe('complete');
            expect(mockGetDocFromServer).toHaveBeenCalledTimes(2);
        });

        it('gives up after three tries', async () => {
            mockGetDocFromServer.mockRejectedValue(offline);
            await read();
            expect(mockGetDocFromServer).toHaveBeenCalledTimes(3);
        });

        it('trusts a completed flag in the device cache without asking the server', async () => {
            mockGetDocFromCache.mockResolvedValueOnce(flag({ completed: true }));
            expect(await read()).toBe('complete');
            expect(mockGetDocFromServer).not.toHaveBeenCalled();
        });

        it('never trusts an unfinished or missing flag from the cache', async () => {
            mockGetDocFromCache.mockResolvedValueOnce(flag({ completed: false }));
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            expect(await read()).toBe('complete');
            expect(mockGetDocFromServer).toHaveBeenCalled();
        });

        it('remembers a finished setup on the device and asks nothing next time', async () => {
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            await read();
            expect(service.rememberedComplete()).toBe(true);

            vi.clearAllMocks();
            expect(await read()).toBe('complete');
            expect(mockGetDocFromCache).not.toHaveBeenCalled();
            expect(mockGetDocFromServer).not.toHaveBeenCalled();
        });

        it('remembers a legacy install found by the member check', async () => {
            mockAuthService.isFirstRun.mockReturnValue(of(false));
            await read();
            expect(service.rememberedComplete()).toBe(true);
        });

        it('does not remember an unfinished, first-run or unknown setup', async () => {
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: false }));
            await read();
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            await read();
            mockGetDocFromServer.mockRejectedValue(offline);
            await read();
            expect(service.rememberedComplete()).toBe(false);
        });

        it('asks the server, never the device, when the wizard page asks', async () => {
            localStorage.setItem(`${SETUP_COMPLETE_KEY}:project:(default)`, '1');
            mockGetDocFromCache.mockResolvedValueOnce(flag({ completed: true }));
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            const state = await new Promise<string>((resolve) => service.getOnboardingState({ fromServer: true }).subscribe(resolve));
            expect(state).toBe('first-run');
            expect(mockGetDocFromCache).not.toHaveBeenCalled();
        });

        // A database recreated under the same name: what the device kept is about the old one.
        it('forgets a remembered finish the server contradicts', async () => {
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            await read();
            expect(service.rememberedComplete()).toBe(true);

            mockAuthService.isFirstRun.mockReturnValue(of(true));
            await new Promise((resolve) => service.getOnboardingState({ fromServer: true }).subscribe(resolve));
            expect(service.rememberedComplete()).toBe(false);
        });

        it('keeps the remembered answer per project and database', () => {
            localStorage.setItem(`${SETUP_COMPLETE_KEY}:another-project:(default)`, '1');
            expect(service.rememberedComplete()).toBe(false);
        });

        it('still answers when the device refuses storage', async () => {
            const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
            const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
            mockGetDocFromServer.mockResolvedValueOnce(flag({ completed: true }));
            expect(await read()).toBe('complete');
            get.mockRestore();
            set.mockRestore();
        });
    });

    describe('markOnboardingComplete remembers', () => {
        it('remembers the finished setup on this device', async () => {
            await service.markOnboardingComplete();
            expect(service.rememberedComplete()).toBe(true);
        });

        it('remembers nothing when the write fails', async () => {
            mockSetDoc.mockRejectedValueOnce(new Error('fail'));
            await expect(service.markOnboardingComplete()).rejects.toThrow('fail');
            expect(service.rememberedComplete()).toBe(false);
        });
    });

    describe('shouldShowOnboarding', () => {
        const read = () => new Promise<boolean>((resolve) => {
            service.shouldShowOnboarding().subscribe(resolve);
        });

        it('should be false when setup is complete', async () => {
            mockGetDocFromServer.mockResolvedValueOnce({ exists: () => true, data: () => ({ completed: true }) });
            expect(await read()).toBe(false);
        });

        const inProgress = (startedBy?: string) =>
            mockGetDocFromServer.mockResolvedValueOnce({
                exists: () => true,
                data: () => ({ completed: false, ...(startedBy ? { startedBy } : {}) }),
            });

        it('should be true for the admin who started an unfinished wizard', async () => {
            inProgress('admin-uid');
            mockAuth.currentUser = { uid: 'admin-uid' };
            expect(await read()).toBe(true);
        });

        it('should be false for signed-out visitors while setup is unfinished', async () => {
            // The lock this prevents: every visitor, and /signup where the admin
            // signs in, used to be sent to a wizard with no sign-in form.
            inProgress('admin-uid');
            expect(await read()).toBe(false);
        });

        it('should be false for anyone else signed in while setup is unfinished', async () => {
            inProgress('admin-uid');
            mockAuth.currentUser = { uid: 'someone-else' };
            expect(await read()).toBe(false);
        });

        it('should be true for any signed-in user on a flag that predates startedBy', async () => {
            inProgress();
            mockAuth.currentUser = { uid: 'admin-uid' };
            expect(await read()).toBe(true);
        });

        it('should be true on a genuine first run', async () => {
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            expect(await read()).toBe(true);
        });

        it('should be false, for a signed-in admin too, when the server cannot be reached', async () => {
            mockGetDocFromServer.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }));
            mockAuthService.isFirstRun.mockReturnValue(of(true));
            mockAuth.currentUser = { uid: 'admin-uid' };
            expect(await read()).toBe(false);
        });
    });

    describe('resumeAccess', () => {
        const read = () => new Promise<string>((resolve) => {
            service.resumeAccess().subscribe(resolve);
        });
        const inProgress = () => mockGetDocFromServer.mockResolvedValueOnce({
            exists: () => true,
            data: () => ({ completed: false, startedBy: 'admin-uid' }),
        });

        it('is owner for the admin who started setup', async () => {
            inProgress();
            mockAuth.currentUser = { uid: 'admin-uid' };
            expect(await read()).toBe('owner');
        });

        it('is signed-out when nobody is signed in', async () => {
            inProgress();
            expect(await read()).toBe('signed-out');
        });

        it('is other for a different signed-in user', async () => {
            inProgress();
            mockAuth.currentUser = { uid: 'someone-else' };
            expect(await read()).toBe('other');
        });
    });
});
