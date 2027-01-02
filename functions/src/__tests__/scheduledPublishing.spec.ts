/**
 * Approving entries and publishing them at their time (docs/features/content.html#schedule):
 * the free times, the callable, the 5-minute task and the publish function's own look, over an
 * in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (...args: unknown[]) => args[args.length - 1],
    HttpsError: class extends Error { constructor(public code: string, message: string, public details?: any) { super(message); } },
}));
const { notifyAdmins } = vi.hoisted(() => ({ notifyAdmins: vi.fn(async (..._args: unknown[]) => undefined) }));
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins }));
const zone = vi.hoisted(() => ({ name: 'Asia/Kolkata' }));
vi.mock('../app-kit/siteTimeZone.js', () => ({ siteTimeZone: async () => zone.name }));
const people = vi.hoisted(() => ({ role: 'editor', isActive: true }));
vi.mock('../auth/accounts.js', () => ({
    requireOwnRecord: async (request: any) => ({ id: request.auth.uid, data: { name: 'Asha', role: people.role, isActive: people.isActive } }),
    consumeRateLimit: async () => undefined,
}));
vi.mock('../users/syncUserRole.js', () => ({ isBlockedRecord: (data: any) => data.isActive === false }));

import { db } from '../init.js';
import { approveEntries as approveCallable } from '../publishQueue/schedule/approve.js';
import { checkEntryLinks, isPublicAddress, linkState, linksOf } from '../publishQueue/schedule/checkLinks.js';
import { MOST_TRIES, publishScheduled, SEND_AGAIN_MS } from '../publishQueue/schedule/publishScheduled.js';
import { approvedDraft, forgetScheduled, scheduledLanded } from '../publishQueue/schedule/schedule.js';
import { freeTimes, readPublishingTimes } from '../publishQueue/schedule/slots.js';
import { clockIn } from '../shared/zone-clock.js';
import { FakeTimestamp, type MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
/** 10:30 on Monday in Kolkata. */
const START = Date.parse('2027-01-04T05:00:00Z');
const at = (ms: number) => new FakeTimestamp(ms);
const call = (data: Record<string, unknown>, uid = 'asha'): Promise<any> => (approveCallable as any)({ auth: { uid }, data });
const refused = (promise: Promise<unknown>) => promise.then(() => 'allowed', (error) => error.details?.reason ?? error.code);
const entry = (id: string) => ({ type: 'articles', id });
const draft = (id: string) => mem.read('arc_articles_drafts', id) as Record<string, any> | undefined;
const item = (id: string) => mem.read('ScheduledPublishes', `articles~${id}`) as Record<string, any> | undefined;
const queue = () => mem.all('_publish_queue').map(({ data }) => data as Record<string, any>);
const change = (id: string, fields: Record<string, unknown>) => mem.seed('arc_articles_drafts', id, { ...draft(id), ...fields });
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const wall = (ms: number, place = zone.name) => clockIn(ms, place);
const approve = async (...ids: string[]) => (await call({ do: 'approve', entries: ids.map(entry) })).entries;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mem.store.clear();
    Object.assign(people, { role: 'editor', isActive: true });
    zone.name = 'Asia/Kolkata';
    for (const id of ['a', 'b', 'c']) mem.seed('arc_articles_drafts', id, {
        title: `Entry ${id}`, urlSlug: id, content: '<p>Words</p>', status: 'draft', publishedStatus: false, modifiedAt: at(START - DAY),
        review: { state: 'pending', assistant: 'Claude', claims: [{ claim: 'x', source: 'https://example.org/x' }] },
    });
    mem.seed('arc_articles_drafts/a/translations', 'hi', { title: 'Hindi a' });
});

describe('the free times', () => {
    const daily = readPublishingTimes(undefined);
    it('is 09:00 every day until an admin says otherwise, and reads nothing it does not know', () => {
        expect(daily).toEqual({ times: ['09:00'], days: [0, 1, 2, 3, 4, 5, 6], paused: false });
        expect(readPublishingTimes({ times: ['17:30', '9', '08:00', '17:30', 7], days: [5, 1, 9, 'x'], paused: 'yes' })).toEqual({ times: ['08:00', '17:30'], days: [1, 5], paused: false });
        expect(readPublishingTimes({ times: [], days: [] }).times).toEqual(['09:00']);
    });

    it.each([
        ['Europe/London', '2027-03-27T12:00:00Z'], ['Europe/London', '2027-10-30T12:00:00Z'],
        ['America/New_York', '2027-03-13T18:00:00Z'], ['America/New_York', '2027-11-06T18:00:00Z'],
        ['Asia/Kolkata', '2027-03-27T12:00:00Z'],
    ])('stays 09:00 on the wall in %s across %s', (place, from) => {
        const times = freeTimes(Date.parse(from), 3, daily, place, new Set());
        expect(times.map((ms) => wall(ms, place).slice(11))).toEqual(['09:00', '09:00', '09:00']);
        expect(new Set(times.map((ms) => wall(ms, place).slice(0, 10))).size).toBe(3);
    });

    it('takes today\'s time only while it is ahead, skips the days and times that are not free, and never loops for ever', () => {
        const week = { times: ['09:00', '18:00'], days: [1, 3], paused: false };
        const taken = new Set([Date.parse('2027-01-06T03:30:00Z')]);
        expect(freeTimes(START, 3, week, 'Asia/Kolkata', taken).map((ms) => wall(ms))).toEqual(['2027-01-04T18:00', '2027-01-06T18:00', '2027-01-11T09:00']);
        expect(freeTimes(START, 5, { ...week, days: [] }, 'Asia/Kolkata', new Set())).toEqual([]);
    });
});

