import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import {
    collection, doc, Firestore, getDoc, getDocs, limit, orderBy, query, QueryConstraint, QueryDocumentSnapshot, startAfter, where,
} from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../../core/config/arc-functions';
import { toMyReferrals, toReferralSettings, type MyReferrals, type ReferralRule, type ReferralSettings } from '../../../core/referrals/referral-model';
import { toDate, type FirebaseTime } from '../../../core/referrals/referral-time';

/**
 * What Admin, Referrals reads and asks for (docs/features/referrals.html). Admins read the
 * collections directly (firestore.rules); every change goes through a function.
 */

export const PAGE_SIZE = 25;
/** How many of one person's friends and rewards, and of what needs an admin, show at first and with each "Load more". */
export const DETAIL_SIZE = 50;
/** The built-in kind: an admin sends it and marks it as sent (functions/src/referrals/kinds.ts). */
export const TELL_ADMIN = 'tell-admin';
export const MAX_RULES = 20;
export const MAX_FRIENDS = 1000;
export const MAX_LATE_DAYS = 90;

/** A text as a project wrote it: one, or one for each admin language. */
export type Words = string | Record<string, string> | null;

export interface RewardKind {
    id: string;
    label: Words;
    unit: Words;
    maxAmount: number;
}

/** The newest rows of a list, and whether there are more. */
export interface Newest<T> {
    rows: T[];
    more: boolean;
}

export interface ReferralSetup {
    /** Whether a new email account proves its address first; without it one person can make many. */
    emailProved: boolean;
    kinds: RewardKind[];
    /** When the project says a friend counts, or null when it never does. */
    countsWhen: Words;
}

export interface InviterRow extends MyReferrals {
    id: string;
    name: string;
}

export interface FriendRow {
    id: string;
    name: string;
    status: 'joined' | 'counted' | 'cancelled';
    joinedAt: Date | null;
    countedAt: Date | null;
    /** Signed up again after an admin deleted their account: in this inviter's numbers once. */
    again: boolean;
}

export interface RewardRow {
    id: string;
    person: string;
    name: string;
    kind: string;
    label: string;
    unit: string;
    amount: number;
    side: 'inviter' | 'friend';
    at: number;
    status: 'pending' | 'to-send' | 'given' | 'failed' | 'cancelled';
    error: string;
    /** The server tries a failed reward again by itself; after the last try it waits for an admin. */
    triesAgain: boolean;
    createdAt: Date | null;
}

export function wordsFor(words: Words, lang: string): string {
    if (!words) return '';
    return typeof words === 'string' ? words : (words[lang] ?? words['en'] ?? Object.values(words)[0] ?? '');
}

type RuleField = 'amount' | 'at' | 'label' | 'kind';

