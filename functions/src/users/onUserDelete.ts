/**
 * Cloud Function trigger: fires when a user document is deleted from the `users` collection,
 * by an admin (Users, Delete) or by the person (Profile, Delete account: deleteMyAccount).
 *
 * Responsibilities (docs/app/account-contract.html, "Deleting an account"):
 * 0. End ArcCMS access first: remove the ArcCMS claims and sign out every session,
 *    whoever owns the sign-in, so a later failure cannot leave a removed admin an admin.
 * 0b. Stop the renewal of every subscription the account holds, its own and those for the
 *    people it looks after, before the plans that name them are deleted
 * 1. Delete the corresponding Firebase Auth account (so the user can't sign in again).
 *    An account another app owns or shares is kept, without ArcCMS claims.
 * 2. Remove the hashed email from the `email_lookup` collection (first-run / signup check)
 * 3. Phone sign-in: the number's index entry and the PIN; an app's PINs (`app_pins`) and its
 *    gates' counts of wrong phone PINs (`app_phone_pin_tries`), in every namespace; fresh-code
 *    proofs not yet used (`auth_fresh_proofs`); the devices proved for PIN sign-in (`auth_devices`);
 *    wrong sign-in PINs at an app's screens (`app_member_pin_tries`)
 * 4. Everything stored under the record: every subcollection of users/{docId}, at any
 *    depth (Firestore keeps subcollections when a document is deleted), and the
 *    per-user Storage folder `{prefix}users/{docId}/` plus the profile photos in
 *    `avatars/{uid}/`, the person's feedback (`Feedback` where userDocId matches)
 *    and their in-app notifications (`Notifications` where userId matches)
 *    and what referrals keep about them (referrals/erase.ts)
 * 4b. When an admin deleted it (adminDeletes.ts): their number and email are new again, for
 *    referrals and, through ACCOUNT_HOOKS, for the app. Deleted in any other way they stay used
 * 5. A `user.deleted` event on the event bus, for app code that keeps data elsewhere
 *
 * `retry: true` (review F): every step is idempotent, so when one fails the whole
 * run throws and the platform runs it again, for up to an hour after the delete.
 * Failures used to be logged and forgotten, leaving data behind, or a login with
 * admin claims. `user.deleted` is emitted only once every step has worked.
 *
 * Note: The client-side delete in users/index.page.ts already attempts to remove
 * the email_lookup entry. This Cloud Function is the authoritative cleanup that
 * runs server-side, ensuring both operations complete even if the client fails.
 */

import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import { owner, db, storage } from '../init.js';
import { arcDocument, arcStorageBucket, userStorageFolder } from '../arc-config.js';
import { notifyAdmins } from '../email-core/adminAlerts.js';
import { emitAppEvent } from '../email-core/appEvents.js';
import { arccmsOwnsAuthAccount } from './authOwner.js';
import { clearArcClaims } from './claims.js';
import { clearOldNotes, deletedByAdmin } from './adminDeletes.js';
import { phoneHash } from '../auth/phoneNumber.js';
import { freeUsername } from '../auth/usernameLookup.js';

const PHONE_INDEX = 'phone_index';
const AUTH_PINS = 'auth_pins';
/** An app's PINs (functions/src/app-kit/pins.ts), named here so deletion needs no app-kit import. */
const APP_PINS = 'app_pins';
/** Wrong tries at an app's phone PIN gates (functions/src/app-kit/phonePinCheck.ts). */
const PHONE_PIN_TRIES = 'app_phone_pin_tries';
/** Fresh-code proofs not yet used (functions/src/auth/freshCode.ts). */
const FRESH_PROOFS = 'auth_fresh_proofs';
/** Wrong sign-in PINs at an app's screens, per rate key (functions/src/app-kit/memberPin.ts). */
const MEMBER_PIN_TRIES = 'app_member_pin_tries';
/** The devices a person proved for PIN sign-in (functions/src/auth/devices.ts), id the Auth uid. */
const AUTH_DEVICES = 'auth_devices';

const EMAIL_LOOKUP_COLLECTION = 'email_lookup';

/**
 * SHA-256 hash of an email address, matching the client-side hashEmail() utility.
 * Uses Node.js built-in crypto module — no external dependency needed.
 */
