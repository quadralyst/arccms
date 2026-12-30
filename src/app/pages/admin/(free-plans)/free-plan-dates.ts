/**
 * The end date the Give a free plan form fills in. A day is `2027-02-28`, by the site's
 * calendar; the server checks it again (functions/src/dodo-payments/freePlanDates.ts).
 */
import type { GiftProduct } from './free-plans.service';

/** A day one month or one year on; a shorter month gives its last day (31 January, 28 February). */
export function addPeriod(day: string, period: 'month' | 'year'): string {
    const [y, m, d] = day.split('-').map(Number);
    const months = y * 12 + (m - 1) + (period === 'year' ? 12 : 1);
    const [year, month] = [Math.floor(months / 12), (months % 12) + 1];
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** The later of some days; empty ones do not count. */
export const latestDay = (...days: (string | null | undefined)[]): string => days.reduce<string>((late, day) => (day && day > late ? day : late), '');

/**
 * When a free plan of this product ends, unless the admin says otherwise: a month for a
 * monthly product, a year for a yearly one and for one bought once. Counted from today, or
 * from the end of what was paid for when that is later, and never past `lastDay`.
 */
export function suggestedEnd(product: Pick<GiftProduct, 'type' | 'interval'>, from: string, lastDay: string): string {
    const end = addPeriod(from, product.type === 'one_time' || product.interval === 'year' ? 'year' : 'month');
    return end > lastDay ? lastDay : end;
}
