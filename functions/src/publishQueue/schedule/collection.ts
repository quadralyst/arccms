import { db } from '../../init.js';

/** What waits to be published at its time, `{type~id}` (schedule.ts). */
export const SCHEDULED_PUBLISHES = 'ScheduledPublishes';

/** A content type went with its entries: none of them waits any more. */
export async function forgetScheduledOf(type: string): Promise<void> {
    const { docs } = await db.collection(SCHEDULED_PUBLISHES).where('contentTypeSlug', '==', type).get();
    await Promise.all(docs.map((doc) => doc.ref.delete()));
}
