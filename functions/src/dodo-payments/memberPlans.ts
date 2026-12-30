/**
 * Plans for the people an account looks after (docs/features/entitlements.html#member-plans):
 * a parent paying for each child, a manager for each seat. One account can hold many.
 *
 * Checkout takes `planFor`, an id of the app's own, and the plan is written to
 * `users/{record}/memberPlans/{planFor}` with the fields an account's own plan has
 * (types.ts UserEntitlement) instead of onto the account. The account's own plan is
 * untouched, so both kinds can be sold side by side.
 *
 * Whether an account may buy for that id is the app's to say (functions/src/custom/plans.ts);
 * until it does, nobody can.
 */
import type { DocumentReference } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import type { DodoWebhookData } from './types.js';

export const MEMBER_PLANS = 'memberPlans';

/** What the app is asked before a checkout for someone opens. */
export interface PlanForRequest {
  /** The buyer's `users` record id (the `arccms_uid` claim). */
  userId: string;
  /** The app's own id for the person the plan is for. */
  planFor: string;
  /** The product (Products document id) they chose. */
  productId: string;
}

/** Someone an account looks after, as an app names them for the admin (Admin, Users, a person's details). */
export interface PlanPerson {
  /** The app's own id for them: the `planFor` of their plan. */
  id: string;
  name: string;
  /** A short line under the name, to tell two people apart, such as a class or a team. */
  detail?: string;
  /** Why this person needs no free plan, in words an admin reads: they are then given none. */
  noFreePlan?: string;
}

/** What an app puts in functions/src/custom/plans.ts. */
export interface PlanHooks {
  /**
   * Whether this account may buy this product for this person. Asked on the server each
   * time; without it, or on anything but `true`, the checkout is refused.
   */
  mayBuyFor?(request: PlanForRequest): boolean | Promise<boolean>;
  /**
   * The people this account looks after, so an admin can see their plans and give them a
   * free one (freePlans.ts). Asked on the server each time, also just before one is given:
   * an id it does not name is refused. Without it only the account's own plan can be given.
   */
  peopleOf?(request: { userId: string }): PlanPerson[] | Promise<PlanPerson[]>;
  /**
   * Why no free plan is given to an account itself, in words an admin reads, such as "Plans
   * are for each person on the team." Set it when a plan on the account opens nothing in the
   * app: an admin then gives one only to the people `peopleOf` names, and the server refuses
   * the account's own (`not-needed`). A free plan it has already can still be changed or ended.
   */
  noOwnFreePlan?: string;
}

const PLAN_FOR = /^[A-Za-z0-9_-]{1,128}$/;

/** The id when it can name a document, else null. */
export function cleanPlanFor(value: unknown): string | null {
  return typeof value === 'string' && PLAN_FOR.test(value) ? value : null;
}

/** Where one person's plan is kept. */
export function memberPlanRef(userRef: DocumentReference, planFor: string): DocumentReference {
  return userRef.collection(MEMBER_PLANS).doc(planFor);
}

/**
 * The document a payment event's plan belongs on: the person the checkout named, else
 * the account itself. Null when the event names someone who cannot be: the metadata of a
 * gateway payment link is the buyer's to write, and a plan bought for a person must
 * never land on the account instead.
 */
export function planRefFor(userRef: DocumentReference, data: DodoWebhookData): DocumentReference | null {
  const named = data.metadata?.planFor;
  if (named === undefined || named === '') return userRef;
  const planFor = cleanPlanFor(named);
  if (!planFor) {
    logger.warn('Payment event names a person that cannot hold a plan; nothing is granted', { paymentId: data.payment_id, subscriptionId: data.subscription_id });
    return null;
  }
  return memberPlanRef(userRef, planFor);
}

const ENDED = new Set(['cancelled', 'expired']);

/**
 * Whether a plan document holds a plan that still runs: a subscription that renews or is paid
 * for, one bought once, or a free plan (tell that one apart with holdsFreePlan, freePlans.ts).
 */
export function holdsLivePlan(plan: Record<string, unknown> | undefined): boolean {
  return plan?.['isPro'] === true && !ENDED.has(String(plan['premiumStatus'] ?? ''));
}
