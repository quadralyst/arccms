/** Times of the clock on the wall (shared/zone-clock.ts): summer time both ways, and what is no time. */
import { describe, expect, it } from 'vitest';
import { clockIn, dayIn, momentIn } from '../shared/zone-clock.js';

const utc = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().slice(0, 16));

describe('momentIn', () => {
    it.each([
        ['Europe/Zurich', '2027-01-05', '09:00', '2027-01-05T08:00'],
        ['Europe/Zurich', '2027-07-05', '09:00', '2027-07-05T07:00'],
        ['Asia/Kolkata', '2027-01-05', '00:15', '2027-01-04T18:45'],
        ['America/New_York', '2027-12-31', '23:30', '2028-01-01T04:30'],
        ['Pacific/Kiritimati', '2027-01-01', '00:00', '2026-12-31T10:00'],
        ['UTC', '2028-02-29', '12:00', '2028-02-29T12:00'],
        // 28 March 2027: 02:30 does not exist in Zurich, 03:30 does.
        ['Europe/Zurich', '2027-03-28', '02:30', '2027-03-28T01:30'],
        ['Europe/Zurich', '2027-03-28', '03:30', '2027-03-28T01:30'],
        // 31 October 2027: 02:30 comes twice. The first.
        ['Europe/Zurich', '2027-10-31', '02:30', '2027-10-31T00:30'],
        ['Europe/Zurich', '2027-10-31', '04:00', '2027-10-31T03:00'],
    ])('%s %s %s', (zone, day, time, wanted) => {
        expect(utc(momentIn(zone, day, time))).toBe(wanted);
    });

    it('refuses what is no day or time', () => {
        for (const [day, time] of [['2027-02-30', '09:00'], ['2027-1-5', '09:00'], ['2027-01-05', '24:00'], ['2027-01-05', '9:00'], ['', '']]) expect(momentIn('UTC', day, time)).toBeNull();
    });

    it('reads back as the same day and time', () => {
        const ms = momentIn('Asia/Kathmandu', '2027-06-01', '07:05')!;
        expect([dayIn(ms, 'Asia/Kathmandu'), clockIn(ms, 'Asia/Kathmandu')]).toEqual(['2027-06-01', '2027-06-01T07:05']);
    });
});
