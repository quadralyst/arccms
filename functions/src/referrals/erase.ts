/**
 * Referrals when an account is deleted (users/onUserDelete.ts, docs/app/account-contract.html).
 * Safe to run again. What stays is nobody's: a scrambled number that can only answer "was this
 * used before", and the inviter's number of friends.
 */
import { db } from '../init.js';
import { isFeatureOn } from '../feature-flags.js';
import { markSeen, personOf, personRef, savePerson } from './people.js';
import { REFERRAL_CODES, REFERRAL_REWARDS, REFERRALS, type ReferralDoc } from './types.js';

/** Before the record goes, so a person who signs up again at once is not new either. */
export async function rememberDeletedAccount(userDocId: string, user: Record<string, unknown>): Promise<void> {
    if (isFeatureOn('referrals')) await markSeen(userDocId, user);
}

export async function eraseReferrals(userDocId: string, user: Record<string, unknown>): Promise<void> {
    await rememberDeletedAccount(userDocId, user);
    await leaveInviter(userDocId);
    // The people they invited keep their own rewards, and no longer point at anyone.
    await each(db.collection(REFERRALS).where('inviter', '==', userDocId), (ref) => ref.update({ inviter: '' }));
    await each(db.collection(REFERRAL_REWARDS).where('person', '==', userDocId), (ref) => ref.delete());
    await each(db.collection(REFERRAL_CODES).where('userDocId', '==', userDocId), (ref) => ref.delete());
    await personRef(userDocId).delete();
}

/** A friend who never counted leaves no trace; one who did still counts, marked as gone. */
async function leaveInviter(userDocId: string): Promise<void> {
    const ref = db.collection(REFERRALS).doc(userDocId);
    await db.runTransaction(async (tx) => {
        const referral = (await tx.get(ref)).data() as ReferralDoc | undefined;
        if (!referral || referral.gone) return;
        if (referral.status !== 'joined') {
            tx.update(ref, { gone: true });
            return;
        }
        const inviter = referral.inviter ? await tx.get(personRef(referral.inviter)) : null;
        tx.delete(ref);
        if (inviter?.exists) savePerson(tx, inviter, { joined: Math.max(0, (personOf(inviter).joined ?? 0) - 1) });
    });
}

const PAGE = 200;

/** Every document of a query that stops matching once `work` is done, a page at a time. */
async function each(query: FirebaseFirestore.Query, work: (ref: FirebaseFirestore.DocumentReference) => Promise<unknown>): Promise<void> {
    for (;;) {
        const { docs } = await query.limit(PAGE).get();
        await Promise.all(docs.map((doc) => work(doc.ref)));
        if (docs.length < PAGE) return;
    }
}
