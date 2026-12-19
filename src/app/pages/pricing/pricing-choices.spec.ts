import { describe, expect, it } from 'vitest';
import { buyPage } from './pricing-choices';

describe('buyPage (src/custom/pricing.ts)', () => {
    it('is a path on this site, or nothing', () => {
        expect(buyPage({})).toBeNull();
        expect(buyPage({ buyAt: '/app/buy' })).toBe('/app/buy');
        expect(buyPage({ buyAt: '//other.test/buy' })).toBeNull();
        expect(buyPage({ buyAt: '/\\other.test' })).toBeNull();
        expect(buyPage({ buyAt: 'https://other.test' })).toBeNull();
    });
});
