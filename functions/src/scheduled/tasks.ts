/**
 * Scheduled tasks (specs/scheduled-tasks-spec.md, docs/reference/cloud-functions.html).
 *
 * Cloud Scheduler charges for every scheduled job, however often it runs, so Arc CMS has
 * one: `scheduledTasks`, every minute. Each piece of scheduled work is a task with its own
 * timetable, and each run starts the tasks due in its minute.
 *
 * Each task's next run is stored (task-runs.ts, specs/usernames-terms-dark-spec.md, S-D1):
 * a minute the scheduler missed is caught up once by the next run, and two runs of the
 * same minute never start a task twice. This file is the clock: the timetables, when
 * each is next due, and running the tasks.
 */
import { logger } from 'firebase-functions/v2';

/** A day of the week, for a weekly timetable. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * The clock a daily or weekly timetable reads: `'UTC'` (the default) or `'site'`, the
 * site's time zone (Settings/localization, docs/app/clock-and-zones.html), so a task at
 * 00:05 runs just after the site's midnight all year, summer time included.
 */
export type TaskZone = 'UTC' | 'site';

/** When a task runs. `every` and `hourly` are in UTC; `daily` and `weekly` in UTC unless `zone: 'site'`. */
export type ArcTimetable =
    /** Every so many minutes from midnight; must divide a day (1, 2, 5, 10, 15, 30, 60, 120 ...). */
    | { every: number }
    /** Once an hour, at this minute (0 to 59). */
    | { hourly: number }
    /** Once a day, at this time, 'HH:MM'. */
    | { daily: string; zone?: TaskZone }
    /** Once a week, on this day at this time, 'HH:MM'. */
    | { weekly: { day: Weekday; at: string }; zone?: TaskZone };

export interface ArcTask {
    /** Unique; letters, digits, '-' and '_', starting with a letter. Its log lines carry it. */
    name: string;
    when: ArcTimetable;
    /** The work. A one-line summary it returns goes in its log line. */
    run: () => Promise<string | void>;
}

/** How one task's run ended, as its log line says. */
export interface TaskOutcome {
    name: string;
    outcome: 'ok' | 'failed';
    ms: number;
}

const MINUTES_PER_DAY = 1440;
const NAME = /^[A-Za-z][\w-]*$/;
const DAILY = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Why a timetable cannot be used, or null when it can. */
function timetableProblem(when: ArcTimetable): string | null {
    const keys = when && typeof when === 'object' ? Object.keys(when).filter((k) => k !== 'zone') : [];
    if (keys.length !== 1) return 'needs exactly one of every, hourly, daily or weekly';
    const zone = (when as { zone?: unknown }).zone;
    if (zone !== undefined) {
        if (!('daily' in when) && !('weekly' in when)) return 'zone goes with daily or weekly only';
        if (zone !== 'UTC' && zone !== 'site') return `zone: '${String(zone)}' is not 'site' or 'UTC'`;
    }
    if ('every' in when) {
        const n = when.every;
        return Number.isInteger(n) && n >= 1 && n <= MINUTES_PER_DAY && MINUTES_PER_DAY % n === 0
            ? null
            : `every: ${String(n)} is not a whole number of minutes that divides a day (1, 2, 5, 10, 15, 30, 60 ...)`;
    }
    if ('hourly' in when) {
        const m = when.hourly;
        return Number.isInteger(m) && m >= 0 && m <= 59 ? null : `hourly: ${String(m)} is not a minute from 0 to 59`;
    }
    if ('daily' in when) return typeof when.daily === 'string' && DAILY.test(when.daily) ? null : `daily: '${String(when.daily)}' is not a time 'HH:MM'`;
    if ('weekly' in when) {
        const weekly = when.weekly as { day?: unknown; at?: unknown } | undefined;
        if (!weekly || !WEEKDAYS.includes(weekly.day as Weekday)) return `weekly: day is '${String(weekly?.day)}', not one of ${WEEKDAYS.join(', ')}`;
        return typeof weekly.at === 'string' && DAILY.test(weekly.at) ? null : `weekly: at '${String(weekly.at)}' is not a time 'HH:MM'`;
    }
    return `${keys[0]} is not a timetable: use every, hourly, daily or weekly`;
}

/** Throws, naming each mistake, on a name that is used twice or not allowed, or a timetable that cannot be used. */
export function checkTasks(tasks: readonly ArcTask[]): void {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const task of tasks) {
        const name = String(task?.name);
        if (!NAME.test(name)) problems.push(`"${name}" is not a task name: letters, digits, '-' and '_', starting with a letter`);
        else if (seen.has(name)) problems.push(`"${name}" is the name of two tasks`);
        seen.add(name);
        if (typeof task?.run !== 'function') problems.push(`"${name}" has no run function`);
        const problem = timetableProblem(task?.when);
        if (problem) problems.push(`"${name}": ${problem}`);
    }
    if (problems.length) throw new Error(`Scheduled tasks: ${problems.join('; ')}.`);
}

/** The start of the UTC minute a run is for: the time it was scheduled, or now when that cannot be read. */
export function minuteOf(scheduleTime: string | undefined, now = Date.now()): Date {
    const at = scheduleTime ? Date.parse(scheduleTime) : NaN;
    const ms = Number.isFinite(at) ? at : now;
    return new Date(Math.floor(ms / 60_000) * 60_000);
}

