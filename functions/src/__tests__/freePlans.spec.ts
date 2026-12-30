/**
 * Free plans (functions/src/dodo-payments/freePlans.ts and adminFreePlans.ts): what an admin
 * gives, what a payment, a late payment event, a refund and the daily scan then do with it,
 * all against the real entitlement code over an in-memory Firestore.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = await vi.hoisted(async () => {
  const helper = await import('./helpers/pathFirestore.js');
  return { ...helper, ...helper.pathFirestore() };
});
const gateway = vi.hoisted(() => ({
  create: vi.fn(), update: vi.fn(), retrieve: vi.fn(), cancelChangePlan: vi.fn(), changePlan: vi.fn(),
}));
const told = vi.hoisted(() => ({ notifyAdmins: vi.fn(), createNotification: vi.fn(), sendPaymentEmail: vi.fn(), grantCredits: vi.fn() }));
const hooks = vi.hoisted(() => ({ PLAN_HOOKS: {} as Record<string, unknown> }));
const zone = vi.hoisted(() => ({ name: 'Asia/Kolkata' }));

vi.mock('firebase-admin/firestore', () => ({
  Timestamp: fake.PathTimestamp,
  FieldValue: { delete: () => fake.DELETE, increment: fake.increment },
}));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_p: unknown, handler: unknown) => handler }));
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: unknown) => handler,
  HttpsError: class extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message); } },
}));
vi.mock('../init', () => ({ db: fake.db, owner: { getUser: async () => ({ customClaims: {} }) } }));
vi.mock('../custom/plans.js', () => hooks);
vi.mock('../app-kit/siteTimeZone.js', () => ({ siteTimeZone: async () => zone.name }));
vi.mock('../email-core/adminAlerts', () => ({ notifyAdmins: told.notifyAdmins }));
vi.mock('../email-core/notifications', () => ({ createNotification: told.createNotification }));
vi.mock('../email-core/appEvents', () => ({ emitAppEvent: vi.fn() }));
vi.mock('../email-core/contacts', () => ({ upsertContact: vi.fn(), ensureSystemLists: vi.fn(), SYSTEM_LISTS: {} }));
vi.mock('../dodo-payments/paymentEmailHelper', () => ({ sendPaymentEmail: told.sendPaymentEmail }));
vi.mock('../dodo-payments/credits', () => ({ grantCredits: told.grantCredits, refundCredits: vi.fn(), refundableCreditAmount: vi.fn() }));
vi.mock('../dodo-payments/dodoClient', () => ({
  getDodoClient: async () => ({
    client: { checkoutSessions: { create: gateway.create }, subscriptions: gateway },
    settings: { successUrl: 'https://site.test/checkout/success' },
  }),
}));

import { adminEndFreePlan, adminGiveFreePlan, adminListFreePlans, adminReadPlans, adminSetFreePlanEnd } from '../dodo-payments/adminFreePlans.js';
import { createCheckoutSession } from '../dodo-payments/createCheckoutSession.js';
import { changePlanAtRenewal } from '../dodo-payments/changePlanAtRenewal.js';
import { dayIn, endDayProblem, endOfDay, lastDayAllowed } from '../dodo-payments/freePlanDates.js';
import { freePlanIdOf, holdsFreePlan } from '../dodo-payments/freePlans.js';
import { handlePaymentEvent, refundEndsAccess } from '../dodo-payments/handlePaymentEvent.js';
import { holdsLivePlan } from '../dodo-payments/memberPlans.js';
import { markPastDue } from '../dodo-payments/entitlements.js';
import { scanExpiredEntitlements } from '../dodo-payments/scanExpiredEntitlements.js';
import { scanTrialEndings } from '../dodo-payments/scanTrialEndings.js';
import { adminSetPlanRenewal } from '../dodo-payments/setPlanRenewal.js';
import { subscriptionsOf } from '../dodo-payments/stopRenewal.js';

const { store } = fake;
const T = fake.PathTimestamp;
const at = (iso: string) => new T(Date.parse(iso));
const DAY = 86_400_000;

const admin = { uid: 'admin1', token: { arccms_role: 'admin', arccms_uid: 'adm' } };
const buyer = { uid: 'uid1', token: { arccms_uid: 'rec1' } };
const call = (fn: unknown, data: unknown, auth: unknown = admin) => (fn as (r: unknown) => Promise<any>)({ data, auth });
const reasonOf = (promise: Promise<unknown>) => promise.then(() => 'no refusal', (e) => e.details?.reason ?? e.code);

const own = () => store.get('users/rec1')!;
const planOf = (id: string) => store.get(`users/rec1/memberPlans/${id}`)!;
const recordOf = (id: string) => store.get(`users/rec1/freePlans/${id}`)! as any;
const noteOf = (id: string) => store.get(`users/rec1/freePlanNotes/${id}`)! as any;
const under = (prefix: string) => [...store.keys()].filter((p) => p.startsWith(prefix));

const product = (over: Record<string, unknown> = {}) => ({
  name: 'Gold monthly', active: true, type: 'subscription', interval: 'month', premiumType: 'gold', tierRank: 2,
  tiers: [], purchaseCount: 0, providerProductIds: { dodo: 'prod_gold' }, ...over,
});
/** A paid plan as the webhook writes one. */
const paid = (over: Record<string, unknown> = {}) => ({
  isPro: true, premiumType: 'plus', premiumTierRank: 1, premiumStatus: 'active', provider: 'dodo', providerSubscriptionId: 'sub_old',
  premiumProductId: 'plus', premiumExpiresAt: at('2027-01-20T10:00:00Z'), premiumEventAt: at('2026-12-20T10:00:00Z'), ...over,
});

