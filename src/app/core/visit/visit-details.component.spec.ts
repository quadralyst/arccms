/**
 * The admin's visit details panel (VisitDetailsComponent) and its rows (visit-detail-rows.ts).
 */
import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import en from '../../../assets/i18n/en.json';
import { VisitDetailsComponent } from './visit-details.component';
import { formatDuration, shortUrl, utcOffset, visitDetailGroups } from './visit-detail-rows';
import type { VisitDetails } from '../../../shared/utils/visit-details';

const t = (key: string) => key;

describe('visitDetailGroups', () => {
    it('shows nothing for no details', () => {
        expect(visitDetailGroups(null, t, 'en')).toEqual([]);
        expect(visitDetailGroups({}, t, 'en')).toEqual([]);
    });

    it('puts each field in its group, in order, and leaves out empty groups', () => {
        const groups = visitDetailGroups({ firstSource: 'direct', utmSource: 'news', country: 'India', visitCount: 2, deviceType: 'mobile', signupMethod: 'google' }, t, 'en');
        expect(groups.map((g) => g.id)).toEqual(['source', 'place', 'visit', 'device', 'other']);
        expect(groups[0].rows.map((r) => [r.key, r.value])).toEqual([['firstSource', 'admin.visit_details.direct'], ['utmSource', 'news']]);
        expect(groups[3].rows[0]).toMatchObject({ value: 'admin.visit_details.device_mobile', icon: 'fa-mobile-alt' });
        expect(groups[4].rows[0]).toMatchObject({ value: 'admin.visit_details.method_google' });
        expect(visitDetailGroups({ deviceType: 'mobile' }, t, 'en').map((g) => g.id)).toEqual(['device']);
    });

    it('leaves out zeros that say nothing, and shows the ones that do', () => {
        const rows = visitDetailGroups({ clickCount: 0, tabSwitchCount: 0, totalTimeOnPageMs: 0, scrollDepthPercent: 0, daysToSignup: 0 }, t, 'en').flatMap((g) => g.rows);
        expect(rows.map((r) => r.key)).toEqual(['daysToSignup', 'scrollDepthPercent']);
    });

    it('formats times, links, the offset, the hour and the day', () => {
        const rows = Object.fromEntries(visitDetailGroups({
            totalTimeOnPageMs: 3_900_000, timeOnPageMs: 250_000, landingPage: 'https://site.test/signup',
            timezoneOffset: -330, signupHour: 15, signupDayOfWeek: 1, email: undefined,
        } as VisitDetails, t, 'en-US').flatMap((g) => g.rows).map((r) => [r.key, r.value]));
        expect(rows).toMatchObject({ totalTimeOnPageMs: '1h 5m', timeOnPageMs: '4m 10s', landingPage: 'site.test/signup', timezoneOffset: 'UTC+5:30', signupHour: '3 PM', signupDayOfWeek: 'Monday' });
    });

    it('shows the device zone only when it differs from the place\'s', () => {
        const keys = (d: VisitDetails) => visitDetailGroups(d, t, 'en').flatMap((g) => g.rows).map((r) => r.key);
        expect(keys({ timezone: 'Asia/Kolkata', deviceTimeZone: 'Asia/Kolkata' })).toEqual(['timezone']);
        expect(keys({ timezone: 'Asia/Kolkata', deviceTimeZone: 'Europe/Zurich' })).toEqual(['timezone', 'deviceTimeZone']);
    });

    it('shows a value it does not know as nothing rather than a broken label', () => {
        const rows = visitDetailGroups({ deviceType: 'fridge' as never, signupMethod: 'carrier-pigeon' as never }, t, 'en');
        expect(rows).toEqual([]);
    });

    it('has small helpers that read well', () => {
        expect(formatDuration(12_000)).toBe('12s');
        expect(shortUrl(`https://site.test/${'a'.repeat(80)}`)).toHaveLength(60);
        expect(utcOffset(60)).toBe('UTC-1');
    });
});

describe('VisitDetailsComponent', () => {
    function render(details: VisitDetails | null) {
        TestBed.configureTestingModule({
            imports: [VisitDetailsComponent, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { defaultLang: 'en', availableLangs: ['en'] }, preloadLangs: true })],
        });
        const fixture = TestBed.createComponent(VisitDetailsComponent);
        fixture.componentRef.setInput('details', details);
        fixture.detectChanges();
        return fixture.nativeElement as HTMLElement;
    }

    it('draws a group per kind with its rows', () => {
        const el = render({ utmSource: 'news', city: 'Pune' });
        expect(el.querySelectorAll('[data-visit-group]').length).toBe(2);
        expect(el.querySelector('[data-visit-field="city"]')?.textContent).toContain('Pune');
        expect(el.textContent).toContain('City');
    });

    it('says when the visitor did not allow visit details, above what was still kept', () => {
        const el = render({ utmSource: 'news', detailsAllowed: false });
        expect(el.querySelector('[data-visit-not-allowed]')).not.toBeNull();
        expect(el.querySelector('[data-visit-field="utmSource"]')).not.toBeNull();
    });

    it('says a record kept in the support scope holds support details only, and shows the app build', () => {
        const html = render({ visitScope: 'support', deviceType: 'mobile', appBuild: 'v1.2.0.25 (533b6d02)', signupMethod: 'google' });
        expect(html.querySelector('[data-visit-support]')?.textContent).toContain('Support details only');
        expect(html.querySelector('[data-visit-not-allowed]')).toBeNull();
        expect(html.querySelector('[data-visit-field="appBuild"]')?.textContent).toContain('v1.2.0.25 (533b6d02)');
        expect(html.querySelector('[data-visit-field="visitScope"]')).toBeNull();
    });

    it('says nothing was recorded for an empty set', () => {
        expect(render({}).querySelector('[data-visit-none]')).not.toBeNull();
    });

    it('tells a host whether there is anything to show', () => {
        expect(VisitDetailsComponent.hasAny(null)).toBe(false);
        expect(VisitDetailsComponent.hasAny({})).toBe(false);
        expect(VisitDetailsComponent.hasAny({ city: 'Pune' })).toBe(true);
    });
});
