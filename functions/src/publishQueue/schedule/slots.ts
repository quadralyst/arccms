/** When approved entries go live: Settings/publishing, and the free times it gives (specs/mcp-server-spec.md, MC-D25). Pure. */
import { dayIn, momentIn } from '../../shared/zone-clock.js';

export interface PublishingTimes {
    /** 'hh:mm', in order, in the site's time zone. */
    times: string[];
    /** 0 (Sunday) to 6. */
    days: number[];
    paused: boolean;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const DEFAULT_TIMES: PublishingTimes = { times: ['09:00'], days: EVERY_DAY, paused: false };
/** Times in one day, the same as the dialog takes. */
export const MOST_TIMES = 12;

/** The stored setting, with the defaults for what is missing or cannot be read. */
export function readPublishingTimes(data: Record<string, unknown> | undefined): PublishingTimes {
    const list = (value: unknown) => (Array.isArray(value) ? value : []);
    const times = [...new Set(list(data?.['times']).filter((time): time is string => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)))].sort().slice(0, MOST_TIMES);
    const days = EVERY_DAY.filter((day) => list(data?.['days']).includes(day));
    return { times: times.length ? times : DEFAULT_TIMES.times, days: days.length ? days : DEFAULT_TIMES.days, paused: data?.['paused'] === true };
}

/** The day after, as a date with no clock in it. */
const next = (day: string): string => new Date(Date.parse(`${day}T12:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * The next `count` times after `from` that nothing is going live at yet. One entry goes at
 * each, so the times are also how many go live in a day. Around a clock change a time stays
 * what the clock on the wall shows.
 */
export function freeTimes(from: number, count: number, { times, days }: PublishingTimes, zone: string, taken: ReadonlySet<number>): number[] {
    const found: number[] = [];
    const used = new Set(taken);
    // 60 entries on one day a week is a little over a year; twice that is no endless loop.
    for (let day = dayIn(from, zone), tried = 0; found.length < count && tried < 1000; day = next(day), tried++) {
        if (!days.includes(new Date(`${day}T12:00:00Z`).getUTCDay())) continue;
        for (const time of times) {
            const at = momentIn(zone, day, time);
            if (at === null || at <= from || used.has(at) || found.length >= count) continue;
            used.add(at);
            found.push(at);
        }
    }
    return found;
}

