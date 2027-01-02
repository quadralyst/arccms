/**
 * Who is calling (specs/mcp-server-spec.md, MC-D10, MC-D11).
 *
 * The `AssistantKeys` collection holds a fingerprint of each key given out, never the key, and no browser
 * reads it. A key names a connection; what may be done is asked of the connection and of the
 * person's record on every call, so a switch, Disconnect, a block or losing the admin role
 * counts at once.
 */
import { createHash, randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { findUserByUid } from '../auth/accounts.js';
import { db } from '../init.js';
import { isActiveAdmin } from '../users/activeAdmins.js';
import { ASSISTANT_KEYS, connectionRef, MINUTE_MS, type Connection } from './store.js';

export const newSecret = (): string => randomBytes(32).toString('base64url');
export const fingerprint = (secret: string): string => createHash('sha256').update(secret).digest('hex');
export const inFuture = (ms: number): Timestamp => Timestamp.fromMillis(Date.now() + ms);

export type KeyKind = 'access' | 'refresh';

/** What a key or a code opens. */
export interface Grant {
    uid: string;
    connection: string;
    /** The connection's own mark: connecting again makes a new one after Disconnect, so old keys stay dead. */
    grant: string;
    client: string;
    /** When the admin pressed Allow, in epoch ms: a sign-out everywhere after it ends the keys. */
    allowedAt: number;
}

export interface Key extends Grant {
    kind: KeyKind;
    /** Everything given out from one Allow. Trouble with one ends them all. */
    family: string;
    expiresAt: Timestamp;
    /** When a renewal key was swapped for the next. */
    usedAt?: Timestamp;
}

/** A call that may go ahead. */
export interface Access {
    connectionId: string;
    connection: Connection;
    uid: string;
    userId: string;
    name: string;
}

export const keyRef = (secret: string) => db.collection(ASSISTANT_KEYS).doc(fingerprint(secret));

const SHAPE = /^[A-Za-z0-9_-]{43}$/;

export async function findKey(secret: unknown, kind: KeyKind): Promise<Key | null> {
    if (typeof secret !== 'string' || !SHAPE.test(secret)) return null;
    const key = (await keyRef(secret).get()).data() as Key | undefined;
    return key && key.kind === kind && key.expiresAt.toMillis() > Date.now() ? key : null;
}

/** The connection a grant is for and its admin, or null when either is not what it was. */
export async function accessOf({ uid, connection: id, grant }: Grant): Promise<Access | null> {
    const [snap, person] = await Promise.all([connectionRef(id).get(), findUserByUid(uid)]);
    const connection = snap.data() as Connection | undefined;
    if (!connection || connection.uid !== uid || connection.grant !== grant || !person || !isActiveAdmin(person.data)) return null;
    const name = String(person.data['name'] || person.data['email'] || 'An admin');
    return { connectionId: id, connection, uid, userId: person.ref.id, name };
}

/** Who an access key lets in, or null when it opens nothing any more. */
export async function enter(secret: unknown): Promise<Access | null> {
    const key = await findKey(secret, 'access');
    return key && accessOf(key);
}

/** "Last used", to the minute: a chat calls many times over, and each would be a write. */
export async function markUsed({ connectionId, connection }: Access): Promise<void> {
    if (connection.lastUsedAt && Date.now() - connection.lastUsedAt.toMillis() < MINUTE_MS) return;
    // Disconnected while it was asking: nothing to mark, and nothing to bring back.
    await connectionRef(connectionId).update({ lastUsedAt: Timestamp.now() }).catch(() => undefined);
}