describe('approving', () => {
    it('gives three entries three times on three days, in the order they were given', async () => {
        const entries = await approve('a', 'b', 'c');
        expect(entries.map((one: any) => wall(one.at))).toEqual(['2027-01-05T09:00', '2027-01-06T09:00', '2027-01-07T09:00']);
        expect(item('b')).toMatchObject({ contentTypeSlug: 'articles', docId: 'b', state: 'waiting', tries: 0, picked: false, approvedBy: 'asha' });
        expect(draft('b')!['review']).toMatchObject({ state: 'approved', approvedByName: 'Asha', assistant: 'Claude' });
        // The entry's own time stays, so nobody's editor thinks it was changed.
        expect(draft('b')!['modifiedAt'].toMillis()).toBe(START - DAY);
        expect(queue()).toEqual([]);
    });

    it('takes a picked time, beside another entry too, and keeps it when approved again', async () => {
        await approve('a');
        const nine = Date.parse('2027-01-05T03:30:00Z');
        expect((await call({ do: 'approve', entries: [entry('b')], at: '2027-01-05T09:00' })).entries).toEqual([{ ...entry('b'), at: nine }]);
        change('b', { title: 'Better' });
        expect((await approve('b'))[0].at).toBe(nine);
        expect(item('b')).toMatchObject({ picked: true });
        expect((await approve('c'))[0].at).toBe(nine + DAY);
    });

    it('refuses a time that has passed or is over a year ahead, and one time for many', async () => {
        expect(await refused(call({ do: 'approve', entries: [entry('a')], at: '2027-01-04T10:00' }))).toBe('past');
        expect(await refused(call({ do: 'approve', entries: [entry('a')], at: '2028-03-01T09:00' }))).toBe('too_far');
        expect(await refused(call({ do: 'approve', entries: [entry('a'), entry('b')], at: '2027-01-05T09:00' }))).toBe('no_such_time');
        expect(await refused(call({ do: 'approve', entries: [entry('a')], at: '2027-02-30T09:00' }))).toBe('no_such_time');
        expect(await refused(call({ do: 'approve', entries: [{ type: 'articles', id: 'a/b' }] }))).toBe('invalid-argument');
        expect(item('a')).toBeUndefined();
    });

    it('says why an entry was not approved, and approves the others', async () => {
        change('a', { editing: { by: 'ravi', name: 'Ravi' } });
        change('b', { content: '<p>[Replace: your price]</p>' });
        const entries = [...['a', 'b', 'gone'].map(entry), { ...entry('c'), version: '5' }];
        expect((await call({ do: 'approve', entries })).entries.map((one: any) => one.why)).toEqual(['held', 'unfinished', 'gone', 'changed']);
        change('c', { review: { state: 'pending', sensitive: true } });
        expect((await approve('b', 'c'))[1].why).toBe('sensitive');
        expect((await call({ do: 'approve', entries: [{ ...entry('c'), version: String(START - DAY) }] })).entries[0].at).toBeGreaterThan(START);
    });

    it('is for people who may publish', async () => {
        people.role = 'member';
        expect(await refused(approve('a'))).toBe('not-a-publisher');
        Object.assign(people, { role: 'admin', isActive: false });
        expect(await refused(approve('a'))).toBe('not-a-publisher');
        expect(await refused((checkEntryLinks as any)({ auth: { uid: 'asha' }, data: entry('a') }))).toBe('not-a-publisher');
    });

    it('sends an entry back with a note, and takes one out of the schedule', async () => {
        await approve('a');
        expect(await refused(call({ do: 'back', entries: [entry('a')], note: ' ' }))).toBe('invalid-argument');
        await call({ do: 'back', entries: [entry('a')], note: 'Shorter, please' });
        expect(item('a')).toBeUndefined();
        expect(draft('a')!['review']).toMatchObject({ state: 'back', answer: 'Shorter, please', assistant: 'Claude' });
        expect(draft('a')!['review']).not.toHaveProperty('publishAt');
        await approve('b');
        await call({ do: 'cancel', entries: [entry('b')] });
        expect(draft('b')!['review']).toMatchObject({ state: 'pending' });
        // One written by hand has no review to go back to.
        change('c', { review: undefined });
        await approve('c');
        await call({ do: 'cancel', entries: [entry('c')] });
        expect(draft('c')).not.toHaveProperty('review');
        expect(mem.all('ScheduledPublishes')).toEqual([]);
    });

    it('shows the next free times before anything is approved', async () => {
        mem.seed('Settings', 'publishing', { times: ['18:00'], paused: true });
        const plan = await call({ do: 'plan', count: 2 });
        expect(plan).toMatchObject({ zone: 'Asia/Kolkata', paused: true });
        expect(plan.times.map((ms: number) => wall(ms))).toEqual(['2027-01-04T18:00', '2027-01-05T18:00']);
    });

    it('says whether the words are still the ones that were approved', async () => {
        await approve('a');
        const check = async () => (await call({ do: 'check', entries: [entry('a')] })).why;
        change('a', { modifiedAt: at(Date.now()), nextContent: { id: 'b', title: 'Renamed' } });
        expect(await check()).toBeNull();
        mem.seed('arc_articles_drafts/a/translations', 'hi', { title: 'Other' });
        expect(await check()).toBe('changed');
    });
});

