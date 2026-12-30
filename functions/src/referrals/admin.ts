/** What an admin does to one referral or one reward (Admin, Referrals). */
import { FieldValue, Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { db } from '../init.js';
import { personOf, personRef, savePerson } from './people.js';
import { markGiven, rewardRef, settleReward, waiting } from './settle.js';
import { REFERRAL_REWARDS, REFERRALS, type PersonDoc, type ReferralDoc, type RewardDoc, type RewardStatus } from './types.js';

/**
 * A false referral stops counting. Rewards not given yet are cancelled with it, also one the
 * inviter earned at a number of friends they no longer have; given ones are theirs to keep.
 * That friend can never count again, and a cancelled reward can be earned again by a real one.
 */
export async function cancelReferral(friend: string, admin: string): Promise<{ cancelled: number; kept: number }> {
    const ref = db.collection(REFERRALS).doc(friend);
    return db.runTransaction(async (tx) => {
        const referral = (await tx.get(ref)).data() as ReferralDoc | undefined;
        if (!referral) throw new HttpsError('not-found', 'This referral no longer exists.');
        if (referral.status === 'cancelled') return { cancelled: 0, kept: 0 };
        // One who came back is not in the inviter's numbers a second time, so nothing is taken off.
        const inviter = referral.again ? '' : referral.inviter;
        const rewards = db.collection(REFERRAL_REWARDS);
        const [own, theirs, inviterSnap, friendSnap] = await Promise.all([
            tx.get(rewards.where('referral', '==', friend)),
            inviter ? tx.get(rewards.where('person', '==', inviter)) : null,
            inviter ? tx.get(personRef(inviter)) : null,
            tx.get(personRef(friend)),
        ]);
        const person: PersonDoc = inviterSnap ? personOf(inviterSnap) : {};
        const counted = Math.max(0, (person.counted ?? 0) - (referral.status === 'counted' ? 1 : 0));

        const found = new Map<string, { ref: DocumentReference; data: RewardDoc }>();
        for (const doc of [...own.docs, ...(theirs?.docs ?? [])]) found.set(doc.id, { ref: doc.ref, data: doc.data() as RewardDoc });
        const open = (reward: RewardDoc) => waiting(reward.status) || reward.status === 'to-send';
        // A reward for a number of friends stands or falls with the number, not with the friend who completed it.
        const stop = [...found].filter(([, { data }]) => open(data)
            && (data.at && data.side === 'inviter' ? data.at > counted : data.referral === friend));
        const kept = [...found.values()].filter(({ data }) => data.referral === friend && data.status === 'given').length;

        const reached = { ...(person.reached ?? {}) };
        const at = Timestamp.now();
        for (const [, { ref: reward, data }] of stop) {
            tx.update(reward, { status: 'cancelled', cancelledAt: at, nextTryAt: FieldValue.delete() });
            if (data.at && data.side === 'inviter') delete reached[data.ruleId];
        }
        const gone = new Set(stop.map(([id]) => id));
        const left = (doc: PersonDoc) => (doc.rewards ?? []).filter((reward) => !gone.has(reward.id));
        tx.update(ref, { status: 'cancelled', cancelledAt: at, cancelledBy: admin, countNow: FieldValue.delete() });
        if (inviterSnap?.exists) savePerson(tx, inviterSnap, { joined: Math.max(0, (person.joined ?? 0) - 1), counted, reached, rewards: left(person) });
        if (friendSnap.exists) savePerson(tx, friendSnap, { rewards: left(personOf(friendSnap)) });
        return { cancelled: stop.length, kept };
    });
}

/** Try a reward again now, or mark one an admin sent by hand as sent. Returns where it stands. */
export async function settleByAdmin(id: string, action: 'retry' | 'sent'): Promise<RewardStatus | 'missing'> {
    if (action === 'retry') return settleReward(id);
    return db.runTransaction(async (tx: Transaction) => {
        const snap = await tx.get(rewardRef(id));
        const reward = snap.data() as RewardDoc | undefined;
        if (!reward) return 'missing';
        if (reward.status !== 'to-send') return reward.status;
        const person = await tx.get(personRef(reward.person));
        markGiven(tx, snap.ref, id, reward, person);
        return 'given';
    });
}
