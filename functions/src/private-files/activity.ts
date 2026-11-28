/**
 * The record of what admins did with private files (specs/private-files-spec.md, PF-D8,
 * PF-D10): every view, download and delete, written by the admin callables before a link is
 * returned or a file deleted, kept 365 days. Admins read it on the Activity tab of Admin,
 * Private files; nothing in a browser writes it (firestore.rules).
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
