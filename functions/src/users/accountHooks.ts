/**
 * What an app does about an account (functions/src/custom/accounts.ts). Read when needed, so
 * nothing that only imports the app kit loads the app's file.
 */
import { heldSinceBefore } from '../referrals/people.js';

/** An account an admin deleted, as the app gets it. */
export interface DeletedAccount {
    /** The deleted `users` record's id (the `arccms_uid` claim). */
    userDocId: string;
    /** The Firebase Auth uid; '' for a record without a sign-in. */
    uid: string;
    /**
     * The phone number the record held, as it held it. '' when it had none, or when an account
     * that is still there and older than the delete has it now: it is that person's then.
     */
    phone: string;
    /** The email the record held, by the same rule. */
    email: string;
    /** When it was deleted. The person may have signed up again since: leave what is newer. */
    deletedAt: Date;
}

/** What an app puts in functions/src/custom/accounts.ts. */
export interface AccountHooks {
    /**
     * An admin deleted this account (Admin, Users, Delete), so the person may sign up again as
     * new: remove what your app keeps to know that this phone number or email was used before.
     * Never called when the person deleted their own account, or your app or Arc CMS did.
     * Runs on the server with the rest of the cleanup. Throw to have it tried again, for up to
     * an hour; it can also run again after it worked, so make it safe to repeat.
     */
    onDeletedByAdmin?(account: DeletedAccount): void | Promise<void>;
}

/** Tell the app. Throws when it fails, without the person's number or email in the message. */
export async function tellAppOfAdminDelete(userDocId: string, user: Record<string, unknown>, deletedAt: number): Promise<void> {
    const { ACCOUNT_HOOKS } = await import('../custom/accounts.js') as { ACCOUNT_HOOKS?: AccountHooks };
    if (!ACCOUNT_HOOKS?.onDeletedByAdmin) return;
    const text = (key: string) => (typeof user[key] === 'string' ? (user[key] as string).trim() : '');
    const free = async (key: 'phone' | 'email') => (text(key) && !(await heldSinceBefore(userDocId, key, user, deletedAt)) ? text(key) : '');
    const [phone, email] = await Promise.all([free('phone'), free('email')]);
    try {
        await ACCOUNT_HOOKS.onDeletedByAdmin({ userDocId, uid: text('uid'), phone, email, deletedAt: new Date(deletedAt) });
    } catch (err) {
        throw new Error(withoutContacts(err instanceof Error ? err.message : String(err), [text('phone'), text('email')]));
    }
}

/** An app's error may name what it was looking for, and it goes to the log. */
function withoutContacts(message: string, contacts: string[]): string {
    return contacts
        .flatMap((value) => [value, value.replace(/^\+/, '')])
        .filter((value) => value.length > 3)
        .reduce((text, value) => text.split(value).join('[hidden]'), message);
}
