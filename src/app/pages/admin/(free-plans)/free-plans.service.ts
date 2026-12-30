/**
 * Free plans in the admin: plans given without a payment (docs/features/entitlements.html#free-plans).
 * Every read and change is a callable that checks the admin and the request itself
 * (functions/src/dodo-payments/adminFreePlans.ts); nothing is written from the browser.
 */
import { inject, Injectable } from '@angular/core';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../../core/config/arc-functions';
import type { TranslationKey } from '../../../core/i18n/translation-keys';

export type GiveRefusal =
    | 'renews' | 'past-due' | 'on-hold' | 'lifetime' | 'has-free-plan' | 'before-paid-end'
    | 'not-listed' | 'not-needed' | 'gone' | 'gateway' | 'failed';

/** One plan of an account: its own (`planFor` null), or that of someone it looks after. Days are the site's. */
export interface PlanRow {
    planFor: string | null;
    name: string;
    detail: string;
    listed: boolean;
    state: 'none' | 'free' | 'paid' | 'ended';
    plan: string;
    until: string | null;
    renewal: 'none' | 'renews' | 'stopped' | 'past-due' | 'on-hold';
    freePlanId: string | null;
    endedFree: boolean;
    paidUntil: string | null;
    refusal: GiveRefusal | null;
    notNeeded: string;
}

export interface GiftProduct {
    id: string;
    name: string;
    type: 'subscription' | 'one_time';
    interval: 'month' | 'year' | null;
}

export interface PlansOfPerson {
    own: PlanRow;
    people: PlanRow[];
    peopleFailed: boolean;
    products: GiftProduct[];
    today: string;
    lastDay: string;
}

export interface GiveResult {
    planFor: string | null;
    given: boolean;
    freePlanId?: string;
    reason?: GiveRefusal;
}

/** A free plan on the Free plans page. Times in epoch ms. */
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
    endedWhy: 'ran-out' | 'ended' | 'paid' | null;
}

/** Why someone was, or would be, given no free plan. */
export const GIVE_REFUSALS: Record<GiveRefusal, TranslationKey> = {
    renews: 'admin.free_plans.refused.renews',
    'past-due': 'admin.free_plans.refused.past_due',
    'on-hold': 'admin.free_plans.refused.on_hold',
    lifetime: 'admin.free_plans.refused.lifetime',
    'has-free-plan': 'admin.free_plans.refused.has_free_plan',
    'before-paid-end': 'admin.free_plans.refused.before_paid_end',
    'not-listed': 'admin.free_plans.refused.not_listed',
    'not-needed': 'admin.free_plans.refused.not_needed',
    gone: 'admin.free_plans.refused.gone',
    gateway: 'admin.free_plans.refused.gateway',
    failed: 'admin.free_plans.refused.failed',
};

/** Why a whole request was refused, beside the reasons above. */
const REQUEST_REFUSALS: Record<string, TranslationKey> = {
    'bad-date': 'admin.free_plans.refused.bad_date',
    'past-date': 'admin.free_plans.refused.bad_date',
    'too-far': 'admin.free_plans.refused.bad_date',
    'no-product': 'admin.free_plans.refused.no_product',
    'not-running': 'admin.free_plans.refused.not_running',
};

/** The reason in a callable's error, as a key to say. */
export function refusalKey(error: unknown): TranslationKey {
    const reason = (error as { details?: { reason?: unknown } } | null)?.details?.reason;
    return typeof reason === 'string' ? REQUEST_REFUSALS[reason] ?? GIVE_REFUSALS[reason as GiveRefusal] ?? GIVE_REFUSALS.failed : GIVE_REFUSALS.failed;
}

@Injectable({ providedIn: 'root' })
export class FreePlansService {
    private readonly functions = inject(Functions);

    private async call<In, Out>(name: string, data: In): Promise<Out> {
        return (await arcCallable<In, Out>(this.functions, name)(data)).data;
    }

    /** The plans of an account and of the people it looks after, and what can be given. */
    read(userId: string): Promise<PlansOfPerson> {
        return this.call('adminReadPlans', { userId });
    }

    async give(gift: { userId: string; people: (string | null)[]; productId: string; until: string; note: string }): Promise<GiveResult[]> {
        return (await this.call<typeof gift, { results: GiveResult[] }>('adminGiveFreePlan', gift)).results;
    }

    setEnd(plan: { userId: string; planFor: string | null; freePlanId: string; until: string }): Promise<unknown> {
        return this.call('adminSetFreePlanEnd', plan);
    }

    end(plan: { userId: string; planFor: string | null; freePlanId: string }): Promise<unknown> {
        return this.call('adminEndFreePlan', plan);
    }

    list(ended: boolean, after: string | null = null): Promise<{ rows: FreePlanListRow[]; next: string | null }> {
        return this.call('adminListFreePlans', { ended, after });
    }
}
