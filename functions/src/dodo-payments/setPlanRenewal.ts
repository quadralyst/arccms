import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { USER_RECORD_CLAIM } from '../users/claims.js';
import { getDodoClient } from './dodoClient.js';
import { setCancelAtEnd, setNextPlan } from './entitlements.js';
import { cleanPlanFor, memberPlanRef } from './memberPlans.js';
import { dropScheduledChange } from './scheduledChange.js';

/**
 * Callable: stop the caller's own subscription from renewing, or let it renew again.
 *
 * `{ renews: false }` ends it at its next billing date: what was paid for stays until then,
 * and nothing more is charged. `{ renews: true }` takes that back while it still runs.
 * `planFor` names the person, for a plan held for someone else (memberPlans.ts).
 *
 * The gateway is changed first and the plan's note after, so the page never says a
 * subscription has stopped when the gateway would still charge for it.
 */
export const setPlanRenewal = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
  const renews = request.data?.renews;
  if (typeof renews !== 'boolean') throw new HttpsError('invalid-argument', 'renews must be true or false.');
  const named = request.data?.planFor;
  const planFor = named === undefined || named === null ? null : cleanPlanFor(named);
  if (named !== undefined && named !== null && !planFor) throw new HttpsError('invalid-argument', 'planFor is not a valid id.');

  const userId = request.auth.token?.[USER_RECORD_CLAIM];
  if (typeof userId !== 'string' || !userId) throw new HttpsError('failed-precondition', 'Sign in again to change this plan.');

  const userRef = db.collection('users').doc(userId);
  const planRef = planFor ? memberPlanRef(userRef, planFor) : userRef;
  const plan = (await planRef.get()).data();
  const subscriptionId = plan?.['providerSubscriptionId'];
  // Stopping needs only a subscription: one on hold whose plan has closed could still charge,
  // should its payment come good. Renewing again needs one that runs.
  if (typeof subscriptionId !== 'string' || !subscriptionId || (renews && plan?.['isPro'] !== true)) {
    throw new HttpsError('failed-precondition', 'There is no running subscription to change.');
  }

  try {
    const { client } = await getDodoClient();
    // Stopped means nothing more is charged, so a plan waiting to start at the renewal goes too.
    // One with no note (it was set, and the note failed) is asked about as well, but a refusal to
    // take back what is probably not there never keeps anyone from stopping.
    if (!renews && plan?.['premiumNextProductId']) {
      await dropScheduledChange(client, subscriptionId);
      await setNextPlan(planRef, subscriptionId, null);
    } else if (!renews) {
      await dropScheduledChange(client, subscriptionId).catch((error: unknown) => logger.warn('A waiting plan change was not taken back', { subscriptionId, error }));
    }
    await client.subscriptions.update(subscriptionId, { cancel_at_next_billing_date: !renews });
  } catch (error) {
    logger.error('setPlanRenewal: the gateway refused the change', { subscriptionId, error });
    throw new HttpsError('unavailable', 'The payment provider did not accept the change. Please try again.');
  }
  await setCancelAtEnd(planRef, subscriptionId, !renews);
  return { renews };
});
