import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { db, owner } from '../init.js';
import { arcRoleOf } from '../users/claims.js';

/**
 * Who may ask a callable about one library item: the people firestore.rules lets read its
 * document (mayReachMedia). Admins always; editors too, but while Settings, Misc, "Private
 * media per user" is on, only for an item they uploaded. The role is the claim on the token,
 * or the account's own when the token is older, as requireAdmin reads it.
 */
export async function requireMediaItem(request: CallableRequest, item: Record<string, unknown> | undefined): Promise<void> {
    const role = await requireMediaStaff(request);
    if (role === 'admin' || !item) return;
    const misc = (await db.collection('Settings').doc('misc').get()).data();
    if (misc?.['mediaPrivatePerUser'] === true && item['ownerUid'] !== request.auth!.uid) {
        throw new HttpsError('permission-denied', 'This file belongs to someone else.');
    }
}

/** An admin or an editor, before anything is read. Returns which. */
export async function requireMediaStaff(request: CallableRequest): Promise<'admin' | 'editor'> {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
    const staff = (claims: unknown) => {
        const role = arcRoleOf(claims);
        return role === 'admin' || role === 'editor' ? role : null;
    };
    const uid = request.auth.uid;
    const role = staff(request.auth.token) ?? staff(await owner.getUser(uid).then((user) => user.customClaims, () => null));
    if (!role) throw new HttpsError('permission-denied', 'Admin or editor access required.');
    return role;
}
