/**
 * The days of a free plan: a day is `2027-02-28` in the site's time zone, and a free plan
 * runs to the last moment of its end day (freePlans.ts). Pure, no I/O.
 */
import { zonedTime } from '../scheduled/tasks.js';

/** The furthest ahead a free plan may end, in years from today. */
export const MAX_FREE_YEARS = 2;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Year, month and day of a day key that is a real date, else null (31 February is not one). */
function partsOf(day: unknown): [number, number, number] | null {
  const found = typeof day === 'string' ? DAY.exec(day) : null;
  if (!found) return null;
  const [y, m, d] = found.slice(1).map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? [y, m, d] : null;
}

/** The day a zone's calendar shows at a moment. */
export function dayIn(zone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return `${pad(get('year'), 4)}-${pad(get('month'))}-${pad(get('day'))}`;
}

/** The last day a free plan given today may end on; 29 February gives the 28th. */
export function lastDayAllowed(today: string): string {
  const [y, m, d] = partsOf(today)!;
  const lastOfMonth = new Date(Date.UTC(y + MAX_FREE_YEARS, m, 0)).getUTCDate();
  return `${pad(y + MAX_FREE_YEARS, 4)}-${pad(m)}-${pad(Math.min(d, lastOfMonth))}`;
}

/** The last moment of a day in a zone. */
export function endOfDay(day: string, zone: string): Date {
  const [y, m, d] = partsOf(day)!;
  return new Date(zonedTime(y, m, d + 1, 0, 0, zone).getTime() - 1);
}

export type DayProblem = 'bad-date' | 'past-date' | 'too-far';

/** What is wrong with a day as the end of a free plan, or null when it will do. */
export function endDayProblem(day: unknown, zone: string, now: Date): DayProblem | null {
  if (!partsOf(day)) return 'bad-date';
  const today = dayIn(zone, now);
  if ((day as string) < today) return 'past-date';
  return (day as string) > lastDayAllowed(today) ? 'too-far' : null;
}
