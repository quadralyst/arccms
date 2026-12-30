import { Timestamp, DocumentReference, FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { DodoWebhookData, ProductDoc, UserEntitlement, PAYMENT_PROVIDER } from './types.js';
import { isBlank } from '../shared/blank.js';
import { closeRecord, freePlanIdOf, freePlanNoteRef, holdsFreePlan, withoutFreePlan, type FreePlanNote } from './freePlans.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Locate the users/{id} document for a webhook event: metadata.userId (the Firebase Auth
 * uid we set at checkout), or the customer's email for a purchase that names no account.
 * An event that names an account which is gone matches nobody: the buyer types the email
 * on the gateway's page, and it may be someone else's.
 */
export async function findUserRef(data: DodoWebhookData): Promise<DocumentReference | null> {
  const uid = data?.metadata?.userId;
  if (uid) {
    const byUid = await db.collection('users').where('uid', '==', uid).limit(1).get();
    if (!byUid.empty) return byUid.docs[0].ref;
    logger.warn('Payment event for an account that is gone', { uid, subscriptionId: data.subscription_id });
    return null;
  }

  const email = data?.customer?.email;
  if (!isBlank(email)) {
    const byEmail = await db.collection('users').where('email', '==', email).limit(1).get();
    if (!byEmail.empty) return byEmail.docs[0].ref;
  }

  logger.warn('No matching user for payment event', { email: data?.customer?.email });
  return null;
}

/** The entitlement fields of a user record as they are now (an empty object when there is none). */
export async function currentEntitlement(userRef: DocumentReference): Promise<Record<string, unknown>> {
  const snap = await userRef.get();
  return snap.data() ?? {};
}

/** Whether a plan came from this Product. */
export function holdsProduct(current: Record<string, unknown>, product: ProductDoc & { id: string }): boolean {
  const held = current['premiumProductId'];
  if (typeof held === 'string' && held) return held === product.id;
  // Granted before the Product was stored on the member: the plan name stands in.
  return current['isPro'] === true && current['premiumType'] === product.premiumType;
}

/**
 * Whether a running plan ranks above this Product, which then gives the person nothing.
 * A free plan never does: a payment takes its place whatever the ranks.
 */
export function outranks(current: Record<string, unknown>, product: ProductDoc): boolean {
  if (holdsFreePlan(current)) return false;
  const rank = typeof current['premiumTierRank'] === 'number' ? current['premiumTierRank'] : -1;
  return current['isPro'] === true && (product.tierRank ?? 0) < rank;
}

/** Map a Dodo subscription/payment status to our entitlement status. */
function mapStatus(rawStatus?: string, isTrial?: boolean): UserEntitlement['premiumStatus'] {
  if (isTrial) return 'trialing';
  switch (rawStatus) {
    case 'active':
    case 'succeeded':
      return 'active';
    case 'on_hold':
    case 'past_due':
      return 'past_due';
    case 'cancelled':
      return 'cancelled';
    case 'expired':
      return 'expired';
    default:
      return 'active';
  }
}

/**
 * Credits bought once beside a free plan that ranks higher: the buyer gets the credits and
 * keeps the free plan, as beside a paid one. On a plan for someone else the credits go to the
 * account, so there it is a plan like any other.
 */
function onlyCredits(current: Record<string, unknown>, product: ProductDoc, opts: { subscriptionId?: string; planFor?: unknown }): boolean {
  const rank = typeof current['premiumTierRank'] === 'number' ? current['premiumTierRank'] : -1;
  return !opts.planFor && !opts.subscriptionId && product.type === 'one_time' && (product.creditsGranted ?? 0) > 0 && (product.tierRank ?? 0) < rank;
}

/**
 * What became of a payment: `granted`; `skipped`, as an old event, or one whose product gives
 * nothing beside the plan held; or `before-free-plan`: made before the free plan the person has
 * was given, and not known then, so it gives nothing and someone must look at it.
 */
export type GrantOutcome = 'granted' | 'skipped' | 'before-free-plan';

/**
 * Grant (or upgrade) a user's entitlement. One plan at a time, and the highest rank
 * wins: an entitlement is only overwritten when the new product's tierRank is
 * greater than or equal to the user's current rank, OR the user is not pro, OR what they
 * have is a free plan, which any newer payment replaces.
 */
