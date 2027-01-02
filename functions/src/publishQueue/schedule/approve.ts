/**
 * What the review and schedule dialog calls (docs/features/content.html#review). For anyone
 * who may publish. One callable, by what it is asked to do:
 *
 *   plan      the next free times, to show before anybody approves
 *   approve   these entries go live, at their next free times or at one that was picked
 *   back      an assistant's entry goes back with a note it can read
 *   cancel    an approved entry waits for nothing any more
 *   check     whether an approved entry still says what was approved
 *
 * No code of the AI assistants' server may call it (a spec checks): a person decides.
 */
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { requireOwnRecord } from '../../auth/accounts.js';
import { refuse } from '../../auth/refusal.js';
import { db } from '../../init.js';
import { siteTimeZone } from '../../app-kit/siteTimeZone.js';
import { momentIn } from '../../shared/zone-clock.js';
import { isBlockedRecord } from '../../users/syncUserRole.js';
import { changedSince, draftOf, hasPrompt, nextTimes, publishingTimes, scheduledRef, wordsNow, type ScheduledPublish } from './schedule.js';

/** Entries approved in one go. */
export const MOST_AT_ONCE = 50;
/** A picked time lies at most this far ahead. */
const FARTHEST_MS = 366 * 24 * 60 * 60 * 1000;

type Data = Record<string, any>;
interface Asked { type: string; id: string; version?: string }

/** Anyone who may publish, by their record as it is now. */
export async function requirePublisher(request: CallableRequest): Promise<{ uid: string; name: string }> {
    const { data } = await requireOwnRecord(request);
    if (!['admin', 'editor'].includes(String(data['role'])) || isBlockedRecord(data)) throw refuse('permission-denied', 'not-a-publisher', 'Only somebody who may publish can do this.');
    return { uid: request.auth!.uid, name: String(data['name'] || data['email'] || '') };
}

const isId = (value: unknown): value is string => typeof value === 'string' && /^[^/]{1,400}$/.test(value) && value !== '.' && value !== '..';

function readEntries(value: unknown): Asked[] {
    const entries = (Array.isArray(value) ? value : []) as Partial<Asked>[];
    if (!entries.length || entries.length > MOST_AT_ONCE || !entries.every((one) => one && isId(one.type) && isId(one.id))) throw new HttpsError('invalid-argument', 'No entries were given.');
    return entries.map(({ type, id, version }) => ({ type: type!, id: id!, ...(typeof version === 'string' ? { version } : {}) }));
}

/** A reason in `why` is said by the page (admin.schedule.why). */
export type Approved = { type: string; id: string; at: number } | { type: string; id: string; why: string; name?: string };

/** Why an entry cannot be approved as it stands, or null. */
function refusal(draft: Data | undefined, asked: Asked, uid: string, several: boolean): { why: string; name?: string } | null {
    if (!draft) return { why: 'gone' };
    const { by, name } = (draft['editing'] ?? {}) as { by?: string; name?: string };
    if (by && by !== uid) return { why: 'held', name: name || '?' };
    // Approved as it was read: what was saved since was seen by nobody.
    if (asked.version && asked.version !== String(draft['modifiedAt']?.toMillis?.() ?? '')) return { why: 'changed' };
    if (hasPrompt(draft)) return { why: 'unfinished' };
    if (several && draft['review']?.sensitive) return { why: 'sensitive' };
    return null;
}

/** Approves each entry and gives it its time, all in one transaction, so no two get the same. */
async function approve(entries: readonly Asked[], picked: number | null, by: { uid: string; name: string }): Promise<Approved[]> {
    return db.runTransaction(async (tx) => {
        const read = [];
        for (const asked of entries) {
            const ref = draftOf(asked.type, asked.id);
            const draft = (await tx.get(ref)).data() as Data | undefined;
            const waiting = (await tx.get(scheduledRef(asked.type, asked.id))).data() as ScheduledPublish | undefined;
            const why = waiting?.state === 'sent' ? { why: 'publishing' } : refusal(draft, asked, by.uid, entries.length > 1);
            read.push({ asked, ref, draft, why, words: draft && !why ? await wordsNow(ref, draft, tx as never) : '', keeps: waiting && waiting.publishAt.toMillis() > Date.now() ? waiting : null });
        }
        // Approved again before its time: it keeps it.
        const fresh = read.filter(({ why, keeps }) => !why && !(picked === null && keeps));
        const times = picked === null && fresh.length ? await nextTimes(fresh.length, tx as never, fresh.map(({ asked }) => scheduledRef(asked.type, asked.id).id)) : [];
        const now = Timestamp.now();
        return read.map(({ asked, ref, draft, why, words, keeps }) => {
            const entry = { type: asked.type, id: asked.id };
            if (why) return { ...entry, ...why };
            const at = picked ?? (keeps ? keeps.publishAt.toMillis() : times.shift());
            if (at === undefined) return { ...entry, why: 'no_time' };
            const publishAt = Timestamp.fromMillis(at);
            const chosen = picked !== null || (!!keeps && keeps.picked);
            tx.set(scheduledRef(asked.type, asked.id), {
                contentTypeSlug: asked.type, docId: asked.id, title: String(draft!['title'] ?? '').slice(0, 300), publishAt, picked: chosen,
                fingerprint: words, approvedBy: by.uid, state: 'waiting', tries: 0,
            } satisfies ScheduledPublish);
            const { heldWhy: _held, ...before } = (draft!['review'] ?? {}) as Data;
            tx.update(ref, { review: { ...before, state: 'approved', publishAt, approvedBy: by.uid, approvedByName: by.name, approvedAt: now } });
            return { ...entry, at };
        });
    });
}

