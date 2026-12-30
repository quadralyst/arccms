import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { db, owner } from '../init.js';
import { getDodoClient } from './dodoClient.js';
import { resolveTier } from './tiers.js';
import { loadProductCodes, tierDiscountCode } from './productCodes.js';
import { ProductDoc, providerProductId } from './types.js';
import { cleanPlanFor, holdsLivePlan, memberPlanRef } from './memberPlans.js';
import { holdsProduct } from './entitlements.js';
import { holdsFreePlan } from './freePlans.js';
import { USER_RECORD_CLAIM } from '../users/claims.js';
import { PLAN_HOOKS } from '../custom/plans.js';

/**
 * Callable: create a Dodo hosted-checkout session for the authenticated user.
 *
 * Flow: resolve the active pricing tier from the product's confirmed-purchase
 * count, apply that tier's discount code (from the admin-only ProductCodes
 * document, see productCodes.ts), attach the buyer's identity in metadata, and
 * return the Dodo checkout URL for the client to redirect to.
 *
 * `planFor` buys the plan for someone the account looks after (memberPlans.ts), and
 * `returnPath` brings the buyer back to a page of the app's own on this site.
 *
 * Note: we read `purchaseCount` for tier selection but do NOT reserve a slot
 * here — the count is only incremented on a confirmed payment. The authoritative
 * redemption cap for a tier is the Dodo discount code's own usage limit.
 */
export const createCheckoutSession = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Authentication required.');
  }

  const uid = request.auth.uid;
  const productId = request.data?.productId;
  if (!productId || typeof productId !== 'string') {
    throw new HttpsError('invalid-argument', 'productId is required.');
  }

  const forPerson = request.data?.planFor !== undefined && request.data?.planFor !== null;
  const planFor = forPerson ? cleanPlanFor(request.data.planFor) : null;
  if (forPerson && !planFor) {
    throw new HttpsError('invalid-argument', 'planFor is not a valid id.');
  }
  const wantedPath = request.data?.returnPath;
  const returnPath = wantedPath === undefined || wantedPath === null ? null : cleanReturnPath(wantedPath);
  if (wantedPath !== undefined && wantedPath !== null && !returnPath) {
    throw new HttpsError('invalid-argument', 'returnPath must be a path on this site.');
  }

  // Load product and a consistent purchaseCount snapshot in a transaction.
  const productRef = db.collection('Products').doc(productId);
  const product = await db.runTransaction(async (tx) => {
    const snap = await tx.get(productRef);
    if (!snap.exists) {
      throw new HttpsError('not-found', 'Product not found.');
    }
    return { id: snap.id, ...(snap.data() as ProductDoc) };
  });

  if (!product.active) {
    throw new HttpsError('failed-precondition', 'Product is not available for purchase.');
  }
  const dodoProductId = providerProductId(product);
  if (!dodoProductId) {
    throw new HttpsError('failed-precondition', 'Product is not linked to a Dodo product.');
  }

  if (planFor) await requirePlanFor(request.auth.token?.[USER_RECORD_CLAIM], planFor, product.id);
  else await refusePaidForNothing(uid, product);

  const tier = resolveTier(product.tiers, product.purchaseCount ?? 0);
  const discountCode = tier ? tierDiscountCode(product.tiers, tier, await loadProductCodes(product.id)) : '';

  // Resolve the buyer's email from Firebase Auth. An account made with a phone number has
  // none: the gateway's own checkout page then asks the buyer for it.
  let email: string | undefined = request.auth.token?.email as string | undefined;
  let name: string | undefined = request.auth.token?.name as string | undefined;
  if (!email) {
    try {
      const userRecord = await owner.getUser(uid);
      email = userRecord.email;
      name = userRecord.displayName ?? name;
    } catch (e) {
      logger.error('Failed to resolve user email for checkout', e);
    }
  }
  try {
    const { client, settings } = await getDodoClient();

    const checkoutParams: Record<string, unknown> = {
      product_cart: [{ product_id: dodoProductId, quantity: 1 }],
      ...(email ? { customer: { email, ...(name ? { name } : {}) } } : {}),
      return_url: returnPath ? siteUrl(returnPath, settings.successUrl) : settings.successUrl,
      metadata: {
        userId: uid,
        productId: product.id,
        premiumType: product.premiumType,
        tierRank: String(product.tierRank ?? 0),
        tierLabel: tier?.label ?? '',
        // Snapshot the applied discount code so the webhook can record the locked-in deal.
        discountCode,
        ...(planFor ? { planFor } : {}),
      },
    };

    if (settings.cancelUrl) {
      checkoutParams['cancel_url'] = returnPath ? siteUrl(returnPath, settings.cancelUrl) : settings.cancelUrl;
    }
    if (discountCode) {
      checkoutParams['discount_codes'] = [discountCode];
    }
    if (product.type === 'subscription' && product.trialDays && product.trialDays > 0) {
      checkoutParams['subscription_data'] = { trial_period_days: product.trialDays };
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const session = await client.checkoutSessions.create(checkoutParams as any);

    return {
      checkoutUrl: session.checkout_url,
      sessionId: (session as { session_id?: string }).session_id,
      tierApplied: tier?.label ?? null,
    };
  } catch (error) {
    logger.error('createCheckoutSession failed', error);
    throw new HttpsError('internal', 'Failed to create checkout session.');
  }
});

