/**
 * Admin callables for free plans (freePlans.ts, docs/features/entitlements.html#free-plans):
 * read a person's plans, give a plan without a payment, change its end date, end it, and
 * list every free plan. Admins only; everything is checked here, whatever the page sent.
 *
 * Nothing here is a payment: no Transactions entry, no buyer counted, no credits, no receipt.
 */
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { Timestamp, type DocumentReference, type DocumentSnapshot } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { requireAdmin } from '../search/auth.js';
import { refuse } from '../auth/refusal.js';
import { USER_RECORD_CLAIM } from '../users/claims.js';
import { siteTimeZone } from '../app-kit/siteTimeZone.js';
import { PLAN_HOOKS } from '../custom/plans.js';
import { cleanPlanFor, MEMBER_PLANS, memberPlanRef, type PlanPerson } from './memberPlans.js';
import {
  endFreePlan, FREE_PLAN_NOTES, FREE_PLANS, freePlanIdOf, freePlanNoteRef, freePlanRef, givenFields, holdsFreePlan,
  type FreePlanActor, type FreePlanEnd, type FreePlanNote, type FreePlanRecord,
} from './freePlans.js';
import { dayIn, endDayProblem, endOfDay, lastDayAllowed } from './freePlanDates.js';
import { subscriptionIsOver } from './stopRenewal.js';
import type { ProductDoc } from './types.js';

type Fields = Record<string, unknown>;
type Product = ProductDoc & { id: string };

/** The most people one press may give a plan to, and the longest private note. */
const MAX_PEOPLE = 50;
const MAX_NOTE = 500;
/** Free plans on one page of the list. */
const PAGE = 50;

/** Why a person is given no free plan now. */
export type GiveRefusal =
  | 'renews' | 'past-due' | 'on-hold' | 'lifetime' | 'has-free-plan' | 'before-paid-end'
  | 'not-listed' | 'not-needed' | 'gone' | 'gateway' | 'failed';

/** How the subscription of a plan stands; `on-hold` is one whose plan has closed, which could still charge. */
export type RenewalState = 'none' | 'renews' | 'stopped' | 'past-due' | 'on-hold';

const isDate = (value: unknown): value is Timestamp => value instanceof Timestamp;
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function renewalOf(plan: Fields | undefined): RenewalState {
  if (!text(plan?.['providerSubscriptionId'])) return 'none';
  if (plan?.['premiumCancelAtEnd'] === true) return 'stopped';
  if (plan?.['isPro'] !== true) return 'on-hold';
  return plan['premiumStatus'] === 'past_due' ? 'past-due' : 'renews';
}

/** Until when what this person paid for runs, when that is still ahead: a free plan never cuts it short. */
export function paidUntilOf(plan: Fields | undefined, now: number): Timestamp | null {
  const until = plan?.['premiumExpiresAt'];
  if (!isDate(until) || until.toMillis() <= now || freePlanIdOf(plan)) return null;
  // One cancelled in the provider's portal may have paid days left, which an app can honour.
  return plan?.['isPro'] === true || plan?.['premiumStatus'] === 'cancelled' ? until : null;
}

/** Why nobody can give a free plan over this one, or null. */
export function giveRefusal(plan: Fields | undefined): GiveRefusal | null {
  if (holdsFreePlan(plan)) return 'has-free-plan';
  const renewal = renewalOf(plan);
  // Its id would be gone from the record, and the person charged with no way to stop it.
  if (renewal === 'renews' || renewal === 'past-due') return renewal;
  // Bought once, for good: a plan with an end would take it away.
  if (plan?.['isPro'] === true && !isDate(plan['premiumExpiresAt'])) return 'lifetime';
  return null;
}

/** The product, when it is on sale and gives a plan. */
function giveable(product: Product | null): product is Product {
  return !!product && product.active === true && (product.type === 'subscription' || product.type === 'one_time') && !!text(product.premiumType);
}

const isId = (id: unknown): id is string => typeof id === 'string' && !!id && id.length <= 200 && !id.includes('/') && id !== '.' && id !== '..';

function readUserId(request: CallableRequest): string {
  const userId = request.data?.userId;
  if (!isId(userId)) throw new HttpsError('invalid-argument', 'userId is the id of a record in users.');
  return userId;
}

/** `planFor` from a request: a person's id, or null for the account itself. */
function readPlanFor(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const planFor = cleanPlanFor(value);
  if (!planFor) throw new HttpsError('invalid-argument', 'planFor is not a valid id.');
  return planFor;
}