async function hashEmail(email: string): Promise<string> {
    const { createHash } = await import('crypto');
    const normalized = email.trim().toLowerCase();
    return createHash('sha256').update(normalized).digest('hex');
}

/** How long a failed cleanup is retried, counted from the delete. */
export const USER_DELETE_RETRY_WINDOW_MS = 60 * 60 * 1000;

/** Whether a failed run for this event should be retried (it is still recent). */
export function shouldRetryUserDelete(eventTime: string | undefined, now = Date.now()): boolean {
    const age = now - Date.parse(eventTime ?? '');
    return Number.isFinite(age) && age <= USER_DELETE_RETRY_WINDOW_MS;
}

const notFound = (err: any) => err?.code === 'auth/user-not-found';

/** Run one cleanup step; returns what failed, or null. */
async function step(name: string, run: () => Promise<unknown>): Promise<string | null> {
    try {
        await run();
        return null;
    } catch (err: any) {
        console.error(`onUserDeleted: ${name} failed:`, err);
        return name;
    }
}

export const onUserDeleted = onDocumentDeleted(
    { ...arcDocument('users/{docId}'), retry: true },
    async (event) => {
        const deletedData = event.data?.data();
        if (!deletedData) return;

        const uid: string | undefined = deletedData.uid;
        const email: string | undefined = deletedData.email;
        const docId = event.params.docId;

        // 0. End ArcCMS access before anything else can fail: no claims, no sessions.
        //    (A sign-in another app owns keeps its own claims; see clearArcClaims.)
        const failures: (string | null)[] = [];
        if (uid) {
            failures.push(await step('ending access', async () => {
                try {
                    await clearArcClaims(uid);
                    await owner.revokeRefreshTokens(uid);
                } catch (err) {
                    if (!notFound(err)) throw err;
                }
            }));
        }

        // 0b. Nothing more is charged for an account that is gone. Its plans name the
        //     subscriptions, so they are kept until every one is stopped, or the retries end.
        const stopping = await step('stopping its subscriptions', async () => {
            const { stopRenewal, subscriptionsOf } = await import('../dodo-payments/stopRenewal.js');
            const ids = await subscriptionsOf(docId, deletedData);
            const results = await Promise.allSettled(ids.map((id) => stopRenewal(id)));
            const left = ids.filter((_, i) => results[i].status === 'rejected');
            if (!left.length) return;
            if (!shouldRetryUserDelete(event.time)) {
                await notifyAdmins('admin_payment_check', {
                    title: 'Payment to check',
                    body: `An account was deleted, but Dodo did not stop what it pays for. End in Dodo: ${left.join(', ')}.`,
                    link: '/admin/transactions',
                });
            }
            throw new Error(`still renewing: ${left.join(', ')}`);
        });
        failures.push(stopping);

        // 0c. Who deleted it. While that cannot be read the number and email stay used, as when
        //     the person deleted it, and the next try makes them new if an admin did.
        let byAdmin = false;
        failures.push(await step('reading who deleted it', async () => { byAdmin = await deletedByAdmin(event.data!); }));
        const deletedAt = Date.parse(event.time ?? '') || Date.now();

        const tasks: Promise<string | null>[] = [];

        // 1. Delete the Firebase Auth account, unless a host app owns or shares it
        //    (CO-D16): removing someone from ArcCMS must not delete their login
        //    to the app they actually use.
        if (uid && arccmsOwnsAuthAccount(deletedData)) {
            tasks.push(step('deleting the sign-in', async () => {
                try {
                    await owner.deleteUser(uid);
                    console.log(`Firebase Auth account deleted for uid=${uid}`);
                } catch (err) {
                    if (!notFound(err)) throw err;
                }
            }));
        } else if (uid) {
            console.log(`Kept Auth account uid=${uid}: authOwner is ${deletedData['authOwner']}.`);
        }

        // 2. Remove hashed email from email_lookup collection
        if (email) {
            tasks.push(step('email_lookup', async () => {
                await db.collection(EMAIL_LOOKUP_COLLECTION).doc(await hashEmail(email)).delete();
            }));
        }

        // 3. Phone sign-in: the number's index entry (when it still points here) and the PIN.
        const phone: string | undefined = deletedData.phone;
        if (phone) {
            tasks.push(step('phone_index', async () => {
                const indexRef = db.collection(PHONE_INDEX).doc(phoneHash(phone));
                const snap = await indexRef.get();
                if (snap.data()?.['userDocId'] === docId) await indexRef.delete();
            }));
        }
        if (uid) {
            tasks.push(step('the PIN', () => db.collection(AUTH_PINS).doc(uid).delete()));
            tasks.push(step('the devices', () => db.collection(AUTH_DEVICES).doc(uid).delete()));
            // The AI assistants they connected, and their keys (docs/features/mcp.html).
            tasks.push(step('AI assistants', async () => {
                const { forgetAssistants } = await import('../mcp/cleanup.js');
                await forgetAssistants(uid);
            }));
            // An app's own PINs for this person, and its gates' counts of wrong phone PINs,
            // in every namespace (docs/app/pin.html).
            for (const [name, collection] of [['app PINs', APP_PINS], ['phone PIN tries', PHONE_PIN_TRIES], ['fresh-code proofs', FRESH_PROOFS], ['member PIN tries', MEMBER_PIN_TRIES]] as const) {
                tasks.push(step(name, async () => {
                    const snap = await db.collection(collection).where('uid', '==', uid).get();
                    await Promise.all(snap.docs.map((d) => d.ref.delete()));
                }));
            }
        }

        // 3b. The username, free for someone else (specs/usernames-terms-dark-spec.md).
        if (deletedData.usernameLower) {
            tasks.push(step('username', () => freeUsername(docId, deletedData)));
        }

        // 4. Everything stored under the record: subcollections, and the Storage folders.
        if (!stopping || !shouldRetryUserDelete(event.time)) {
            tasks.push(step(`data under users/${docId}`, () => db.recursiveDelete(db.collection('users').doc(docId))));
        }
        // Their feedback (docs/features/feedback.html); its files are in the Storage folder below.
        tasks.push(step('feedback', async () => {
            const snap = await db.collection('Feedback').where('userDocId', '==', docId).get();
            await Promise.all(snap.docs.map((d) => d.ref.delete()));
        }));
        // Their referral code, counts and rewards, and their place in the list of whoever invited them
        // (referrals/erase.ts). Runs whatever features are on now: they may have been on before.
        tasks.push(step('referrals', async () => {
            const { eraseReferrals } = await import('../referrals/erase.js');
            await eraseReferrals(docId, deletedData, byAdmin ? deletedAt : null);
        }));
        // 4b. What the app keeps to know this person was here before (functions/src/custom/accounts.ts).
        if (byAdmin) {
            tasks.push(step('the app after an admin delete', async () => {
                const { tellAppOfAdminDelete } = await import('./accountHooks.js');
                await tellAppOfAdminDelete(docId, deletedData, deletedAt);
            }));
        }
        // Their in-app notifications, keyed by the sign-in uid.
        if (uid) {
            tasks.push(step('notifications', async () => {
                const snap = await db.collection('Notifications').where('userId', '==', uid).get();
                await Promise.all(snap.docs.map((d) => d.ref.delete()));
            }));
        }
        const bucket = arcStorageBucket() ? storage.bucket(arcStorageBucket()) : storage.bucket();
        const folders = [userStorageFolder(docId), ...(uid ? [`avatars/${uid}/`] : [])];
        for (const prefix of folders) {
            tasks.push(step(`Storage files under ${prefix}`, () => bucket.deleteFiles({ prefix, force: true })));
        }

        failures.push(...(await Promise.all(tasks)));
        const failed = failures.filter((f): f is string => !!f);
        if (failed.length) {
            if (shouldRetryUserDelete(event.time)) {
                throw new Error(`onUserDeleted: users/${docId}: ${failed.join(', ')} failed; will retry.`);
            }
            console.error(`onUserDeleted: users/${docId}: giving up after ${USER_DELETE_RETRY_WINDOW_MS / 60000} minutes; not done: ${failed.join(', ')}.`);
            return;
        }

        // 5. Tell anything that keeps this person's data elsewhere, once everything above worked.
        try {
            await emitAppEvent('user.deleted', { ...(uid ? { userId: uid } : {}), data: { userDocId: docId } });
        } catch (err) {
            if (shouldRetryUserDelete(event.time)) throw err;
            console.error('Failed to emit user.deleted:', err);
        }
        if (byAdmin) await clearOldNotes();
        console.log(`onUserDeleted: users/${docId} and everything under it deleted.`);
    }
);
