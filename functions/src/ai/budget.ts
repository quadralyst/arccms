/**
 * The monthly AI budget for an app's own functions (docs/app/ai.html#budget): read it with
 * what the month's AI calls have cost so far, and let an admin change it from the app's
 * own admin page. Each change made here adds an entry to `aiBudgetActivity` with the old
 * and new amounts, who and when, written in the same transaction as the budget.
 *
 * The budget and the spend are the ones askAi enforces: Settings/ai's `budget.monthlyUsd`
 * and `AiUsage/{site month}`'s `costUsd`. Nothing here changes how a call checks them.
 */
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { requireAdmin } from '../search/auth.js';
import { AI_USAGE, currentSiteDay } from './limits.js';
import { AI_SETTINGS_DOC, forgetAiSettings, readAiSettings, resolveAiSettings } from './settings.js';

/** The record of budget changes made through setAiBudget: before, after, who, when. */
export const AI_BUDGET_ACTIVITY = 'aiBudgetActivity';

export interface AiBudget {
    /** The site's month, `2026-12`, in the time zone of Settings, Languages. */
    month: string;
    /** The monthly budget in USD (20 on a new install; 0 stops every live call). */
    monthlyUsd: number;
    /** What live AI calls have cost this month, in USD. */
    spentUsd: number;
    /** What is left, in USD: never below 0. */
    leftUsd: number;
    /** Whether a live AI call would pass the budget check now: spent is below the budget. */
    canSpend: boolean;
    /** Seconds until the site's next month, when the spend starts again from 0. */
    secondsToNextMonth: number;
}

/**
 * The monthly budget, what this month's AI calls have cost and what is left, as askAi
 * checks them. The budget is read at most every 15 seconds per instance, as askAi reads
 * it; the spend is read now.
 */
export async function aiBudget(): Promise<AiBudget> {
    const [settings, day] = await Promise.all([readAiSettings(), currentSiteDay()]);
    const snap = await db.collection(AI_USAGE).doc(day.month).get();
    const spent = Number(snap.data()?.['costUsd'] ?? 0);
    const spentUsd = Number.isFinite(spent) ? spent : 0;
    const monthlyUsd = settings.budget.monthlyUsd;
    return {
        month: day.month,
        monthlyUsd,
        spentUsd,
        leftUsd: Math.max(0, monthlyUsd - spentUsd),
        canSpend: spentUsd < monthlyUsd,
        secondsToNextMonth: day.secondsLeftThisMonth,
    };
}

export interface SetAiBudgetResult {
    /** False when the budget already was this amount: nothing was written or recorded. */
    changed: boolean;
    /** The budget before, in USD, as askAi read it (20 when none was ever saved). */
    beforeUsd: number;
    /** The budget now, in USD. */
    afterUsd: number;
}

/**
 * Set the monthly budget, for an admin, from an app's own callable: pass its request.
 * Throws `unauthenticated` or `permission-denied` unless the caller is an admin, and
 * `invalid-argument` unless `monthlyUsd` is a number of 0 or more. A change takes effect
 * at once in this instance and within 15 seconds in every other.
 */
export async function setAiBudget(request: CallableRequest, input: { monthlyUsd: number }): Promise<SetAiBudgetResult> {
    await requireAdmin(request);
    const given = input?.monthlyUsd;
    if (typeof given !== 'number' || !Number.isFinite(given) || given < 0) {
        throw new HttpsError('invalid-argument', 'The monthly AI budget must be a number of 0 or more, in USD.');
    }
    // -0 passes the check above; store it as 0.
    const monthlyUsd = given + 0;
    const uid = request.auth?.uid ?? null;
    const email = String(request.auth?.token?.['email'] ?? '');
    const ref = db.collection('Settings').doc(AI_SETTINGS_DOC);

    const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const beforeUsd = resolveAiSettings(snap.exists ? snap.data() : undefined).budget.monthlyUsd;
        const stored = snap.exists ? (snap.data()?.['budget'] as { monthlyUsd?: unknown } | undefined)?.monthlyUsd : undefined;
        // The same amount, already saved: nothing to write or record.
        if (stored === monthlyUsd) return { changed: false, beforeUsd, afterUsd: monthlyUsd };
        const at = Timestamp.now();
        tx.set(ref, { budget: { monthlyUsd }, updatedAt: at }, { merge: true });
        if (beforeUsd !== monthlyUsd) {
            tx.set(db.collection(AI_BUDGET_ACTIVITY).doc(), { beforeUsd, afterUsd: monthlyUsd, uid, email, at });
        }
        return { changed: beforeUsd !== monthlyUsd, beforeUsd, afterUsd: monthlyUsd };
    });
    forgetAiSettings();
    return result;
}
