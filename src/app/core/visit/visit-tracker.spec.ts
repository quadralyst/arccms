/**
 * VisitTracker: visit details in the app (specs/visit-details-spec.md).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { SiteUsageService } from '../../pages/admin/(settings)/site-usage/site-usage.service';
import type { ILocationLookup } from '../../pages/admin/(settings)/site-usage/site-usage.model';
import { PLACE_MAX_AGE_MS, SESSION_DATA_KEY, VISIT_ENTRY_KEY, VISIT_GAP_MS, VisitTracker, appBuildOf, placeFrom, utmOf } from './visit-tracker';
import { DEFAULT_VISIT_SCOPE, SUPPORT_GROUP_IDS, supportFields, type VisitScopeChoice } from '../../../shared/utils/visit-details';
import type { CustomVisitDetails } from './visit-scope';

const ON: ILocationLookup = { on: true, provider: 'ipapi', withoutConsent: false };
const OFF: ILocationLookup = { on: false, provider: 'ipapi', withoutConsent: false };

function setup(options: {
    consent?: 'accepted' | 'rejected'; banner?: boolean; lookup?: ILocationLookup;
    scope?: Partial<VisitScopeChoice>; lock?: CustomVisitDetails; loaded?: boolean;
} = {}) {
    if (options.consent) localStorage.setItem('arc_site_usage', options.consent);
    const events = new Subject<unknown>();
    const usage = {
        consent: signal(options.consent ?? 'pending'),
        settingsLoaded: signal(options.loaded ?? true),
        bannerEnabled: signal(options.banner ?? false),
        locationLookup: signal(options.lookup ?? OFF),
        visitScope: signal<VisitScopeChoice>({ ...DEFAULT_VISIT_SCOPE, ...options.scope }),
        visitLock: options.lock ?? {},
    };
    TestBed.configureTestingModule({
        providers: [
            { provide: SiteUsageService, useValue: usage },
            { provide: Router, useValue: { events, url: '/' } },
        ],
    });
    const tracker = TestBed.inject(VisitTracker);
    tracker.start();
    TestBed.tick();
    const navigate = (url: string) => events.next(new NavigationEnd(1, url, url));
    return { tracker, usage, navigate };
}

const stored = () => JSON.parse(localStorage.getItem(SESSION_DATA_KEY) ?? 'null');
const placeAnswer = { ip: '203.0.113.9', country_name: 'India', region: 'Maharashtra', city: 'Pune', timezone: 'Asia/Kolkata' };

describe('VisitTracker', () => {
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        history.replaceState({}, '', '/?utm_source=news&utm_campaign=launch&plan=pro');
        fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => placeAnswer });
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
        TestBed.resetTestingModule();
        history.replaceState({}, '', '/');
        delete (document as unknown as { visibilityState?: string }).visibilityState;
    });

    describe('without consent', () => {
        it('tracks and stores nothing, and sends only the campaign, the zone and the throwaway flag', async () => {
            const { tracker } = setup({ consent: 'rejected', lookup: ON });
            window.dispatchEvent(new Event('click'));
            const details = await tracker.collect('asha@mailinator.com');
            expect(details).toEqual({
                utmSource: 'news', utmCampaign: 'launch', deviceTimeZone: expect.any(String), isDisposableEmail: true, detailsAllowed: false,
            });
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            expect(sessionStorage.getItem(VISIT_ENTRY_KEY)).toBeNull();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('waits for an answer while the site shows the banner', async () => {
            const { tracker } = setup({ banner: true, lookup: ON });
            expect(tracker.trackingAllowed()).toBe(false);
            expect((await tracker.collect())['detailsAllowed']).toBe(false);
        });

        it('looks up the place only once a sign-up starts, when the site chose so, and keeps it in memory only', async () => {
            const { tracker } = setup({ consent: 'rejected', lookup: { ...ON, withoutConsent: true } });
            expect(fetchMock).not.toHaveBeenCalled();
            tracker.signupStarted();
            const details = await tracker.collect();
            expect(fetchMock).toHaveBeenCalledWith('https://ipapi.co/json/', expect.anything());
            expect(details).toMatchObject({ country: 'India', region: 'Maharashtra', city: 'Pune', timezone: 'Asia/Kolkata', detailsAllowed: false });
            expect(details).not.toHaveProperty('ipAddress');
            expect(details).not.toHaveProperty('visitCount');
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
        });

        it('does not look up the place without consent when the site did not choose so', async () => {
            const { tracker } = setup({ consent: 'rejected', lookup: ON });
            tracker.signupStarted();
            expect(await tracker.collect()).not.toHaveProperty('country');
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe('with consent', () => {
        it('starts a visit: counts it and the page, and keeps where they first came from', async () => {
            const { tracker } = setup({ consent: 'accepted' });
            const data = stored();
            expect(data).toMatchObject({ visitCount: 1, pagesViewed: 1, firstTouch: { source: 'news', campaign: 'launch' } });
            expect(data.firstTouch.landingPage).toContain('utm_source=news');
            const details = await tracker.collect('asha@example.com');
            expect(details).toMatchObject({
                utmSource: 'news', utmCampaign: 'launch', firstSource: 'news', firstCampaign: 'launch',
                visitCount: 1, pagesViewed: 1, isReturnVisitor: false, daysToSignup: 0,
                queryParams: { plan: 'pro' }, isDisposableEmail: false, detailsAllowed: true,
                deviceTimeZone: expect.any(String), timezone: expect.any(String),
            });
        });

        it('counts each page outside the admin area, and keeps the visit\'s campaign on a later page', async () => {
            const { tracker, navigate } = setup({ consent: 'accepted' });
            navigate('/about');
            navigate('/admin/users');
            navigate('/about');
            history.replaceState({}, '', '/signup');
            navigate('/signup');
            const details = await tracker.collect();
            expect(details.pagesViewed).toBe(4);
            expect(details).toMatchObject({ utmSource: 'news', entryPage: expect.stringContaining('utm_source=news') });
            expect(details.landingPage).toContain('/signup');
        });

        it('keeps the first visit and counts a new visit after a long gap', async () => {
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify({
                firstVisitTimestamp: Date.now() - 3 * 86_400_000, lastVisitTimestamp: Date.now() - VISIT_GAP_MS - 1000,
                visitCount: 2, maxScrollDepthPercent: 40, totalTimeOnPageMs: 5000, formStartCount: 0,
                pagesViewed: 6, firstTouch: { source: 'search.example' },
            }));
            sessionStorage.setItem(VISIT_ENTRY_KEY, JSON.stringify({ entryPage: 'https://site.test/old', utm: {}, at: 1 }));
            const { tracker } = setup({ consent: 'accepted' });
            const details = await tracker.collect();
            expect(details).toMatchObject({ visitCount: 3, isReturnVisitor: true, pagesViewed: 7, firstSource: 'search.example', daysToSignup: 3 });
        });

        it('carries on the same visit within the gap', () => {
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify({
                firstVisitTimestamp: Date.now() - 60_000, lastVisitTimestamp: Date.now() - 60_000,
                visitCount: 1, maxScrollDepthPercent: 0, totalTimeOnPageMs: 0, formStartCount: 0, pagesViewed: 2,
            }));
            sessionStorage.setItem(VISIT_ENTRY_KEY, JSON.stringify({ entryPage: 'https://site.test/', utm: { utmSource: 'mail' }, at: 1 }));
            setup({ consent: 'accepted' });
            expect(stored()).toMatchObject({ visitCount: 1, pagesViewed: 3 });
        });

        it('treats another tab within the gap as the same visit, with its own entry', () => {
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify({
                firstVisitTimestamp: Date.now() - 60_000, lastVisitTimestamp: Date.now() - 60_000,
                visitCount: 1, maxScrollDepthPercent: 0, totalTimeOnPageMs: 0, formStartCount: 0, pagesViewed: 2,
            }));
            setup({ consent: 'accepted' });
            expect(stored()).toMatchObject({ visitCount: 1, pagesViewed: 3 });
            expect(JSON.parse(sessionStorage.getItem(VISIT_ENTRY_KEY)!)).toMatchObject({ utm: { utmSource: 'news' } });
        });

        it('stops and deletes the visit history when the visitor withdraws consent', async () => {
            const { tracker, usage, navigate } = setup({ consent: 'accepted' });
            expect(stored()).not.toBeNull();
            localStorage.setItem('arc_site_usage', 'rejected');
            usage.consent.set('rejected');
            TestBed.tick();
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            expect(sessionStorage.getItem(VISIT_ENTRY_KEY)).toBeNull();
            navigate('/about');
            window.dispatchEvent(new Event('scroll'));
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            expect((await tracker.collect()).detailsAllowed).toBe(false);
        });

        it('counts a form start once on each page', () => {
            const { tracker, navigate } = setup({ consent: 'accepted' });
            tracker.signupStarted();
            navigate('/signup');
            tracker.signupStarted();
            expect(stored().formStartCount).toBe(2);
        });

        it('counts only visible time, saved when the page is hidden', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            const { tracker } = setup({ consent: 'accepted' });
            vi.setSystemTime(Date.now() + 10_000);
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
            expect(stored().totalTimeOnPageMs).toBeGreaterThanOrEqual(10_000);
            vi.setSystemTime(Date.now() + 60_000);
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
            const details = await tracker.collect();
            expect(details.totalTimeOnPageMs).toBeLessThan(20_000);
            expect(details.tabSwitchCount).toBe(1);
        });

        it('counts a form start only once on the same page', () => {
            const { tracker } = setup({ consent: 'accepted' });
            tracker.signupStarted();
            tracker.signupStarted();
            expect(stored().formStartCount).toBe(1);
        });

        it('looks up the place once, keeps it without the IP address, and again after a week', async () => {
            const { tracker } = setup({ consent: 'accepted', lookup: ON });
            const details = await tracker.collect();
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(details).toMatchObject({ country: 'India', city: 'Pune', timezone: 'Asia/Kolkata' });
            expect(stored().location).toMatchObject({ country: 'India', city: 'Pune' });
            expect(JSON.stringify(stored())).not.toContain('203.0.113.9');
            TestBed.resetTestingModule();

            setup({ consent: 'accepted', lookup: ON });
            await Promise.resolve();
            expect(fetchMock).toHaveBeenCalledTimes(1);
            TestBed.resetTestingModule();

            const old = stored();
            old.location.at = Date.now() - PLACE_MAX_AGE_MS - 1;
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify(old));
            const again = setup({ consent: 'accepted', lookup: { ...ON, provider: 'ipinfo' } });
            await again.tracker.collect();
            expect(fetchMock).toHaveBeenLastCalledWith('https://ipinfo.io/json', expect.anything());
        });

        it('gives no place, and no error, when the lookup fails', async () => {
            fetchMock.mockRejectedValue(new Error('offline'));
            const { tracker } = setup({ consent: 'accepted', lookup: ON });
            const details = await tracker.collect();
            expect(details).not.toHaveProperty('country');
            expect(details.timezone).toBe(details.deviceTimeZone);
        });

        it('does not look up the place while the site has it off', async () => {
            const { tracker } = setup({ consent: 'accepted', lookup: OFF });
            await tracker.collect();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('starts tracking once the visitor accepts the banner', async () => {
            const { tracker, usage } = setup({ banner: true });
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            localStorage.setItem('arc_site_usage', 'accepted');
            usage.consent.set('accepted');
            TestBed.tick();
            expect(stored()).toMatchObject({ visitCount: 1 });
            expect((await tracker.collect()).detailsAllowed).toBe(true);
        });
    });

    describe('in the support scope (docs/features/visit-details.html#scope)', () => {
        const SUPPORT = { scope: 'support' as const };
        const HISTORY = { firstVisitTimestamp: 1, lastVisitTimestamp: Date.now(), visitCount: 3, maxScrollDepthPercent: 0, totalTimeOnPageMs: 0, formStartCount: 0 };

        it('tracks and stores nothing, even with consent, and deletes a history kept before', async () => {
            localStorage.setItem(SESSION_DATA_KEY, JSON.stringify(HISTORY));
            sessionStorage.setItem(VISIT_ENTRY_KEY, JSON.stringify({ entryPage: 'x', utm: {}, at: 1 }));
            const { tracker, navigate } = setup({ consent: 'accepted', scope: SUPPORT, lookup: ON });
            navigate('/pricing');
            window.dispatchEvent(new Event('click'));
            expect(tracker.trackingAllowed()).toBe(false);
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            expect(sessionStorage.getItem(VISIT_ENTRY_KEY)).toBeNull();
            expect(fetchMock).not.toHaveBeenCalled();
            expect(localStorage.getItem('arc_site_usage')).toBe('accepted');
        });

        it('sends the support fields for everyone, whatever the consent, and nothing of the visit', async () => {
            for (const consent of ['accepted', 'rejected'] as const) {
                const { tracker } = setup({ consent, scope: SUPPORT });
                const details = await tracker.collect('asha@mailinator.com');
                for (const key of Object.keys(details)) expect(supportFields(SUPPORT_GROUP_IDS)).toContain(key);
                expect(details).toMatchObject({ deviceType: expect.any(String), operatingSystem: expect.any(String), deviceTimeZone: expect.any(String), isDisposableEmail: true });
                for (const field of ['utmSource', 'utmCampaign', 'queryParams', 'pagesViewed', 'clickCount', 'detailsAllowed', 'landingPage']) {
                    expect(details).not.toHaveProperty(field);
                }
                TestBed.resetTestingModule();
                localStorage.clear();
            }
        });

        it('keeps only the groups chosen', async () => {
            const { tracker } = setup({ scope: { scope: 'support', groups: ['time'] } });
            expect(Object.keys(await tracker.collect()).sort()).toEqual(['deviceTimeZone', 'timezoneOffset']);
        });

        it('looks up the place once a sign-up starts, for everyone, in memory only, cut to the precision', async () => {
            const { tracker } = setup({ consent: 'rejected', scope: { scope: 'support', precision: 'region' }, lookup: ON });
            expect(fetchMock).not.toHaveBeenCalled();
            tracker.signupStarted();
            const details = await tracker.collect();
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(details).toMatchObject({ country: 'India', region: 'Maharashtra', timezone: 'Asia/Kolkata' });
            expect(details).not.toHaveProperty('city');
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
        });

        it('looks up no place when the place group is off or the lookup is off', async () => {
            setup({ scope: { scope: 'support', groups: ['device'] }, lookup: ON }).tracker.signupStarted();
            TestBed.resetTestingModule();
            setup({ scope: SUPPORT, lookup: OFF }).tracker.signupStarted();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('looks up the place when the settings arrive after the sign-up page opened', async () => {
            const { tracker, usage } = setup({ scope: SUPPORT, lookup: OFF, loaded: false });
            tracker.signupStarted();
            expect(fetchMock).not.toHaveBeenCalled();
            usage.locationLookup.set(ON);
            usage.settingsLoaded.set(true);
            TestBed.tick();
            expect(fetchMock).toHaveBeenCalledTimes(1);
        });

        it('waits for the settings before tracking an accepted visitor, unless the app locked the scope', () => {
            const waiting = setup({ consent: 'accepted', loaded: false });
            expect(waiting.tracker.trackingAllowed()).toBe(false);
            expect(stored()).toBeNull();
            waiting.usage.settingsLoaded.set(true);
            TestBed.tick();
            expect(stored()).toMatchObject({ visitCount: 1 });
            TestBed.resetTestingModule();
            localStorage.clear();
            localStorage.setItem('arc_site_usage', 'accepted');
            const locked = setup({ consent: 'accepted', loaded: false, lock: { scope: 'consent' } });
            expect(locked.tracker.trackingAllowed()).toBe(true);
        });

        it('stops tracking and deletes the history when the site switches to the support scope', async () => {
            const { usage } = setup({ consent: 'accepted' });
            expect(stored()).toMatchObject({ visitCount: 1 });
            usage.visitScope.set({ ...DEFAULT_VISIT_SCOPE, scope: 'support' });
            TestBed.tick();
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
            window.dispatchEvent(new Event('scroll'));
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();            usage.visitScope.set(DEFAULT_VISIT_SCOPE);
            TestBed.tick();
            expect(stored()).not.toBeNull();
            usage.visitScope.set({ ...DEFAULT_VISIT_SCOPE, scope: 'support' });
            TestBed.tick();
            expect(localStorage.getItem(SESSION_DATA_KEY)).toBeNull();
        });
    });

    describe('the place precision in the consent scope', () => {
        it('leaves the city out at the region, as the server does', async () => {
            const { tracker } = setup({ consent: 'rejected', scope: { precision: 'country' }, lookup: { ...ON, withoutConsent: true } });
            tracker.signupStarted();
            const details = await tracker.collect();
            expect(details).toMatchObject({ country: 'India', timezone: 'Asia/Kolkata', detailsAllowed: false });
            expect(details).not.toHaveProperty('region');
            expect(details).not.toHaveProperty('city');
        });
    });

    describe('on a website page the app draws (arc-site.js)', () => {
        it('lends arc-site.js its details and form starts, so a page is counted once, and takes them back when it goes', async () => {
            // The clock stands still, so the two sets match on the time fields too.
            vi.useFakeTimers({ toFake: ['Date'] });
            const { tracker } = setup({ consent: 'accepted' });
            const shared = (window as Window & { arcVisitDetails?: { collect(e?: string): Promise<Record<string, unknown>>; signupStarted(): void } }).arcVisitDetails!;
            expect(await shared.collect('a@b.com')).toEqual(await tracker.collect('a@b.com'));
            shared.signupStarted();
            expect(stored().formStartCount).toBe(1);
            TestBed.resetTestingModule();
            expect((window as Window & { arcVisitDetails?: unknown }).arcVisitDetails).toBeUndefined();
        });
    });

    describe('helpers', () => {
        it('names the build with its commit, either alone, or nothing', () => {
            const version = { text: 'v1.2.0.25 android', version: '1.2.0', build: 25, label: 'android', commit: '533b6d02' };
            expect(appBuildOf(version)).toBe('v1.2.0.25 android (533b6d02)');
            expect(appBuildOf({ ...version, commit: '' })).toBe('v1.2.0.25 android');
            expect(appBuildOf({ ...version, text: '' })).toBe('533b6d02');
            expect(appBuildOf({ ...version, text: '', commit: '' })).toBeUndefined();
        });

        it('reads the campaign tags of an address', () => {
            expect(utmOf('?utm_source=a&utm_term=b&x=1')).toEqual({ utmSource: 'a', utmTerm: 'b' });
        });

        it('reads either service\'s answer and leaves the IP address out', () => {
            expect(placeFrom({ ip: '1.2.3.4', country: 'IN', region: 'MH', city: 'Pune', timezone: 'Asia/Kolkata' }, 5))
                .toEqual({ country: 'India', region: 'MH', city: 'Pune', timezone: 'Asia/Kolkata', at: 5 });
            expect(placeFrom({ country_name: 'India', country: 'IN' }, 5).country).toBe('India');
        });
    });
});
