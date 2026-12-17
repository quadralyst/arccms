/**
 * A signup from a published page (public/assets/js/arc-site.js) records the same visit
 * details as one from the app (VisitTracker): the same fields, under the same names, from
 * the same list (src/shared/utils/visit-details.ts). The two are separate code, one plain
 * script and one Angular service, so this keeps them from drifting apart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Router } from '@angular/router';
import { Subject } from 'rxjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SiteUsageService } from '../../pages/admin/(settings)/site-usage/site-usage.service';
import { VisitTracker } from './visit-tracker';
import { DEFAULT_VISIT_SCOPE, SUPPORT_GROUPS, VISIT_DETAIL_FIELDS, readVisitScope, type VisitScopeChoice } from '../../../shared/utils/visit-details';
import { DISPOSABLE_EMAIL_DOMAINS } from '../../../shared/data/disposable-email-domains';
import { RENAMED } from '../time/zones';

const ARC_SITE = readFileSync(join(__dirname, '../../../../public/assets/js/arc-site.js'), 'utf8');

type ArcSite = { arcSite: { _internal: { signupMetadata: (email: string) => Record<string, unknown> } } };

const HISTORY = {
    firstVisitTimestamp: Date.now() - 2 * 86_400_000, lastVisitTimestamp: Date.now() - 60_000, visitCount: 2,
    maxScrollDepthPercent: 40, totalTimeOnPageMs: 500, formStartCount: 1, pagesViewed: 3,
    firstTouch: { source: 'search.example', referrerUrl: 'https://search.example/q' },
};
const ENTRY = { entryPage: 'https://site.test/?utm_source=news', referrerUrl: 'https://mail.example/', utm: { utmSource: 'news' }, at: Date.now() - 60_000 };

/**
 * The app's details, then the app's tracker ended: a published page has no app, and
 * arc-site.js would otherwise hand its details to it (window.arcVisitDetails).
 */
async function fromApp(email: string, scope: VisitScopeChoice = DEFAULT_VISIT_SCOPE): Promise<Record<string, unknown>> {
    TestBed.configureTestingModule({
        providers: [
            {
                provide: SiteUsageService,
                useValue: {
                    consent: signal('pending'), settingsLoaded: signal(true), bannerEnabled: signal(false),
                    locationLookup: signal({ on: false, provider: 'ipapi', withoutConsent: false }), visitScope: signal(scope), visitLock: {},
                },
            },
            { provide: Router, useValue: { events: new Subject(), url: '/' } },
        ],
    });
    const tracker = TestBed.inject(VisitTracker);
    tracker.start();
    TestBed.tick();
    window.dispatchEvent(new Event('click'));
    const details = await tracker.collect(email);
    TestBed.resetTestingModule();
    return details as Record<string, unknown>;
}

async function fromPage(email: string): Promise<Record<string, unknown>> {
    document.body.innerHTML = '<form data-waitlist-form data-waitlist-id="launch"><input name="email"></form>'
        + '<script src="/assets/js/arc-site.js" data-functions="https://x" data-project="p"></script>';
    new Function(ARC_SITE)();
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.dispatchEvent(new Event('click'));
    return (window as unknown as ArcSite).arcSite._internal.signupMetadata(email);
}

