/**
 * Giving a reward. The project's `grant` and the "given" mark are one transaction, so what it
 * writes through it happens exactly once. A failure is written down and tried again, later
 * each time, by the scheduled task; an admin can also try at once (Admin, Referrals).
 */
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { notifyAdmins } from '../email-core/adminAlerts.js';
import { db } from '../init.js';
import { kindOf, TELL_ADMIN } from './kinds.js';
import { personOf, personRef, personReward, savePerson, withReward } from './people.js';
import { REFERRAL_REWARDS, type RewardDoc, type RewardStatus } from './types.js';

export const REFERRAL_NOTIFICATION = 'admin_referral_reward';
export const REFERRALS_PAGE = '/admin/referrals';
/** Waits after each failed try: about a day and a half in all, then it waits for an admin. */
export const RETRY_MINUTES = [15, 30, 60, 120, 240, 480, 960];
/** The try after which the admins are told, once: one bad minute is not news. */
export const TELL_AFTER = 3;

export const rewardRef = (id: string) => db.collection(REFERRAL_REWARDS).doc(id);

/** Still to be given by the server. */
export const waiting = (status: RewardStatus) => status === 'pending' || status === 'failed';

/** Gives one reward if it is waiting. Never throws: what went wrong is on the reward. Returns where it stands. */
export async function settleReward(id: string): Promise<RewardStatus | 'missing'> {
    try {
        return await give(id);
    } catch (err) {
        logger.error('referrals: a reward was not given', { reward: id, error: message(err) });
        try {
            return await noteFailure(id, message(err));
        } catch (noteErr) {
            // Its nextTryAt is as it was, so the scheduled task still comes to it.
            logger.error('referrals: the failure could not be written down', { reward: id, error: message(noteErr) });
            return 'failed';
        }
    }
}

async function give(id: string): Promise<RewardStatus | 'missing'> {
    const first = (await rewardRef(id).get()).data() as RewardDoc | undefined;
    if (!first) return 'missing';
    if (!waiting(first.status)) return first.status;
    const byHand = first.kind === TELL_ADMIN;
    const kind = byHand ? null : await kindOf(first.kind);
    if (!byHand && !kind) throw new Error(`This project no longer has the reward "${first.kind}".`);

    const result = await db.runTransaction(async (tx): Promise<RewardStatus | 'missing'> => {
        const snap = await tx.get(rewardRef(id));
        const reward = snap.data() as RewardDoc | undefined;
        if (!reward) return 'missing';
        if (!waiting(reward.status)) return reward.status;
        const [user, person] = await Promise.all([tx.get(db.collection('users').doc(reward.person)), tx.get(personRef(reward.person))]);
        if (!user.exists) {
            tx.delete(snap.ref);
            return 'missing';
        }
        if (byHand) {
            tx.update(snap.ref, { status: 'to-send', nextTryAt: FieldValue.delete(), error: FieldValue.delete() });
            return 'to-send';
        }
        await kind!.grant({ id, kind: reward.kind, userDocId: reward.person, side: reward.side, amount: reward.amount }, tx);
        markGiven(tx, snap.ref, id, reward, person);
        return 'given';
    });
    if (result === 'to-send') await tellToSend(first);
    return result;
}

/** The reward is given: on it, on the person's page, and in their totals. */
export function markGiven(
    tx: FirebaseFirestore.Transaction, ref: FirebaseFirestore.DocumentReference, id: string, reward: RewardDoc, person: FirebaseFirestore.DocumentSnapshot,
): void {
    const givenAt = Timestamp.now();
    tx.update(ref, { status: 'given', givenAt, nextTryAt: FieldValue.delete(), error: FieldValue.delete() });
    const { rewards, totals } = personOf(person);
    const total = totals?.[reward.kind] ?? { count: 0, amount: 0 };
    savePerson(tx, person, {
        rewards: withReward(rewards, personReward(id, { ...reward, status: 'given', givenAt })),
        totals: { ...totals, [reward.kind]: { count: total.count + 1, amount: total.amount + reward.amount } },
    });
}

async function noteFailure(id: string, error: string): Promise<RewardStatus | 'missing'> {
    const noted = await db.runTransaction(async (tx): Promise<{ status: RewardStatus | 'missing'; reward?: RewardDoc; attempts: number }> => {
        const snap = await tx.get(rewardRef(id));
        const reward = snap.data() as RewardDoc | undefined;
        if (!reward) return { status: 'missing', attempts: 0 };
        // Given or cancelled by someone else meanwhile.
        if (!waiting(reward.status)) return { status: reward.status, attempts: 0 };
        const attempts = reward.attempts + 1;
        const wait = RETRY_MINUTES[attempts - 1];
        tx.update(snap.ref, {
            status: 'failed', attempts, error: error.slice(0, 300),
            nextTryAt: wait ? Timestamp.fromMillis(Date.now() + wait * 60_000) : FieldValue.delete(),
        });
        return { status: 'failed', reward, attempts };
    });
    if (noted.reward && noted.attempts === TELL_AFTER) {
        await notifyAdmins(REFERRAL_NOTIFICATION, {
            title: 'A referral reward was not given',
            body: `"${rewardWords(noted.reward)}" could not be given after ${TELL_AFTER} tries. See what went wrong under Referrals.`,
            link: REFERRALS_PAGE,
        });
    }
    return noted.status;
}

async function tellToSend(reward: RewardDoc): Promise<void> {
    const user = (await db.collection('users').doc(reward.person).get()).data() ?? {};
    const who = String(user['name'] || user['email'] || user['phone'] || 'Someone');
    await notifyAdmins(REFERRAL_NOTIFICATION, {
        title: 'A referral reward to send',
        body: `${who} earned: ${reward.label}. Send it, then mark it as sent under Referrals.`,
        link: REFERRALS_PAGE,
    });
}

/** "Free days, 30 days", "A printed book". */
export function rewardWords(reward: Pick<RewardDoc, 'label' | 'amount' | 'unit'>): string {
    return reward.unit ? `${reward.label}, ${reward.amount} ${reward.unit}` : reward.label;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