/** The admin who asked, by the name on their record. */
async function actorOf(request: CallableRequest): Promise<FreePlanActor> {
  const token = request.auth!.token as Fields;
  const id = token[USER_RECORD_CLAIM];
  const record = isId(id) ? (await db.collection('users').doc(id).get()).data() : undefined;
  return { uid: request.auth!.uid, name: text(record?.['name']) || text(record?.['email']) || text(token['name']) || text(token['email']) };
}

/** The people the app says this account looks after; none without the hook. */
async function peopleOf(userId: string): Promise<PlanPerson[]> {
  const named = PLAN_HOOKS.peopleOf ? await PLAN_HOOKS.peopleOf({ userId }) : [];
  const people = new Map<string, PlanPerson>();
  for (const person of Array.isArray(named) ? named : []) {
    const id = cleanPlanFor(person?.id);
    if (!id) {
      logger.warn('PLAN_HOOKS.peopleOf named someone with an id that cannot hold a plan', { userId });
      continue;
    }
    if (!people.has(id)) people.set(id, { id, name: text(person.name) || id, detail: text(person.detail), noFreePlan: text(person.noFreePlan) });
  }
  return [...people.values()];
}

async function loadProducts(): Promise<Product[]> {
  const snap = await db.collection('Products').get();
  return snap.docs.map((doc) => ({ ...(doc.data() as ProductDoc), id: doc.id }));
}

/** One plan as the admin's page shows it. Days are in the site's time zone. */
interface PlanRow {
  /** null: the account itself. */
  planFor: string | null;
  name: string;
  detail: string;
  /** false: someone with a plan whom the app does not name, or not any more. */
  listed: boolean;
  state: 'none' | 'free' | 'paid' | 'ended';
  plan: string;
  /** The last day of the plan as it stands, or null when it has none. */
  until: string | null;
  renewal: RenewalState;
  freePlanId: string | null;
  /** What ended was a free plan. */
  endedFree: boolean;
  /** The day what they paid for runs to: a free plan must end later. */
  paidUntil: string | null;
  refusal: GiveRefusal | null;
  /** The app's reason why they need none. */
  notNeeded: string;
}

function planRow(who: Pick<PlanRow, 'planFor' | 'name' | 'detail' | 'listed' | 'notNeeded'>, plan: Fields | undefined, products: Map<string, Product>, zone: string, paidUntil: Timestamp | null): PlanRow {
  const running = plan?.['isPro'] === true;
  const free = freePlanIdOf(plan);
  const until = plan?.['premiumExpiresAt'];
  const product = products.get(text(plan?.['premiumProductId']));
  const state = running ? (free ? 'free' : 'paid') : text(plan?.['premiumStatus']) ? 'ended' : 'none';
  return {
    ...who,
    state,
    plan: text(product?.name) || text(plan?.['premiumTierLabel']) || text(plan?.['premiumType']),
    until: isDate(until) && state !== 'none' ? dayIn(zone, new Date(until.toMillis())) : null,
    renewal: renewalOf(plan),
    freePlanId: running ? free : null,
    endedFree: !running && free !== null,
    paidUntil: paidUntil ? dayIn(zone, new Date(paidUntil.toMillis())) : null,
    refusal: !who.listed ? 'not-listed' : who.notNeeded ? 'not-needed' : giveRefusal(plan),
  };
}

/**
 * Callable, admins only: the plans of the account `userId` and of the people it looks after,
 * with what may be given. `peopleFailed` when the app could not name them.
 */