describe('visit details: published page and app', () => {
    beforeEach(() => {
        localStorage.clear();
        sessionStorage.clear();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) }));
    });

    afterEach(() => {
        delete (window as unknown as { arcSite?: unknown }).arcSite;
        TestBed.resetTestingModule();
        history.replaceState({}, '', '/');
        vi.unstubAllGlobals();
    });

    it('sends the same few things without consent', async () => {
        history.replaceState({}, '', '/?utm_source=news&plan=pro');
        localStorage.setItem('arc_site_usage', 'rejected');
        const app = await fromApp('asha@mailinator.com');
        const page = await fromPage('asha@mailinator.com');
        expect(page).toEqual(app);
        expect(app).toEqual({ utmSource: 'news', isDisposableEmail: true, deviceTimeZone: expect.any(String), detailsAllowed: false });
    });

    it('collects the same fields under the same names, every one of them on the shared list', async () => {
        history.replaceState({}, '', '/signup?utm_content=a&ref=X&plan=pro');
        localStorage.setItem('arc_site_usage', 'accepted');
        const seed = () => {
            localStorage.setItem('arc_session_data', JSON.stringify(HISTORY));
            sessionStorage.setItem('arc_visit_entry', JSON.stringify(ENTRY));
        };
        seed();
        const app = await fromApp('asha@example.com');
        seed();
        const page = await fromPage('asha@example.com');

        expect(Object.keys(page).sort()).toEqual(Object.keys(app).sort());
        for (const key of Object.keys(app)) expect(VISIT_DETAIL_FIELDS, key).toContain(key);
        for (const key of ['utmContent', 'referrerUrl', 'entryPage', 'landingPage', 'firstSource', 'firstReferrerUrl', 'deviceType', 'operatingSystem',
            'browser', 'screenResolution', 'deviceTimeZone', 'isReturnVisitor', 'visitCount', 'pagesViewed', 'daysToSignup', 'formStartCount',
            'isDisposableEmail', 'detailsAllowed', 'queryParams']) {
            expect(page[key], key).toEqual(app[key]);
        }
        expect(app).toMatchObject({ visitCount: 2, pagesViewed: 4, daysToSignup: 2, firstSource: 'search.example', referrerUrl: 'https://mail.example/', queryParams: { plan: 'pro' } });
    });

    it('sends the same support fields in the support scope, nothing of the visit, and keeps nothing (docs/features/visit-details.html#scope)', async () => {
        history.replaceState({}, '', '/signup?utm_source=news&plan=pro');
        localStorage.setItem('arc_site_usage', 'accepted');
        const settings = { visitScope: 'support', visitGroups: ['device', 'time'] };
        const app = await fromApp('asha@example.com', readVisitScope(settings));
        localStorage.setItem('arc_session_data', JSON.stringify(HISTORY));
        vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('Settings/site-usage')
            ? { ok: true, status: 200, json: async () => ({ fields: { visitScope: { stringValue: 'support' }, visitGroups: { arrayValue: { values: [{ stringValue: 'device' }, { stringValue: 'time' }] } } } }) }
            : { ok: false, status: 404, json: async () => ({}) })));
        const page = await fromPage('asha@example.com');

        expect(Object.keys(page).sort()).toEqual(Object.keys(app).sort());
        const allowed = new Set<string>(['isDisposableEmail', ...SUPPORT_GROUPS.device, ...SUPPORT_GROUPS.time]);
        for (const key of Object.keys(page)) expect(allowed.has(key), key).toBe(true);
        expect(page).toMatchObject({ deviceType: app['deviceType'], deviceTimeZone: app['deviceTimeZone'], isDisposableEmail: false });
        expect(localStorage.getItem('arc_session_data')).toBeNull();
    });

    it('keeps the same support groups', () => {
        const start = ARC_SITE.indexOf('var SUPPORT_GROUPS = {');
        const block = ARC_SITE.slice(start, ARC_SITE.indexOf('};', start));
        const groups = Object.fromEntries([...block.matchAll(/(\w+): \[([^\]]*)\]/g)].map((m) => [m[1], [...m[2].matchAll(/'([^']+)'/g)].map((f) => f[1])]));
        expect(groups).toEqual(SUPPORT_GROUPS);
    });

    it('flags the same throwaway addresses', () => {
        const start = ARC_SITE.indexOf('var DISPOSABLE_DOMAINS = [');
        const list = ARC_SITE.slice(start, ARC_SITE.indexOf('];', start));
        const domains = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        expect(new Set(domains)).toEqual(DISPOSABLE_EMAIL_DOMAINS);
    });

    it('gives old zone names their current names, as the app does', () => {
        const start = ARC_SITE.indexOf('var RENAMED_ZONES = {');
        const map = ARC_SITE.slice(start, ARC_SITE.indexOf('};', start));
        expect(Object.fromEntries([...map.matchAll(/'([^']+)': '([^']+)'/g)].map((m) => [m[1], m[2]]))).toEqual(RENAMED);
    });
});
