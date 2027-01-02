/** Times of the clock on the wall in a place, as moments (docs/app/clock-and-zones.html). */

const HOUR_MS = 60 * 60 * 1000;

/** What a clock in `zone` shows at a moment, as if it were UTC. */
function wallAt(ms: number, zone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(ms));
    const part = (type: string) => Number(parts.find((one) => one.type === type)?.value);
    return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
}

/** The day a moment falls on in `zone`, `yyyy-mm-dd`. */
export const dayIn = (ms: number, zone: string): string => new Date(wallAt(ms, zone)).toISOString().slice(0, 10);

/** The day and time a clock in `zone` shows at a moment, `yyyy-mm-ddThh:mm`. */
export const clockIn = (ms: number, zone: string): string => new Date(wallAt(ms, zone)).toISOString().slice(0, 16);

/**
 * The moment a clock in `zone` shows `day` and `time` (`yyyy-mm-dd`, `hh:mm`); null when that
 * is no day or time. A time the clocks jump over in spring is the same while later; one they
 * show twice in autumn is the first.
 */
export function momentIn(zone: string, day: string, time: string): number | null {
    const wall = /^\d{4}-\d\d-\d\d$/.test(day) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? Date.parse(`${day}T${time}:00Z`) : NaN;
    if (Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 10) !== day) return null;
    const offsets = [wall - 24 * HOUR_MS, wall + 24 * HOUR_MS].map((near) => wallAt(near, zone) - near);
    const moments = offsets.map((offset) => wall - offset).sort((a, b) => a - b);
    return moments.find((ms) => wallAt(ms, zone) === wall) ?? wall - offsets[0];
}
