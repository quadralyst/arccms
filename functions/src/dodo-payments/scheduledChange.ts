import type { getDodoClient } from './dodoClient.js';

type Client = Awaited<ReturnType<typeof getDodoClient>>['client'];

/** Takes back a plan change waiting for the next billing date. None waiting is fine; anything else throws. */
export async function dropScheduledChange(client: Client, subscriptionId: string): Promise<void> {
  try {
    await client.subscriptions.cancelChangePlan(subscriptionId);
  } catch (error) {
    if ((error as { status?: unknown })?.status !== 404) throw error;
  }
}