export const adminReadPlans = onCall(async (request) => {
  await requireAdmin(request);
  const userId = readUserId(request);
  const userRef = db.collection('users').doc(userId);
  let peopleFailed = false;
  const [user, held, products, people, zone] = await Promise.all([
    userRef.get(),
    userRef.collection(MEMBER_PLANS).get(),
    loadProducts(),
    peopleOf(userId).catch((error: unknown) => {
      logger.error('PLAN_HOOKS.peopleOf failed', { userId, error });
      peopleFailed = true;
      return [] as PlanPerson[];
    }),
    siteTimeZone(),
  ]);
  if (!user.exists) throw new HttpsError('not-found', 'No such person.', { reason: 'gone' });

  const now = Date.now();
  const byId = new Map(products.map((product) => [product.id, product]));
  const plans = new Map(held.docs.map((doc) => [doc.id, doc.data() as Fields]));
  // A free plan given over paid days may not end before them, so its row says until when they run.
  const paid = async (planRef: DocumentReference, plan: Fields | undefined): Promise<Timestamp | null> => {
    const free = holdsFreePlan(plan) ? freePlanIdOf(plan) : null;
    if (!free) return paidUntilOf(plan, now);
    const until = (await freePlanRef(planRef, free).get()).data()?.['paidUntil'];
    return isDate(until) && until.toMillis() > now ? until : null;
  };
  const row = async (who: Pick<PlanRow, 'planFor' | 'name' | 'detail' | 'listed' | 'notNeeded'>, plan: Fields | undefined) =>
    planRow(who, plan, byId, zone, await paid(who.planFor ? memberPlanRef(userRef, who.planFor) : userRef, plan));

  const listed = new Set(people.map((person) => person.id));
  // Someone the app no longer names may still have a plan that runs, or a subscription that charges.
  const others = [...plans].filter(([id, plan]) => !listed.has(id) && (plan['isPro'] === true || !['none', 'stopped'].includes(renewalOf(plan))));
  const today = dayIn(zone, new Date(now));
  return {
    own: await row({ planFor: null, name: '', detail: '', listed: true, notNeeded: text(PLAN_HOOKS.noOwnFreePlan) }, user.data()),
    people: await Promise.all([
      ...people.map((p) => row({ planFor: p.id, name: p.name, detail: p.detail ?? '', listed: true, notNeeded: p.noFreePlan ?? '' }, plans.get(p.id))),
      ...others.map(([id, plan]) => row({ planFor: id, name: id, detail: '', listed: false, notNeeded: '' }, plan)),
    ]),
    peopleFailed,
    products: products.filter(giveable)
      .sort((a, b) => (a.tierRank ?? 0) - (b.tierRank ?? 0) || a.name.localeCompare(b.name))
      .map((product) => ({ id: product.id, name: product.name || product.premiumType, type: product.type, interval: product.type === 'subscription' ? product.interval ?? null : null })),
    today,
    lastDay: lastDayAllowed(today),
  };
});

/** Throws a refusal the page can say, for an end day that will not do. */
function requireEndDay(day: unknown, zone: string): Timestamp {
  const problem = endDayProblem(day, zone, new Date());
  if (problem) throw refuse('invalid-argument', problem, 'The end date must be a day from today to two years ahead.');
  return Timestamp.fromDate(endOfDay(day as string, zone));
}

/** What became of one person when a plan was given. */
interface GiveResult {
  planFor: string | null;
  given: boolean;
  freePlanId?: string;
  reason?: GiveRefusal;
}

class Refused extends Error {
  constructor(readonly reason: GiveRefusal) { super(reason); }
}

/** Gives the plan to one person, or throws Refused. */
async function giveOne(userRef: DocumentReference, person: PlanPerson | null, product: Product, until: Timestamp, note: string, by: FreePlanActor): Promise<string> {
  if (person ? person.noFreePlan : text(PLAN_HOOKS.noOwnFreePlan)) throw new Refused('not-needed');
  const planRef = person ? memberPlanRef(userRef, person.id) : userRef;
  // A subscription left on a plan that has closed could still charge: the gateway knows.
  const before = (await planRef.get()).data();
  let over = '';
  if (renewalOf(before) === 'on-hold') {
    over = text(before?.['providerSubscriptionId']);
    const ended = await subscriptionIsOver(over).catch((error: unknown) => {
      logger.error('Could not ask the payment provider about a subscription', { subscriptionId: over, error });
      throw new Refused('gateway');
    });
    if (!ended) throw new Refused('on-hold');
  }

  const id = userRef.collection(FREE_PLANS).doc().id;
  await db.runTransaction(async (tx) => {
    const user = await tx.get(userRef);
    if (!user.exists) throw new Refused('gone');
    const current = (person ? (await tx.get(planRef)).data() : user.data()) as Fields | undefined;
    const refusal = giveRefusal(current);
    if (refusal) throw new Refused(refusal);
    const subscriptionId = text(current?.['providerSubscriptionId']);
    if (renewalOf(current) === 'on-hold' && subscriptionId !== over) throw new Refused('on-hold');
    const now = Timestamp.now();
    const paidUntil = paidUntilOf(current, now.toMillis());
    if (paidUntil && until.toMillis() <= paidUntil.toMillis()) throw new Refused('before-paid-end');

    tx.set(planRef, {
      ...givenFields(product, id, until, now, current ?? {}),
      ...(person ? { planFor: person.id, uid: user.data()?.['uid'] ?? null } : {}),
    }, { merge: true });
    const record: FreePlanRecord = {
      planFor: person?.id ?? null, forName: person?.name ?? null,
      productId: product.id, plan: product.name || product.premiumType, premiumType: product.premiumType,
      from: now, until, state: 'running', changes: [],
      ...(paidUntil ? { paidUntil } : {}),
    };
    const secret: FreePlanNote = {
      note, givenBy: by, changes: [],
      ...(subscriptionId ? { replacedSubscriptionId: subscriptionId } : {}),
      ...(subscriptionId && isDate(current?.['premiumExpiresAt']) ? { replacedPaidUntil: current['premiumExpiresAt'] } : {}),
    };
    tx.create(freePlanRef(planRef, id), record);
    tx.create(freePlanNoteRef(planRef, id), secret);
  });
  return id;
}

