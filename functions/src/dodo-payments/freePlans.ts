/**
 * Free plans: a plan an admin gave without a payment (docs/features/entitlements.html#free-plans).
 *
 * A free plan uses the plan fields every reader knows (types.ts UserEntitlement) on the same
 * document a paid one would use, plus one mark, `premiumFreePlan`: the id of its record. The
 * mark stays after the free plan ended, so an app can tell what ended, and goes only when a
 * payment takes the plan over (entitlements.ts).
 *
 * Two documents are kept for each free plan, both under the account so both go with it:
 * - `users/{id}/freePlans/{freePlanId}`: what was given, for whom, and every change. The
 *   account's owner may read it.
 * - `users/{id}/freePlanNotes/{freePlanId}`: the admin's private note and which admin acted.
 *   Only admins may read it.
 */
import { FieldValue, Timestamp, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { MEMBER_PLANS } from './memberPlans.js';
import type { ProductDoc } from './types.js';

export const FREE_PLANS = 'freePlans';
export const FREE_PLAN_NOTES = 'freePlanNotes';

type Fields = Record<string, unknown>;

/** Why a free plan ended: its day came, an admin ended it, or a payment took its place. */
export type FreePlanEnd = 'ran-out' | 'ended' | 'paid';

/** `users/{id}/freePlans/{freePlanId}`: the history the account's owner may read. */
export interface FreePlanRecord {
  /** Who it is for: the app's id for a person the account looks after, or null for the account itself. */
  planFor: string | null;
  /** That person's name when it was given, or null. */
  forName: string | null;
  productId: string;
  /** The product's name when it was given. */
  plan: string;
  premiumType: string;
  from: Timestamp;
  /** The end as it is now: the last moment of a day in the site's time zone. */
  until: Timestamp;
  state: 'running' | 'ended';
  /** Each change of the end date, oldest first. */
  changes: { at: Timestamp; from: Timestamp; to: Timestamp }[];
  /** Given over a paid plan that was stopped: what was paid for ran until then. */
  paidUntil?: Timestamp;
  endedAt?: Timestamp;
  endedWhy?: FreePlanEnd;
}

/** Who did something in the admin, as it is kept on the private note. */
export interface FreePlanActor {
  uid: string;
  name: string;
}

/** `users/{id}/freePlanNotes/{freePlanId}`: for admins only. */
export interface FreePlanNote {
  note: string;
  givenBy: FreePlanActor;
  changes: { at: Timestamp; by: FreePlanActor; to: Timestamp }[];
  endedBy?: FreePlanActor;
  /** The stopped subscription it was given over: its late events are not a new purchase. */
  replacedSubscriptionId?: string;
  /** Until when that subscription was paid for. */
  replacedPaidUntil?: Timestamp;
}

/** The id of the free plan this plan document holds or last held, or null when what it holds was paid for. */
export function freePlanIdOf(plan: Fields | undefined): string | null {
  const id = plan?.['premiumFreePlan'];
  return typeof id === 'string' && id ? id : null;
}

/** Whether a plan document holds a free plan that has not been ended. */
export function holdsFreePlan(plan: Fields | undefined): boolean {
  return plan?.['isPro'] === true && freePlanIdOf(plan) !== null;
}

/** The account's record for one of its plan documents: itself, or the account above a `memberPlans` one. */
export function accountOf(planRef: DocumentReference): DocumentReference {
  return planRef.parent.id === MEMBER_PLANS ? planRef.parent.parent! : planRef;
}

export const freePlanRef = (planRef: DocumentReference, id: string): DocumentReference => accountOf(planRef).collection(FREE_PLANS).doc(id);
export const freePlanNoteRef = (planRef: DocumentReference, id: string): DocumentReference => accountOf(planRef).collection(FREE_PLAN_NOTES).doc(id);

/** The plan fields of a free plan, over whatever the document held before. */
export function givenFields(product: ProductDoc & { id: string }, freePlanId: string, until: Timestamp, now: Timestamp, current: Fields): Fields {
  const last = current['premiumEventAt'];
  return {
    isPro: true,
    premiumType: product.premiumType,
    premiumTierRank: product.tierRank ?? 0,
    premiumStatus: 'active',
    premiumProductId: product.id,
    premiumExpiresAt: until,
    premiumFreePlan: freePlanId,
    // A payment event from before this moment is not news (isStaleEvent).
    premiumEventAt: last instanceof Timestamp && last.toMillis() > now.toMillis() ? last : now,
    // Nothing of the plan before it: no subscription, no payment a refund could match, no deal.
    provider: FieldValue.delete(),
    providerSubscriptionId: FieldValue.delete(),
    premiumPaymentId: FieldValue.delete(),
    premiumCancelAtEnd: FieldValue.delete(),
    premiumCancelNoteAt: FieldValue.delete(),
    premiumNextProductId: FieldValue.delete(),
    premiumTierLabel: FieldValue.delete(),
    premiumDiscountCode: FieldValue.delete(),
    modifiedAt: now,
  };
}

/** What a payment leaves of a free plan when it takes over: its own fields start afresh. */
export function withoutFreePlan(current: Fields): Fields {
  const { premiumExpiresAt: _until, premiumNextProductId: _next, premiumTierLabel: _label, premiumDiscountCode: _code, ...rest } = current;
  return rest;
}

/** Closes a free plan's record inside a transaction that has done its reads. */
export function closeRecord(tx: Transaction, planRef: DocumentReference, freePlanId: string, why: FreePlanEnd, at: Timestamp): void {
  tx.set(freePlanRef(planRef, freePlanId), { state: 'ended', endedAt: at, endedWhy: why }, { merge: true });
}

/**
 * Ends the free plan `freePlanId` on this plan document, and says whether it did. Read and
 * written in one transaction: a payment, or an admin's new date, that landed meanwhile stays.
 * `ran-out` ends only one whose day has passed; `by` is the admin who ended it.
 */
export async function endFreePlan(planRef: DocumentReference, freePlanId: string, why: 'ran-out' | 'ended', by?: FreePlanActor): Promise<boolean> {
  return db.runTransaction(async (tx) => {
    const current = (await tx.get(planRef)).data();
    if (!holdsFreePlan(current) || freePlanIdOf(current) !== freePlanId) return false;
    const now = Timestamp.now();
    const until = current?.['premiumExpiresAt'];
    if (why === 'ran-out' && !(until instanceof Timestamp && until.toMillis() <= now.toMillis())) return false;
    tx.set(planRef, {
      isPro: false,
      // Never `cancelled`: an app may honour the days a payer who cancelled had left.
      premiumStatus: 'expired',
      premiumType: null,
      premiumTierRank: null,
      premiumProductId: FieldValue.delete(),
      ...(why === 'ended' ? { premiumExpiresAt: now } : {}),
      modifiedAt: now,
    }, { merge: true });
    closeRecord(tx, planRef, freePlanId, why, now);
    if (by) tx.set(freePlanNoteRef(planRef, freePlanId), { endedBy: by }, { merge: true });
    return true;
  });
}