/** A path on this site, or null: never another site's address, however it is written. */
export function cleanReturnPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500 || !/^\/(?![/\\])/.test(value) || /[\u0000-\u0020\\]/.test(value)) return null;
  return value;
}

/** The path on the site that the admin's own return address names, else that address. */
export function siteUrl(path: string, configured: string | undefined): string | undefined {
  if (!configured) return undefined;
  try {
    const base = new URL(configured);
    const url = new URL(path, base.origin);
    return url.origin === base.origin ? url.toString() : configured;
  } catch {
    return configured;
  }
}

/**
 * Refuses a subscription that would charge the account and give it nothing: the plan it has
 * already and will renew (`same-plan`; not after a failed renewal, where buying again is a way out), or a lower one beside a higher plan that still runs
 * (`higher-plan`; changePlanAtRenewal moves down). A higher or equal plan may be bought: it
 * takes over, and the old subscription is stopped when it is paid (handlePaymentEvent.ts).
 * A free plan refuses nothing: the payment takes its place.
 */
async function refusePaidForNothing(uid: string, product: ProductDoc & { id: string }): Promise<void> {
  if (product.type !== 'subscription') return;
  const found = await db.collection('users').where('uid', '==', uid).limit(1).get();
  const plan = found.empty ? undefined : found.docs[0].data();
  if (!plan || !holdsLivePlan(plan) || holdsFreePlan(plan)) return;
  if (plan['providerSubscriptionId'] && plan['premiumCancelAtEnd'] !== true && plan['premiumStatus'] !== 'past_due' && holdsProduct(plan, product)) {
    throw new HttpsError('already-exists', 'You already have this plan.', { reason: 'same-plan' });
  }
  const rank = plan['premiumTierRank'];
  // A lower one that brings credits is worth its price beside a plan.
  if (typeof rank === 'number' && (product.tierRank ?? 0) < rank && !((product.creditsGranted ?? 0) > 0)) {
    throw new HttpsError('already-exists', 'You already have a higher plan.', { reason: 'higher-plan' });
  }
}

/** The app allows this account to buy for this person, who holds no paid plan that still runs. */
async function requirePlanFor(userId: unknown, planFor: string, productId: string): Promise<void> {
  if (typeof userId !== 'string' || !userId) {
    throw new HttpsError('failed-precondition', 'Sign in again to buy this plan.');
  }
  if (!PLAN_HOOKS.mayBuyFor || (await PLAN_HOOKS.mayBuyFor({ userId, planFor, productId })) !== true) {
    throw new HttpsError('permission-denied', 'You cannot buy a plan for this person.');
  }
  const held = await memberPlanRef(db.collection('users').doc(userId), planFor).get();
  if (holdsLivePlan(held.data()) && !holdsFreePlan(held.data())) {
    // A second subscription would charge twice for the same person.
    throw new HttpsError('already-exists', 'This person already has a plan.');
  }
}