export async function grantEntitlement(
  userRef: DocumentReference,
  product: ProductDoc,
  opts: {
    subscriptionId?: string;
    customerId?: string;
    rawStatus?: string;
    isTrial?: boolean;
    nextBillingDate?: string;
    eventAt?: Date;
    tierLabel?: string;
    discountCode?: string;
    /** One-time purchases: the payment that grants this entitlement (refunds match on it). */
    paymentId?: string;
    /** Whether the gateway says the subscription ends at its next billing date. */
    cancelAtEnd?: boolean;
    /** A plan for someone the account looks after: who, and the buyer's uid (memberPlans.ts). */
    planFor?: { id: string; uid: string };
  },
): Promise<GrantOutcome> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    const held = snap.data() ?? {};
    const freePlan = freePlanIdOf(held);
    const givenOver = freePlan && opts.subscriptionId ? ((await tx.get(freePlanNoteRef(userRef, freePlan))).data() as FreePlanNote | undefined) : undefined;
    // The stopped subscription a free plan was given over, telling again of days already paid for.
    const known = !!opts.subscriptionId && givenOver?.replacedSubscriptionId === opts.subscriptionId;

    // Discard events that predate the last one we applied (out-of-order delivery).
    if (isStaleEvent(held, opts.eventAt)) {
      logger.info('Skipping entitlement grant: stale (out-of-order) event', { eventAt: opts.eventAt, freePlan });
      return freePlan && !known ? 'before-free-plan' : 'skipped';
    }
    if (known && holdsFreePlan(held) && !paysNewDays(givenOver, opts.nextBillingDate)) {
      logger.info('Skipping entitlement grant: the subscription a free plan was given over says nothing new', { subscriptionId: opts.subscriptionId, freePlan });
      return 'skipped';
    }
    if (holdsFreePlan(held) && onlyCredits(held, product, opts)) {
      logger.info('Credits bought beside a free plan of a higher rank, which stays', { freePlan });
      return 'skipped';
    }
    const current = freePlan ? withoutFreePlan(held) : held;

    const newRank = product.tierRank ?? 0;
    // Don't downgrade an active higher tier from a lower-tier purchase. The same
    // subscription moved to a lower plan in the gateway is not a second purchase:
    // its new plan is what it now pays for.
    const sameSubscription = !!opts.subscriptionId && current['providerSubscriptionId'] === opts.subscriptionId;
    if (outranks(current, product) && !sameSubscription) {
      logger.info('Skipping entitlement grant — user holds a higher tier', { newRank, currentRank: current['premiumTierRank'] });
      return 'skipped';
    }

    const entitlement: Omit<UserEntitlement, 'premiumExpiresAt'> = {
      isPro: true,
      premiumType: product.premiumType,
      premiumTierRank: newRank,
      premiumStatus: mapStatus(opts.rawStatus, opts.isTrial),
      provider: PAYMENT_PROVIDER,
      providerSubscriptionId: opts.subscriptionId ?? null,
      premiumProductId: product.id ?? null,
      premiumPaymentId: opts.subscriptionId ? null : opts.paymentId ?? null,
      // A customer id is stable for the life of the account, so an event that
      // omits it must never blank out the one we already hold.
      providerCustomerId: opts.customerId ?? (current['providerCustomerId'] as string | undefined) ?? null,
      // Grandfathering audit trail — the deal locked in at purchase. Preserve the
      // original values on renewals whose webhook omits the checkout metadata.
      // Checkout metadata round-trips absent fields as '', so treat empty as absent.
      premiumTierLabel: firstNonEmpty(opts.tierLabel, current['premiumTierLabel']),
      premiumDiscountCode: firstNonEmpty(opts.discountCode, current['premiumDiscountCode']),
    };

    tx.set(
      userRef,
      {
        ...entitlement,
        // The payment sets its own end date: the free plan's never stays behind.
        ...(freePlan ? { premiumFreePlan: FieldValue.delete(), premiumExpiresAt: FieldValue.delete() } : {}),
        ...expiresAtPatch(product, current, opts),
        ...updatesUntilPatch(product, current, opts.eventAt),
        ...eventAtPatch(current, opts.eventAt),
        ...cancelNotePatch(current, opts),
        ...nextPlanPatch(current, product, opts),
        ...(opts.planFor ? { planFor: opts.planFor.id, uid: opts.planFor.uid } : {}),
        modifiedAt: Timestamp.now(),
      },
      { merge: true },
    );
    if (freePlan && holdsFreePlan(held)) closeRecord(tx, userRef, freePlan, 'paid', Timestamp.now());
    return 'granted';
  });
}

