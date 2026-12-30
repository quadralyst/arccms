/**
 * Referrals: people invite people with a code or a link, and the rules an admin sets give
 * rewards (docs/app/referrals.html). Everything here is written by functions only.
 *
 *   Settings/referrals        the admin's switch, settings and rules; public to read
 *   referral_codes/{CODE}     whose code it is; closed
 *   referral_people/{id}      one person's own code, counts and rewards; theirs to read
 *   referrals/{new person}    who invited them: the id makes a second inviter impossible; admins
 *   referral_rewards/{id}     one reward, its id worked out from what earned it; admins
 *   referral_seen/{hash}      a scrambled phone number or email an account has or had; closed (SeenDoc)
 */
import type { Timestamp, Transaction } from 'firebase-admin/firestore';

export const REFERRAL_SETTINGS = 'referrals';
export const REFERRAL_CODES = 'referral_codes';
export const REFERRAL_PEOPLE = 'referral_people';
export const REFERRALS = 'referrals';
export const REFERRAL_REWARDS = 'referral_rewards';
export const REFERRAL_SEEN = 'referral_seen';

export type ReferralSide = 'inviter' | 'friend';

/** One text, or one for each admin language: `{ en: 'Free days', hi: '...' }`. */
export type ReferralWords = string | Readonly<Record<string, string>>;

/** A reward as the project's `grant` gets it. */
export interface ReferralReward {
    /** The same on every try of this reward: what makes work outside the transaction safe to repeat. */
    id: string;
    kind: string;
    /** Who gets it: their `users` record id (the `arccms_uid` claim). */
    userDocId: string;
    side: ReferralSide;
    /** How much, in the kind's unit; 0 for a kind without one. */
    amount: number;
}

/** A kind of reward the project can give. */
export interface ReferralKind {
    /** Lower case letters, digits and -, such as `free-days`. Kept with every reward: never change it. */
    id: string;
    label: ReferralWords;
    /** What the amount counts, such as `days`. Leave out for a reward without an amount. */
    unit?: ReferralWords;
    /** The most an admin may give at once (1000 unless set). */
    maxAmount?: number;
    /**
     * Give it. Write through `tx` and the gift and its record are saved together, exactly once.
     * Read before you write, as in any transaction. It can run again (the database was busy, or
     * an earlier try failed), so anything done outside `tx` must be safe to repeat for the same
     * `reward.id`. Throw to have it tried again.
     */
    grant(reward: ReferralReward, tx: Transaction): void | Promise<void>;
}

/** What a project puts in functions/src/custom/referrals.ts. */
export interface ReferralHooks {
    kinds?: readonly ReferralKind[];
    /**
     * When the project itself calls `countReferral()`, in words an admin reads after "A friend
     * counts when", such as "they place their first order". Without it a friend counts at sign-up.
     */
    countsWhen?: ReferralWords;
    /**
     * Whether this person has already done it, such as placed their first order. Asked when a
     * code is added to an account, since the project may have called `countReferral()` before
     * the code was there. Without it, someone who did it first and added the code later never
     * counts. Throw when you cannot tell: the person is asked to try again.
     */
    alreadyCounts?(userDocId: string): boolean | Promise<boolean>;
}

export interface ReferralRule {
    id: string;
    kind: string;
    /** The kind's label, or for `tell-admin` what to send. In English; a project translates by `kind`. */
    label: string;
    unit: string;
    amount: number;
    who: ReferralSide | 'both';
    /** For every friend who counts, or once, when `at` friends have counted. */
    when: 'every' | 'at';
    at: number;
}

export interface ReferralSettings {
    enabled: boolean;
    /** Show the code box on the sign-up page to people who came without a link. */
    askAtSignUp: boolean;
    /** Days after sign-up in which a code can still be added; 0 hides the box. */
    lateDays: number;
    countsAt: 'project' | 'sign-up';
    rules: ReferralRule[];
}

/** `pending`: not given yet. `to-send`: an admin gives it by hand. `failed`: tried, will be tried again. */
export type RewardStatus = 'pending' | 'to-send' | 'given' | 'failed' | 'cancelled';

export interface RewardDoc {
    person: string;
    side: ReferralSide;
    ruleId: string;
    kind: string;
    label: string;
    unit: string;
    amount: number;
    /** Friends needed, for a reward given once; 0 for one given for every friend. */
    at: number;
    /** The referral that earned it: the new person's record id. */
    referral: string;
    status: RewardStatus;
    attempts: number;
    error?: string;
    /** When the scheduled task looks at it; gone once there is nothing left to try. */
    nextTryAt?: Timestamp;
    createdAt: Timestamp;
    givenAt?: Timestamp;
}

export interface ReferralDoc {
    /** The inviter's record id; '' once their account is deleted. */
    inviter: string;
    code: string;
    status: 'joined' | 'counted' | 'cancelled';
    joinedAt: Timestamp;
    countedAt?: Timestamp;
    cancelledAt?: Timestamp;
    cancelledBy?: string;
    /** Counts at sign-up, and has not yet: the scheduled task finishes it. */
    countNow?: boolean;
    /** The new person's account was deleted after they counted. */
    gone?: boolean;
    /**
     * This inviter already had this person, whose account an admin then deleted: they are in
     * the inviter's numbers once, and earn the inviter nothing more.
     */
    again?: boolean;
}

/** One phone number or email that was used. */
export interface SeenDoc {
    /** The record that used it first; '' when it is new again, as an admin deleted that account. */
    by: string;
    at: Timestamp;
    /** Who was already credited for this person, so nobody is for the same one twice. */
    creditedTo?: string[];
}

/** A reward as the person sees it. It never says which friend earned it. */
export interface PersonReward {
    id: string;
    kind: string;
    label: string;
    unit: string;
    amount: number;
    side: ReferralSide;
    status: 'on-its-way' | 'given';
    at: Timestamp;
}

export interface PersonDoc {
    code?: string;
    /** Friends who joined, whether or not they count yet. */
    joined?: number;
    /** Friends who count. */
    counted?: number;
    /** This person came through someone. */
    invited?: boolean;
    /** Rules at a number of friends this person has been given, by rule id. */
    reached?: Record<string, true>;
    /** Newest first, at most MAX_PERSON_REWARDS. */
    rewards?: PersonReward[];
    /** What was given so far, by kind: how many times, and the amounts added up. */
    totals?: Record<string, { count: number; amount: number }>;
}

export const MAX_PERSON_REWARDS = 100;
