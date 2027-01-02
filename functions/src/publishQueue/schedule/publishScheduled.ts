/**
 * Every 5 minutes: approved entries whose time has come go live (specs/mcp-server-spec.md,
 * MC-D26). Each is marked and queued as the editor's Publish does, so it is published like
 * any other. One query, and nothing more while nothing is due.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../../init.js';
import { SCHEDULED_PUBLISHES } from './collection.js';
import { changedSince, draftOf, holdBack, marksOf, nextTimes, publishingTimes, scheduledRef, tellHeld, type HeldWhy, type ScheduledPublish } from './schedule.js';

const MINUTE = 60 * 1000;
/** Sent this long ago and not live: sent again. Longer than one publish may take. */
export const SEND_AGAIN_MS = 15 * MINUTE;
export const MOST_TRIES = 3;
/** Later than this (the site was down): given the next free time instead. */
export const TOO_LATE_MS = 24 * 60 * MINUTE;

type Outcome = 'sent' | 'dropped' | HeldWhy | null;

/** Sends one entry to be published, or holds it back; null when somebody was faster. */
async function send(item: ScheduledPublish): Promise<Outcome> {
    const ref = draftOf(item.contentTypeSlug, item.docId);
    const scheduled = scheduledRef(item.contentTypeSlug, item.docId);
    const outcome = await db.runTransaction(async (tx): Promise<Outcome> => {
        const now = (await tx.get(scheduled)).data() as ScheduledPublish | undefined;
        // Cancelled or given another time since it was read.
        if (!now || now.tries !== item.tries || now.publishAt.toMillis() !== item.publishAt.toMillis()) return null;
        const draft = (await tx.get(ref)).data();
        if (!draft) {
            tx.delete(scheduled);
            return 'dropped';
        }
        const why = now.tries >= MOST_TRIES ? 'failed' : await changedSince(ref, draft, now.fingerprint, tx as never);
        if (why) {
            holdBack(tx, ref, draft, now, why);
            return why;
        }
        const sentAt = Timestamp.now();
        tx.update(scheduled, { state: 'sent', sentAt, tries: now.tries + 1, before: now.before ?? marksOf(draft) });
        tx.update(ref, { status: 'publish', publishedStatus: true, publishedOn: draft['publishedOn'] || sentAt });
        // `scheduled` is what was approved: compared once more when the publish reads the draft.
        // No browser can add it (firestore.rules).
        tx.create(db.collection('_publish_queue').doc(), { action: 'publish', contentTypeSlug: now.contentTypeSlug, docId: now.docId, timestamp: sentAt, scheduled: now.fingerprint });
        return 'sent';
    });
    if (outcome && outcome !== 'sent' && outcome !== 'dropped') await tellHeld(item, outcome);
    return outcome;
}

/** Gives entries whose time was missed the next free times, in the order they had. */
async function moveOn(items: readonly ScheduledPublish[]): Promise<void> {
    await db.runTransaction(async (tx) => {
        const found = [];
        for (const item of items) {
            const scheduled = await tx.get(scheduledRef(item.contentTypeSlug, item.docId));
            const draft = await tx.get(draftOf(item.contentTypeSlug, item.docId));
            if (scheduled.exists && scheduled.data()!['publishAt'].toMillis() === item.publishAt.toMillis()) found.push({ scheduled, draft });
        }
        const times = await nextTimes(found.length, tx as never, found.map(({ scheduled }) => scheduled.id));
        found.forEach(({ scheduled, draft }, index) => {
            if (!draft.exists) return void tx.delete(scheduled.ref);
            if (times[index] === undefined) return;
            const publishAt = Timestamp.fromMillis(times[index]);
            tx.update(scheduled.ref, { publishAt, picked: false, missed: false });
            if (draft.data()!['review']) tx.update(draft.ref, { 'review.publishAt': publishAt });
        });
    });
}

export async function publishScheduled(): Promise<string | void> {
    const now = Date.now();
    const { docs } = await db.collection(SCHEDULED_PUBLISHES).where('publishAt', '<=', Timestamp.fromMillis(now)).get();
    if (!docs.length) return;
    const due = docs.map((doc) => doc.data() as ScheduledPublish).sort((a, b) => a.publishAt.toMillis() - b.publishAt.toMillis());
    const counts: Record<string, number> = {};
    const count = (what: string) => { counts[what] = (counts[what] ?? 0) + 1; };

    const waiting = due.filter(({ state }) => state === 'waiting');
    const { paused } = waiting.length ? await publishingTimes() : { paused: false };
    const late = waiting.filter((item) => item.missed || now - item.publishAt.toMillis() > TOO_LATE_MS);
    const ready = [...due.filter((item) => item.state === 'sent' && now - item.sentAt!.toMillis() >= SEND_AGAIN_MS), ...(paused ? [] : waiting.filter((item) => !late.includes(item)))];
    // Paused: its time passes, and it gets another when publishing goes on.
    if (paused) for (const item of waiting.filter(({ missed }) => !missed)) await scheduledRef(item.contentTypeSlug, item.docId).update({ missed: true });
    else if (late.length) {
        await moveOn(late);
        late.forEach(() => count('moved'));
    }
    for (const item of ready) {
        try {
            count((await send(item)) ?? 'skipped');
        } catch (error) {
            // The next one still goes; this one is tried again in 5 minutes.
            console.error(`Could not publish ${item.contentTypeSlug}/${item.docId} at its time:`, error);
            count('error');
        }
    }
    return Object.entries(counts).map(([what, many]) => `${what} ${many}`).join(', ') || undefined;
}
