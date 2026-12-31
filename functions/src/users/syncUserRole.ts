/**
 * Cloud Function triggers to sync user roles from Firestore to Firebase Auth custom claims.
 *
 * Firestore security rules cannot query collections — they can only `get()` by document path.
 * Since user documents use auto-generated IDs (not the Auth UID), the rules can't look up
 * users/{request.auth.uid} to check the role.
 *
 * Instead, we sync the role to Firebase Auth custom claims whenever it changes, and the
 * Firestore rules check `request.auth.token.arccms_role` (claims.ts, ROLE_CLAIM).
 *
 * Because the claim IS the admin gate, this file is security critical:
 *
 * - The rules are the first line: no browser creates or deletes a user document, or writes
 *   its `role`, an admin's included. Every sign-up creates its record on the server, and an
 *   admin changes a role through adminSetUserRole (adminUserAccess.ts), which keeps the site
 *   an active admin.
 * - `onUserRoleChange` is the second line. It still refuses to grant an elevated role unless
 *   the write came from the Admin SDK or from someone who already holds the admin claim, and
 *   reverts the document if it did not. If the rules ever regress, the claim does not follow.
 * - The first admin of a fresh install cannot come from either path (nobody is an admin yet),
 *   so the onboarding wizard calls `claimFirstAdmin`, which grants admin exactly once.
 * - Claims are merged, never replaced, so claims set by anything else survive
 *   (specs/coexistence-spec.md, CO-D7).
 */
import { onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { owner, db } from '../init.js';
import { arcDocument } from '../arc-config.js';
import { thisProjectKeys } from '../utils/runtimeIdentity.js';
import { clearArcClaims, isArcAdmin, mergeUserClaims, ROLE_CLAIM, setRecordClaims, USER_RECORD_CLAIM } from './claims.js';
import { isFeatureOn } from '../feature-flags.js';
import { refuseLockedAppAccount } from './lockedAppAccount.js';
import { FIRST_ADMIN_SENTINEL } from './firstAdmin.js';

/** Roles anyone may hold without an admin granting them. Keep in step with firestore.rules. */
export const SELF_ASSIGNABLE_ROLES: readonly string[] = ['', 'user'];

/** Roles the app knows (UserRole in src/shared/components/base/base.component.ts). */
export const KNOWN_ROLES: readonly string[] = ['admin', 'user', 'propertyOwner', 'facilityManager'];

export { FIRST_ADMIN_SENTINEL };

/**
 * Set the `arccms_role` claim, keeping every other claim the user already has.
 * An empty role removes the key rather than storing an empty role.
 */
export async function setRoleClaim(uid: string, role: string): Promise<void> {
    await mergeUserClaims(uid, { [ROLE_CLAIM]: role || null });
}

/**
 * The project a Google service account email belongs to: the project id, or for the
 * default compute account the project number. Null for anything that is not one.
 */
export function serviceAccountProject(authId: string): string | null {
    const email = authId.toLowerCase();
    const match =
        /^(\d+)-compute@developer\.gserviceaccount\.com$/.exec(email) ??
        /^([a-z0-9-]+)@appspot\.gserviceaccount\.com$/.exec(email) ??
        /^[a-z0-9-]+@([a-z0-9-]+)\.iam\.gserviceaccount\.com$/.exec(email);
    return match ? match[1] : null;
}

/**
 * Is `authId` one of this project's own service accounts: the default compute account
 * (`<number>-compute@developer.gserviceaccount.com`, what 2nd gen functions run as), the
 * App Engine account (`<id>@appspot.gserviceaccount.com`), or one made in the project
 * (`<name>@<id>.iam.gserviceaccount.com`)?
 *
 * A Firebase Auth uid never looks like this, and a service account of another project
 * is not trusted, even one granted access to this database.
 */
export async function isProjectServiceAccount(authId: string, project?: string): Promise<boolean> {
    const accountProject = serviceAccountProject(authId);
    if (!accountProject) return false;
    if (project && accountProject === project.toLowerCase()) return true;
    return (await thisProjectKeys()).includes(accountProject);
}

/**
 * Did this write come from someone allowed to grant roles?
 *
 * Server writes (other functions, scripts) are trusted. Eventarc reports them as
 * `service_account` or `system`, or, for 2nd gen functions running as the default compute
 * account, as `unknown` with that account's email in `authId`; so an `authId` that is one of
 * this project's service accounts is trusted whatever the `authType`. A client write carries
 * the writer's uid in `authId`, and is trusted only if that user holds the admin claim right
 * now. Anything else, including a missing `authId`, is not.
 */
export async function isTrustedRoleWriter(
    authType: string | undefined,
    authId: string | undefined,
    project?: string,
): Promise<boolean> {
    if (authType === 'service_account' || authType === 'system') return true;
    if (!authId) return false;
    if (await isProjectServiceAccount(authId, project)) return true;
    try {
        const writer = await owner.getUser(authId);
        return isArcAdmin(writer.customClaims);
    } catch {
        return false;
    }
}

/** Blocked (Users, Block) or detached (its last sign-in moved away): no ArcCMS access. */
export function isBlockedRecord(data: Record<string, unknown> | undefined): boolean {
    return !!data && (data['isActive'] === false || data['status'] === 'Detached');
}

/**
 * When a user document is created or updated, sync the role to Firebase Auth custom claims.
 *
 * A blocked or detached record has no claims, and its sessions are ended, so a
 * blocked admin stops being an admin within the hour instead of for as long as
 * they stay signed in; unblocking puts the claims back. When a record moves to
 * another sign-in account, the old one loses its claims (review F).
 */
export const onUserRoleChange = onDocumentWrittenWithAuthContext(
    arcDocument('users/{docId}'),
    async (event) => {
        const afterSnap = event.data?.after;
        const afterData = afterSnap?.data();
        const beforeData = event.data?.before?.data();

        // Skip if document was deleted
        if (!afterSnap || !afterData) return;

        // Referrals: whose number and email are no longer new. Never in the way of the claims.
        if (isFeatureOn('referrals')) {
            await import('../referrals/people.js')
                .then(({ markContactChange }) => markContactChange(afterSnap.id || event.params?.docId || '', beforeData, afterData))
                .catch((error) => console.error('Referrals: a number or email was not marked as used:', error));
        }

        // The team: an account that now has a number or email of theirs. A new account's is
        // onUserCreate's. Never in the way of the claims.
        if (beforeData && (beforeData['phone'] !== afterData['phone'] || beforeData['email'] !== afterData['email']
            || beforeData['phoneVerified'] !== afterData['phoneVerified'] || beforeData['emailVerified'] !== afterData['emailVerified'])) {
            await import('./team.js')
                .then(({ contactsChanged, rememberTeamAccount }) =>
                    contactsChanged(beforeData, afterData) ? rememberTeamAccount(afterSnap.id || event.params?.docId || '', afterData) : null)
                .catch((error) => console.error('Team: a changed number or email was not checked:', error));
        }

        const uid = afterData.uid;
        if (!uid) return;

        const newRole: string = afterData.role || '';
        const oldRole: string = beforeData?.role || '';
        const isCreate = !beforeData;

        // Self sign-up: apply the site's configured default role (Settings/users.defaultRole).
        // The client can only create a 'user' document, so the upgrade happens here, with the
        // Admin SDK. The rewrite re-fires this trigger, which then syncs the claim.
        if (isCreate && SELF_ASSIGNABLE_ROLES.includes(newRole) && event.authId === uid) {
            const defaultRole = await readDefaultRole();
            if (defaultRole && defaultRole !== 'user' && defaultRole !== newRole) {
                await afterSnap.ref.update({ role: defaultRole });
                return;
            }
        }

        // The record id travels as the `arccms_uid` claim (claims.ts): set on create,
        // and again if the record is moved to another sign-in account.
        const userDocId: string = afterSnap.id || event.params?.docId || '';
        const uidChanged = !isCreate && beforeData?.uid !== uid;

        const blocked = isBlockedRecord(afterData);
        const blockChanged = !isCreate && blocked !== isBlockedRecord(beforeData);

        // Only sync if role actually changed (or on create, a new uid, or blocked or unblocked)
        if (!isCreate && newRole === oldRole && !uidChanged && !blockChanged) return;

        if (uidChanged && beforeData?.uid) {
            await clearArcClaims(String(beforeData.uid)).catch((error) => {
                if ((error as { code?: string })?.code !== 'auth/user-not-found') {
                    console.error(`Failed to clear the claims of the previous sign-in ${beforeData.uid}:`, error);
                }
            });
        }
        if (blocked) {
            try {
                await clearArcClaims(uid);
                await owner.revokeRefreshTokens(uid);
                console.log(`Record ${userDocId} is blocked: claims removed and sessions ended for ${uid}.`);
            } catch (error) {
                console.error(`Failed to remove the claims of blocked user ${uid}:`, error);
            }
            return;
        }

        const escalation = !SELF_ASSIGNABLE_ROLES.includes(newRole);
        if (escalation && !(await isTrustedRoleWriter(event.authType, event.authId, event.project))) {
            console.error(
                `Refused role '${newRole}' for user ${uid}: written by ${event.authType}:${event.authId ?? 'none'}, ` +
                'who is not an admin. Reverting the document.',
            );
            await afterSnap.ref.update({ role: isCreate ? 'user' : oldRole || 'user' });
            return;
        }

        try {
            await mergeUserClaims(uid, {
                [ROLE_CLAIM]: newRole || null,
                ...(userDocId ? { [USER_RECORD_CLAIM]: userDocId } : {}),
            });
            console.log(`Custom claims set for user ${uid}: ${ROLE_CLAIM}=${newRole}${userDocId ? `, ${USER_RECORD_CLAIM}=${userDocId}` : ''}`);
        } catch (error) {
            console.error(`Failed to set custom claims for user ${uid}:`, error);
        }

        // A role taken away (an admin demoted): end the sessions, so the old claim is gone
        // within the hour instead of riding on a refresh token for as long as they stay signed in.
        if (isDemotion(oldRole, newRole) && !isCreate) {
            try {
                await owner.revokeRefreshTokens(uid);
                console.log(`Role of ${userDocId} lowered from ${oldRole}: sessions ended for ${uid}.`);
            } catch (error) {
                console.error(`Failed to end the sessions of demoted user ${uid}:`, error);
            }
        }
    }
);

/** A role above a member's changed to another one: what it allowed must stop. */
export function isDemotion(oldRole: string, newRole: string): boolean {
    return !SELF_ASSIGNABLE_ROLES.includes(oldRole) && newRole !== oldRole;
}

async function readDefaultRole(): Promise<string | null> {
    try {
        const snap = await db.collection('Settings').doc('users').get();
        const role = snap.exists ? snap.data()?.['defaultRole'] : null;
        return typeof role === 'string' && KNOWN_ROLES.includes(role) ? role : null;
    } catch (error) {
        console.warn('Could not read Settings/users.defaultRole:', error);
        return null;
    }
}

/**
 * Make the caller the site's first admin. Used by the onboarding wizard on a fresh install.
 *
 * Succeeds only when no admin has ever been created: no `_system/first_admin` sentinel and no
 * `users` document with `role: 'admin'` (the second check covers installs that predate the
 * sentinel). Everything runs in one transaction, so two racing callers cannot both win.
 *
 * Idempotent for the winner: calling it again as the existing first admin just re-applies the
 * claim, which lets the wizard retry after a network failure. If the winner's role was reverted
 * before setup finished, the retry restores it (only while `Settings/onboarding_status` is not
 * `completed` and no other admin exists).
 *
 * It also marks setup as started (`Settings/onboarding_status`, with `startedBy`), so an
 * abandoned wizard is detected and only this admin may resume it. The browser cannot write
 * that document itself at this point: it is admin write only, and the new claim is not in
 * the browser's token until it refreshes.
 */
export const claimFirstAdmin = onCall(async (request) => {
    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'Must be authenticated');
    }
    const uid = request.auth.uid;

    const sentinelRef = db.collection(FIRST_ADMIN_SENTINEL.collection).doc(FIRST_ADMIN_SENTINEL.doc);
    const onboardingRef = db.collection('Settings').doc('onboarding_status');

    await db.runTransaction(async (tx) => {
        const sentinel = await tx.get(sentinelRef);
        const mine = await tx.get(db.collection('users').where('uid', '==', uid).limit(1));
        if (mine.empty) {
            throw new HttpsError('failed-precondition', 'Create your user profile before claiming admin.');
        }
        const myDoc = mine.docs[0];
        // A locked app account cannot change itself, and becoming admin is a change
        // (specs/app-account-lock-spec.md).
        refuseLockedAppAccount(myDoc.data());

        if (sentinel.exists) {
            if (sentinel.data()?.['uid'] !== uid) {
                throw new HttpsError('permission-denied', 'This site already has an administrator.');
            }
            if (myDoc.data()['role'] === 'admin') return;
            // The first admin lost the role before setup finished (a role trigger that did not
            // recognise this function's write reverted it). Put it back, but only while setup is
            // unfinished and nobody else is an admin, so a first admin who was later demoted
            // cannot take the site back through the wizard.
            const onboarding = await tx.get(onboardingRef);
            const admins = await tx.get(db.collection('users').where('role', '==', 'admin').limit(1));
            if (!onboarding.exists || onboarding.data()?.['completed'] === true || !admins.empty) {
                throw new HttpsError('permission-denied', 'This site already has an administrator.');
            }
            tx.update(myDoc.ref, { role: 'admin' });
            return;
        }

        const admins = await tx.get(db.collection('users').where('role', '==', 'admin').limit(1));
        if (!admins.empty) {
            throw new HttpsError('permission-denied', 'This site already has an administrator.');
        }

        tx.set(sentinelRef, { uid, claimedAt: FieldValue.serverTimestamp() });
        tx.update(myDoc.ref, { role: 'admin' });
        tx.set(onboardingRef, { completed: false, startedAt: FieldValue.serverTimestamp(), startedBy: uid });
    });

    // Set the claim here as well as in the trigger, so the wizard can refresh its token
    // straight away instead of polling for the trigger to land.
    await setRoleClaim(uid, 'admin');
    return { role: 'admin' };
});