const give = (over: Record<string, unknown> = {}) => call(adminGiveFreePlan, { userId: 'rec1', people: [null], productId: 'gold', until: '2027-01-30', note: ' Early tester ', ...over });
async function given(over: Record<string, unknown> = {}): Promise<string> {
  const { results } = await give(over);
  expect(results[0]).toMatchObject({ given: true });
  return results[0].freePlanId;
}

let events = 0;
async function event(type: string, data: Record<string, unknown>, when = new Date(), planFor?: string) {
  const payload = {
    type, timestamp: when.toISOString(),
    data: { product_id: 'prod_plus', customer: { email: 'p@site.test' }, metadata: { userId: 'uid1', productId: 'plus', ...(planFor ? { planFor } : {}) }, ...data },
  };
  const update = vi.fn();
  await (handlePaymentEvent as any)({ params: { eventId: `e${++events}` }, data: { data: () => ({ rawPayload: payload }), ref: { update, get: async () => ({ data: () => ({}) }) } } });
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ processed: true }));
}
const active = (sub: string, next = '2027-01-30T06:00:00.000Z') => ({ subscription_id: sub, status: 'active', next_billing_date: next });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-30T06:00:00Z') });
  vi.clearAllMocks();
  store.clear();
  store.set('users/adm', { uid: 'admin1', name: 'Asha Admin' });
  store.set('users/rec1', { uid: 'uid1', name: 'Pat', email: 'p@site.test' });
  store.set('Products/gold', product());
  store.set('Products/plus', product({ name: 'Plus monthly', premiumType: 'plus', tierRank: 1, providerProductIds: { dodo: 'prod_plus' } }));
  hooks.PLAN_HOOKS = {
    mayBuyFor: () => true,
    peopleOf: ({ userId }: any) => (userId === 'rec1' ? [{ id: 'p1', name: 'One', detail: 'Team A' }, { id: 'p2', name: 'Two' }, { id: 'p3', name: 'Three', noFreePlan: 'Covered by the team plan' }] : []),
  };
  zone.name = 'Asia/Kolkata';
  gateway.create.mockResolvedValue({ checkout_url: 'https://pay.test/c', session_id: 's' });
  gateway.update.mockResolvedValue({});
  gateway.cancelChangePlan.mockResolvedValue(undefined);
  gateway.retrieve.mockResolvedValue({ status: 'active', cancel_at_next_billing_date: false });
});
afterEach(() => vi.useRealTimers());

