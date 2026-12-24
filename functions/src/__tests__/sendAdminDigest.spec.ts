/** The daily summary counts charges, not the records Dodo's events leave behind. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockQueue, rows } = vi.hoisted(() => ({ mockQueue: vi.fn(), rows: {} as Record<string, Record<string, unknown>[]> }));

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-admin/firestore', () => ({ Timestamp: { fromMillis: (ms: number) => ({ toMillis: () => ms }) } }));
vi.mock('../email-core/queueEmail', () => ({ queueEmail: mockQueue }));
vi.mock('../email-core/defaultTemplates', () => ({ ensureDefaultTemplates: vi.fn() }));
vi.mock('../init', () => ({
  db: {
    collection: (name: string) => {
      const docs = () => (rows[name] ?? []).map((data) => ({ data: () => data }));
      const chain = { where: () => chain, limit: () => chain, get: async () => ({ docs: docs(), size: docs().length, empty: !docs().length }) };
      return { ...chain, doc: () => ({ get: async () => ({ data: () => ({ adminDigest: { enabled: true, hourUtc: new Date().getUTCHours() } }) }) }) };
    },
  },
}));

import { sendAdminDigest } from '../email-core/sendAdminDigest.js';

beforeEach(() => {
  vi.clearAllMocks();
  rows['EmailTemplate'] = [{ type: 'admin_digest_email', isActive: true }];
  rows['users'] = [{ role: 'admin', email: 'admin@example.com' }];
});

describe('sendAdminDigest', () => {
  it('counts one payment for the three records of one charge', async () => {
    rows['Transactions'] = ['subscription.renewed', 'subscription.active', 'payment.succeeded'].map((eventType) => ({ eventType, status: 'succeeded' }));
    await sendAdminDigest();
    expect(mockQueue).toHaveBeenCalledTimes(1);
    expect(mockQueue.mock.calls[0][0].data.body).toContain('1 successful payment(s)');
  });

  it('counts each charge', async () => {
    rows['Transactions'] = [{ eventType: 'payment.succeeded' }, { eventType: 'payment.succeeded' }];
    await sendAdminDigest();
    expect(mockQueue.mock.calls[0][0].data.body).toContain('2 successful payment(s)');
  });
});
