/**
 * Entries that were approved and wait for their time (specs/mcp-server-spec.md, MC-D23 to
 * MC-D26; docs/features/content.html#schedule). `ScheduledPublishes/{type~id}` is what the
 * task reads, and no browser can write or read it: a `review` put on a draft by hand
 * publishes nothing. The draft's `review` says the same for the editors to show.
 */
import { createHash } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from '../../init.js';
import { siteTimeZone } from '../../app-kit/siteTimeZone.js';
import { getDraftCollectionName } from '../../draftContent/collectionHelpers.js';
import { stableWords } from '../../draftContent/entry-words.js';
import { notifyAdmins } from '../../email-core/adminAlerts.js';
import { SCHEDULED_PUBLISHES } from './collection.js';
import { freeTimes, readPublishingTimes, type PublishingTimes } from './slots.js';

/** Text a person still has to fill in: never published by itself. */
export const REPLACE_PROMPT = '[Replace:';

type Data = Record<string, any>;
type Reader = { get(ref: FirebaseFirestore.DocumentReference): Promise<FirebaseFirestore.DocumentSnapshot>; get(query: FirebaseFirestore.Query): Promise<FirebaseFirestore.QuerySnapshot> };

export interface ScheduledPublish {
    contentTypeSlug: string;
    docId: string;
    title: string;
    publishAt: Timestamp;
    /** A time a person chose, or one of the site's publishing times. */
    picked: boolean;
    /** What was approved (wordsOf). */
    fingerprint: string;
    approvedBy: string;
    /** `waiting` for its time, then `sent` to be published until it is live. */
    state: 'waiting' | 'sent';
    tries: number;
    sentAt?: Timestamp;
    /** Its time passed while publishing was paused. */
    missed?: boolean;
    /** What the draft said of itself before it was sent, put back when it does not go live. */
    before?: Data;
}

export const scheduledRef = (type: string, id: string) => db.collection(SCHEDULED_PUBLISHES).doc(`${type}~${id}`);
export const draftOf = (type: string, id: string) => db.collection(getDraftCollectionName(type)).doc(id);

/**
 * An entry and its translations as one fingerprint. The links of a series are left out: the
 * site changes them itself when the entry next to this one is renamed or published.
 */
export function wordsOf(draft: Data, translations: readonly { id: string; data: Data }[]): string {
    const { nextContent: _next, previousContent: _previous, ...own } = draft;
    const all = [stableWords(own), ...translations.slice().sort((a, b) => a.id.localeCompare(b.id)).map(({ id, data }) => `${id}:${stableWords(data)}`)];
    return createHash('sha256').update(all.join('\n')).digest('hex');
}

/** The fingerprint of a stored draft as it is now, read through a transaction when one is given. */
export async function wordsNow(ref: FirebaseFirestore.DocumentReference, draft: Data, reader?: Reader): Promise<string> {
    const translations = ref.collection('translations');
    const { docs } = reader ? await reader.get(translations) : await translations.get();
    return wordsOf(draft, docs.map((doc) => ({ id: doc.id, data: doc.data() })));
}

/** Whether an entry still has text to fill in, in any field. */
export const hasPrompt = (draft: Data): boolean => stableWords(draft).includes(REPLACE_PROMPT);

const SETTINGS = () => db.collection('Settings').doc('publishing');

export async function publishingTimes(reader?: Reader): Promise<PublishingTimes> {
    return readPublishingTimes((reader ? await reader.get(SETTINGS()) : await SETTINGS().get()).data());
}

/** The next free times, as they are right now. `except` is the entry being given one. */
export async function nextTimes(count: number, reader?: Reader, except: readonly string[] = []): Promise<number[]> {
    const query = db.collection(SCHEDULED_PUBLISHES);
    const [settings, { docs }, zone] = [await publishingTimes(reader), reader ? await reader.get(query) : await query.get(), await siteTimeZone()];
    const taken = new Set(docs.filter((doc) => !except.includes(doc.id)).map((doc) => (doc.data()['publishAt'] as Timestamp).toMillis()));
    return freeTimes(Date.now(), count, settings, zone, taken);
}

/** What a draft says of itself while a publish is on its way, as the editor's Publish writes it (HoldService.markPublished). */
const MARKS = ['status', 'publishedStatus', 'publishedOn'] as const;
/** When the draft was last published: kept with the marks, to tell whether a publish landed after all. */
const KEPT = [...MARKS, 'lastPublishedAt'] as const;

