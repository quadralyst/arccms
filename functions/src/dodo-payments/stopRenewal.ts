import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { getDodoClient } from './dodoClient.js';
import { MEMBER_PLANS } from './memberPlans.js';
import { dropScheduledChange } from './scheduledChange.js';

const statusOf = (error: unknown) => Number((error as { status?: unknown })?.status);
const OVER = new Set(['cancelled', 'expired', 'failed']);

/**
 * Ends a subscription at its next billing date: nothing more is charged. When the gateway
 * refuses, it is asked how the subscription stands: one that is over, set to end already or
 * not there needs nothing more. Anything else throws.
 */
export async function stopRenewal(subscriptionId: string): Promise<void> {
  const { client } = await getDodoClient();
  // A plan waiting to start at the renewal would be charged then.
  await dropScheduledChange(client, subscriptionId).catch((error: unknown) => logger.warn('A waiting plan change was not taken back', { subscriptionId, error }));
  try {
    await client.subscriptions.update(subscriptionId, { cancel_at_next_billing_date: true });
  } catch (error) {
    const now = await client.subscriptions.retrieve(subscriptionId).catch((e: unknown) => {
      if (statusOf(e) === 404) return null;
      throw error;
    });
    if (now && !OVER.has(now.status) && !now.cancel_at_next_billing_date) throw error;
    logger.info('Nothing to stop: the subscription is over', { subscriptionId, status: now?.status ?? 'gone' });
  }
}

/**
 * Every subscription an account being deleted still holds, its own and those for the people
 * it looks after. Read before its data goes: afterwards nobody could stop them in the app.
 */
export async function subscriptionsOf(userDocId: string, record: Record<string, unknown>): Promise<string[]> {
  const plans = await db.collection('users').doc(userDocId).collection(MEMBER_PLANS).get();
  const ids = [record, ...plans.docs.map((d) => d.data())]
    .filter((plan) => plan['premiumCancelAtEnd'] !== true)
    .map((plan) => plan['providerSubscriptionId'])
    .filter((id): id is string => typeof id === 'string' && !!id);
  return [...new Set(ids)];
}