describe('giving a free plan', () => {
  it('opens the plan for every reader, marked as given, until the end of the day in the site\'s zone', async () => {
    const id = await given();
    expect(own()).toMatchObject({ isPro: true, premiumType: 'gold', premiumTierRank: 2, premiumStatus: 'active', premiumProductId: 'gold', premiumFreePlan: id, name: 'Pat' });
    expect((own()['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-01-30T18:29:59.999Z');
    for (const field of ['providerSubscriptionId', 'premiumCancelAtEnd', 'premiumCancelNoteAt', 'premiumPaymentId']) expect(own()).not.toHaveProperty(field);
    expect(holdsLivePlan(own())).toBe(true);
    expect(holdsFreePlan(own())).toBe(true);
  });

  it('keeps what was given where the owner may read it, and the note and the admin where they may not', async () => {
    const id = await given();
    expect(recordOf(id)).toMatchObject({ planFor: null, productId: 'gold', plan: 'Gold monthly', state: 'running', changes: [] });
    expect(JSON.stringify(recordOf(id))).not.toMatch(/tester|Asha|admin1/);
    expect(noteOf(id)).toMatchObject({ note: 'Early tester', givenBy: { uid: 'admin1', name: 'Asha Admin' } });
  });

  it('is no payment: no transaction, buyer, credits, email or alert', async () => {
    store.set('Products/gold', product({ creditsGranted: 100 }));
    await given();
    expect(under('Transactions/')).toEqual([]);
    expect(under('CountedBuyers/')).toEqual([]);
    expect(store.get('Products/gold')!['purchaseCount']).toBe(0);
    for (const fn of Object.values(told)) expect(fn).not.toHaveBeenCalled();
  });

  it('gives several people at once, each their own, and says who was refused and why', async () => {
    store.set('users/rec1/memberPlans/p2', paid());
    const { results } = await give({ people: [null, 'p1', 'p2', 'p3', 'stranger', 'p1'] });
    expect(results).toEqual([
      { planFor: null, given: true, freePlanId: expect.any(String) },
      { planFor: 'p1', given: true, freePlanId: expect.any(String) },
      { planFor: 'p2', given: false, reason: 'renews' },
      { planFor: 'p3', given: false, reason: 'not-needed' },
      { planFor: 'stranger', given: false, reason: 'not-listed' },
    ]);
    expect(planOf('p1')).toMatchObject({ isPro: true, planFor: 'p1', uid: 'uid1' });
    expect(recordOf(results[1].freePlanId)).toMatchObject({ planFor: 'p1', forName: 'One' });
    expect(planOf('p2')).toEqual(paid());
    expect(planOf('stranger')).toBeUndefined();
  });

  it('gives the account itself none when the app says a plan on it opens nothing', async () => {
    hooks.PLAN_HOOKS.noOwnFreePlan = 'Plans are for each person.';
    const { results } = await give({ people: [null, 'p1'] });
    expect(results).toEqual([{ planFor: null, given: false, reason: 'not-needed' }, { planFor: 'p1', given: true, freePlanId: expect.any(String) }]);
    expect(own()).toEqual({ uid: 'uid1', name: 'Pat', email: 'p@site.test' });
    const read = await call(adminReadPlans, { userId: 'rec1' });
    expect(read.own).toMatchObject({ state: 'none', refusal: 'not-needed', notNeeded: 'Plans are for each person.' });
    expect(read.people[1]).toMatchObject({ planFor: 'p2', refusal: null });
  });

  it('gives only the account\'s own plan while the app names nobody', async () => {
    hooks.PLAN_HOOKS = {};
    expect((await give({ people: ['p1'] })).results).toEqual([{ planFor: 'p1', given: false, reason: 'not-listed' }]);
    await given();
  });

  it('gives once on a double press', async () => {
    const both = await Promise.all([give(), give()]);
    expect(both.map((r) => r.results[0].given).sort()).toEqual([false, true]);
    expect(both.flatMap((r) => r.results).find((r: any) => !r.given).reason).toBe('has-free-plan');
    expect(under('users/rec1/freePlans/')).toHaveLength(1);
  });

  it('is for admins only', async () => {
    for (const fn of [adminReadPlans, adminGiveFreePlan, adminSetFreePlanEnd, adminEndFreePlan, adminListFreePlans]) {
      expect(await reasonOf(call(fn, { userId: 'rec1' }, buyer))).toBe('permission-denied');
      expect(await reasonOf(call(fn, { userId: 'rec1' }, null))).toBe('unauthenticated');
    }
    expect(own()).not.toHaveProperty('isPro');
  });

  it('checks everything the page sends', async () => {
    for (const [bad, reason] of [
      [{ until: '2026-12-29' }, 'past-date'], [{ until: '2028-12-31' }, 'too-far'], [{ until: '2027-02-31' }, 'bad-date'], [{ until: 5 }, 'bad-date'],
      [{ productId: 'none' }, 'no-product'], [{ productId: 'a/b' }, 'invalid-argument'], [{ people: [] }, 'invalid-argument'], [{ people: 'p1' }, 'invalid-argument'],
      [{ people: ['../x'] }, 'invalid-argument'], [{ userId: 'a/b' }, 'invalid-argument'], [{ note: {} }, 'invalid-argument'],
    ] as const) expect(await reasonOf(give(bad)), JSON.stringify(bad)).toBe(reason);
    store.set('Products/off', product({ active: false }));
    store.set('Products/odd', product({ type: 'thing' }));
    store.set('Products/bare', product({ premiumType: '' }));
    for (const productId of ['off', 'odd', 'bare']) expect(await reasonOf(give({ productId }))).toBe('no-product');
    expect((await give({ userId: 'nobody' })).results[0]).toMatchObject({ given: false, reason: 'gone' });
    expect(under('users/nobody')).toEqual([]);
    await given({ until: '2028-12-30' });
  });
});

describe('giving over a plan that was paid for', () => {
  it('is refused while a subscription renews or is past due, and changes nothing', async () => {
    for (const [plan, reason] of [[paid(), 'renews'], [paid({ premiumStatus: 'past_due' }), 'past-due'], [paid({ premiumStatus: 'trialing' }), 'renews']] as const) {
      store.set('users/rec1', { uid: 'uid1', ...plan });
      expect((await give()).results[0]).toMatchObject({ given: false, reason });
      expect(own()).toEqual({ uid: 'uid1', ...plan });
    }
  });

  it('is allowed once the renewal is stopped, when it ends later than the paid time', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ premiumCancelAtEnd: true, premiumCancelNoteAt: at('2026-12-21T00:00:00Z'), premiumTierLabel: 'Founder' }) });
    expect((await give({ until: '2027-01-19' })).results[0]).toMatchObject({ given: false, reason: 'before-paid-end' });
    const id = await given({ until: '2027-02-20' });
    for (const field of ['providerSubscriptionId', 'premiumCancelAtEnd', 'premiumCancelNoteAt', 'premiumTierLabel']) expect(own()).not.toHaveProperty(field);
    expect(recordOf(id).paidUntil).toEqual(at('2027-01-20T10:00:00Z'));
    expect(noteOf(id).replacedSubscriptionId).toBe('sub_old');
  });

  it('never takes a plan bought once, for good', async () => {
    store.set('users/rec1', { uid: 'uid1', isPro: true, premiumType: 'plus', premiumTierRank: 1, premiumStatus: 'active', providerSubscriptionId: null, premiumPaymentId: 'pay1' });
    expect((await give()).results[0].reason).toBe('lifetime');
  });

  it('asks the gateway about a subscription left on a closed plan, which could still charge', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ isPro: false, premiumStatus: 'expired' }) });
    gateway.retrieve.mockResolvedValue({ status: 'on_hold' });
    expect((await give()).results[0].reason).toBe('on-hold');
    gateway.retrieve.mockRejectedValue(new Error('down'));
    expect((await give()).results[0].reason).toBe('gateway');
    gateway.retrieve.mockResolvedValue({ status: 'expired' });
    await given();
  });

  it('keeps days left on a subscription cancelled in the provider\'s portal', async () => {
    store.set('users/rec1', { uid: 'uid1', isPro: false, premiumStatus: 'cancelled', premiumExpiresAt: at('2027-03-01T00:00:00Z') });
    expect((await give()).results[0].reason).toBe('before-paid-end');
  });
});