describe('publishing at the time', () => {
    const due = async (...ids: string[]) => { await approve(...ids); vi.setSystemTime(Date.parse('2027-01-05T03:31:00Z')); };

    it('does nothing while nothing is due', async () => {
        await approve('a');
        expect(await publishScheduled()).toBeUndefined();
        expect(queue()).toEqual([]);
    });

    it('marks and queues an entry as the editor\'s Publish does, once', async () => {
        await due('a');
        expect(await publishScheduled()).toBe('sent 1');
        expect(draft('a')).toMatchObject({ status: 'publish', publishedStatus: true });
        expect(queue()).toEqual([{ action: 'publish', contentTypeSlug: 'articles', docId: 'a', timestamp: expect.anything(), scheduled: item('a')!['fingerprint'] }]);
        later(5 * MINUTE);
        await publishScheduled();
        expect(queue()).toHaveLength(1);
        expect((await approvedDraft('articles', 'a', item('a')!['fingerprint']))?.data()).toMatchObject({ title: 'Entry a' });
        await scheduledLanded('articles', 'a');
        expect(item('a')).toBeUndefined();
        expect(notifyAdmins).not.toHaveBeenCalled();
    });

    it('sends two that are due together', async () => {
        for (const id of ['a', 'b']) await call({ do: 'approve', entries: [entry(id)], at: '2027-01-04T11:30' });
        later(HOUR);
        expect(await publishScheduled()).toBe('sent 2');
    });

    it('publishes an entry whose neighbour in the series was renamed', async () => {
        await due('a');
        change('a', { previousContent: { id: 'z', title: 'New name' }, modifiedAt: at(Date.now()) });
        expect(await publishScheduled()).toBe('sent 1');
    });

    it.each([
        ['its words', () => change('a', { title: 'Other' }), 'changed'],
        ['a translation', () => mem.seed('arc_articles_drafts/a/translations', 'hi', { title: 'Other' }), 'changed'],
    ])('holds back an entry when %s changed since, and tells the admins', async (_what, edit, why) => {
        await due('a');
        edit();
        expect(await publishScheduled()).toBe(`${why} 1`);
        expect(queue()).toEqual([]);
        expect(item('a')).toBeUndefined();
        expect(draft('a')).toMatchObject({ status: 'draft', publishedStatus: false, review: { state: 'held', heldWhy: why, assistant: 'Claude' } });
        expect(notifyAdmins).toHaveBeenCalledWith('admin_content_not_published', expect.objectContaining({ link: '/admin/contents/articles/edit/a' }));
        expect((await approve('a'))[0].at).toBeGreaterThan(Date.now());
        expect(draft('a')!['review']).not.toHaveProperty('heldWhy');
    });

    it('is compared once more as the publish reads it, and the marks go back', async () => {
        await due('a');
        await publishScheduled();
        change('a', { title: 'Changed in between' });
        expect(await approvedDraft('articles', 'a', item('a')!['fingerprint'])).toBeNull();
        expect(draft('a')).toMatchObject({ status: 'draft', publishedStatus: false, review: { state: 'held' } });
        expect(draft('a')).not.toHaveProperty('publishedOn');
        expect(notifyAdmins).toHaveBeenCalledTimes(1);
    });

    it('is not published by a queue item nobody approved, or one that was cancelled', async () => {
        expect(await approvedDraft('articles', 'a', 'made-up')).toBeNull();
        await due('a');
        await publishScheduled();
        const { scheduled } = queue()[0];
        await forgetScheduled('articles', 'a');
        expect(await approvedDraft('articles', 'a', scheduled)).toBeNull();
        expect(draft('a')).not.toHaveProperty('review');
    });

    it('tries three times, then says it failed and puts the marks back', async () => {
        await due('a');
        for (let round = 1; round <= MOST_TRIES; round++) {
            expect(await publishScheduled()).toBe('sent 1');
            expect(item('a')!['tries']).toBe(round);
            later(SEND_AGAIN_MS);
        }
        expect(await publishScheduled()).toBe('failed 1');
        expect(queue()).toHaveLength(MOST_TRIES);
        expect(draft('a')).toMatchObject({ status: 'draft', publishedStatus: false, review: { state: 'failed' } });
        expect(notifyAdmins).toHaveBeenCalledTimes(1);
    });

    it('keeps the marks of one whose words went live and only its page did not', async () => {
        await due('a');
        await publishScheduled();
        change('a', { lastPublishedAt: at(Date.now()), review: undefined });
        for (let round = 0; round < MOST_TRIES; round++) { later(SEND_AGAIN_MS); await publishScheduled(); }
        expect(draft('a')).toMatchObject({ publishedStatus: true, review: { state: 'failed', approvedBy: 'asha' } });
    });

    it('publishes nothing while paused, and gives what was missed the next free times', async () => {
        await due('a');
        mem.seed('Settings', 'publishing', { paused: true });
        await publishScheduled();
        expect(queue()).toEqual([]);
        mem.seed('Settings', 'publishing', { paused: false });
        later(HOUR);
        expect(await publishScheduled()).toBe('moved 1');
        expect(queue()).toEqual([]);
        expect(wall(item('a')!['publishAt'].toMillis())).toBe('2027-01-06T09:00');
        expect(draft('a')!['review'].publishAt.toMillis()).toBe(item('a')!['publishAt'].toMillis());
    });

    it('spreads what is more than a day late over the next free times', async () => {
        await approve('a', 'b');
        vi.setSystemTime(START + 5 * DAY);
        expect(await publishScheduled()).toBe('moved 2');
        expect(['a', 'b'].map((id) => wall(item(id)!['publishAt'].toMillis()))).toEqual(['2027-01-10T09:00', '2027-01-11T09:00']);
    });

    it('drops an entry that was deleted meanwhile', async () => {
        await due('a');
        mem.store.get('arc_articles_drafts')!.delete('a');
        expect(await publishScheduled()).toBe('dropped 1');
        expect(item('a')).toBeUndefined();
    });
});

