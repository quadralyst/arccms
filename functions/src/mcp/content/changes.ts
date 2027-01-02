/** What connected assistants changed, which Settings, AI assistants shows with Undo (specs/mcp-server-spec.md, MC-D19). */
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../../init.js';
import { McpRefusal, type McpCaller } from '../types.js';
import { removeNewDraft, restoreEntryDraft, type Writer } from './save.js';
import { ASSISTANT_CHANGES } from '../store.js';

/** One change, `AssistantChanges/{id}`. Admins read them. */
export interface AssistantChange {
    uid: string;
    userName: string;
    connection: string;
    /** The assistant's name as it was. */
    assistant: string;
    tool: string;
    /** What it did, for an app's own tool; Arc CMS's are said in the admin's language by `tool`. */
    did: string;
    at: Timestamp;
    /** The entry, for Arc CMS's own tools. */
    type?: string;
    docId?: string;
    title?: string;
    /** The draft's version after it: Undo works only while that is what is there. */
    version?: string;
    /** The draft as it was, under the entry's `Kept`; absent for a new entry. */
    keptId?: string;
    undoneAt?: Timestamp;
}

export type ChangeDetails = Pick<AssistantChange, 'type' | 'docId' | 'title' | 'version' | 'keptId'> & { did?: string };

/** Lists a change. One that could not be listed is logged: what was done is done, and saying it failed would do it twice. */
export async function recordChange(caller: McpCaller, tool: string, { did = '', ...details }: ChangeDetails): Promise<void> {
    try {
        await db.collection(ASSISTANT_CHANGES).add({
            uid: caller.uid, userName: caller.name, connection: caller.connection, assistant: caller.assistant, tool, did: did.slice(0, 200), at: Timestamp.now(),
            ...Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)),
        });
    } catch (error) {
        logger.error(`mcp: a change by ${tool} could not be listed`, error);
    }
}

/**
 * Undo: a changed entry goes back to what it was, a new one is taken out. Only while nobody
 * saved it since; the reasons are for the admin's page (admin.assistants.undo_why).
 */
export async function undoChange(id: string, writer: Writer): Promise<void> {
    const ref = db.collection(ASSISTANT_CHANGES).doc(id);
    const change = (await ref.get()).data() as AssistantChange | undefined;
    if (!change?.type || !change.docId || !change.version) throw new McpRefusal('undo-gone');
    if (change.undoneAt) return;
    if (change.keptId) await restoreEntryDraft(change.type, change.docId, change.version, change.keptId, writer);
    else await removeNewDraft(change.type, change.docId, change.version, writer.uid);
    await ref.update({ undoneAt: Timestamp.now() });
}
