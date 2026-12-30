import { describe, expect, it } from 'vitest';
import { addPeriod, latestDay, suggestedEnd } from './free-plan-dates';

const monthly = { type: 'subscription', interval: 'month' } as const;
const yearly = { type: 'subscription', interval: 'year' } as const;

describe('the end date the Give form fills in', () => {
    it('is one month or one year on, and the last day of a shorter month', () => {
        expect(addPeriod('2026-12-30', 'month')).toBe('2027-01-30');
        expect(addPeriod('2027-01-31', 'month')).toBe('2027-02-28');
        expect(addPeriod('2028-01-31', 'month')).toBe('2028-02-29');
        expect(addPeriod('2027-12-31', 'month')).toBe('2028-01-31');
        expect(addPeriod('2026-12-30', 'year')).toBe('2027-12-30');
        expect(addPeriod('2028-02-29', 'year')).toBe('2029-02-28');
    });

    it('follows the product, and never passes the last day allowed', () => {
        expect(suggestedEnd(monthly, '2026-12-30', '2028-12-30')).toBe('2027-01-30');
        expect(suggestedEnd(yearly, '2026-12-30', '2028-12-30')).toBe('2027-12-30');
        expect(suggestedEnd({ type: 'one_time', interval: null }, '2026-12-30', '2028-12-30')).toBe('2027-12-30');
        expect(suggestedEnd({ type: 'subscription', interval: null }, '2026-12-30', '2028-12-30')).toBe('2027-01-30');
        expect(suggestedEnd(yearly, '2028-03-01', '2028-12-30')).toBe('2028-12-30');
    });

    it('counts from the latest of some days', () => {
        expect(latestDay('2026-12-30', null, '2027-01-20', undefined)).toBe('2027-01-20');
        expect(latestDay()).toBe('');
    });
});
