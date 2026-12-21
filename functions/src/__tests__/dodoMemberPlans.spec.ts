/**
 * Plans for the people an account looks after (functions/src/dodo-payments/memberPlans.ts):
 * the checkout that buys one, and every payment event on it, against the real
 * entitlement code over a small in-memory Firestore that has subcollections.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  class FakeTimestamp {
    constructor(public ms: number) {}
    toDate() { return new Date(this.ms); }
    toMillis() { return this.ms; }
    static fromDate(d: Date) { return new FakeTimestamp(d.getTime()); }
    static now() { return new FakeTimestamp(Date.now()); }
  }
  const DELETE = { op: 'delete' };
  const store = new Map<string, Record<string, unknown>>();
  let added = 0;
  const write = (path: string, data: Record<string, unknown>, merge: boolean) => {
    const next: Record<string, unknown> = merge ? { ...(store.get(path) ?? {}) } : {};
    for (const [k, v] of Object.entries(data)) {
      if (v === DELETE) delete next[k];
      else if (v && typeof v === 'object' && 'inc' in v) next[k] = Number(next[k] ?? 0) + Number((v as { inc: number }).inc);
      else next[k] = v;
    }
    store.set(path, next);
  };
  const doc = (path: string): any => ({
    id: path.split('/').pop(), path,
    get: async () => ({ exists: store.has(path), id: path.split('/').pop(), data: () => store.get(path), ref: doc(path) }),
    set: async (data: Record<string, unknown>, o?: { merge?: boolean }) => write(path, data, !!o?.merge),
    update: async (data: Record<string, unknown>) => write(path, data, true),
    create: async (data: Record<string, unknown>) => {
      if (store.has(path)) throw new Error('ALREADY_EXISTS');
      write(path, data, false);
    },
    collection: (name: string) => collection(`${path}/${name}`),
  });
  const field = (data: Record<string, unknown>, name: string) => name.split('.').reduce<any>((v, k) => v?.[k], data);
  const query = (path: string, filters: [string, unknown][]): any => ({
    where: (name: string, _op: string, value: unknown) => query(path, [...filters, [name, value]]),
    limit: () => query(path, filters),
    get: async () => {
      const docs = [...store.entries()]
        .filter(([p, d]) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/') && filters.every(([f, v]) => field(d, f) === v))
        .map(([p, d]) => ({ id: p.split('/').pop(), ref: doc(p), data: () => d }));
      return { docs, empty: !docs.length, size: docs.length };
    },
  });
  const collection = (path: string): any => ({
    ...query(path, []),
    doc: (id: string) => doc(`${path}/${id}`),
    add: async (data: Record<string, unknown>) => { const id = `auto${++added}`; write(`${path}/${id}`, data, false); return doc(`${path}/${id}`); },
  });
  const db = {
    collection,
    runTransaction: async (fn: (tx: unknown) => unknown) => fn({
      get: (ref: any) => ref.get(),
      set: (ref: any, data: Record<string, unknown>, o?: { merge?: boolean }) => write(ref.path, data, !!o?.merge),
    }),
  };
  return { FakeTimestamp, DELETE, store, db };
});
const createSession = vi.hoisted(() => vi.fn());
const updateSubscription = vi.hoisted(() => vi.fn());
const retrieveSubscription = vi.hoisted(() => vi.fn());
const changePlan = vi.hoisted(() => vi.fn());
const cancelChangePlan = vi.hoisted(() => vi.fn());
const notifyAdmins = vi.hoisted(() => vi.fn());
const hooks = vi.hoisted(() => ({ PLAN_HOOKS: {} as { mayBuyFor?: (r: unknown) => unknown } }));
const getUser = vi.hoisted(() => vi.fn());

vi.mock('firebase-admin/firestore', () => ({
  Timestamp: fake.FakeTimestamp,
  FieldValue: { delete: () => fake.DELETE, increment: (inc: number) => ({ inc }) },
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_p: unknown, handler: unknown) => handler }));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: unknown) => handler,
  HttpsError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock('../init', () => ({ db: fake.db, owner: { getUser } }));
vi.mock('../custom/plans.js', () => hooks);
vi.mock('../email-core/adminAlerts', () => ({ notifyAdmins }));
vi.mock('../email-core/notifications', () => ({ createNotification: vi.fn() }));
vi.mock('../email-core/appEvents', () => ({ emitAppEvent: vi.fn() }));
vi.mock('../email-core/contacts', () => ({ upsertContact: vi.fn(), ensureSystemLists: vi.fn(), SYSTEM_LISTS: {} }));
vi.mock('../dodo-payments/paymentEmailHelper', () => ({ sendPaymentEmail: vi.fn() }));
vi.mock('../dodo-payments/credits', () => ({ grantCredits: vi.fn(), refundCredits: vi.fn(), refundableCreditAmount: vi.fn() }));
vi.mock('../dodo-payments/dodoClient', () => ({
  getDodoClient: async () => ({
    client: { checkoutSessions: { create: createSession }, subscriptions: { update: updateSubscription, retrieve: retrieveSubscription, changePlan, cancelChangePlan } },
    settings: { successUrl: 'https://site.test/checkout/success', cancelUrl: 'https://site.test/checkout/cancel' },
  }),
}));

import { cleanReturnPath, createCheckoutSession, siteUrl } from '../dodo-payments/createCheckoutSession.js';
import { handlePaymentEvent } from '../dodo-payments/handlePaymentEvent.js';
import { changePlanAtRenewal } from '../dodo-payments/changePlanAtRenewal.js';
import { adminSetPlanRenewal, setPlanRenewal, setPlanRenews } from '../dodo-payments/setPlanRenewal.js';
import { stopRenewal, subscriptionsOf } from '../dodo-payments/stopRenewal.js';

const { store } = fake;
const MONTH = { name: 'Monthly', active: true, type: 'subscription', interval: 'month', premiumType: 'child', tierRank: 1, tiers: [], purchaseCount: 0, providerProductIds: { dodo: 'prod_m' } };
const auth = { uid: 'uid1', token: { arccms_uid: 'rec1' } };
const call = (fn: unknown, data: unknown, who: unknown = auth) => (fn as (r: unknown) => Promise<any>)({ data, auth: who });
const planOf = (id: string) => store.get(`users/rec1/memberPlans/${id}`);

let clock = Date.parse('2027-01-01T00:00:00Z');
async function event(type: string, data: Record<string, unknown>, planFor?: string) {
  clock += 60_000;
  const payload = {
    type, timestamp: new Date(clock).toISOString(),
    data: { product_id: 'prod_m', customer: { email: 'p@site.test' }, metadata: { userId: 'uid1', productId: 'month', ...(planFor === undefined ? {} : { planFor }) }, ...data },
  };
  const update = vi.fn();
  await (handlePaymentEvent as any)({ params: { eventId: 'e' }, data: { data: () => ({ rawPayload: payload }), ref: { update, get: async () => ({ data: () => ({}) }) } } });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ processed: true }));
}
const active = (sub: string, next = '2027-02-01T00:00:00Z') => ({ subscription_id: sub, status: 'active', next_billing_date: next });

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  store.set('users/rec1', { uid: 'uid1', name: 'Parent' });
  store.set('Products/month', { ...MONTH });
  hooks.PLAN_HOOKS = { mayBuyFor: ({ planFor }: any) => planFor === 'kid1' || planFor === 'kid2' };
  createSession.mockResolvedValue({ checkout_url: 'https://pay.test/c', session_id: 's' });
  updateSubscription.mockResolvedValue({});
  changePlan.mockReset().mockResolvedValue(undefined);
  cancelChangePlan.mockReset().mockResolvedValue(undefined);
  getUser.mockResolvedValue({ uid: 'uid1' });
});

describe('the checkout for someone else', () => {
  it('names the person, and opens for an account with no email', async () => {
    const result = await call(createCheckoutSession, { productId: 'month', planFor: 'kid1', returnPath: '/app/paid?for=kid1' });
    expect(result.checkoutUrl).toBe('https://pay.test/c');
    const sent = createSession.mock.calls[0][0];
    expect(sent.metadata).toMatchObject({ userId: 'uid1', planFor: 'kid1' });
    expect(sent).not.toHaveProperty('customer');
    expect(sent.return_url).toBe('https://site.test/app/paid?for=kid1');
    expect(sent.cancel_url).toBe('https://site.test/app/paid?for=kid1');
  });

  it('sends the email when there is one, and leaves the account checkout as it was', async () => {
    getUser.mockResolvedValue({ uid: 'uid1', email: 'p@site.test' });
    await call(createCheckoutSession, { productId: 'month' });
    const sent = createSession.mock.calls[0][0];
    expect(sent.customer).toEqual({ email: 'p@site.test' });
    expect(sent.metadata).not.toHaveProperty('planFor');
    expect(sent.return_url).toBe('https://site.test/checkout/success');
    expect(sent.cancel_url).toBe('https://site.test/checkout/cancel');
  });

  it('is refused when the app says no, or says nothing', async () => {
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'stranger' })).rejects.toMatchObject({ code: 'permission-denied' });
    hooks.PLAN_HOOKS = {};
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'kid1' })).rejects.toMatchObject({ code: 'permission-denied' });
    expect(createSession).not.toHaveBeenCalled();
  });

  it('is refused for a bad id, and for an account whose sign-in names no record', async () => {
    for (const planFor of ['', 'a/b', '../x', 5, 'x'.repeat(200)]) {
      await expect(call(createCheckoutSession, { productId: 'month', planFor })).rejects.toMatchObject({ code: 'invalid-argument' });
    }
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'kid1' }, { uid: 'uid1', token: {} })).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('is refused while the person holds a running plan, and opens again once it ended', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'kid1' })).rejects.toMatchObject({ code: 'already-exists' });
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'kid2' })).resolves.toBeTruthy();
    await event('subscription.cancelled', { subscription_id: 's1', status: 'cancelled' }, 'kid1');
    await expect(call(createCheckoutSession, { productId: 'month', planFor: 'kid1' })).resolves.toBeTruthy();
  });

  it('never returns the buyer to another site', async () => {
    for (const path of ['//evil.test', '/\\evil.test', 'https://evil.test', 'app', '/a b', '/\tx', '', 4]) expect(cleanReturnPath(path)).toBeNull();
    expect(cleanReturnPath('/app/paid?x=1')).toBe('/app/paid?x=1');
    expect(siteUrl('/app', undefined)).toBeUndefined();
    expect(siteUrl('/app', 'not a url')).toBe('not a url');
    await expect(call(createCheckoutSession, { productId: 'month', returnPath: '//evil.test' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('payment events on a plan for someone', () => {
  it('gives each person their own plan and leaves the account and the others alone', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('payment.succeeded', { payment_id: 'pay1', subscription_id: 's1', product_id: undefined }, 'kid1');
    await event('subscription.active', active('s2', '2028-01-01T00:00:00Z'), 'kid2');

    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumType: 'child', providerSubscriptionId: 's1', planFor: 'kid1', uid: 'uid1' });
    expect((planOf('kid1')!['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-02-01T00:00:00.000Z');
    expect(planOf('kid2')).toMatchObject({ isPro: true, providerSubscriptionId: 's2' });
    expect(store.get('users/rec1')).not.toHaveProperty('isPro');
    const charges = [...store.entries()].filter(([p]) => p.startsWith('Transactions/')).map(([, d]) => d['planFor']);
    expect(charges).toEqual(['kid1', 'kid1', 'kid2']);
    expect(notifyAdmins).not.toHaveBeenCalledWith('admin_payment_check', expect.anything());
  });

  it('renews, fails and ends only the person it is about', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('subscription.active', active('s2'), 'kid2');
    await event('subscription.renewed', active('s1', '2027-03-01T00:00:00Z'), 'kid1');
    expect((planOf('kid1')!['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-03-01T00:00:00.000Z');
    await event('subscription.on_hold', { subscription_id: 's1', status: 'on_hold' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumStatus: 'past_due' });
    await event('subscription.expired', { subscription_id: 's1' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: false, premiumStatus: 'expired' });
    expect(planOf('kid2')).toMatchObject({ isPro: true, premiumStatus: 'active' });
  });

  it('a full refund ends the plan of the person the charge was for, whatever the refund says', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('subscription.active', active('s2'), 'kid2');
    await event('payment.succeeded', { payment_id: 'pay1', subscription_id: 's1', product_id: undefined }, 'kid1');
    await event('refund.succeeded', { refund_id: 'r1', payment_id: 'pay1', amount: 100 });
    expect(planOf('kid1')).toMatchObject({ isPro: false, premiumStatus: 'expired' });
    expect(planOf('kid2')).toMatchObject({ isPro: true });
  });

  it('a full refund stops the subscription too, and the admins hear of it when it cannot', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('payment.succeeded', { subscription_id: 's1', payment_id: 'pay1', total_amount: 90000, currency: 'INR' }, 'kid1');
    await event('refund.succeeded', { payment_id: 'pay1', refund_id: 'r1', amount: 90000, currency: 'INR' });
    expect(planOf('kid1')).toMatchObject({ isPro: false });
    expect(updateSubscription).toHaveBeenCalledWith('s1', { cancel_at_next_billing_date: true });

    await event('subscription.active', active('s2'), 'kid2');
    await event('payment.succeeded', { subscription_id: 's2', payment_id: 'pay2', total_amount: 90000, currency: 'INR' }, 'kid2');
    notifyAdmins.mockClear();
    updateSubscription.mockRejectedValueOnce(new Error('down'));
    retrieveSubscription.mockResolvedValueOnce({ status: 'active', cancel_at_next_billing_date: false });
    await event('refund.succeeded', { payment_id: 'pay2', refund_id: 'r2', amount: 90000, currency: 'INR' });
    expect(planOf('kid2')).toMatchObject({ isPro: false });
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('s2') }));
  });

  it('never puts a plan bought for a person on the account when the name is no good', async () => {
    await event('subscription.active', active('s1'), '../rec2');
    expect(store.get('users/rec1')).not.toHaveProperty('isPro');
    expect([...store.keys()].some((k) => k.includes('memberPlans'))).toBe(false);
  });

  it('stops the older of two subscriptions and tells the admins, and its end leaves the plan', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('subscription.active', active('s1b'), 'kid1');
    expect(updateSubscription.mock.calls).toEqual([['s1', { cancel_at_next_billing_date: true }]]);
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('The older subscription, s1, will not renew') }));
    await event('subscription.expired', { subscription_id: 's1' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, providerSubscriptionId: 's1b' });
  });

  it('names the older one when it could not be stopped', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    updateSubscription.mockRejectedValueOnce(new Error('down'));
    retrieveSubscription.mockRejectedValueOnce(new Error('down'));
    await event('subscription.active', active('s1b'), 'kid1');
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('End s1 in Dodo') }));
  });

  it('stops a subscription on hold once its closed plan is bought again, and asks nobody', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    store.set('users/rec1/memberPlans/kid1', { ...planOf('kid1')!, isPro: false, premiumStatus: 'expired' });
    await event('subscription.active', active('s2'), 'kid1');
    expect(updateSubscription).toHaveBeenCalledWith('s1', { cancel_at_next_billing_date: true });
    expect(notifyAdmins).not.toHaveBeenCalledWith('admin_payment_check', expect.anything());
    expect(planOf('kid1')).toMatchObject({ isPro: true, providerSubscriptionId: 's2' });
  });

  it('an old subscription never ends or marks a plan bought once', async () => {
    store.set('users/rec1/memberPlans/kid1', { isPro: true, premiumStatus: 'active', providerSubscriptionId: null });
    await event('subscription.on_hold', { subscription_id: 'old' }, 'kid1');
    await event('subscription.expired', { subscription_id: 'old' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumStatus: 'active' });
  });

  it('a first payment that fails makes no plan', async () => {
    await event('subscription.failed', { subscription_id: 's1' }, 'kid1');
    expect(planOf('kid1')).toBeUndefined();
  });

  it('an event for an account that is gone never lands on whoever has the typed email', async () => {
    store.set('users/rec9', { uid: 'uid9', email: 'p@site.test' });
    store.delete('users/rec1');
    await event('subscription.renewed', active('s1'), 'kid1');
    expect([...store.keys()].some((k) => k.includes('memberPlans'))).toBe(false);
    expect(store.get('users/rec9')).not.toHaveProperty('isPro');
  });
});

describe('two things that pay for one plan', () => {
  const own = () => store.get('users/rec1')!;
  const bought = (sub: string, productId: string, gateway: string) => ({ ...active(sub), product_id: gateway, metadata: { userId: 'uid1', productId } });
  beforeEach(() => {
    store.set('Products/top', { ...MONTH, name: 'Top', premiumType: 'top', tierRank: 5, providerProductIds: { dodo: 'prod_top' } });
    store.set('Products/life', { ...MONTH, name: 'Life', type: 'one_time', premiumType: 'life', tierRank: 5, providerProductIds: { dodo: 'prod_life' } });
    store.set('Products/credits', { ...MONTH, name: 'Credits', premiumType: 'credits', tierRank: 0, creditsGranted: 100, providerProductIds: { dodo: 'prod_credits' } });
  });

  it('checkout refuses what would charge the account and give it nothing', async () => {
    await event('subscription.active', bought('s1', 'top', 'prod_top'));
    await expect(call(createCheckoutSession, { productId: 'top' })).rejects.toMatchObject({ code: 'already-exists' });
    await expect(call(createCheckoutSession, { productId: 'month' })).rejects.toMatchObject({ code: 'already-exists' });
    expect(createSession).not.toHaveBeenCalled();
    await call(createCheckoutSession, { productId: 'life' });
    await call(createCheckoutSession, { productId: 'credits' });
    expect(createSession).toHaveBeenCalledTimes(2);
  });

  it('checkout opens for a higher plan, for the same one once it is set to end, and after it ended', async () => {
    await event('subscription.active', active('s1'));
    await call(createCheckoutSession, { productId: 'top' });
    store.set('users/rec1', { ...own(), premiumCancelAtEnd: true });
    await call(createCheckoutSession, { productId: 'month' });
    await event('subscription.expired', { subscription_id: 's1' });
    await call(createCheckoutSession, { productId: 'month' });
    expect(createSession).toHaveBeenCalledTimes(3);
  });

  it('checkout opens for the same plan after a failed renewal, and the one on hold stops once it is paid', async () => {
    await event('subscription.active', active('s1'));
    await event('subscription.on_hold', active('s1'));
    expect(own()).toMatchObject({ isPro: true, premiumStatus: 'past_due' });
    await call(createCheckoutSession, { productId: 'month' });
    await event('subscription.active', active('s2'));
    expect(updateSubscription.mock.calls).toEqual([['s1', { cancel_at_next_billing_date: true }]]);
    expect(own()).toMatchObject({ isPro: true, premiumStatus: 'active', providerSubscriptionId: 's2' });
  });

  it('a payment made before the subscription, told late, stops nothing', async () => {
    await event('subscription.active', active('s1'));
    store.set('users/rec1', { ...own(), premiumEventAt: new fake.FakeTimestamp(clock + 3_600_000) });
    await event('payment.succeeded', { payment_id: 'p1', product_id: undefined, product_cart: [{ product_id: 'prod_life' }], metadata: { userId: 'uid1', productId: 'life' } });
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(own()).toMatchObject({ premiumType: 'child', providerSubscriptionId: 's1' });
  });

  it('a higher plan on the account takes over, and the old subscription stops', async () => {
    await event('subscription.active', active('s1'));
    await event('subscription.active', bought('s2', 'top', 'prod_top'));
    expect(updateSubscription.mock.calls).toEqual([['s1', { cancel_at_next_billing_date: true }]]);
    expect(own()).toMatchObject({ isPro: true, premiumType: 'top', providerSubscriptionId: 's2' });
    await event('subscription.expired', { subscription_id: 's1' });
    expect(own()).toMatchObject({ isPro: true, premiumType: 'top' });
  });

  it('a plan bought once takes the place of a subscription, which stops', async () => {
    await event('subscription.active', active('s1'));
    await event('payment.succeeded', { payment_id: 'p1', product_id: undefined, product_cart: [{ product_id: 'prod_life' }], metadata: { userId: 'uid1', productId: 'life' } });
    expect(updateSubscription.mock.calls).toEqual([['s1', { cancel_at_next_billing_date: true }]]);
    expect(own()).toMatchObject({ isPro: true, premiumType: 'life', providerSubscriptionId: null });
  });

  it.each(['', 'kid1'])('a lower plan beside a higher one is the one that stops (%s)', async (planFor) => {
    const forWhom = planFor ? { planFor } : {};
    const of = (sub: string, productId: string, gateway: string) => ({ ...active(sub), product_id: gateway, metadata: { userId: 'uid1', productId, ...forWhom } });
    await event('subscription.active', of('s1', 'top', 'prod_top'));
    await event('subscription.active', of('s2', 'month', 'prod_m'));
    expect(updateSubscription.mock.calls).toEqual([['s2', { cancel_at_next_billing_date: true }]]);
    expect(planFor ? planOf(planFor) : own()).toMatchObject({ premiumType: 'top', providerSubscriptionId: 's1' });
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('The new subscription, s2, gives nothing and will not renew') }));
  });

  it('credits may run beside a plan: neither stops, whichever came first', async () => {
    await event('subscription.active', active('s1'));
    await event('subscription.active', bought('c1', 'credits', 'prod_credits'));
    await event('subscription.renewed', bought('c1', 'credits', 'prod_credits'));
    expect(notifyAdmins).not.toHaveBeenCalledWith('admin_payment_check', expect.anything());
    store.set('users/rec1', { uid: 'uid1' });
    await event('subscription.active', bought('c2', 'credits', 'prod_credits'));
    await event('subscription.active', active('s3'));
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('both go on') }));
  });

  it('a renewal of the one not held stops nothing and asks the admins', async () => {
    await event('subscription.active', active('s2'));
    await event('subscription.renewed', active('s1'));
    expect(updateSubscription).not.toHaveBeenCalled();
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('two subscriptions for the same plan, s2 and s1') }));
  });

  it('a payment for an account that is gone stops its subscription and tells the admins once', async () => {
    store.delete('users/rec1');
    await event('payment.succeeded', { payment_id: 'p1', subscription_id: 's1', product_id: undefined });
    expect(updateSubscription).not.toHaveBeenCalled();
    await event('subscription.active', active('s1'));
    expect(updateSubscription.mock.calls).toEqual([['s1', { cancel_at_next_billing_date: true }]]);
    const checks = notifyAdmins.mock.calls.filter(([type]) => type === 'admin_payment_check');
    expect(checks).toHaveLength(1);
    expect(checks[0][1].body).toContain('The subscription, s1, will not renew');
  });

  it('says so when the subscription of a gone account could not be stopped', async () => {
    store.delete('users/rec1');
    updateSubscription.mockRejectedValueOnce(new Error('down'));
    retrieveSubscription.mockRejectedValueOnce(new Error('down'));
    await event('subscription.active', active('s1'));
    expect(notifyAdmins).toHaveBeenCalledWith('admin_payment_check', expect.objectContaining({ body: expect.stringContaining('End the subscription, s1, in Dodo') }));
  });

  it('finds a subscription only its payments name, but not one long over or set to end', async () => {
    const at = (days: number) => new fake.FakeTimestamp(Date.now() - days * 86_400_000);
    store.set('users/rec1', { uid: 'uid1', providerSubscriptionId: 's1', premiumCancelAtEnd: true });
    store.set('Transactions/a', { userId: 'uid1', providerSubscriptionId: 's1', createdAt: at(1) });
    store.set('Transactions/b', { userId: 'uid1', providerSubscriptionId: 'c1', createdAt: at(300) });
    store.set('Transactions/c', { userId: 'uid1', providerSubscriptionId: 'old', createdAt: at(500) });
    store.set('Transactions/d', { userId: 'uid1', createdAt: at(1) });
    store.set('Transactions/e', { userId: 'uid2', providerSubscriptionId: 'theirs', createdAt: at(1) });
    expect(await subscriptionsOf('rec1', own())).toEqual(['c1']);
  });
});

describe('stopping and restarting renewal', () => {
  it('changes the gateway, then the note, and keeps access', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: false })).resolves.toEqual({ renews: false });
    expect(updateSubscription).toHaveBeenCalledWith('s1', { cancel_at_next_billing_date: true });
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumCancelAtEnd: true });
    await call(setPlanRenewal, { planFor: 'kid1', renews: true });
    expect(planOf('kid1')).toMatchObject({ premiumCancelAtEnd: false });
  });

  it('keeps the last of two changes whose events come in the wrong order', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    const before = clock;
    clock = before + 600_000;
    await event('subscription.updated', { ...active('s1'), cancel_at_next_billing_date: false }, 'kid1');
    clock = before + 60_000;
    await event('subscription.updated', { ...active('s1'), cancel_at_next_billing_date: true }, 'kid1');
    await event('subscription.renewed', { ...active('s1'), cancel_at_next_billing_date: true }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumCancelAtEnd: false });
    clock = before + 700_000;
  });

  it('stops a subscription on hold after its plan has closed, but does not restart it', async () => {
    store.set('users/rec1/memberPlans/kid1', { isPro: false, premiumStatus: 'expired', providerSubscriptionId: 's1' });
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: true })).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: false })).resolves.toEqual({ renews: false });
  });

  it('believes a refusal only when the gateway says the subscription is over', async () => {
    const refused = Object.assign(new Error('no'), { status: 422 });
    updateSubscription.mockRejectedValue(refused);
    retrieveSubscription.mockResolvedValueOnce({ status: 'cancelled' });
    await expect(stopRenewal('s1')).resolves.toBeUndefined();
    retrieveSubscription.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 404 }));
    await expect(stopRenewal('s1')).resolves.toBeUndefined();
    retrieveSubscription.mockResolvedValueOnce({ status: 'active', cancel_at_next_billing_date: false });
    await expect(stopRenewal('s1')).rejects.toBe(refused);
  });

  it('finds every subscription of an account: its own, and each person\'s', async () => {
    store.set('users/rec1/memberPlans/kid1', { providerSubscriptionId: 's1' });
    store.set('users/rec1/memberPlans/kid2', { providerSubscriptionId: 's2', premiumCancelAtEnd: true });
    store.set('users/rec1/memberPlans/kid3', { isPro: false });
    await expect(subscriptionsOf('rec1', { providerSubscriptionId: 's0' })).resolves.toEqual(['s0', 's1']);
  });

  it('says nothing was changed when the gateway refuses', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    updateSubscription.mockRejectedValueOnce(new Error('down'));
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: false })).rejects.toMatchObject({ code: 'unavailable' });
    expect(planOf('kid1')).not.toHaveProperty('premiumCancelAtEnd');
  });

  it('needs a sign-in, a running subscription and a yes or no', async () => {
    await expect(call(setPlanRenewal, { renews: false }, null)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: false })).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(call(setPlanRenewal, { planFor: 'kid1' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call(setPlanRenewal, { planFor: 'a/b', renews: true })).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('follows a change made in the gateway, and a cancel that only takes effect later', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await event('subscription.updated', { ...active('s1'), cancel_at_next_billing_date: true }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumCancelAtEnd: true });
    await event('subscription.cancelled', { ...active('s1'), cancel_at_next_billing_date: true }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumStatus: 'active' });
    await event('subscription.cancelled', { subscription_id: 's1', status: 'cancelled', cancel_at_next_billing_date: true }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: false, premiumStatus: 'cancelled' });
    // Until when it was paid stays on the record, for an app that keeps it open until then.
    expect((planOf('kid1')!['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-02-01T00:00:00.000Z');
  });
});

describe('an admin or the app stopping a renewal', () => {
  const admin = { uid: 'boss', token: { arccms_uid: 'recBoss', arccms_role: 'admin' } };

  it('lets an admin stop anyone\'s renewal, and let it renew again', async () => {
    await event('subscription.active', active('s0'));
    await expect(call(adminSetPlanRenewal, { userId: 'rec1', renews: false }, admin)).resolves.toEqual({ renews: false });
    expect(updateSubscription).toHaveBeenCalledWith('s0', { cancel_at_next_billing_date: true });
    expect(store.get('users/rec1')).toMatchObject({ isPro: true, premiumCancelAtEnd: true });
    await call(adminSetPlanRenewal, { userId: 'rec1', renews: true }, admin);
    expect(store.get('users/rec1')).toMatchObject({ premiumCancelAtEnd: false });
  });

  it('reaches a plan held for someone else, and takes back a waiting change', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    store.set('users/rec1/memberPlans/kid1', { ...planOf('kid1'), premiumNextProductId: 'year' });
    await call(adminSetPlanRenewal, { userId: 'rec1', planFor: 'kid1', renews: false }, admin);
    expect(cancelChangePlan).toHaveBeenCalled();
    expect(planOf('kid1')).toMatchObject({ premiumCancelAtEnd: true });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
  });

  it('is for admins only, with a record id and a yes or no', async () => {
    getUser.mockResolvedValue({ uid: 'uid1', customClaims: {} });
    await expect(call(adminSetPlanRenewal, { userId: 'rec1', renews: false })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(call(adminSetPlanRenewal, { userId: 'rec1', renews: false }, null)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(call(adminSetPlanRenewal, { userId: 'a/b', renews: false }, admin)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call(adminSetPlanRenewal, { userId: 'rec1' }, admin)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call(adminSetPlanRenewal, { userId: 'rec1', renews: false }, admin)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(updateSubscription).not.toHaveBeenCalled();
  });

  it('lets the app\'s own functions do the same, and says why it could not', async () => {
    await event('subscription.active', active('s1'), 'kid1');
    await expect(setPlanRenews('rec1', false, { planFor: 'kid1' })).resolves.toBeUndefined();
    expect(planOf('kid1')).toMatchObject({ premiumCancelAtEnd: true });
    await expect(setPlanRenews('rec1', false)).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(setPlanRenews('a/b', false)).rejects.toThrow('userId');
    await expect(setPlanRenews('rec1', false, { planFor: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('changing the plan at the next renewal', () => {
  const status = (code: number) => Object.assign(new Error('no'), { status: code });
  const YEAR = { ...MONTH, name: 'Yearly', interval: 'year', providerProductIds: { dodo: 'prod_y' } };
  const toYear = (data: Record<string, unknown> = {}) => call(changePlanAtRenewal, { planFor: 'kid1', productId: 'year', ...data });
  beforeEach(async () => {
    store.set('Products/year', { ...YEAR, tiers: [{ label: 'Intro', maxCount: 0, discountPct: 75 }] });
    store.set('ProductCodes/year', { discountCodes: ['INTRO-Y'] });
    await event('subscription.active', active('s1'), 'kid1');
  });

  it('asks the gateway for the next billing date, at the price a new buyer pays, and notes it', async () => {
    await expect(toYear()).resolves.toEqual({ next: 'year' });
    expect(changePlan).toHaveBeenCalledWith('s1', {
      product_id: 'prod_y', quantity: 1, effective_at: 'next_billing_date', proration_billing_mode: 'full_immediately', on_payment_failure: 'prevent_change', discount_codes: ['INTRO-Y'],
    });
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumProductId: 'month', premiumNextProductId: 'year' });
  });

  it('becomes the new plan on the day, and the note goes, with nothing for the admins to check', async () => {
    await toYear();
    notifyAdmins.mockClear();
    await event('subscription.renewed', { ...active('s1', '2028-02-01T00:00:00Z'), product_id: 'prod_y' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumProductId: 'year' });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
    expect((planOf('kid1')!['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2028-02-01T00:00:00.000Z');
    // The next year too: the checkout still names the monthly plan.
    await event('subscription.renewed', { ...active('s1', '2029-02-01T00:00:00Z'), product_id: 'prod_y' }, 'kid1');
    expect(notifyAdmins.mock.calls.filter(([type]) => type === 'admin_payment_check')).toEqual([]);
  });

  it('works the same when the gateway says the plan changed first', async () => {
    await toYear();
    await event('subscription.plan_changed', { ...active('s1', '2028-02-01T00:00:00Z'), product_id: 'prod_y' }, 'kid1');
    expect(planOf('kid1')).toMatchObject({ premiumProductId: 'year' });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
  });

  it('a change that did not go through leaves the old plan running and no note', async () => {
    await toYear();
    await event('subscription.updated', active('s1'), 'kid1');
    expect(planOf('kid1')).toMatchObject({ premiumNextProductId: 'year' });
    await event('subscription.renewed', active('s1', '2027-03-01T00:00:00Z'), 'kid1');
    expect(planOf('kid1')).toMatchObject({ isPro: true, premiumProductId: 'month' });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
  });

  it('can be taken back, also when none was waiting', async () => {
    await toYear();
    await expect(toYear({ productId: null })).resolves.toEqual({ next: null });
    expect(cancelChangePlan).toHaveBeenCalledWith('s1');
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
    cancelChangePlan.mockRejectedValueOnce(status(404));
    await expect(toYear({ productId: null })).resolves.toEqual({ next: null });
  });

  it('takes the place of another change that is waiting', async () => {
    changePlan.mockRejectedValueOnce(status(409));
    await expect(toYear()).resolves.toEqual({ next: 'year' });
    expect(cancelChangePlan).toHaveBeenCalledOnce();
    expect(changePlan).toHaveBeenCalledTimes(2);
  });

  it('goes when the renewal is stopped, so nothing is charged that day', async () => {
    await toYear();
    await call(setPlanRenewal, { planFor: 'kid1', renews: false });
    expect(cancelChangePlan).toHaveBeenCalledWith('s1');
    expect(planOf('kid1')).toMatchObject({ premiumCancelAtEnd: true });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
    cancelChangePlan.mockRejectedValueOnce(new Error('down'));
    await expect(stopRenewal('s1')).resolves.toBeUndefined();
  });

  it('goes when the renewal is stopped even if it was never noted, and a refusal then stops nobody', async () => {
    cancelChangePlan.mockRejectedValueOnce(new Error('down'));
    await expect(call(setPlanRenewal, { planFor: 'kid1', renews: false })).resolves.toEqual({ renews: false });
    expect(cancelChangePlan).toHaveBeenCalledWith('s1');
    expect(updateSubscription).toHaveBeenCalledWith('s1', { cancel_at_next_billing_date: true });
  });

  it('a later charge goes on the record as the plan it is for', async () => {
    const charge = (payment_id: string) => event('payment.succeeded', { product_id: undefined, subscription_id: 's1', payment_id, total_amount: 1, currency: 'INR' }, 'kid1');
    const recorded = (id: string) => [...store.values()].find((d) => d['providerPaymentId'] === id)?.['productId'];
    await charge('p1');
    await toYear();
    await event('subscription.renewed', { ...active('s1', '2028-02-01T00:00:00Z'), product_id: 'prod_y' }, 'kid1');
    await charge('p2');
    expect([recorded('p1'), recorded('p2')]).toEqual(['month', 'year']);
  });

  it('is refused without a renewal to ride on, for the same plan, and for one that is not sold', async () => {
    await expect(toYear({ productId: 'month' })).rejects.toMatchObject({ code: 'already-exists' });
    await expect(toYear({ productId: 'nope' })).rejects.toMatchObject({ code: 'failed-precondition' });
    store.set('Products/off', { ...YEAR, active: false });
    store.set('Products/once', { ...YEAR, type: 'one_time' });
    for (const productId of ['off', 'once']) await expect(toYear({ productId })).rejects.toMatchObject({ code: 'failed-precondition' });
    for (const change of [{ premiumCancelAtEnd: true }, { premiumStatus: 'past_due' }, { isPro: false }]) {
      const before = planOf('kid1')!;
      store.set('users/rec1/memberPlans/kid1', { ...before, ...change });
      await expect(toYear()).rejects.toMatchObject({ code: 'failed-precondition' });
      store.set('users/rec1/memberPlans/kid1', before);
    }
    expect(changePlan).not.toHaveBeenCalled();
  });

  it('is the caller\'s own plan only, and one the app lets them buy', async () => {
    await expect(call(changePlanAtRenewal, { productId: 'year' }, null)).rejects.toMatchObject({ code: 'unauthenticated' });
    for (const productId of [undefined, '', 'a/b', 5]) await expect(toYear({ productId })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(toYear({ planFor: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(call(changePlanAtRenewal, { planFor: 'kid1', productId: 'year' }, { uid: 'u2', token: { arccms_uid: 'rec2' } })).rejects.toMatchObject({ code: 'failed-precondition' });
    hooks.PLAN_HOOKS = {};
    await expect(toYear()).rejects.toMatchObject({ code: 'permission-denied' });
    expect(changePlan).not.toHaveBeenCalled();
  });

  it('says so, and notes nothing, when the gateway refuses', async () => {
    changePlan.mockRejectedValueOnce(status(422));
    await expect(toYear()).rejects.toMatchObject({ code: 'unavailable' });
    expect(planOf('kid1')).not.toHaveProperty('premiumNextProductId');
  });
});
