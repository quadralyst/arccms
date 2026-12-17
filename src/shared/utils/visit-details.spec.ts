import * as app from './visit-details';
import * as server from '../../../functions/src/shared/visit-details';

describe('visit details', () => {
    describe('parity with the functions copy', () => {
        it('has the same field list, groups, consent subsets and caps', () => {
            expect(server.VISIT_DETAIL_GROUPS).toEqual(app.VISIT_DETAIL_GROUPS);
            expect(server.VISIT_DETAIL_FIELDS).toEqual(app.VISIT_DETAIL_FIELDS);
            expect(server.NO_CONSENT_FIELDS).toEqual(app.NO_CONSENT_FIELDS);
            expect(server.PLACE_FIELDS).toEqual(app.PLACE_FIELDS);
            expect([server.MAX_META_KEYS, server.MAX_META_KEY, server.MAX_META_VALUE, server.MAX_META_PARAMS, server.MAX_META_PARAM])
                .toEqual([app.MAX_META_KEYS, app.MAX_META_KEY, app.MAX_META_VALUE, app.MAX_META_PARAMS, app.MAX_META_PARAM]);
        });

        it.each([
            ['nothing', undefined],
            ['text', 'rubbish'],
            ['a list', [1, 2]],
            ['a normal visit', { utmSource: 'news', visitCount: 3, isTouchDevice: true, queryParams: { a: 'b' } }],
            ['long and odd values', { referrerUrl: 'x'.repeat(900), __proto__x__: 1, nested: { deep: { no: 1 } }, n: NaN, f: () => 1 }],
            ['too many keys', Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]))],
        ])('trims %s the same way', (_label, input) => {
            expect(server.trimVisitDetails(input)).toEqual(app.trimVisitDetails(input));
        });

        it('has the same scope groups, defaults and precisions', () => {
            expect(server.SUPPORT_GROUPS).toEqual(app.SUPPORT_GROUPS);
            expect(server.SUPPORT_ALWAYS).toEqual(app.SUPPORT_ALWAYS);
            expect(server.DEFAULT_VISIT_SCOPE).toEqual(app.DEFAULT_VISIT_SCOPE);
            expect(server.PLACE_PRECISIONS).toEqual(app.PLACE_PRECISIONS);
        });

        it.each([
            ['nothing', undefined],
            ['support', { visitScope: 'support' }],
            ['support with groups and a precision', { visitScope: 'support', visitGroups: ['place', 'app', 'x'], location: { precision: 'country' } }],
            ['odd values', { visitScope: 7, visitGroups: 'device', location: { precision: 'street' } }],
        ])('reads and applies the scope of %s the same way', (_label, settings) => {
            const details = { utmSource: 'n', deviceType: 'mobile', appBuild: 'v1', country: 'India', region: 'K', city: 'B', pagesViewed: 2, isDisposableEmail: true };
            expect(server.readVisitScope(settings)).toEqual(app.readVisitScope(settings));
            expect(server.scopeVisitDetails(details, server.readVisitScope(settings))).toEqual(app.scopeVisitDetails(details, app.readVisitScope(settings)));
        });

        it('works out days and sources the same way', () => {
            const now = Date.UTC(2026, 11, 16, 12);
            for (const first of [undefined, 0, now - 3.5 * 86_400_000, now + 1000]) {
                expect(server.daysBetween(first, now)).toBe(app.daysBetween(first, now));
            }
            for (const [utm, ref] of [[undefined, undefined], ['mail', 'https://a.com/'], [undefined, 'https://b.org/x'], [undefined, 'https://site.test/p'], [undefined, 'bad']]) {
                expect(server.sourceOf(utm, ref, 'site.test')).toBe(app.sourceOf(utm, ref, 'site.test'));
            }
        });
    });

    describe('trimVisitDetails', () => {
        it('keeps a normal set as it is', () => {
            const details = { utmSource: 'news', country: 'India', pagesViewed: 4, detailsAllowed: true, queryParams: { ref2: 'x' } };
            expect(app.trimVisitDetails(details)).toEqual(details);
        });

        it('cuts long text and drops what is not text, a number or yes/no', () => {
            const out = app.trimVisitDetails({ referrerUrl: 'x'.repeat(900), n: NaN, list: [1], fn: () => 1, __bad__: 'no' });
            expect(out).toEqual({ referrerUrl: 'x'.repeat(app.MAX_META_VALUE) });
        });

        it('keeps at most the cap of keys', () => {
            const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
            expect(Object.keys(app.trimVisitDetails(many))).toHaveLength(app.MAX_META_KEYS);
        });
    });

    describe('field list', () => {
        it('names every field once', () => {
            expect(new Set(app.VISIT_DETAIL_FIELDS).size).toBe(app.VISIT_DETAIL_FIELDS.length);
        });

        it('fits under the key cap, so a full set is never cut', () => {
            expect(app.VISIT_DETAIL_FIELDS.length).toBeLessThanOrEqual(app.MAX_META_KEYS);
        });

        it('keeps nothing of the visit in the no-consent subset', () => {
            for (const field of ['visitCount', 'totalTimeOnPageMs', 'deviceType', 'country', 'referrerUrl'] as const) {
                expect(app.NO_CONSENT_FIELDS).not.toContain(field);
            }
        });
    });

    describe('scope', () => {
        it('reads a missing or broken setting as today: the consent scope, every group, to the city', () => {
            expect(app.readVisitScope(undefined)).toEqual({ scope: 'consent', groups: ['device', 'connection', 'time', 'place', 'app'], precision: 'city' });
            expect(app.readVisitScope({ visitScope: 'SUPPORT', visitGroups: null })).toEqual(app.DEFAULT_VISIT_SCOPE);
        });

        it('keeps an empty list of groups as none, and the groups in their own order', () => {
            expect(app.readSupportGroups([])).toEqual([]);
            expect(app.readSupportGroups(['app', 'device'])).toEqual(['device', 'app']);
        });

        it('keeps every field in the consent scope, only the support fields in the support scope', () => {
            const details = { utmSource: 'n', pagesViewed: 2, deviceType: 'mobile' as const, deviceTimeZone: 'Asia/Kolkata', isDisposableEmail: false };
            expect(app.scopeVisitDetails(details, app.DEFAULT_VISIT_SCOPE)).toEqual(details);
            expect(app.scopeVisitDetails(details, { ...app.DEFAULT_VISIT_SCOPE, scope: 'support', groups: ['time'] }))
                .toEqual({ deviceTimeZone: 'Asia/Kolkata', isDisposableEmail: false });
        });

        it('names only known fields in the support groups, none of the visit or its source', () => {
            const support = app.supportFields(app.SUPPORT_GROUP_IDS);
            for (const field of support) expect(app.VISIT_DETAIL_FIELDS).toContain(field);
            for (const field of [...app.VISIT_DETAIL_GROUPS.source, ...app.VISIT_DETAIL_GROUPS.visit]) expect(support).not.toContain(field);
        });

        it('cuts the place to the precision', () => {
            const place = { country: 'India', region: 'Karnataka', city: 'Bengaluru', timezone: 'Asia/Kolkata' };
            expect(app.atPrecision(place, 'city')).toEqual(place);
            expect(app.atPrecision(place, 'region')).toEqual({ country: 'India', region: 'Karnataka', timezone: 'Asia/Kolkata' });
            expect(app.atPrecision(place, 'country')).toEqual({ country: 'India', timezone: 'Asia/Kolkata' });
        });
    });

    describe('helpers', () => {
        it('picks only the named fields that are set', () => {
            expect(app.pickVisitDetails({ utmSource: 'a', country: 'X', city: undefined }, ['utmSource', 'city'])).toEqual({ utmSource: 'a' });
        });

        it('counts whole days and nothing for a missing or future first visit', () => {
            const now = Date.UTC(2026, 11, 16);
            expect(app.daysBetween(now - 2.9 * 86_400_000, now)).toBe(2);
            expect(app.daysBetween(undefined, now)).toBeUndefined();
            expect(app.daysBetween(now + 5, now)).toBeUndefined();
        });

        it('names the source: campaign, else another site, else direct', () => {
            expect(app.sourceOf('mail', 'https://a.com/', 'site.test')).toBe('mail');
            expect(app.sourceOf(undefined, 'https://a.com/x', 'site.test')).toBe('a.com');
            expect(app.sourceOf(undefined, 'https://site.test/p', 'site.test')).toBe('direct');
            expect(app.sourceOf(undefined, 'not a url', 'site.test')).toBe('direct');
            expect(app.sourceOf(undefined, undefined, 'site.test')).toBe('direct');
        });
    });
});
