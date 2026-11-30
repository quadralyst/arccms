/**
 * The username lookup (specs/usernames-terms-dark-spec.md): `usernames/{lower}` =
 * `{ userDocId, uid, at }`, closed to every browser. Kept apart from usernames.ts, with
 * nothing but the database, so the deletion trigger frees a name without loading the
 * sign-in callables.
 */
import { db } from '../init.js';

export const USERNAMES = 'usernames';

/** On deleting a record: free its username when the lookup still points at it. Safe to repeat. */
export async function freeUsername(userDocId: string, data: Record<string, unknown>): Promise<void> {
    const key = typeof data['usernameLower'] === 'string' ? data['usernameLower'] : '';
    if (!key) return;
    const ref = db.collection(USERNAMES).doc(key);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.data()?.['userDocId'] === userDocId) tx.delete(ref);
    });
}

