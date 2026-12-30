/** Rebuilding the contacts: someone with a free plan bought nothing, so they are no customer. */
import { describe, expect, it, vi } from 'vitest';

const { users, upsertContact } = vi.hoisted(() => ({ users: [] as Record<string, unknown>[], upsertContact: vi.fn() }));
vi.mock('../init.js', () => {
  const answer = (rows: Record<string, unknown>[]) => ({ docs: rows.map((row) => ({ data: () => row })), size: rows.length, empty: !rows.length });
  return { db: { collection: (name: string) => ({ get: async () => answer(name === 'users' ? users : []), where: () => ({ get: async () => answer([]) }) }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({ onCall: (handler: unknown) => handler, HttpsError: class extends Error {} }));
vi.mock('../users/claims.js', () => ({ isArcAdmin: () => true }));
vi.mock('../email-core/contacts.js', () => ({
  upsertContact, ensureList: vi.fn(), ensureSystemLists: vi.fn(), waitlistListId: (id: string) => id,
  SYSTEM_LISTS: { ALL_USERS: 'all-users', ALL_CUSTOMERS: 'all-customers' },
}));

import { backfillContacts } from '../email-core/backfillContacts.js';

describe('backfillContacts', () => {
  it('counts a payer as a customer and a person with a free plan as a sign-up', async () => {
    users.push(
      { email: 'paid@example.com', uid: 'a', premiumType: 'gold', premiumStatus: 'active' },
      { email: 'free@example.com', uid: 'b', premiumType: 'gold', premiumStatus: 'active', premiumFreePlan: 'f1' },
    );
    await (backfillContacts as unknown as (request: unknown) => Promise<unknown>)({ data: {}, auth: { token: {} } });
    expect(upsertContact).toHaveBeenCalledWith(expect.objectContaining({ email: 'paid@example.com', source: 'customer', addLists: ['all-users', 'all-customers'] }));
    expect(upsertContact).toHaveBeenCalledWith(expect.objectContaining({ email: 'free@example.com', source: 'signup', addLists: ['all-users'] }));
  });
});
