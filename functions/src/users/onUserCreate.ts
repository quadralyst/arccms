/**
 * Cloud Function trigger: fires when a user document is created in the `users` collection.
 *
 * Responsibility:
 * - Add a hashed email entry to the `email_lookup` collection for public existence checks
 *   and first-run detection.
 *
 * This replaces the client-side addEmailLookup() call that previously ran during signup.
 */

import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { db, owner } from '../init.js';
import { emitAppEvent } from '../email-core/appEvents.js';
import { notifyAdmins } from '../email-core/adminAlerts.js';
import { arcDocument } from '../arc-config.js';
import { maskPhone } from '../auth/phoneNumber.js';
import { arccmsOwnsAuthAccount } from './authOwner.js';
import { emailForLog } from '../auth/logSafe.js';
import type { TeamMember } from './team.js';

const EMAIL_LOOKUP_COLLECTION = 'email_lookup';

/**
 * Written when the first user record is made, and never removed: this install has
 * members. firestore.rules lets anyone list `email_lookup` (the fresh-install check,
 * AuthService.isFirstRun) only while neither this nor Settings/onboarding_status
 * exists, so an app whose members sign up without the setup wizard still closes the list.
 * `_system` is Admin SDK only.
 */
export const HAS_MEMBERS_DOC = { collection: '_system', doc: 'has_members' } as const;

/**
 * SHA-256 hash of an email address, matching the client-side hashEmail() utility.
 * Uses Node.js built-in crypto module — no external dependency needed.
 */
async function hashEmail(email: string): Promise<string> {
    const { createHash } = await import('crypto');
    const normalized = email.trim().toLowerCase();
    return createHash('sha256').update(normalized).digest('hex');
}

export const onUserCreated = onDocumentCreated(
    arcDocument('users/{docId}'),
    async (event) => {
        const createdData = event.data?.data();
        if (!createdData) return;

        const email: string | undefined = createdData.email || undefined;
        if (email) {
            try {
                const hash = await hashEmail(email);
                const docRef = db.collection(EMAIL_LOOKUP_COLLECTION).doc(hash);
                await docRef.set({ exists: true });
                console.log(`email_lookup entry created for ${emailForLog(email)}`);
            } catch (err: any) {
                console.error(`Failed to create email_lookup entry for ${emailForLog(email)}:`, err);
            }
            await markAuthEmailVerified(createdData);
        } else {
            // Phone sign-ups have no email: nothing to look up, but still a sign-up.
            console.log('User document created without an email field — skipping email_lookup.');
        }

        await markHasMembers();

        // Notifications & event bus (Phase 5) — additive, non-fatal.
        const who = createdData.name || email || maskPhone(String(createdData.phone || ''));
        // An account an app created (staff, by: 'app', docs/app/app-accounts.html) did not sign up:
        // no "just signed up" alert for the admins, but the event still goes out for automations.
        const appAccount = createdData.by === 'app';
        // Nor is a developer or tester news (docs/features/team.html). When the list cannot be read,
        // they are taken for a real person: better one alert too many.
        const team = appAccount ? null : await teamMemberOf(event.params?.docId ?? '', createdData);
        await Promise.allSettled([
            emitAppEvent('user.signed_up', { userId: createdData.uid, ...(email ? { contactEmail: email } : {}) }),
            ...(appAccount || team?.leaveOut ? [] : [notifyAdmins('admin_new_signup', {
                title: 'New signup',
                body: `${who} just signed up.`,
                link: '/admin/users',
            })]),
        ]);
    }
);

/** The team member this new account belongs to, now on their list, or null. Never throws. */
async function teamMemberOf(userDocId: string, record: Record<string, unknown>): Promise<TeamMember | null> {
    try {
        const { rememberTeamAccount } = await import('./team.js');
        return await rememberTeamAccount(userDocId, record);
    } catch (err) {
        console.error('Could not check whether a new account is on the team:', err);
        return null;
    }
}

/** Write HAS_MEMBERS_DOC once; a later sign-up finds it there. Never throws. */
async function markHasMembers(): Promise<void> {
    try {
        await db.collection(HAS_MEMBERS_DOC.collection).doc(HAS_MEMBERS_DOC.doc).create({ since: new Date() });
    } catch (err: any) {
        const exists = err?.code === 6 || err?.code === 'already-exists';
        if (!exists) console.error('Could not mark that this install has members:', err);
    }
}

/**
 * Tell Firebase Auth the email is verified when our own sign-up code proved it.
 *
 * Firebase keeps one account per email. When someone later signs in with
 * Google using that address, it keeps the password on the account only if the
 * email is verified; otherwise it drops the password. The sign-up code is
 * ArcCMS's, so Auth never learns about it unless we say so. The proof is the
 * record's `emailVerified`, which only the server sets: createAccountRecord,
 * after the sign-up code was verified by the same browser (a ticket), or an
 * admin. People cannot create their own records, and may only clear the flag.
 */
async function markAuthEmailVerified(user: Record<string, any>): Promise<void> {
    if (!user.uid || !user.email || !arccmsOwnsAuthAccount(user)) return;
    try {
        if (user.emailVerified !== true) return;
        const account = await owner.getUser(user.uid);
        if (account.emailVerified || account.email !== String(user.email).toLowerCase()) return;
        await owner.updateUser(user.uid, { emailVerified: true });
    } catch (err) {
        console.error(`Could not mark the Auth email verified for uid=${user.uid}:`, err);
    }
}
