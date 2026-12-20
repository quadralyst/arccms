/** The scheduled task: rewards whose next try is due, and people whose count at sign-up was cut short. */
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { countReferral } from './count.js';
import { settleReward } from './settle.js';
import { REFERRAL_REWARDS, REFERRALS, type ReferralDoc } from './types.js';

const BATCH = 100;
/** A sign-up still being counted by its own request is left to it. */
const GRACE_MS = 2 * 60 * 1000;

export async function settleReferralRewards(now = Date.now()): Promise<string | void> {
    const unfinished = await db.collection(REFERRALS).where('countNow', '==', true).limit(BATCH).get();
    let counted = 0;
    for (const doc of unfinished.docs) {
        if ((doc.data() as ReferralDoc).joinedAt.toMillis() > now - GRACE_MS) continue;
        try {
            if ((await countReferral(doc.id)) === 'counted') counted++;
        } catch (err) {
            // The next run takes it; one that fails must not hold up the rest.
            logger.error('referrals: a friend was not counted', err);
        }
    }
    const due = await db.collection(REFERRAL_REWARDS).where('nextTryAt', '<=', Timestamp.fromMillis(now)).orderBy('nextTryAt').limit(BATCH).get();
    let given = 0;
    for (const doc of due.docs) if ((await settleReward(doc.id)) === 'given') given++;
    if (counted || due.size) return `${counted} counted, ${given} of ${due.size} rewards given`;
}
