/**
 * A referred person now counts. One transaction marks them counted, adds one to the
 * inviter's number and writes every reward the rules give for it, so two friends counting
 * at the same moment are taken one after the other: no number is skipped or used twice.
 * The rewards are then given one by one (settle.ts), which can fail and be tried again
 * without touching any of this.
 */
import { createHash } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { canSignIn } from '../auth/accounts.js';
import { isFeatureOn } from '../feature-flags.js';
import { db } from '../init.js';
import { personOf, personRef, personReward, savePerson, withReward } from './people.js';
import { settleReward } from './settle.js';
import { readReferralSettings } from './settings.js';
import { REFERRAL_REWARDS, REFERRALS, type PersonDoc, type ReferralDoc, type ReferralRule, type ReferralSide, type RewardDoc } from './types.js';

/**
 * `counted`: this call counted them. `already`: they counted before. `none`: nobody invited
 * them. `cancelled`: an admin cancelled it. `gone`: their account is deleted or blocked.
 * `off`: the app does not have referrals.
 */
export type CountResult = 'counted' | 'already' | 'none' | 'cancelled' | 'gone' | 'off';

/** How long the request that counted has to give the rewards itself before the scheduled task does. */
export const FIRST_TRY_MS = 2 * 60 * 1000;

/**
 * One reward's id, from what earned it. A reward at a number of friends is named after the
 * inviter, so there is one per rule however often the number is reached. It says nothing of
 * the friend: the person it is for can see it.
 */
export function rewardId(rule: Pick<ReferralRule, 'id' | 'when'>, side: ReferralSide, person: string, referral: string): string {
    const earnedBy = rule.when === 'at' && side === 'inviter' ? person : referral;
    return createHash('sha256').update([rule.id, side, rule.when, earnedBy].join('|')).digest('hex').slice(0, 32);
}

/**
 * Tell Arc CMS that a referred person now counts (docs/app/referrals.html#counting). Safe to
 * call for anyone, as often as you like: it counts once. It throws only when the count itself
 * was not saved, so call it again then; a reward that could not be given is tried again by itself.
 */
export async function countReferral(userDocId: string): Promise<CountResult> {
    if (!isFeatureOn('referrals')) return 'off';
    if (typeof userDocId !== 'string' || !userDocId || userDocId.includes('/')) return 'none';
    const referralRef = db.collection(REFERRALS).doc(userDocId);
    // Most people were not invited, and those who were count once: one read answers for them.
    const first = (await referralRef.get()).data() as ReferralDoc | undefined;
    if (!first) return 'none';
    if (first.status !== 'joined') return first.status === 'counted' ? 'already' : 'cancelled';
    const { rules } = await readReferralSettings();

    const { result, rewards } = await db.runTransaction(async (tx): Promise<{ result: CountResult; rewards: string[] }> => {
        const snap = await tx.get(referralRef);
        const referral = snap.data() as ReferralDoc | undefined;
        if (!referral) return { result: 'none', rewards: [] };
        if (referral.status !== 'joined') return { result: referral.status === 'counted' ? 'already' : 'cancelled', rewards: [] };
        const users = db.collection('users');
        const [friendUser, friendSnap, inviterUser, inviterSnap] = await Promise.all([
            tx.get(users.doc(userDocId)),
            tx.get(personRef(userDocId)),
            referral.inviter ? tx.get(users.doc(referral.inviter)) : null,
            referral.inviter ? tx.get(personRef(referral.inviter)) : null,
        ]);
        if (!friendUser.exists || !canSignIn(friendUser.data() ?? {})) return { result: 'gone', rewards: [] };
        // The inviter may have deleted their account: the friend still gets what they were promised.
        // Someone who came back after an admin deleted their account earns that inviter nothing more.
        const inviter = inviterUser?.exists && inviterSnap && !referral.again ? inviterSnap : null;
        const inviterPerson: PersonDoc = inviter ? personOf(inviter) : {};
        const counted = (inviterPerson.counted ?? 0) + 1;
        const reached = { ...(inviterPerson.reached ?? {}) };
        const at = Timestamp.now();
        const people = { inviter: inviterPerson.rewards, friend: personOf(friendSnap).rewards };
        const written: string[] = [];

        for (const rule of rules) {
            if (rule.when === 'at') {
                // "At least", not "exactly": a number lowered below what someone has is theirs at their next friend.
                if (!inviter || counted < rule.at || reached[rule.id]) continue;
                reached[rule.id] = true;
            }
            for (const side of ['inviter', 'friend'] as const) {
                if (rule.who !== side && rule.who !== 'both') continue;
                if (side === 'inviter' && !inviter) continue;
                const person = side === 'inviter' ? referral.inviter : userDocId;
                const id = rewardId(rule, side, person, userDocId);
                const reward: RewardDoc = {
                    person, side, ruleId: rule.id, kind: rule.kind, label: rule.label, unit: rule.unit, amount: rule.amount,
                    at: rule.at, referral: userDocId, status: 'pending', attempts: 0,
                    nextTryAt: Timestamp.fromMillis(at.toMillis() + FIRST_TRY_MS), createdAt: at,
                };
                // Never there already, except as one an admin cancelled before it was given.
                tx.set(db.collection(REFERRAL_REWARDS).doc(id), reward as unknown as Record<string, unknown>);
                people[side] = withReward(people[side], personReward(id, reward));
                written.push(id);
            }
        }
        tx.set(referralRef, { ...withoutCountNow(referral), status: 'counted', countedAt: at });
        if (inviter) savePerson(tx, inviter, { counted, reached, rewards: people.inviter ?? [] });
        if (people.friend) savePerson(tx, friendSnap, { rewards: people.friend });
        return { result: 'counted', rewards: written };
    });

    for (const id of rewards) await settleReward(id);
    if (result === 'counted') logger.info('referrals: a friend counts', { rewards: rewards.length });
    return result;
}

function withoutCountNow(referral: ReferralDoc): Record<string, unknown> {
    const { countNow: _done, ...rest } = referral;
    return rest;
}