const whole = (value: unknown, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;

/** The first thing wrong with a rule, or null: the same checks the server makes. */
export function ruleProblem(rule: ReferralRule, kinds: readonly RewardKind[]): RuleField | null {
    const kind = kinds.find((k) => k.id === rule.kind);
    if (!kind) return 'kind';
    if (kind.id === TELL_ADMIN && !rule.label.trim()) return 'label';
    if (kind.unit && !whole(rule.amount, kind.maxAmount)) return 'amount';
    if (rule.when === 'at' && !whole(rule.at, MAX_FRIENDS)) return 'at';
    return null;
}

type Data = Record<string, unknown>;

export function toRewardRow(id: string, data: Data): Omit<RewardRow, 'name'> {
    return {
        id,
        person: String(data['person'] ?? ''),
        kind: String(data['kind'] ?? ''),
        label: String(data['label'] ?? ''),
        unit: String(data['unit'] ?? ''),
        amount: Number(data['amount'] ?? 0),
        side: data['side'] === 'friend' ? 'friend' : 'inviter',
        at: Number(data['at'] ?? 0),
        status: (['to-send', 'given', 'failed', 'cancelled'] as const).find((s) => s === data['status']) ?? 'pending',
        error: String(data['error'] ?? ''),
        triesAgain: !!data['nextTryAt'],
        createdAt: toDate(data['createdAt'] as FirebaseTime),
    };
}

@Injectable({ providedIn: 'root' })
export class ReferralsAdminService {
    private readonly firestore = inject(Firestore);
    private readonly functions = inject(Functions);
    private readonly injector = inject(Injector);
    private readonly names = new Map<string, Promise<string>>();

    async setup(): Promise<ReferralSetup> {
        return this.call<ReferralSetup>('referralSetup');
    }

    async settings(): Promise<ReferralSettings> {
        const snap = await this.run(() => getDoc(doc(this.firestore, 'Settings', 'referrals')));
        // Never saved: ask at sign-up, seven days, and where the project says when, the project.
        return snap.exists() ? toReferralSettings(snap.data()) : { enabled: false, askAtSignUp: true, lateDays: 7, countsAt: 'project', rules: [] };
    }

    async save(settings: ReferralSettings): Promise<ReferralSettings> {
        const saved = await this.call<{ settings: Data }>('saveReferralSettings', settings as unknown as Data);
        return toReferralSettings(saved.settings);
    }

    /** Rewards an admin has something to do about, newest first. */
    async attention(count = DETAIL_SIZE): Promise<Newest<RewardRow>> {
        return this.rewards(count, where('status', 'in', ['failed', 'to-send']));
    }

    async rewardsOf(person: string, count = DETAIL_SIZE): Promise<Newest<RewardRow>> {
        return this.rewards(count, where('person', '==', person));
    }

    /** Who invited the most, a page at a time. */
    async inviters(after: QueryDocumentSnapshot | null): Promise<{ rows: InviterRow[]; last: QueryDocumentSnapshot | null }> {
        const docs = await this.docs('referral_people',
            where('joined', '>', 0), orderBy('joined', 'desc'), ...(after ? [startAfter(after)] : []), limit(PAGE_SIZE));
        const rows = await Promise.all(docs.map(async (d) => ({ id: d.id, name: await this.name(d.id), ...toMyReferrals(d.data()) })));
        return { rows, last: docs.length === PAGE_SIZE ? docs[docs.length - 1] : null };
    }

    /** One inviter again, after a change. */
    async inviter(id: string): Promise<InviterRow> {
        const snap = await this.run(() => getDoc(doc(this.firestore, 'referral_people', id)));
        return { id, name: await this.name(id), ...toMyReferrals(snap.data()) };
    }

    async friendsOf(inviter: string, count = DETAIL_SIZE): Promise<Newest<FriendRow>> {
        const docs = await this.docs('referrals', where('inviter', '==', inviter), orderBy('joinedAt', 'desc'), limit(count + 1));
        const rows = await Promise.all(docs.slice(0, count).map(async (d) => {
            const data = d.data() as Data;
            return {
                id: d.id,
                name: data['gone'] ? '' : await this.name(d.id),
                status: data['status'] === 'counted' || data['status'] === 'cancelled' ? data['status'] : 'joined',
                joinedAt: toDate(data['joinedAt'] as FirebaseTime),
                countedAt: toDate(data['countedAt'] as FirebaseTime),
                again: data['again'] === true,
            } satisfies FriendRow;
        }));
        return { rows, more: docs.length > count };
    }

    cancel(referral: string): Promise<{ cancelled: number; kept: number }> {
        return this.call('cancelReferral', { referral });
    }

    async settle(reward: string, action: 'retry' | 'sent'): Promise<string> {
        return (await this.call<{ status: string }>('settleReferralReward', { reward, action })).status;
    }

    /** A person's name, else how they sign in; '' when the account is gone. */
    private name(id: string): Promise<string> {
        const known = this.names.get(id);
        if (known) return known;
        const read = this.run(() => getDoc(doc(this.firestore, 'users', id))).then((snap) => {
            const user = (snap.data() ?? {}) as Data;
            return String(user['name'] || user['email'] || user['phone'] || '');
        });
        read.catch(() => this.names.delete(id));
        this.names.set(id, read);
        return read;
    }

    private async rewards(count: number, filter: QueryConstraint): Promise<Newest<RewardRow>> {
        const docs = await this.docs('referral_rewards', filter, orderBy('createdAt', 'desc'), limit(count + 1));
        const rows = await Promise.all(docs.slice(0, count).map(async (d) => {
            const row = toRewardRow(d.id, d.data());
            return { ...row, name: await this.name(row.person) };
        }));
        return { rows, more: docs.length > count };
    }

    private async docs(name: string, ...constraints: QueryConstraint[]): Promise<QueryDocumentSnapshot[]> {
        return (await this.run(() => getDocs(query(collection(this.firestore, name), ...constraints)))).docs;
    }

    private run<T>(fn: () => T): T {
        return runInInjectionContext(this.injector, fn);
    }

    private async call<T>(name: string, data: Data = {}): Promise<T> {
        return (await this.run(() => arcCallable<Data, T>(this.functions, name)(data))).data;
    }
}
