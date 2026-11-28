/**
 * The record of what admins did with private files (specs/private-files-spec.md, PF-D8,
 * PF-D10): every view, download and delete, written by the admin callables before a link is
 * returned or a file deleted, kept 365 days. Admins read it on the Activity tab of Admin,
 * Private files, through listPrivateFileActivity, which checks the role as the account is now;
 * no browser reads or writes it directly (firestore.rules).
 */
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';

export const PRIVATE_FILE_ACTIVITY = 'privateFileActivity';
export const KEEP_ACTIVITY_DAYS = 365;
const BATCH = 400;

export type PrivateFileAction = 'view' | 'download' | 'delete';

export interface PrivateFileActivityEntry {
    /** The admin's Firebase Auth uid. */
    uid: string;
    email: string;
    action: PrivateFileAction;
    /** The file's path, from `private/`. */
    path: string;
    size: number;
    contentType: string;
    at: Timestamp;
    /** A delete that did not go through after it was recorded. */
    failed?: true;
}

/** Write one entry; returns its reference. Throws when it cannot be written. */
export async function recordPrivateFileActivity(entry: Omit<PrivateFileActivityEntry, 'at'>): Promise<FirebaseFirestore.DocumentReference> {
    const ref = db.collection(PRIVATE_FILE_ACTIVITY).doc();
    await ref.set({ ...entry, at: Timestamp.now() });
    return ref;
}

/** One page of the record. */
export const ACTIVITY_PAGE_SIZE = 50;

export interface PrivateFileActivityFilter {
    uid?: string;
    action?: PrivateFileAction;
}

/** An entry as the Activity tab reads it: the time as an ISO string. */
export interface PrivateFileActivityRow extends Omit<PrivateFileActivityEntry, 'at'> {
    id: string;
    at: string;
}

export interface PrivateFileActivityPage {
    entries: PrivateFileActivityRow[];
    /** The id to pass as `after` for the next page, or null when this is the last. */
    next: string | null;
}

/**
 * A page of the record, newest first, after the entry `after` when given. Throws `gone` when
 * `after` names no entry (removed by the cleanup since the last page).
 */
export async function readPrivateFileActivity(filter: PrivateFileActivityFilter, after?: string | null): Promise<PrivateFileActivityPage> {
    let q: FirebaseFirestore.Query = db.collection(PRIVATE_FILE_ACTIVITY);
    if (filter.uid) q = q.where('uid', '==', filter.uid);
    if (filter.action) q = q.where('action', '==', filter.action);
    q = q.orderBy('at', 'desc');
    if (after) {
        const cursor = await db.collection(PRIVATE_FILE_ACTIVITY).doc(after).get();
        if (!cursor.exists) throw Object.assign(new Error('The entry to continue after is gone.'), { code: 'gone' });
        q = q.startAfter(cursor);
    }
    // One more than a page says whether another page follows, so the last Load more is never empty.
    const snap = await q.limit(ACTIVITY_PAGE_SIZE + 1).get();
    const docs = snap.docs.slice(0, ACTIVITY_PAGE_SIZE);
    const entries = docs.map((d) => {
        const data = d.data() as PrivateFileActivityEntry;
        const at = data.at && typeof data.at.toDate === 'function' ? data.at.toDate().toISOString() : '';
        return { ...data, id: d.id, at };
    });
    return { entries, next: snap.size > ACTIVITY_PAGE_SIZE ? docs[docs.length - 1].id : null };
}

/** The daily task (scheduled/core-tasks.ts): entries older than 365 days go. */
export async function purgePrivateFileActivity(now = new Date()): Promise<string> {
    const cutoff = Timestamp.fromMillis(now.getTime() - KEEP_ACTIVITY_DAYS * 86_400_000);
    let deleted = 0;
    for (;;) {
        const snap = await db.collection(PRIVATE_FILE_ACTIVITY).where('at', '<', cutoff).limit(BATCH).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        deleted += snap.size;
        if (snap.size < BATCH) break;
    }
    return `${deleted} private file activity entries older than ${KEEP_ACTIVITY_DAYS} days deleted`;
}
