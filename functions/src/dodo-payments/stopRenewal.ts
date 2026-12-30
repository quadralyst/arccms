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

/** Whether a subscription can charge no more: over, set to end, or not there. Throws when the gateway cannot be asked. */
export async function subscriptionIsOver(subscriptionId: string): Promise<boolean> {
  const { client } = await getDodoClient();
  const now = await client.subscriptions.retrieve(subscriptionId).catch((error: unknown) => {
    if (statusOf(error) === 404) return null;
    throw error;
  });
  return !now || OVER.has(now.status) || now.cancel_at_next_billing_date === true;
}

const YEAR_AND_A_MONTH_MS = 400 * 24 * 60 * 60 * 1000;
const isRecent = (payment: Record<string, unknown>) => {
  const at = (payment['createdAt'] as { toMillis?: () => number } | undefined)?.toMillis?.();
  return at === undefined || Date.now() - at < YEAR_AND_A_MONTH_MS;
};

/**
 * Every subscription an account still holds, its own and those for the people it looks after:
 * the ones its plans name, and any other it ever paid for, as one beside its plan (credits, or
 * a second one nobody stopped) is named by its payments only. One with no payment for longer
 * than a yearly plan goes between two is over. Read before an account's data goes: afterwards
 * nobody could stop them in the app.
 */
export async function subscriptionsOf(userDocId: string, record: Record<string, unknown>): Promise<string[]> {
  const plans = await db.collection('users').doc(userDocId).collection(MEMBER_PLANS).get();
  const uid = record['uid'];
  const paid = typeof uid === 'string' && uid ? (await db.collection('Transactions').where('userId', '==', uid).get()).docs.map((d) => d.data()).filter(isRecent) : [];
  const held = [record, ...plans.docs.map((d) => d.data())];
  const ending = new Set(held.filter((plan) => plan['premiumCancelAtEnd'] === true).map((plan) => plan['providerSubscriptionId']));
  const ids = [...held, ...paid]
    .map((from) => from['providerSubscriptionId'])
    .filter((id): id is string => typeof id === 'string' && !!id && !ending.has(id));
  return [...new Set(ids)];
}
