/**
 * When a person's password was last set or changed through Arc CMS
 * (docs/app/account-contract.html#password-changed): `passwordChangedAt` on their
 * `users` record, a Timestamp they can read, so a profile page can say "Changed Nov 10,
 * 2026". Written by the server at sign-up, Forgot password, an admin's Set a new password
 * or Add user, and adding an email with a password; by the person's own browser after
 * Change password, which the rules allow only as the server's time
 * (firestore.rules, users). A person with none has not changed it since this existed.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { findUserByUid } from './accounts.js';

export const PASSWORD_CHANGED_FIELD = 'passwordChangedAt';

/** The field for a record written now. */
export function passwordChangedFields(now: Timestamp = Timestamp.now()): { [PASSWORD_CHANGED_FIELD]: Timestamp } {
    return { [PASSWORD_CHANGED_FIELD]: now };
}

/** Whether this sign-in account has a password (a sign-up by PIN or Google has none). */
export function hasPassword(account: { providerData?: readonly { providerId: string }[] }): boolean {
    return account.providerData?.some((p) => p.providerId === 'password') ?? false;
}

/**
 * After a new password: the person's record notes when, if they have a record (an
 * unfinished sign-up has none). The password is already changed, so a failed note is
 * logged, never thrown.
 */
export async function notePasswordChanged(uid: string, now: Timestamp = Timestamp.now()): Promise<void> {
    try {
        const record = await findUserByUid(uid);
        if (record) await record.ref.update(passwordChangedFields(now));
    } catch (err) {
        logger.warn('notePasswordChanged: the password changed, but its date could not be noted.', err);
    }
}
