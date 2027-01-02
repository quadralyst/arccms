/** Connections, codes and keys that nobody needs any more (specs/mcp-server-spec.md, phase 1). */
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { ASSISTANT_CHANGES, ASSISTANT_CODES, ASSISTANT_CONNECTIONS, ASSISTANT_KEYS, CHANGES_KEPT_MS, DAY_MS, deleteAll, endConnection, type Connection } from './store.js';

/** When an account is deleted (users/onUserDelete.ts). Runs whatever features are on now: they may have been on before. */
export async function forgetAssistants(uid: string): Promise<void> {
    await Promise.all([ASSISTANT_CONNECTIONS, ASSISTANT_CODES, ASSISTANT_KEYS, ASSISTANT_CHANGES].map((name) => deleteAll(db.collection(name).where('uid', '==', uid))));
}

/** The daily task: what has run out, and connections that were allowed and never finished or have no key left. */
export async function purgeAssistantKeys(now = Date.now()): Promise<string | void> {
    const ranOut = Timestamp.fromMillis(now);
    const gone = await Promise.all([ASSISTANT_CODES, ASSISTANT_KEYS].map((name) => deleteAll(db.collection(name).where('expiresAt', '<=', ranOut))));
    const old = await deleteAll(db.collection(ASSISTANT_CHANGES).where('at', '<=', Timestamp.fromMillis(now - CHANGES_KEPT_MS)));
    let ended = 0;
    for (const doc of (await db.collection(ASSISTANT_CONNECTIONS).get()).docs) {
        // One being connected right now is left to finish.
        if ((doc.data() as Connection).askedAt.toMillis() > now - DAY_MS) continue;
        if (!(await db.collection(ASSISTANT_KEYS).where('connection', '==', doc.id).limit(1).get()).empty) continue;
        await endConnection(doc.id);
        ended++;
    }
    const deleted = gone[0] + gone[1];
    if (deleted || ended || old) return `${deleted} keys and codes removed, ${ended} connections ended, ${old} old changes removed from the list`;
}