/**
 * Callable, admins only: give the plan of a product, without a payment, to the account
 * `userId` and people it looks after (`people`: null for the account itself, else a `planFor`),
 * until the end of the day `until` in the site's time zone, with a private `note`.
 * Each person is given it on their own: `results` says who was, and why anyone was not.
 */
export const adminGiveFreePlan = onCall(async (request) => {
  await requireAdmin(request);
  const userId = readUserId(request);
  const { people: asked, productId, until: day, note: said } = request.data ?? {};
  if (!Array.isArray(asked) || !asked.length || asked.length > MAX_PEOPLE) throw new HttpsError('invalid-argument', 'people is a list of who gets the plan.');
  const wanted = [...new Set(asked.map(readPlanFor))];
  if (said !== undefined && said !== null && typeof said !== 'string') throw new HttpsError('invalid-argument', 'note must be text.');
  const note = text(said).slice(0, MAX_NOTE);
  if (!isId(productId)) throw new HttpsError('invalid-argument', 'productId must be a product.');
  const until = requireEndDay(day, await siteTimeZone());

  const [found, by, listed] = await Promise.all([
    db.collection('Products').doc(productId).get(),
    actorOf(request),
    wanted.some((planFor) => planFor !== null) ? peopleOf(userId) : Promise.resolve([]),
  ]);
  const product = found.exists ? { ...(found.data() as ProductDoc), id: found.id } : null;
  if (!giveable(product)) throw refuse('failed-precondition', 'no-product', 'This product cannot be given.');

  const userRef = db.collection('users').doc(userId);
  const results: GiveResult[] = [];
  for (const planFor of wanted) {
    try {
      const person = planFor ? listed.find((p) => p.id === planFor) : null;
      if (person === undefined) throw new Refused('not-listed');
      results.push({ planFor, given: true, freePlanId: await giveOne(userRef, person, product, until, note, by) });
    } catch (error) {
      // An unknown failure after someone was given the plan must not hide that they were.
      if (!(error instanceof Refused) && !results.some((r) => r.given)) throw error;
      if (!(error instanceof Refused)) logger.error('A free plan could not be given', { userId, planFor, error });
      results.push({ planFor, given: false, reason: error instanceof Refused ? error.reason : 'failed' });
    }
  }
  const given = results.filter((r) => r.given);
  if (given.length) logger.info('Free plan given', { userId, productId, people: given.map((r) => r.planFor), by: by.uid });
  return { results };
});

/** The free plan a request is about, by the plan document it is on. */
function readFreePlan(request: CallableRequest): { planRef: DocumentReference; freePlanId: string } {
  const userRef = db.collection('users').doc(readUserId(request));
  const planFor = readPlanFor(request.data?.planFor);
  const freePlanId = request.data?.freePlanId;
  if (!isId(freePlanId)) throw new HttpsError('invalid-argument', 'freePlanId is the id of a free plan.');
  return { planRef: planFor ? memberPlanRef(userRef, planFor) : userRef, freePlanId };
}

const notRunning = () => refuse('failed-precondition', 'not-running', 'This free plan is not running any more.');

/** Callable, admins only: the free plan `freePlanId` ends at the end of the day `until` instead. */
export const adminSetFreePlanEnd = onCall(async (request) => {
  await requireAdmin(request);
  const { planRef, freePlanId } = readFreePlan(request);
  const until = requireEndDay(request.data?.until, await siteTimeZone());
  const by = await actorOf(request);
  await db.runTransaction(async (tx) => {
    const recordRef = freePlanRef(planRef, freePlanId);
    const noteRef = freePlanNoteRef(planRef, freePlanId);
    const plan = (await tx.get(planRef)).data() as Fields | undefined;
    const record = (await tx.get(recordRef)).data() as FreePlanRecord | undefined;
    const secret = (await tx.get(noteRef)).data() as FreePlanNote | undefined;
    if (!record || !holdsFreePlan(plan) || freePlanIdOf(plan) !== freePlanId) throw notRunning();
    if (record.until.toMillis() === until.toMillis()) return;
    requirePaidDays(record, until);
    const now = Timestamp.now();
    tx.set(planRef, { premiumExpiresAt: until, modifiedAt: now }, { merge: true });
    tx.set(recordRef, { until, changes: [...(record.changes ?? []), { at: now, from: record.until, to: until }] }, { merge: true });
    tx.set(noteRef, { changes: [...(secret?.changes ?? []), { at: now, by, to: until }] }, { merge: true });
  });
  logger.info('Free plan end changed', { plan: planRef.path, freePlanId, by: by.uid });
  return { until: request.data.until };
});

