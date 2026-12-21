import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { USER_RECORD_CLAIM } from '../users/claims.js';
import { getDodoClient } from './dodoClient.js';
import { setCancelAtEnd, setNextPlan } from './entitlements.js';
import { cleanPlanFor, memberPlanRef } from './memberPlans.js';
import { dropScheduledChange } from './scheduledChange.js';
import { requireAdmin } from '../search/auth.js';
import type { DocumentReference } from 'firebase-admin/firestore';

/**
 * Stop a plan's subscription from renewing (`renews: false`), or let it renew again, for the
 * plan at `planRef`: an account's own (`users/{id}`) or one it holds for someone else
 * (memberPlans.ts). Throws an HttpsError when there is no subscription to change, or when
 * the gateway refuses, in which case nothing was noted.
 *
 * `renews: false` ends it at its next billing date: what was paid for stays until then, and
 * nothing more is charged. `renews: true` takes that back while it still runs. The gateway
 * is changed first and the plan's note after, so no page ever says a subscription has
 * stopped when the gateway would still charge for it.
 */
export async function setRenewal(planRef: DocumentReference, renews: boolean): Promise<void> {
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
}

/** `renews` and `planFor` from a request, or an `invalid-argument` refusal. */
function readChange(data: Record<string, unknown> | undefined): { renews: boolean; planFor: string | null } {
  const renews = data?.['renews'];
  if (typeof renews !== 'boolean') throw new HttpsError('invalid-argument', 'renews must be true or false.');
  const named = data?.['planFor'];
  const planFor = named === undefined || named === null ? null : cleanPlanFor(named);
  if (named !== undefined && named !== null && !planFor) throw new HttpsError('invalid-argument', 'planFor is not a valid id.');
  return { renews, planFor };
}

/** The plan of the record `users/{userId}`: its own, or the one it holds for `planFor`. */
function planRefOf(userId: string, planFor: string | null): DocumentReference {
  const userRef = db.collection('users').doc(userId);
  return planFor ? memberPlanRef(userRef, planFor) : userRef;
}

const isRecordId = (id: unknown): id is string => typeof id === 'string' && !!id && !id.includes('/');

/**
 * Callable: stop the caller's own subscription from renewing, or let it renew again
 * (setRenewal). `planFor` names the person, for a plan held for someone else.
 */
export const setPlanRenewal = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
  const { renews, planFor } = readChange(request.data);
  const userId = request.auth.token?.[USER_RECORD_CLAIM];
  if (!isRecordId(userId)) throw new HttpsError('failed-precondition', 'Sign in again to change this plan.');
  await setRenewal(planRefOf(userId, planFor), renews);
  return { renews };
});

/**
 * Callable, admins only: the same for anyone's subscription, by the id of their record in
 * `users` (`userId`), and `planFor` for a plan they hold for someone else. Admin, Users,
 * a person's details, uses it to stop a renewal a person asks the site to stop.
 */
export const adminSetPlanRenewal = onCall(async (request) => {
  await requireAdmin(request);
  const userId = request.data?.userId;
  if (!isRecordId(userId)) throw new HttpsError('invalid-argument', 'userId is the id of a record in users.');
  const { renews, planFor } = readChange(request.data);
  const planRef = planRefOf(userId, planFor);
  await setRenewal(planRef, renews);
  logger.info(`adminSetPlanRenewal: an admin set ${planRef.path} to ${renews ? 'renew' : 'stop at its next billing date'}`, { by: request.auth?.uid });
  return { renews };
});

/**
 * For an app's own Cloud Functions (app kit): stop a person's subscription from renewing, or
 * let it renew again, by the id of their record in `users`; `planFor` for a plan they hold
 * for someone else. Throws as the callables do: `failed-precondition` with no running
 * subscription, `unavailable` when the gateway refuses.
 */
export async function setPlanRenews(userId: string, renews: boolean, options: { planFor?: string } = {}): Promise<void> {
  if (!isRecordId(userId)) throw new Error('setPlanRenews: userId is the id of a record in users.');
  const { planFor } = readChange({ renews, planFor: options.planFor });
  await setRenewal(planRefOf(userId, planFor), renews);
}
