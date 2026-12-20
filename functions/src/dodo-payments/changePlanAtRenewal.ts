import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { USER_RECORD_CLAIM } from '../users/claims.js';
import { PLAN_HOOKS } from '../custom/plans.js';
import { getDodoClient } from './dodoClient.js';
import { setNextPlan } from './entitlements.js';
import { cleanPlanFor, memberPlanRef } from './memberPlans.js';
import { loadProductCodes, tierDiscountCode } from './productCodes.js';
import { dropScheduledChange } from './scheduledChange.js';
import { resolveTier } from './tiers.js';
import { ProductDoc, providerProductId } from './types.js';

/**
 * Callable: move the caller's own subscription to another product when it next renews, such
 * as from monthly to yearly, or take that back.
 *
 * `{ productId }` asks for the change and `{ productId: null }` takes it back; `planFor` names
 * the person, for a plan held for someone else (memberPlans.ts). Nothing is charged today and
 * no paid day is lost: the new product's price is charged on the next billing date, with the
 * discount of the tier a new buyer would get. If that payment fails, the old plan stays.
 *
 * `premiumNextProductId` on the plan says what it changes to, until it has.
 */
export const changePlanAtRenewal = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
  const wanted = request.data?.productId;
  if (wanted !== null && (typeof wanted !== 'string' || !wanted || wanted.includes('/'))) throw new HttpsError('invalid-argument', 'productId must be a product, or null.');
  const named = request.data?.planFor;
  const planFor = named === undefined || named === null ? null : cleanPlanFor(named);
  if (named !== undefined && named !== null && !planFor) throw new HttpsError('invalid-argument', 'planFor is not a valid id.');

  const userId = request.auth.token?.[USER_RECORD_CLAIM];
  if (typeof userId !== 'string' || !userId) throw new HttpsError('failed-precondition', 'Sign in again to change this plan.');

  const userRef = db.collection('users').doc(userId);
  const planRef = planFor ? memberPlanRef(userRef, planFor) : userRef;
  const plan = (await planRef.get()).data();
  const subscriptionId = plan?.['providerSubscriptionId'];
  if (typeof subscriptionId !== 'string' || !subscriptionId || plan?.['isPro'] !== true) {
    throw new HttpsError('failed-precondition', 'There is no running subscription to change.');
  }

  if (wanted === null) {
    const { client } = await getDodoClient();
    try {
      await dropScheduledChange(client, subscriptionId);
    } catch (error) {
      throw refused(subscriptionId, error);
    }
    await setNextPlan(planRef, subscriptionId, null);
    return { next: null };
  }

  // A change rides on the next renewal, so there must be one, and it must not be in trouble.
  if (plan['premiumStatus'] !== 'active' || plan['premiumCancelAtEnd'] === true) {
    throw new HttpsError('failed-precondition', 'Only a subscription that will renew can change.', { reason: 'not-renewing' });
  }
  const snap = await db.collection('Products').doc(wanted).get();
  const product = { id: snap.id, ...(snap.data() as ProductDoc | undefined) } as ProductDoc & { id: string };
  const gatewayId = snap.exists ? providerProductId(product) : undefined;
  if (!snap.exists || !product.active || product.type !== 'subscription' || !gatewayId) {
    throw new HttpsError('failed-precondition', 'This product cannot be changed to.');
  }
  if (plan['premiumProductId'] === product.id) throw new HttpsError('already-exists', 'This is the plan they have.');
  if (planFor && (!PLAN_HOOKS.mayBuyFor || (await PLAN_HOOKS.mayBuyFor({ userId, planFor, productId: product.id })) !== true)) {
    throw new HttpsError('permission-denied', 'You cannot buy a plan for this person.');
  }

  const tier = resolveTier(product.tiers, product.purchaseCount ?? 0);
  const code = tier ? tierDiscountCode(product.tiers, tier, await loadProductCodes(product.id)) : '';
  const { client } = await getDodoClient();
  const change = () => client.subscriptions.changePlan(subscriptionId, {
    product_id: gatewayId,
    quantity: 1,
    effective_at: 'next_billing_date',
    // The whole price on that day: by then every day of the old plan has been used.
    proration_billing_mode: 'full_immediately',
    on_payment_failure: 'prevent_change',
    // Always said, so a discount of the old plan never carries over by itself.
    discount_codes: code ? [code] : [],
  });
  try {
    await change().catch(async (error: unknown) => {
      // Another change is waiting: this one takes its place.
      if ((error as { status?: unknown })?.status !== 409) throw error;
      await dropScheduledChange(client, subscriptionId);
      await setNextPlan(planRef, subscriptionId, null);
      await change();
    });
  } catch (error) {
    throw refused(subscriptionId, error);
  }
  await setNextPlan(planRef, subscriptionId, product.id);
  return { next: product.id };
});

function refused(subscriptionId: string, error: unknown): HttpsError {
  logger.error('changePlanAtRenewal: the gateway refused the change', { subscriptionId, error });
  return new HttpsError('unavailable', 'The payment provider did not accept the change. Please try again.');
}