describe('changing and ending it', () => {
  it('moves the end, both ways, and keeps each change', async () => {
    const id = await given();
    await call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2027-06-30' });
    await call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2027-01-05' });
    expect((own()['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-01-05T18:29:59.999Z');
    expect(own()).toMatchObject({ isPro: true, premiumFreePlan: id });
    expect(recordOf(id).until).toEqual(own()['premiumExpiresAt']);
    expect(recordOf(id).changes.map((c: any) => [dayIn(zone.name, c.from.toDate()), dayIn(zone.name, c.to.toDate())])).toEqual([['2027-01-30', '2027-06-30'], ['2027-06-30', '2027-01-05']]);
    expect(noteOf(id).changes).toHaveLength(2);
    expect(await reasonOf(call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2029-01-05' }))).toBe('too-far');
    // The same day again changes nothing.
    await call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2027-01-05' });
    expect(recordOf(id).changes).toHaveLength(2);
  });

  it('ends now, and what ended can be told apart as a free plan', async () => {
    const id = await given({ people: ['p1'] });
    await call(adminEndFreePlan, { userId: 'rec1', planFor: 'p1', freePlanId: id });
    expect(planOf('p1')).toMatchObject({ isPro: false, premiumStatus: 'expired', premiumType: null, premiumFreePlan: id });
    expect((planOf('p1')['premiumExpiresAt'] as any).toMillis()).toBe(Date.now());
    expect(holdsFreePlan(planOf('p1'))).toBe(false);
    expect(freePlanIdOf(planOf('p1'))).toBe(id);
    expect(recordOf(id)).toMatchObject({ state: 'ended', endedWhy: 'ended' });
    expect(noteOf(id)).toMatchObject({ note: 'Early tester', endedBy: { uid: 'admin1' } });
    expect(await reasonOf(call(adminEndFreePlan, { userId: 'rec1', planFor: 'p1', freePlanId: id }))).toBe('not-running');
    expect(await reasonOf(call(adminSetFreePlanEnd, { userId: 'rec1', planFor: 'p1', freePlanId: id, until: '2027-06-30' }))).toBe('not-running');
    // Another can be given after it.
    await given({ people: ['p1'] });
  });

  it('never cuts short days that were paid for', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ premiumCancelAtEnd: true }) });
    const id = await given({ until: '2027-03-20' });
    expect(await reasonOf(call(adminEndFreePlan, { userId: 'rec1', freePlanId: id }))).toBe('before-paid-end');
    expect(await reasonOf(call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2027-01-19' }))).toBe('before-paid-end');
    await call(adminSetFreePlanEnd, { userId: 'rec1', freePlanId: id, until: '2027-01-20' });
    vi.setSystemTime(Date.parse('2027-01-20T12:00:00Z'));
    await call(adminEndFreePlan, { userId: 'rec1', freePlanId: id });
    expect(own()['isPro']).toBe(false);
  });

  it('acts on the free plan the admin saw, never on another one', async () => {
    const first = await given();
    await call(adminEndFreePlan, { userId: 'rec1', freePlanId: first });
    const second = await given();
    expect(await reasonOf(call(adminEndFreePlan, { userId: 'rec1', freePlanId: first }))).toBe('not-running');
    expect(own()).toMatchObject({ isPro: true, premiumFreePlan: second });
  });
});

describe('a payment and a free plan', () => {
  it('opens a checkout beside a free plan, of the same, a lower or a higher rank', async () => {
    store.set('users/rec1/memberPlans/p1', {});
    await given({ people: [null, 'p1'] });
    for (const data of [{ productId: 'gold' }, { productId: 'plus' }, { productId: 'plus', planFor: 'p1' }]) {
      expect((await call(createCheckoutSession, data, buyer)).checkoutUrl).toBe('https://pay.test/c');
    }
  });

  it('still refuses a second checkout over a paid plan', async () => {
    store.set('users/rec1/memberPlans/p1', paid());
    expect(await reasonOf(call(createCheckoutSession, { productId: 'plus', planFor: 'p1' }, buyer))).toBe('already-exists');
  });

  it('replaces a free plan of a higher rank, with its own end date, and closes the record', async () => {
    const id = await given({ until: '2028-06-30' });
    await event('subscription.active', active('sub_new'), new Date(Date.now() + 60_000));
    expect(own()).toMatchObject({ isPro: true, premiumType: 'plus', premiumTierRank: 1, providerSubscriptionId: 'sub_new', premiumProductId: 'plus' });
    expect(own()).not.toHaveProperty('premiumFreePlan');
    expect((own()['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-01-30T06:00:00.000Z');
    expect(recordOf(id)).toMatchObject({ state: 'ended', endedWhy: 'paid' });
    // When the paid plan ends, nothing says it was free.
    await event('subscription.expired', { subscription_id: 'sub_new' }, new Date(Date.now() + 120_000));
    expect(freePlanIdOf(own())).toBeNull();
  });

  it('works out its own end when the gateway sends no date, and has none for a plan bought once', async () => {
    await given({ until: '2028-06-30' });
    await event('subscription.active', { subscription_id: 'sub_new', status: 'active' }, new Date(Date.now() + 60_000));
    expect((own()['premiumExpiresAt'] as any).toDate().toISOString()).toBe('2027-01-30T06:01:00.000Z');

    store.set('users/rec1', { uid: 'uid1' });
    store.set('Products/plus', product({ type: 'one_time', premiumType: 'plus', tierRank: 1, providerProductIds: { dodo: 'prod_plus' } }));
    await given({ until: '2028-06-30' });
    await event('payment.succeeded', { payment_id: 'pay9', product_cart: [{ product_id: 'prod_plus' }] }, new Date(Date.now() + 60_000));
    expect(own()).toMatchObject({ isPro: true, premiumType: 'plus', premiumPaymentId: 'pay9' });
    expect(own()).not.toHaveProperty('premiumExpiresAt');
    expect(own()).not.toHaveProperty('premiumFreePlan');
  });

  it('replaces only the plan of the person it is for', async () => {
    const { results } = await give({ people: ['p1', 'p2'] });
    await event('subscription.active', active('sub_p1'), new Date(Date.now() + 60_000), 'p1');
    expect(planOf('p1')).toMatchObject({ providerSubscriptionId: 'sub_p1' });
    expect(holdsFreePlan(planOf('p1'))).toBe(false);
    expect(planOf('p2')).toMatchObject({ premiumFreePlan: results[1].freePlanId, isPro: true });
  });

  it('leaves the free plan beside credits bought once, which are given', async () => {
    store.set('Products/plus', product({ type: 'one_time', premiumType: 'credits', tierRank: 0, creditsGranted: 50, providerProductIds: { dodo: 'prod_plus' } }));
    const id = await given();
    await event('payment.succeeded', { payment_id: 'pay9', product_cart: [{ product_id: 'prod_plus' }] }, new Date(Date.now() + 60_000));
    expect(own()).toMatchObject({ premiumFreePlan: id, premiumType: 'gold', isPro: true });
    expect(told.grantCredits).toHaveBeenCalledTimes(1);
  });

  it('is not undone by a gift at the same moment, nor lost by one', async () => {
    const [, gave] = await Promise.all([event('subscription.active', active('sub_new'), new Date(Date.now() + 1000)), give()]);
    const plan = own();
    // Whichever came first, the payment holds the plan, and its subscription is on the record.
    expect(plan).toMatchObject({ providerSubscriptionId: 'sub_new', premiumType: 'plus' });
    expect(freePlanIdOf(plan)).toBeNull();
    if (gave.results[0].given) expect(recordOf(gave.results[0].freePlanId)).toMatchObject({ state: 'ended', endedWhy: 'paid' });
    else expect(gave.results[0].reason).toBe('renews');
  });
});

describe('late news from before the gift', () => {
  const before = () => new Date(Date.now() - 3_600_000);

  it('a payment made before it changes nothing, stops renewing, and the admins hear once', async () => {
    const id = await given();
    const plan = { ...own() };
    await event('subscription.active', active('sub_late'), before());
    expect(own()).toEqual(plan);
    expect(recordOf(id).state).toBe('running');
    expect(gateway.update).toHaveBeenCalledWith('sub_late', { cancel_at_next_billing_date: true });
    gateway.retrieve.mockResolvedValue({ status: 'active', cancel_at_next_billing_date: true });
    await event('subscription.renewed', active('sub_late'), before());
    await event('subscription.active', active('sub_late'), before());
    const alerts = told.notifyAdmins.mock.calls.filter(([type]) => type === 'admin_payment_check');
    expect(alerts).toHaveLength(1);
    expect(alerts[0][1].body).toMatch(/sub_late, will not renew\. Refund it/);
  });

  it('tells the admins to end one it could not stop', async () => {
    await given();
    gateway.update.mockRejectedValue(new Error('down'));
    await event('subscription.active', active('sub_late'), before());
    expect(told.notifyAdmins.mock.calls.find(([type]) => type === 'admin_payment_check')![1].body).toContain('End the subscription, sub_late, in Dodo');
  });

  it('the end, a failure or a hold of an older subscription leaves it alone, whenever they come', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ premiumCancelAtEnd: true }) });
    await given({ until: '2027-03-20' });
    const plan = { ...own() };
    for (const type of ['subscription.cancelled', 'subscription.expired', 'subscription.on_hold', 'subscription.failed']) {
      for (const data of [{ subscription_id: 'sub_old' }, {}]) {
        await event(type, data, new Date(Date.now() + 60_000));
        await event(type, data, before());
      }
    }
    await event('subscription.updated', { subscription_id: 'sub_old', cancel_at_next_billing_date: false }, new Date(Date.now() + 60_000));
    expect(own()).toEqual(plan);
  });

  it('the subscription it was given over says nothing new until it charges again', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ premiumCancelAtEnd: true }) });
    await given({ until: '2027-06-20' });
    const plan = { ...own() };
    await event('subscription.renewed', active('sub_old', '2027-01-20T10:00:00.000Z'), before());
    await event('subscription.active', active('sub_old', '2027-01-20T10:00:00.000Z'), new Date(Date.now() + 60_000));
    expect(own()).toEqual(plan);
    expect(told.notifyAdmins.mock.calls.filter(([type]) => type === 'admin_payment_check')).toEqual([]);
    // They let it renew after all, in the provider's portal: that is a payment.
    await event('subscription.renewed', active('sub_old', '2027-02-20T10:00:00.000Z'), new Date('2027-01-20T10:00:00Z'));
    expect(own()).toMatchObject({ providerSubscriptionId: 'sub_old', premiumType: 'plus' });
    expect(freePlanIdOf(own())).toBeNull();
  });

  it('a refund of an old payment does not end it', async () => {
    store.set('Transactions/t1', { userId: 'uid1', eventType: 'payment.succeeded', providerPaymentId: 'pay_old', premiumType: 'gold', productId: 'gold', status: 'succeeded' });
    await given();
    const plan = { ...own() };
    await event('refund.succeeded', { refund_id: 'r1', payment_id: 'pay_old', amount: 100, metadata: { userId: 'uid1', productId: 'gold' } }, new Date(Date.now() + 60_000));
    expect(own()).toEqual(plan);
    expect(refundEndsAccess(plan, { paymentId: 'pay_old' }, { userId: 'uid1', premiumType: 'gold' } as any)).toBe(false);
  });

  it('the end of an older subscription does not rewrite how a free plan ended', async () => {
    const id = await given();
    await call(adminEndFreePlan, { userId: 'rec1', freePlanId: id });
    await event('subscription.cancelled', { subscription_id: 'sub_old' }, new Date(Date.now() + 60_000));
    expect(own()).toMatchObject({ premiumStatus: 'expired', premiumFreePlan: id });
  });
});