describe('the links of an entry', () => {
    it('reads only the sources the entry names', () => {
        expect(linksOf({ references: [{ url: 'https://example.org/a' }, { url: 'mailto:x@example.org' }], review: { claims: [{ source: 'https://example.org/a' }, { source: 'A book' }, { source: 'http://example.org/b' }] } }))
            .toEqual(['https://example.org/a', 'http://example.org/b']);
    });

    it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.1', '172.20.0.1', '100.64.0.1', '0.0.0.0', '::1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1', '64:ff9b::a00:1', 'localhost'])('does not open %s', (address) => {
        expect(isPublicAddress(address)).toBe(false);
    });
    it('opens public addresses', () => {
        expect(['93.184.216.34', '2606:4700::1111'].map(isPublicAddress)).toEqual([true, true]);
    });

    it('follows where a link leads, but never to a private address, another port or a sign-in', async () => {
        const open = (to: Record<string, { status: number; location?: string }>) => async (url: URL) => to[url.href] ?? { status: 404 };
        expect(await linkState('https://a.example/', open({ 'https://a.example/': { status: 301, location: '/b' }, 'https://a.example/b': { status: 200 } }))).toBe('opens');
        for (const location of ['http://169.254.169.254/latest', 'http://[::1]/', 'http://2130706433/', 'https://a.example:8443/', 'ftp://a.example/', 'https://u:p@a.example/']) {
            expect(await linkState('https://a.example/', open({ 'https://a.example/': { status: 302, location } })), location).toBe('not_public');
        }
        expect(await linkState('https://a.example/', open({}))).toBe('gone');
        expect(await linkState('https://a.example/', open({ 'https://a.example/': { status: 403 } }))).toBe('unsure');
        expect(await linkState('https://a.example/', open({ 'https://a.example/': { status: 302, location: '/' } }))).toBe('unsure');
        expect(await linkState('https://a.example/', async () => { throw new Error('timeout'); })).toBe('silent');
        // The name is looked up by the connection itself: one of this machine's own is refused there.
        expect(await linkState('http://localhost/')).toBe('not_public');
    });
});