const MINUTE = 60_000;

/** The date and time a zone shows at this instant. */
function zonedParts(at: Date, zone: string): { year: number; month: number; day: number; hour: number; minute: number } {
    if (zone === 'UTC') {
        return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate(), hour: at.getUTCHours(), minute: at.getUTCMinutes() };
    }
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute') };
}

/** The instant a zone's clock shows this date and time (a time skipped by summer time moves on with the clock). */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, zone: string): Date {
    const wanted = Date.UTC(year, month - 1, day, hour, minute);
    let guess = wanted;
    for (let i = 0; i < 2; i++) {
        const p = zonedParts(new Date(guess), zone);
        const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
        guess += wanted - shown;
    }
    return new Date(guess);
}

/** The zone a timetable reads, given the site's zone. */
function zoneOf(when: ArcTimetable, siteZone: string): string {
    return (when as { zone?: TaskZone }).zone === 'site' ? siteZone : 'UTC';
}

/**
 * The first minute at or after `at` (or strictly after it, with `after: true`) when this
 * timetable is due, as the start of that minute. `siteZone` is the site's time zone, read
 * only by timetables with `zone: 'site'`.
 */
export function nextRun(when: ArcTimetable, at: Date, { after = false, siteZone = 'UTC' }: { after?: boolean; siteZone?: string } = {}): Date {
    const from = Math.floor(at.getTime() / MINUTE) * MINUTE + (after ? MINUTE : 0);
    if ('every' in when) return new Date(Math.ceil(from / (when.every * MINUTE)) * when.every * MINUTE);
    if ('hourly' in when) {
        const hour = Math.floor(from / (60 * MINUTE)) * 60 * MINUTE;
        const slot = hour + when.hourly * MINUTE;
        return new Date(slot >= from ? slot : slot + 60 * MINUTE);
    }
    const zone = zoneOf(when, siteZone);
    const time = 'daily' in when ? when.daily : when.weekly.at;
    const [h, m] = time.split(':').map(Number);
    const today = zonedParts(new Date(from), zone);
    for (let k = -1; k <= 8; k++) {
        const date = new Date(Date.UTC(today.year, today.month - 1, today.day + k));
        if ('weekly' in when && WEEKDAYS[date.getUTCDay()] !== when.weekly.day) continue;
        const slot = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), h, m, zone);
        if (slot.getTime() >= from) return slot;
    }
    /* c8 ignore next */
    throw new Error('nextRun: no slot found in nine days');
}

/** Whether a timetable is due in the minute that starts at `at`, by the clock alone. */
export function isDue(when: ArcTimetable, at: Date, siteZone = 'UTC'): boolean {
    const minute = new Date(Math.floor(at.getTime() / MINUTE) * MINUTE);
    return nextRun(when, minute, { siteZone }).getTime() === minute.getTime();
}

/** The tasks due in the UTC minute that starts at `at`, in the list's order. */
export function dueTasks(tasks: readonly ArcTask[], at: Date, siteZone = 'UTC'): ArcTask[] {
    return tasks.filter((task) => isDue(task.when, at, siteZone));
}

type Log = Pick<typeof logger, 'info' | 'error'>;

/**
 * Starts every task due at `at` together and waits for them all. A task that throws is
 * logged and the others carry on; nothing here throws. Each task leaves one log line
 * whose `arcTask`, `ms` and `outcome` fields say how it went, so the time each task takes
 * can be read in Logs Explorer (`jsonPayload.arcTask="cleanUpAi"`).
 */
export async function runDue(tasks: readonly ArcTask[], at: Date, log: Log = logger): Promise<TaskOutcome[]> {
    return runTasks(dueTasks(tasks, at), log);
}

/** Starts these tasks together and waits for them all, each leaving its log line. Never throws. */
export async function runTasks(due: readonly ArcTask[], log: Log = logger): Promise<TaskOutcome[]> {
    return Promise.all(due.map(async (task): Promise<TaskOutcome> => {
        const started = Date.now();
        try {
            const summary = await task.run();
            const ms = Date.now() - started;
            log.info(`${task.name}: done in ${ms} ms${summary ? `: ${summary}` : ''}`, { arcTask: task.name, ms, outcome: 'ok', ...(summary ? { summary } : {}) });
            return { name: task.name, outcome: 'ok', ms };
        } catch (err) {
            const ms = Date.now() - started;
            const error = err instanceof Error ? err.message : String(err);
            // The stack, so Error Reporting groups it and the line says where it broke.
            const stack = err instanceof Error ? err.stack : undefined;
            log.error(`${task.name}: failed after ${ms} ms: ${error}`, { arcTask: task.name, ms, outcome: 'failed', error, ...(stack ? { stack } : {}) });
            return { name: task.name, outcome: 'failed', ms };
        }
    }));
}

/**
 * Core's, the features' and the app's tasks as one checked list. The app's are named
 * `custom-<name>` in it, so they never clash with core's and their log lines say whose
 * they are.
 */
export function allTasks(core: readonly ArcTask[], features: readonly ArcTask[], custom: readonly ArcTask[]): readonly ArcTask[] {
    const list = [...core, ...features, ...custom.map((task) => ({ ...task, name: `custom-${String(task?.name)}` }))];
    checkTasks(list);
    return list;
}