/** Records read per page by syncAllUserRoles. */
export const SYNC_PAGE_SIZE = 200;

/**
 * Admin: re-apply every user's claims (`arccms_role`, `arccms_uid`) from their records.
 * Run once after deploying a new claim, and whenever claims drift. Reads the records a
 * page at a time, so a large site never loads them all at once. A blocked or detached
 * record gets no claims, as the role trigger does.
 *
 * The caller must be an active admin by their record, not their claims: this is the
 * repair for claims that drifted, so it cannot trust them.
 */
export const syncAllUserRoles = onCall(async (request) => {
    if (!request.auth) {
        throw new HttpsError('unauthenticated', 'Must be authenticated');
    }

    // Safe because the rules let only the Admin SDK write `role` and `isActive`.
    const callerRecords = await db.collection('users')
        .where('uid', '==', request.auth.uid)
        .where('role', '==', 'admin')
        .get();
    if (!callerRecords.docs.some((doc) => !isBlockedRecord(doc.data()))) {
        throw new HttpsError('permission-denied', 'Must be an admin');
    }

    let synced = 0;
    let skipped = 0;
    let total = 0;
    let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    for (;;) {
        let page = db.collection('users').orderBy(FieldPath.documentId()).limit(SYNC_PAGE_SIZE);
        if (last) page = page.startAfter(last);
        const snap = await page.get();
        total += snap.size;
        for (const userDoc of snap.docs) {
            const data = userDoc.data();
            const uid = data.uid;
            const role = data.role;
            if (!uid) {
                skipped++;
                continue;
            }
            try {
                // Also backfills the claims for records made before they existed.
                if (isBlockedRecord(data)) await clearArcClaims(uid);
                else await setRecordClaims(uid, typeof role === 'string' ? role : '', userDoc.id);
                synced++;
            } catch (error) {
                console.error(`Failed to sync claims for ${uid}:`, error);
                skipped++;
            }
        }
        if (snap.size < SYNC_PAGE_SIZE) break;
        last = snap.docs[snap.docs.length - 1];
    }

    return { synced, skipped, total };
});
