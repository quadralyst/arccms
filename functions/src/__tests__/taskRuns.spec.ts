/**
 * Stored next runs, weekly timetables and the site's zone (specs/usernames-terms-dark-spec.md, S-D1 to S-D3).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../init.js', () => ({ db: {} }));
vi.mock('../shared/site-settings.js', () => ({ getLocalizationSettings: vi.fn() }));
vi.mock('firebase-admin/firestore', () => {
    class Timestamp {
        constructor(private readonly ms: number) {}
        static fromMillis(ms: number) { return new Timestamp(ms); }
        static fromDate(date: Date) { return new Timestamp(date.getTime()); }
        toMillis() { return this.ms; }
        toDate() { return new Date(this.ms); }
    }
    return { Timestamp };
});

import { Timestamp } from 'firebase-admin/firestore';
import { checkTasks, isDue, nextRun, type ArcTask } from '../scheduled/tasks.js';
import { claimDue, timetableKey } from '../scheduled/task-runs.js';

const at = (iso: string) => new Date(iso);
const run = async () => undefined;

describe('nextRun', () => {
    it('finds the next weekly slot, this week or next', () => {
        const weekly = { weekly: { day: 'mon' as const, at: '04:30' } };
        // 2026-11-30 is a Monday.
        expect(nextRun(weekly, at('2026-11-30T04:00:00Z')).toISOString()).toBe('2026-11-30T04:30:00.000Z');
        expect(nextRun(weekly, at('2026-11-30T04:30:00Z')).toISOString()).toBe('2026-11-30T04:30:00.000Z');
        expect(nextRun(weekly, at('2026-11-30T04:30:00Z'), { after: true }).toISOString()).toBe('2026-12-07T04:30:00.000Z');
        expect(nextRun(weekly, at('2026-12-02T10:00:00Z')).toISOString()).toBe('2026-12-07T04:30:00.000Z');
    });

    it('reads the site zone for zone: site, summer time included', () => {
        const midnight = { daily: '00:05', zone: 'site' as const };
        // New York: UTC-5 in winter, UTC-4 in summer.
        expect(nextRun(midnight, at('2026-12-01T12:00:00Z'), { siteZone: 'America/New_York' }).toISOString()).toBe('2026-12-02T05:05:00.000Z');
        expect(nextRun(midnight, at('2026-07-01T12:00:00Z'), { siteZone: 'America/New_York' }).toISOString()).toBe('2026-07-02T04:05:00.000Z');
        // Without zone: site, the same timetable is UTC whatever the site's zone.
        expect(nextRun({ daily: '00:05' }, at('2026-12-01T12:00:00Z'), { siteZone: 'America/New_York' }).toISOString()).toBe('2026-12-02T00:05:00.000Z');
    });

    it('a weekly task in the site zone runs on the site day', () => {
        const friday = { weekly: { day: 'fri' as const, at: '23:30' }, zone: 'site' as const };
        // Friday 23:30 in Kolkata (UTC+5:30) is Friday 18:00 UTC.
        expect(nextRun(friday, at('2026-12-01T00:00:00Z'), { siteZone: 'Asia/Kolkata' }).toISOString()).toBe('2026-12-04T18:00:00.000Z');
        expect(isDue(friday, at('2026-12-04T18:00:00Z'), 'Asia/Kolkata')).toBe(true);
        expect(isDue(friday, at('2026-12-04T23:30:00Z'), 'Asia/Kolkata')).toBe(false);
    });

    it('keeps every and hourly as they were', () => {
        expect(isDue({ every: 15 }, at('2026-12-01T10:45:00Z'))).toBe(true);
        expect(isDue({ every: 15 }, at('2026-12-01T10:46:00Z'))).toBe(false);
        expect(isDue({ hourly: 0 }, at('2026-12-01T10:00:00Z'))).toBe(true);
        expect(nextRun({ hourly: 30 }, at('2026-12-01T10:31:00Z')).toISOString()).toBe('2026-12-01T11:30:00.000Z');
    });
});

describe('checkTasks', () => {
    it('takes weekly and zone, and refuses them where they do not fit', () => {
        expect(() => checkTasks([{ name: 'a', when: { weekly: { day: 'sun', at: '09:00' }, zone: 'site' }, run }])).not.toThrow();
        expect(() => checkTasks([{ name: 'a', when: { weekly: { day: 'sunday', at: '09:00' } } as never, run }])).toThrow(/not one of sun, mon/);
        expect(() => checkTasks([{ name: 'a', when: { weekly: { day: 'sun', at: '9:00' } }, run }])).toThrow(/is not a time/);
        expect(() => checkTasks([{ name: 'a', when: { every: 5, zone: 'site' } as never, run }])).toThrow(/zone goes with daily or weekly/);
        expect(() => checkTasks([{ name: 'a', when: { daily: '09:00', zone: 'Europe/Zurich' } as never, run }])).toThrow(/not 'site' or 'UTC'/);
    });
});

describe('claimDue', () => {
    const daily: ArcTask = { name: 'daily', when: { daily: '04:30' }, run };
    const weekly: ArcTask = { name: 'weekly', when: { weekly: { day: 'mon', at: '04:30' } }, run };
    const entry = (task: ArcTask, iso: string) => ({ next: Timestamp.fromDate(at(iso)), when: timetableKey(task.when, 'UTC') });

    it('a new task first runs at its first slot from now, which may be this minute', () => {
        const now = claimDue([daily], {}, at('2026-12-01T04:30:00Z'), 'UTC');
        expect(now.due.map((t) => t.name)).toEqual(['daily']);
        expect(now.entries['daily'].next.toDate().toISOString()).toBe('2026-12-02T04:30:00.000Z');
        const later = claimDue([daily], {}, at('2026-12-01T05:00:00Z'), 'UTC');
        expect(later.due).toEqual([]);
        expect(later.entries['daily'].next.toDate().toISOString()).toBe('2026-12-02T04:30:00.000Z');
    });

    it('catches a missed run up once, and moves on to the next slot', () => {
        // The scheduler missed Monday 04:30; Tuesday 09:00 runs it once.
        const claimed = claimDue([weekly], { weekly: entry(weekly, '2026-11-30T04:30:00Z') }, at('2026-12-01T09:00:00Z'), 'UTC');
        expect(claimed.due.map((t) => t.name)).toEqual(['weekly']);
        expect(claimed.entries['weekly'].next.toDate().toISOString()).toBe('2026-12-07T04:30:00.000Z');
        // The same minute again (a retried call) finds nothing due.
        const again = claimDue([weekly], claimed.entries, at('2026-12-01T09:00:00Z'), 'UTC');
        expect(again.due).toEqual([]);
        expect(again.changed).toBe(false);
    });

    it('a changed timetable starts again from now', () => {
        const old = { next: Timestamp.fromDate(at('2026-12-01T04:30:00Z')), when: timetableKey({ daily: '03:00' }, 'UTC') };
        const claimed = claimDue([daily], { daily: old }, at('2026-12-01T04:00:00Z'), 'UTC');
        expect(claimed.due).toEqual([]);
        expect(claimed.entries['daily'].next.toDate().toISOString()).toBe('2026-12-01T04:30:00.000Z');
        expect(claimed.changed).toBe(true);
    });

    it('a change of the site zone counts as a changed timetable for zone: site', () => {
        const site: ArcTask = { name: 'site', when: { daily: '00:05', zone: 'site' }, run };
        expect(timetableKey(site.when, 'Europe/Zurich')).not.toBe(timetableKey(site.when, 'UTC'));
        expect(timetableKey(daily.when, 'Europe/Zurich')).toBe(timetableKey(daily.when, 'UTC'));
    });

    it('drops a task that is no longer in the list', () => {
        const claimed = claimDue([daily], { daily: entry(daily, '2026-12-02T04:30:00Z'), gone: entry(weekly, '2026-12-07T04:30:00Z') }, at('2026-12-01T05:00:00Z'), 'UTC');
        expect(Object.keys(claimed.entries)).toEqual(['daily']);
        expect(claimed.changed).toBe(true);
    });
});