/** A free plan given over paid days never ends before them. */
function requirePaidDays(record: FreePlanRecord | undefined, until: Timestamp): void {
  if (isDate(record?.paidUntil) && until.toMillis() < record.paidUntil.toMillis()) {
    throw refuse('failed-precondition', 'before-paid-end', 'They have paid for days after that.');
  }
}

/** Callable, admins only: the free plan `freePlanId` ends now. */
export const adminEndFreePlan = onCall(async (request) => {
  await requireAdmin(request);
  const { planRef, freePlanId } = readFreePlan(request);
  requirePaidDays((await freePlanRef(planRef, freePlanId).get()).data() as FreePlanRecord | undefined, Timestamp.now());
  const by = await actorOf(request);
  if (!(await endFreePlan(planRef, freePlanId, 'ended', by))) throw notRunning();
  logger.info('Free plan ended', { plan: planRef.path, freePlanId, by: by.uid });
  return { ended: true };
});

/** One free plan on the Free plans page. Times in epoch ms. */
export interface FreePlanListRow {
  freePlanId: string;
  userId: string;
  person: string;
  planFor: string | null;
  forName: string | null;
  plan: string;
  from: number;
  until: number;
  note: string;
  givenBy: string;
  endedAt: number | null;
  endedWhy: FreePlanEnd | null;
}

const LIST_PATH = new RegExp(`^users/[^/]+/${FREE_PLANS}/[^/]+$`);

/**
 * Callable, admins only: the free plans that run, soonest end first, or with `ended: true`
 * those that ended, newest first. `next`, when there are more, is the `after` of the next page.
 */
export const adminListFreePlans = onCall(async (request) => {
  await requireAdmin(request);
  const ended = request.data?.ended === true;
  const after = request.data?.after;
  if (after !== undefined && after !== null && !(typeof after === 'string' && LIST_PATH.test(after))) throw new HttpsError('invalid-argument', 'after is what next said.');

  const all = db.collectionGroup(FREE_PLANS);
  let query = ended
    ? all.where('state', '==', 'ended').orderBy('endedAt', 'desc')
    : all.where('state', '==', 'running').orderBy('until', 'asc');
  if (after) {
    const last = await db.doc(after).get();
    if (last.exists) query = query.startAfter(last);
  }
  const snap = await query.limit(PAGE + 1).get().catch((error: { code?: unknown }) => {
    // Code 9: the index is not there yet (firestore.indexes.json comes with a deploy).
    if (error?.code === 9) throw refuse('failed-precondition', 'index-needed', 'This list needs a database index.');
    throw error;
  });
  const docs = snap.docs.slice(0, PAGE);
  const accounts = new Map(docs.map((doc) => [accountOfRecord(doc.ref).path, accountOfRecord(doc.ref)]));
  const [users, notes] = docs.length
    ? await Promise.all([
      db.getAll(...accounts.values()),
      db.getAll(...docs.map((doc) => accountOfRecord(doc.ref).collection(FREE_PLAN_NOTES).doc(doc.id))),
    ])
    : [[], []] as DocumentSnapshot[][];
  const byPath = new Map(users.map((user) => [user.ref.path, user.data() as Fields | undefined]));

  const rows = docs.map((doc, i): FreePlanListRow => {
    const record = doc.data() as FreePlanRecord;
    const account = accountOfRecord(doc.ref);
    const user = byPath.get(account.path);
    const secret = notes[i]?.data() as FreePlanNote | undefined;
    return {
      freePlanId: doc.id,
      userId: account.id,
      person: text(user?.['name']) || text(user?.['email']) || text(user?.['phone']) || text(user?.['username']),
      planFor: record.planFor ?? null,
      forName: record.forName ?? null,
      plan: record.plan,
      from: record.from.toMillis(),
      until: record.until.toMillis(),
      note: secret?.note ?? '',
      givenBy: secret?.givenBy?.name ?? '',
      endedAt: record.endedAt?.toMillis() ?? null,
      endedWhy: record.endedWhy ?? null,
    };
  });
  return { rows, next: snap.docs.length > PAGE ? docs[docs.length - 1].ref.path : null };
});

/** The account a free plan's record is under. */
const accountOfRecord = (ref: DocumentReference): DocumentReference => ref.parent.parent!;