describe('the daily scans', () => {
  it('end a free plan the first time after its day, with no grace, on both kinds of plan', async () => {
    const { results } = await give({ people: [null, 'p1'] });
    store.set('users/rec2', { uid: 'uid2', ...paid({ premiumExpiresAt: at('2027-01-30T18:00:00Z') }) });
    vi.setSystemTime(Date.parse('2027-01-30T18:29:00Z'));
    await scanExpiredEntitlements();
    expect(own()['isPro']).toBe(true);
    vi.setSystemTime(Date.parse('2027-01-31T02:30:00Z'));
    await scanExpiredEntitlements();
    for (const [i, plan] of [own(), planOf('p1')].entries()) {
      expect(plan).toMatchObject({ isPro: false, premiumStatus: 'expired', premiumFreePlan: results[i].freePlanId });
      expect(recordOf(results[i].freePlanId)).toMatchObject({ state: 'ended', endedWhy: 'ran-out' });
    }
    // A subscription still has its days of grace.
    expect(store.get('users/rec2')!['isPro']).toBe(true);
    vi.setSystemTime(Date.parse('2027-02-03T02:30:00Z'));
    await scanExpiredEntitlements();
    expect(store.get('users/rec2')!['isPro']).toBe(false);
  });

  it('leave a plan bought once alone, and send no trial reminder for a free plan', async () => {
    store.set('users/rec3', { isPro: true, premiumStatus: 'active', premiumType: 'gold' });
    await given({ until: '2026-12-31' });
    await scanTrialEndings();
    expect(told.sendPaymentEmail).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 900 * DAY);
    await scanExpiredEntitlements();
    expect(store.get('users/rec3')!['isPro']).toBe(true);
  });
});