/** Whether an event of the subscription a free plan was given over is about days not paid for then. */
function paysNewDays(note: FreePlanNote | undefined, nextBillingDate?: string): boolean {
  const next = nextBillingDate ? Date.parse(nextBillingDate) : NaN;
  const paidUntil = note?.replacedPaidUntil;
  return Number.isFinite(next) && (!(paidUntil instanceof Timestamp) || next > paidUntil.toMillis() + DAY_MS);
}

/**
 * Whether the subscription ends instead of renewing. A note about another subscription
 * goes, and one made after this event (the buyer changed their mind meanwhile) stays.
 */
function cancelNotePatch(
  current: Record<string, unknown>,
  opts: { subscriptionId?: string; cancelAtEnd?: boolean; eventAt?: Date },
): Record<string, unknown> {
  const same = !!opts.subscriptionId && current['providerSubscriptionId'] === opts.subscriptionId;
  if (opts.cancelAtEnd === undefined || !opts.subscriptionId) return same ? {} : forgetCancelNote();
  if (same && noteIsNewer(current, opts.eventAt)) return {};
  return { premiumCancelAtEnd: opts.cancelAtEnd, premiumCancelNoteAt: opts.eventAt ? Timestamp.fromDate(opts.eventAt) : FieldValue.delete() };
}

/**
 * A change waiting for the next billing date is over once the plan is that product, once a new
 * period began (the change did not go through, so the old plan goes on), or with another subscription.
 */
function nextPlanPatch(current: Record<string, unknown>, product: ProductDoc, opts: { subscriptionId?: string; nextBillingDate?: string }): Record<string, unknown> {
  const next = current['premiumNextProductId'];
  if (!next) return {};
  const until = current['premiumExpiresAt'];
  const renewed = !!opts.nextBillingDate && until instanceof Timestamp && Date.parse(opts.nextBillingDate) > until.toMillis() + DAY_MS;
  const over = next === product.id || renewed || current['providerSubscriptionId'] !== opts.subscriptionId;
  return over ? { premiumNextProductId: FieldValue.delete() } : {};
}

/** Merge patch for a plan no subscription's end is noted on any more. */
export function forgetCancelNote(): Record<string, unknown> {
  return { premiumCancelAtEnd: FieldValue.delete(), premiumCancelNoteAt: FieldValue.delete() };
}

function noteIsNewer(current: Record<string, unknown>, eventAt?: Date): boolean {
  const noted = current['premiumCancelNoteAt'];
  return !!eventAt && noted instanceof Timestamp && noted.toMillis() > eventAt.getTime();
}

/** Whether an event is about a subscription other than the one that gives this plan. */
function otherSubscription(current: Record<string, unknown>, subscriptionId?: string): boolean {
  const held = current['providerSubscriptionId'];
  // A plan that runs with no subscription was bought once: no subscription's end touches it.
  return !!subscriptionId && held !== subscriptionId && (!!held || current['isPro'] === true);
}

/** First of `incoming`/`stored` that is a non-empty string, else null. */
function firstNonEmpty(incoming: string | undefined, stored: unknown): string | null {
  if (typeof incoming === 'string' && incoming !== '') return incoming;
  if (typeof stored === 'string' && stored !== '') return stored;
  return null;
}

