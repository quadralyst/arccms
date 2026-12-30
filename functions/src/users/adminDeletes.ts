/**
 * Which deletes were an admin's (docs/app/account-contract.html#sign-up-again). A deleted
 * document cannot say who deleted it, so adminDeleteUser writes a note in the transaction that
 * deletes the record: both happen or neither does. No browser can read or write one
 * (firestore.rules), and it names the one record it is about, by id and by when it was made,
 * so it never speaks for a later record with the same id.
 *
 * onUserDeleted only reads it: the same delete can reach it more than once. Old notes are
 * cleared by later deletes. A note holds no phone number, email or name.
 */
import { Timestamp, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { db } from '../init.js';

export const ADMIN_DELETES = 'admin_deletes';
/** Far longer than a delete is retried. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const madeAt = (snap: Pick<DocumentSnapshot, 'createTime'> | undefined): number | null => snap?.createTime?.toMillis() ?? null;

/** Say that an admin deletes this record, in the transaction that does. */
export function noteAdminDelete(tx: Transaction, record: DocumentSnapshot): void {
    tx.set(db.collection(ADMIN_DELETES).doc(record.id), { recordMadeAt: madeAt(record), at: Timestamp.now() });
}

/** Whether an admin deleted this record. Throws when it cannot be read: try again then. */
export async function deletedByAdmin(record: DocumentSnapshot): Promise<boolean> {
    const note = (await db.collection(ADMIN_DELETES).doc(record.id).get()).data();
    const made = madeAt(record);
    return !!note && made !== null && note['recordMadeAt'] === made;
}

/** Notes nothing can ask for any more. Never in the way: the next delete tries again. */
export async function clearOldNotes(now = Date.now()): Promise<void> {
    try {
        const { docs } = await db.collection(ADMIN_DELETES).where('at', '<', Timestamp.fromMillis(now - KEEP_MS)).limit(100).get();
        await Promise.all(docs.map((doc) => doc.ref.delete()));
    } catch (err) {
        console.error('onUserDeleted: old notes were not cleared:', err);
    }
}
