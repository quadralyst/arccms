/**
 * Where the connected assistants are kept, and how they are removed. Apart from keys.ts so
 * that deleting an account (users/onUserDelete.ts) loads none of the sign-in with it.
 */
import type { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';

/** Fingerprints of the keys given out, never the keys. No browser reads them, nor the codes. */
export const ASSISTANT_KEYS = 'AssistantKeys';
export const ASSISTANT_CODES = 'AssistantCodes';
export const ASSISTANT_CONNECTIONS = 'AssistantConnections';

/** What connected assistants changed (content/changes.ts). */
export const ASSISTANT_CHANGES = 'AssistantChanges';

export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long a change is listed, and can be undone. */
export const CHANGES_KEPT_MS = 30 * DAY_MS;

/** A connected assistant, `AssistantConnections/{id}`. Admins read these in Settings. */
export interface Connection {
    uid: string;
    userId: string;
    userName: string;
    kind: 'claude' | 'other';
    name: string;
    place: string;
    canWrite: boolean;
    grant: string;
    askedAt: Timestamp;
    /** Set once the assistant has fetched its keys; until then it is not a connection yet. */
    connectedAt?: Timestamp;
    lastUsedAt?: Timestamp;
}

export const connectionRef = (id: string) => db.collection(ASSISTANT_CONNECTIONS).doc(id);

const PAGE = 300;

/** Deletes every document of a query, a page at a time. */
export async function deleteAll(query: FirebaseFirestore.Query): Promise<number> {
    let deleted = 0;
    for (;;) {
        const { docs } = await query.limit(PAGE).get();
        if (docs.length) {
            const batch = db.batch();
            docs.forEach((doc) => batch.delete(doc.ref));
            await batch.commit();
        }
        deleted += docs.length;
        if (docs.length < PAGE) return deleted;
    }
}

/** Takes back every key given out from one Allow. */
export const endFamily = (family: string) => deleteAll(db.collection(ASSISTANT_KEYS).where('family', '==', family));

/** Ends a connection: itself first, which makes every key dead whatever happens next. */
export async function endConnection(id: string): Promise<void> {
    await connectionRef(id).delete();
    await Promise.all([ASSISTANT_KEYS, ASSISTANT_CODES].map((name) => deleteAll(db.collection(name).where('connection', '==', id))));
}