/**
 * Resolve the subscription expiry (`premiumExpiresAt`) for this event.
 *
 * Returns a merge patch, and — critically — `{}` (leave the stored value alone)
 * rather than ever writing `null` over a date we already know. Dodo's `Payment`
 * payloads carry a `subscription_id` but no `next_billing_date`, so the
 * `payment.succeeded` that accompanies every `subscription.active`/`.renewed`
 * would otherwise wipe the expiry it just set.
 *
 * Precedence:
 *  1. the gateway's own `next_billing_date` — authoritative, always wins;
 *  2. an already-stored expiry still in the future — the current period is intact,
 *     so a date-less event for the same charge changes nothing;
 *  3. derived from the event time + the product's trial/billing interval — this is
 *     what advances the expiry on a charge the gateway sent no date for;
 *  4. nothing we can compute (no interval configured) — leave it alone.
 *
 * One-time products have no expiry: the field is deleted so a lifetime grant can
 * never be picked up by the daily expiry sweep.
 */
function expiresAtPatch(
  product: ProductDoc,
  current: Record<string, unknown>,
  opts: { subscriptionId?: string; nextBillingDate?: string; eventAt?: Date; isTrial?: boolean },
): Record<string, unknown> {
  // Trust the event over the product doc: anything carrying a subscription id is a
  // subscription, whatever `type` says (older products may have no `type` at all).
  const isSubscription = !!opts.subscriptionId || product.type === 'subscription';
  if (!isSubscription) {
    return product.type === 'one_time' ? { premiumExpiresAt: FieldValue.delete() } : {};
  }

  if (opts.nextBillingDate) {
    const gatewayDate = new Date(opts.nextBillingDate);
    if (!isNaN(gatewayDate.getTime())) return { premiumExpiresAt: Timestamp.fromDate(gatewayDate) };
    logger.warn('Ignoring unparseable next_billing_date', { nextBillingDate: opts.nextBillingDate });
  }

  const base = opts.eventAt ?? new Date();
  const stored = current['premiumExpiresAt'];
  if (stored instanceof Timestamp && stored.toDate().getTime() > base.getTime()) return {};

  const derived = new Date(base.getTime());
  if (opts.isTrial && (product.trialDays ?? 0) > 0) {
    derived.setDate(derived.getDate() + (product.trialDays as number));
  } else if (product.interval === 'year') {
    derived.setFullYear(derived.getFullYear() + 1);
  } else if (product.interval === 'month') {
    // Month-end overflow (Jan 31 → Mar 3) rounds the period *up*, which errs
    // toward keeping access — the safe direction for a fallback estimate.
    derived.setMonth(derived.getMonth() + 1);
  } else {
    logger.warn('No next_billing_date and no product interval — leaving premiumExpiresAt unchanged', {
      premiumType: product.premiumType,
    });
    return {};
  }
  return { premiumExpiresAt: Timestamp.fromDate(derived) };
}

/**
 * For one-time products, resolve the "free updates until" date once and preserve
 * it thereafter. Returns a merge patch: `{}` (leave the field alone) for
 * subscriptions or when already set, else `{ updatesUntil: <Timestamp|null> }`.
 * `null` means the product has no updates window configured.
 */
function updatesUntilPatch(
  product: ProductDoc,
  current: Record<string, unknown>,
  eventAt?: Date,
): Record<string, unknown> {
  if (product.type !== 'one_time') return {};
  // Set once — the original purchase date defines the window; don't slide it on re-grant.
  if (current['updatesUntil'] instanceof Timestamp) return {};

  const years = product.updatesYears ?? 0;
  const days = product.updatesDays ?? 0;
  if (years <= 0 && days <= 0) return { updatesUntil: null };

  const base = eventAt ?? new Date();
  const until = new Date(base.getTime());
  if (years > 0) until.setFullYear(until.getFullYear() + years);
  if (days > 0) until.setDate(until.getDate() + days);
  return { updatesUntil: Timestamp.fromDate(until) };
}

/**
 * Revoke a user's entitlement when a subscription is cancelled/expired.
 * Only clears if the ending subscription is the one currently granting access: one plan
 * at a time on each document. Plans for other people are documents of their own (memberPlans.ts).
 */