describe('what does not apply to a free plan', () => {
  it('has no renewal to stop or change, no failed payment, and nothing for a deleted account to stop', async () => {
    await given();
    expect(await reasonOf(call(adminSetPlanRenewal, { userId: 'rec1', renews: false }))).toBe('failed-precondition');
    expect(await reasonOf(call(changePlanAtRenewal, { productId: 'plus' }, buyer))).toBe('failed-precondition');
    await markPastDue(fake.db.doc('users/rec1'), undefined, new Date(Date.now() + 60_000));
    expect(own()['premiumStatus']).toBe('active');
    expect(await subscriptionsOf('rec1', own())).toEqual([]);
  });
});

describe('reading a person\'s plans', () => {
  it('has a row for the account and each person, with what can be done', async () => {
    store.set('users/rec1/memberPlans/p1', paid({ premiumCancelAtEnd: true }));
    store.set('users/rec1/memberPlans/left', paid());
    store.set('users/rec1/memberPlans/over', { isPro: false, premiumStatus: 'expired' });
    const id = await given();
    const read = await call(adminReadPlans, { userId: 'rec1' });
    expect(read).toMatchObject({ today: '2026-12-30', lastDay: '2028-12-30', peopleFailed: false });
    expect(read.own).toMatchObject({ state: 'free', plan: 'Gold monthly', until: '2027-01-30', freePlanId: id, refusal: 'has-free-plan', renewal: 'none' });
    expect(read.people.map((p: any) => [p.planFor, p.state, p.renewal, p.refusal])).toEqual([
      ['p1', 'paid', 'stopped', null], ['p2', 'none', 'none', null], ['p3', 'none', 'none', 'not-needed'], ['left', 'paid', 'renews', 'not-listed'],
    ]);
    expect(read.people[0]).toMatchObject({ name: 'One', detail: 'Team A', paidUntil: '2027-01-20', plan: 'Plus monthly' });
    expect(read.people[2].notNeeded).toBe('Covered by the team plan');
    expect(read.products).toEqual([{ id: 'plus', name: 'Plus monthly', type: 'subscription', interval: 'month' }, { id: 'gold', name: 'Gold monthly', type: 'subscription', interval: 'month' }]);
    expect(JSON.stringify(read)).not.toContain('tester');
  });

  it('still shows the account when the app\'s list of people fails, and nobody missing is given a plan', async () => {
    hooks.PLAN_HOOKS = { peopleOf: async () => { throw new Error('app'); } };
    expect(await call(adminReadPlans, { userId: 'rec1' })).toMatchObject({ peopleFailed: true, people: [], own: { state: 'none' } });
    await expect(give({ people: ['p1'] })).rejects.toThrow();
    expect(planOf('p1')).toBeUndefined();
    expect(await reasonOf(call(adminReadPlans, { userId: 'nobody' }))).toBe('gone');
  });

  it('says a free plan ended, and until when paid days run under one', async () => {
    store.set('users/rec1', { uid: 'uid1', ...paid({ premiumCancelAtEnd: true }) });
    const id = await given({ until: '2027-03-20' });
    expect((await call(adminReadPlans, { userId: 'rec1' })).own).toMatchObject({ state: 'free', paidUntil: '2027-01-20' });
    vi.setSystemTime(Date.parse('2027-02-01T00:00:00Z'));
    await call(adminEndFreePlan, { userId: 'rec1', freePlanId: id });
    expect((await call(adminReadPlans, { userId: 'rec1' })).own).toMatchObject({ state: 'ended', endedFree: true, freePlanId: null, refusal: null });
  });
});

