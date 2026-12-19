import { describe, expect, it } from 'vitest';
import { withoutRecordIds } from './address-ids';

describe('withoutRecordIds (docs/features/analytics.html#ids)', () => {
    it('replaces record and account ids in the path and the query', () => {
        expect(withoutRecordIds('https://site.test/child/aB3dE6gH9jK2mN5pQ8sT/edit')).toBe('https://site.test/child/:id/edit');
        expect(withoutRecordIds('/x?child=aB3dE6gH9jK2mN5pQ8sT&step=2')).toBe('/x?child=:id&step=2');
        expect(withoutRecordIds('/u/Zx8Kq2LmN4pR6tV8wY0aB2cD4eF6')).toBe('/u/:id');
    });

    it('keeps page numbers, slugs, long words and short codes, and drops the fragment', () => {
        expect(withoutRecordIds('/learn/chapter/12/games')).toBe('/learn/chapter/12/games');
        expect(withoutRecordIds('/p/how-to-read-sanskrit-with-your-child')).toBe('/p/how-to-read-sanskrit-with-your-child');
        expect(withoutRecordIds('/p/internationalizations')).toBe('/p/internationalizations');
        expect(withoutRecordIds('/x?utm_source=news#part')).toBe('/x?utm_source=news');
        expect(withoutRecordIds('')).toBe('');
    });
});