export const marksOf = (draft: Data): Data => Object.fromEntries(KEPT.filter((key) => draft[key] !== undefined).map((key) => [key, draft[key]]));

const millis = (value: any): number => value?.toMillis?.() ?? 0;

/** Why an approved entry is not published by itself: changed since it was approved, still has text to fill in, or it failed three times. */
export type HeldWhy = 'changed' | 'unfinished' | 'failed';

/**
 * Takes an entry out of the schedule because it may not or could not go live, says so on its
 * draft, and puts back the marks it was sent with, or it would read as published.
 */
export function holdBack(tx: FirebaseFirestore.Transaction, ref: FirebaseFirestore.DocumentReference, draft: Data, item: ScheduledPublish, why: HeldWhy): void {
    tx.delete(scheduledRef(item.contentTypeSlug, item.docId));
    const { publishAt: _at, ...review } = (draft['review'] ?? { approvedBy: item.approvedBy }) as Data;
    const landed = millis(draft['lastPublishedAt']) !== millis(item.before?.['lastPublishedAt']);
    const marks = item.before && !landed
        ? Object.fromEntries(MARKS.map((key) => [key, item.before![key] === undefined ? FieldValue.delete() : item.before![key]]))
        : {};
    tx.update(ref, { ...marks, review: { ...review, state: why === 'failed' ? 'failed' : 'held', heldWhy: why, heldAt: Timestamp.now() } });
}

/** Whether an entry still is what was approved: null when it is, else why not. */
export async function changedSince(ref: FirebaseFirestore.DocumentReference, draft: Data, fingerprint: string, reader?: Reader): Promise<HeldWhy | null> {
    if (hasPrompt(draft)) return 'unfinished';
    return (await wordsNow(ref, draft, reader)) === fingerprint ? null : 'changed';
}

/** Tells the admins that an entry did not go live by itself. Never throws. */
export async function tellHeld(item: ScheduledPublish, why: HeldWhy): Promise<void> {
    const says: Record<HeldWhy, string> = {
        changed: 'It was changed after it was approved. Look at it and approve it again.',
        unfinished: `It still has text to fill in, marked ${REPLACE_PROMPT} ...]. Finish it and approve it again.`,
        failed: 'Its page could not be published, three times in a row. Open it to see why and publish it again.',
    };
    await notifyAdmins('admin_content_not_published', {
        title: `"${item.title.slice(0, 120)}" did not go live`, body: says[why], link: `/admin/contents/${item.contentTypeSlug}/edit/${item.docId}`,
    }).catch((error) => console.error('Could not tell the admins about an entry that was held back:', error));
}

/**
 * A person published, unpublished or deleted the entry themself: it waits for nothing any
 * more, and its draft stops saying so.
 */
export async function forgetScheduled(type: string, id: string): Promise<void> {
    try {
        await db.runTransaction(async (tx) => {
            const ref = draftOf(type, id);
            const [item, draft] = [await tx.get(scheduledRef(type, id)), (await tx.get(ref)).data()];
            if (item.exists) tx.delete(item.ref);
            if (['approved', 'held', 'failed'].includes(draft?.['review']?.state)) tx.update(ref, { review: FieldValue.delete() });
        });
    } catch (error) {
        console.error(`Could not take ${type}/${id} out of the schedule:`, error);
    }
}

/**
 * The publish function's own look at an entry the schedule sent: its draft when it still is
 * what was approved, else null, with the entry held back and the admins told.
 */
export async function approvedDraft(type: string, id: string, fingerprint: string): Promise<FirebaseFirestore.DocumentSnapshot | null> {
    const ref = draftOf(type, id);
    const { snap, held } = await db.runTransaction(async (tx) => {
        const item = (await tx.get(scheduledRef(type, id))).data() as ScheduledPublish | undefined;
        const snap = await tx.get(ref);
        // Cancelled, or published by a person, since it was sent.
        if (!item || item.state !== 'sent' || item.fingerprint !== fingerprint || !snap.exists) return { snap: null, held: null };
        const why = await changedSince(ref, snap.data()!, fingerprint, tx as never);
        if (!why) return { snap, held: null };
        holdBack(tx, ref, snap.data()!, item, why);
        return { snap: null, held: { item, why } };
    });
    if (held) await tellHeld(held.item, held.why);
    return snap;
}

/** It is live: nothing waits any more. */
export const scheduledLanded = (type: string, id: string): Promise<unknown> =>
    scheduledRef(type, id).delete().catch((error) => console.error(`Could not finish the schedule of ${type}/${id}:`, error));
