import { logger } from 'firebase-functions/v2';
import { Timestamp, QueryDocumentSnapshot, type Query } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { forgetCancelNote } from './entitlements.js';
import { MEMBER_PLANS } from './memberPlans.js';
import { endFreePlan, freePlanIdOf, holdsFreePlan } from './freePlans.js';

/** Days past `premiumExpiresAt` before we force-expire — absorbs renewal-webhook lag. */
const GRACE_DAYS = 3;

/** Users read (and written, in one batch) per page. Well under the 500-op batch cap. */
const PAGE_SIZE = 200;

/** Subscription statuses that should lose access once expiry + grace has passed. */
const ACTIVE_STATUSES = ['active', 'trialing', 'past_due'] as const;

/**
 * Daily safety net for subscription access. Normally the webhook
 * (`subscription.cancelled` / `.expired`) revokes access; if that delivery is
 * missed, a subscription could stay `isPro` forever. This scan force-expires any
 * subscription whose `premiumExpiresAt` is older than now − GRACE_DAYS.
 *
 * A free plan (freePlans.ts) has no renewal to wait for, so it ends at the first scan after
 * its end date, with no grace.
 *
 * One-time / lifetime purchases are unaffected: they carry no `premiumExpiresAt`
 * (so they never match the range query) and no `providerSubscriptionId` (a second
 * guard). Their `updatesUntil` is informational and never revokes access.
 *
 * Runs over the accounts' own plans and the plans they hold for other people
 * (memberPlans.ts), each with its composite index (premiumStatus + premiumExpiresAt).
 * Reads and writes are paged so the scan does not grow unbounded with the user base.
 */
export async function scanExpiredEntitlements(): Promise<void> {
  const own = await expireIn(db.collection('users'));
  const forOthers = await expireIn(db.collectionGroup(MEMBER_PLANS));
  logger.info(`Entitlement expiry scan complete: ${own + forOthers} plan(s) ended (subscriptions after ${GRACE_DAYS} days of grace, free plans at once).`);
}

/** End every overdue subscription and free plan among these plan documents; how many it ended. */
async function expireIn(plans: Query): Promise<number> {
  const now = Date.now();
  const paidCutoff = now - GRACE_DAYS * 24 * 60 * 60 * 1000;
  let expired = 0;

  for (const status of ACTIVE_STATUSES) {
    let cursor: QueryDocumentSnapshot | undefined;

    for (;;) {
      let query = plans
        .where('premiumStatus', '==', status)
        .where('premiumExpiresAt', '<=', Timestamp.fromDate(new Date(now)))
        // Explicit sort on the inequality field gives a stable cursor. Paging
        // forward is safe even though we mutate premiumStatus as we go: revoked
        // docs drop out of the filter and we never look back.
        .orderBy('premiumExpiresAt')
        .limit(PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);

      const snap = await query.get();
      if (snap.empty) break;

      const batch = db.batch();
      let writes = 0;

      for (const doc of snap.docs) {
        const user = doc.data();
        // On its own, in a transaction: a payment may be taking its place at this moment.
        if (holdsFreePlan(user)) {
          try {
            if (await endFreePlan(doc.ref, freePlanIdOf(user)!, 'ran-out')) expired++;
          } catch (error) {
            logger.error(`The free plan on ${doc.ref.path} could not be ended; the next scan tries again`, error);
          }
          continue;
        }
        // Only subscriptions expire; a lifetime one-time grant has no subscription id.
        if (!user['providerSubscriptionId']) continue;
        // Firestore orders null below every other type, so a doc whose expiry was
        // written as null matches `<= cutoff`. Never revoke on a non-date: a missing
        // expiry means we don't know the period, not that it has ended.
        if (!(user['premiumExpiresAt'] instanceof Timestamp)) {
          logger.warn(`Skipping ${doc.ref.path} — premiumExpiresAt is not a Timestamp`, {
            premiumExpiresAt: user['premiumExpiresAt'],
          });
          continue;
        }
        if (user['premiumExpiresAt'].toMillis() > paidCutoff) continue; // within the grace

        batch.set(
          doc.ref,
          {
            isPro: false,
            premiumStatus: 'expired',
            premiumType: null,
            premiumTierRank: null,
            ...forgetCancelNote(),
            modifiedAt: Timestamp.now(),
          },
          { merge: true },
        );
        writes++;
      }

      if (writes > 0) await batch.commit();
      expired += writes;

      if (snap.size < PAGE_SIZE) break;
      cursor = snap.docs[snap.size - 1];
    }
  }

  return expired;
}