export async function revokeEntitlement(
  userRef: DocumentReference,
  subscriptionId: string | undefined,
  finalStatus: 'cancelled' | 'expired',
  eventAt?: Date,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    const current = snap.data() ?? {};

    // Nothing the gateway says about an older purchase ends or changes a free plan.
    if (freePlanIdOf(current)) {
      logger.info('Skipping revoke: the plan was given, not paid for', { ending: subscriptionId });
      return;
    }

    // If the user's active subscription differs from the one ending, leave it.
    if (otherSubscription(current, subscriptionId)) {
      logger.info('Skipping revoke — different active subscription', {
        ending: subscriptionId,
        active: current['providerSubscriptionId'],
      });
      return;
    }

    // Discard events that predate the last one we applied (out-of-order delivery).
    if (isStaleEvent(current, eventAt)) {
      logger.info('Skipping revoke — stale (out-of-order) event', { eventAt });
      return;
    }

    tx.set(
      userRef,
      {
        isPro: false,
        premiumStatus: finalStatus,
        premiumType: null,
        premiumTierRank: null,
        providerSubscriptionId: FieldValue.delete(),
        premiumProductId: FieldValue.delete(),
        premiumPaymentId: FieldValue.delete(),
        ...forgetCancelNote(),
        premiumNextProductId: FieldValue.delete(),
        ...eventAtPatch(current, eventAt),
        modifiedAt: Timestamp.now(),
      },
      { merge: true },
    );
  });
}

/**
 * Mark a user's entitlement as past_due without revoking (renewal/payment
 * failure). Only applies when the failing subscription is the one currently
 * granting access, and only for events newer than the last applied one.
 */
export async function markPastDue(
  userRef: DocumentReference,
  subscriptionId?: string,
  eventAt?: Date,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    const current = snap.data() ?? {};

    // A first payment that fails is not a plan whose renewal failed, and a free plan has no renewal.
    if (current['isPro'] !== true || freePlanIdOf(current)) return;

    if (otherSubscription(current, subscriptionId)) {
      logger.info('Skipping past-due — different active subscription', {
        failing: subscriptionId,
        active: current['providerSubscriptionId'],
      });
      return;
    }

    if (isStaleEvent(current, eventAt)) {
      logger.info('Skipping past-due — stale (out-of-order) event', { eventAt });
      return;
    }

    tx.set(
      userRef,
      { premiumStatus: 'past_due', ...eventAtPatch(current, eventAt), modifiedAt: Timestamp.now() },
      { merge: true },
    );
  });
}

/**
 * Note on a plan whether its subscription ends at the next billing date instead of
 * renewing. Only for the subscription that gives the plan; access does not change. The
 * note keeps its own time: two changes in a row, told in the wrong order, leave the last.
 */
export async function setCancelAtEnd(
  planRef: DocumentReference,
  subscriptionId: string,
  cancelAtEnd: boolean,
  /** The event's time; without it, the person changed it just now. */
  eventAt?: Date,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(planRef)).data() ?? {};
    if (current['providerSubscriptionId'] !== subscriptionId || isStaleEvent(current, eventAt) || noteIsNewer(current, eventAt)) return;
    tx.set(planRef, { premiumCancelAtEnd: cancelAtEnd, premiumCancelNoteAt: Timestamp.fromDate(eventAt ?? new Date()), modifiedAt: Timestamp.now() }, { merge: true });
  });
}

/** Notes the Product a subscription changes to at its next billing date, or that it does not any more. */
export async function setNextPlan(planRef: DocumentReference, subscriptionId: string, productId: string | null): Promise<void> {
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(planRef)).data() ?? {};
    if (current['providerSubscriptionId'] !== subscriptionId) return;
    tx.set(planRef, { premiumNextProductId: productId ?? FieldValue.delete(), modifiedAt: Timestamp.now() }, { merge: true });
  });
}

/** True when `eventAt` is strictly older than the last applied event timestamp. */
function isStaleEvent(current: Record<string, unknown>, eventAt?: Date): boolean {
  if (!eventAt) return false;
  const stored = current['premiumEventAt'];
  if (stored instanceof Timestamp) {
    return stored.toDate().getTime() > eventAt.getTime();
  }
  return false;
}

/** Merge patch that advances the stored event timestamp (only when we have one). */
function eventAtPatch(current: Record<string, unknown>, eventAt?: Date): Record<string, unknown> {
  if (!eventAt) return {};
  return { premiumEventAt: Timestamp.fromDate(eventAt) };
}