/** Sends an assistant's entry back, or takes an approved one out of the schedule. */
async function change({ type, id }: Asked, to: 'back' | 'cancel', note: string, by: { uid: string; name: string }): Promise<void> {
    await db.runTransaction(async (tx) => {
        const ref = draftOf(type, id);
        const draft = (await tx.get(ref)).data() as Data | undefined;
        const waiting = (await tx.get(scheduledRef(type, id))).data() as ScheduledPublish | undefined;
        if (!draft) throw refuse('failed-precondition', 'gone', 'The entry is not there any more.');
        if (waiting?.state === 'sent') throw refuse('failed-precondition', 'publishing', 'The entry is being published right now.');
        const review = draft['review'] as Data | undefined;
        if (waiting) tx.delete(scheduledRef(type, id));
        if (!review) return;
        const { publishAt: _at, approvedBy: _by, approvedByName: _name, approvedAt: _when, heldWhy: _why, ...asked } = review;
        // One nobody asked a review of, written by hand and scheduled, has nothing to go back to.
        if (!asked['assistant'] && !asked['claims']) tx.update(ref, { review: FieldValue.delete() });
        else tx.update(ref, { review: { ...asked, state: to === 'back' ? 'back' : 'pending', ...(to === 'back' ? { answer: note, answeredBy: by.uid, answeredByName: by.name, answeredAt: Timestamp.now() } : {}) } });
    });
}

export const approveEntries = onCall(async (request): Promise<unknown> => {
    const by = await requirePublisher(request);
    const { do: what, entries, at, note, count } = (request.data ?? {}) as Data;
    if (what === 'plan') {
        const wanted = Number.isInteger(count) ? Math.min(Math.max(count, 1), MOST_AT_ONCE) : 1;
        return { times: await nextTimes(wanted), zone: await siteTimeZone(), paused: (await publishingTimes()).paused };
    }
    const asked = readEntries(entries);
    if (what === 'approve') {
        let picked: number | null = null;
        if (at) {
            // The clock on the wall where the site is, as the page shows it: `yyyy-mm-ddThh:mm`.
            const [day, time] = String(at).split('T');
            picked = asked.length === 1 ? momentIn(await siteTimeZone(), day, time ?? '') : null;
            if (picked === null) throw refuse('invalid-argument', 'no_such_time', 'One day and time goes with one entry.');
            if (picked <= Date.now()) throw refuse('invalid-argument', 'past', 'That time has passed.');
            if (picked > Date.now() + FARTHEST_MS) throw refuse('invalid-argument', 'too_far', 'That is more than a year ahead.');
        }
        return { entries: await approve(asked, picked, by) };
    }
    if ((what === 'back' || what === 'cancel') && asked.length === 1) {
        const text = typeof note === 'string' ? note.trim().slice(0, 2000) : '';
        if (what === 'back' && !text) throw new HttpsError('invalid-argument', 'Say what should change.');
        await change(asked[0], what, text, by);
        return { done: true };
    }
    if (what === 'check') {
        const ref = draftOf(asked[0].type, asked[0].id);
        const [draft, waiting] = [(await ref.get()).data(), (await scheduledRef(asked[0].type, asked[0].id).get()).data() as ScheduledPublish | undefined];
        return { why: draft && waiting ? await changedSince(ref, draft, waiting.fingerprint) : null };
    }
    throw new HttpsError('invalid-argument', 'Nothing was asked.');
});