describe('the list of every free plan', () => {
  it('shows those that run, soonest end first, with who gave them and why', async () => {
    store.set('users/rec2', { uid: 'uid2', email: 'two@site.test' });
    await given({ until: '2027-06-30' });
    await given({ userId: 'rec2', until: '2027-01-15', note: '' });
    const { results } = await give({ people: ['p1'], until: '2027-02-15' });
    await call(adminEndFreePlan, { userId: 'rec1', planFor: 'p1', freePlanId: results[0].freePlanId });
    const running = await call(adminListFreePlans, {});
    expect(running.rows.map((r: any) => [r.userId, r.person, r.plan, r.note, r.givenBy])).toEqual([
      ['rec2', 'two@site.test', 'Gold monthly', '', 'Asha Admin'], ['rec1', 'Pat', 'Gold monthly', 'Early tester', 'Asha Admin'],
    ]);
    expect(running.next).toBeNull();
    const ended = await call(adminListFreePlans, { ended: true });
    expect(ended.rows).toMatchObject([{ userId: 'rec1', planFor: 'p1', forName: 'One', endedWhy: 'ended', endedAt: Date.now() }]);
  });

  it('goes on page by page, and takes no other path as the place to go on from', async () => {
    for (let i = 0; i < 53; i++) store.set(`users/u${i}/freePlans/f${i}`, { state: 'running', plan: 'Gold', from: new T(0), until: new T(i), planFor: null, forName: null });
    const first = await call(adminListFreePlans, {});
    expect(first.rows).toHaveLength(50);
    expect(first.next).toBe('users/u49/freePlans/f49');
    const second = await call(adminListFreePlans, { after: first.next });
    expect(second.rows.map((r: any) => r.userId)).toEqual(['u50', 'u51', 'u52']);
    expect(second.next).toBeNull();
    expect(await reasonOf(call(adminListFreePlans, { after: 'Settings/dodo-payments' }))).toBe('invalid-argument');
  });
});

describe('days', () => {
  it('end at the last moment of the day in the zone, across summer time', () => {
    expect(endOfDay('2027-03-28', 'Europe/Zurich').toISOString()).toBe('2027-03-28T21:59:59.999Z');
    expect(endOfDay('2027-12-31', 'UTC').toISOString()).toBe('2027-12-31T23:59:59.999Z');
    expect(endOfDay('2027-01-30', 'America/New_York').toISOString()).toBe('2027-01-31T04:59:59.999Z');
  });

  it('are today to two years ahead, by the zone\'s own calendar', () => {
    const now = new Date('2026-12-30T20:00:00Z'); // the 31st in Kolkata
    expect(dayIn('Asia/Kolkata', now)).toBe('2026-12-31');
    expect(endDayProblem('2026-12-30', 'Asia/Kolkata', now)).toBe('past-date');
    expect(endDayProblem('2026-12-31', 'Asia/Kolkata', now)).toBeNull();
    expect(endDayProblem('2028-12-31', 'Asia/Kolkata', now)).toBeNull();
    expect(endDayProblem('2028-12-31', 'UTC', now)).toBe('too-far');
    expect(lastDayAllowed('2028-02-29')).toBe('2030-02-28');
  });
});
