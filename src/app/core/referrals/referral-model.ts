/** Referrals as screens read them: the settings anyone may see, and a person's own page. */
import type { FirebaseTime } from './referral-time';
import { toDate } from './referral-time';

export interface ReferralRule {
    id: string;
    kind: string;
    /** In English. A project's screens can say it in the person's language by `kind`. */
    label: string;
    unit: string;
    amount: number;
    who: 'inviter' | 'friend' | 'both';
    when: 'every' | 'at';
    /** Friends needed; 0 for a reward given for every friend. */
    at: number;
}

export interface ReferralSettings {
    enabled: boolean;
    askAtSignUp: boolean;
    lateDays: number;
    countsAt: 'project' | 'sign-up';
    rules: ReferralRule[];
}

export interface MyReward {
    id: string;
    kind: string;
    label: string;
    unit: string;
    amount: number;
    side: 'inviter' | 'friend';
    status: 'on-its-way' | 'given';
    at: Date | null;
}

/** A person's own referrals. It says how many friends joined, never who. */
export interface MyReferrals {
    /** '' until they first ask for their code. */
    code: string;
    joined: number;
    counted: number;
    /** They came through someone, so they cannot add a code. */
    invited: boolean;
    rewards: MyReward[];
    /** Given so far, by kind: how many times, and the amounts added up. */
    totals: Record<string, { count: number; amount: number }>;
    /** Rules at a number of friends already given, by rule id. */
    reached: Record<string, boolean>;
}

/** The next reward for a number of friends, and how many friends are still to go. */
export interface NextReward {
    rule: ReferralRule;
    friendsToGo: number;
}

export const NO_SETTINGS: ReferralSettings = { enabled: false, askAtSignUp: false, lateDays: 0, countsAt: 'sign-up', rules: [] };
export const NO_REFERRALS: MyReferrals = { code: '', joined: 0, counted: 0, invited: false, rewards: [], totals: {}, reached: {} };

type Data = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const list = (value: unknown): Data[] => (Array.isArray(value) ? value.filter((v): v is Data => !!v && typeof v === 'object') : []);

export function toReferralSettings(data: Data | undefined): ReferralSettings {
    if (!data) return NO_SETTINGS;
    return {
        enabled: data['enabled'] === true,
        askAtSignUp: data['askAtSignUp'] !== false,
        lateDays: typeof data['lateDays'] === 'number' ? count(data['lateDays']) : 7,
        countsAt: data['countsAt'] === 'project' ? 'project' : 'sign-up',
        rules: list(data['rules']).map((rule) => ({
            id: text(rule['id']),
            kind: text(rule['kind']),
            label: text(rule['label']),
            unit: text(rule['unit']),
            amount: count(rule['amount']),
            who: rule['who'] === 'friend' || rule['who'] === 'both' ? rule['who'] : 'inviter',
            when: rule['when'] === 'at' ? 'at' : 'every',
            at: count(rule['at']),
        })),
    };
}

export function toMyReferrals(data: Data | undefined): MyReferrals {
    if (!data) return NO_REFERRALS;
    return {
        code: text(data['code']),
        joined: count(data['joined']),
        counted: count(data['counted']),
        invited: data['invited'] === true,
        rewards: list(data['rewards']).map((reward) => ({
            id: text(reward['id']),
            kind: text(reward['kind']),
            label: text(reward['label']),
            unit: text(reward['unit']),
            amount: count(reward['amount']),
            side: reward['side'] === 'friend' ? 'friend' : 'inviter',
            status: reward['status'] === 'given' ? 'given' : 'on-its-way',
            at: toDate(reward['at'] as FirebaseTime),
        })),
        totals: (data['totals'] ?? {}) as MyReferrals['totals'],
        reached: (data['reached'] ?? {}) as MyReferrals['reached'],
    };
}

/**
 * The reward for a number of friends this person reaches next. One whose number they already
 * passed (the admin added or lowered it since) comes with their next friend, as the server gives it.
 */
export function nextReward(rules: readonly ReferralRule[], mine: Pick<MyReferrals, 'counted' | 'reached'>): NextReward | null {
    const open = rules
        .filter((rule) => rule.when === 'at' && rule.who !== 'friend' && !mine.reached[rule.id])
        .map((rule) => ({ rule, friendsToGo: Math.max(1, rule.at - mine.counted) }));
    return open.sort((a, b) => a.friendsToGo - b.friendsToGo)[0] ?? null;
}

/** Until when a person can still add a code; null when they cannot, or no longer. */
export function codeAllowedUntil(settings: ReferralSettings, mine: Pick<MyReferrals, 'invited'>, joined: Date | null, now = Date.now()): Date | null {
    if (!settings.enabled || !settings.lateDays || mine.invited || !joined) return null;
    const until = joined.getTime() + settings.lateDays * 24 * 60 * 60 * 1000;
    return until > now ? new Date(until) : null;
}
