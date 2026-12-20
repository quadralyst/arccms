/**
 * What pages call (docs/app/referrals.html#callables):
 *
 *   myReferralCode       the signed-in person's own code, made the first time
 *   useReferralCode      the new person says whose code they came with
 *   checkReferralCode    whether a code is someone's, for the sign-up page; no sign-in
 *   referralSetup        admins: the kinds of reward and when a friend counts
 *   saveReferralSettings admins: the switch, the settings and the rules
 *   cancelReferral       admins: a false referral stops counting
 *   settleReferralReward admins: try a reward again, or mark one as sent
 */
import { Timestamp } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { callerKey, canSignIn, consumeRateLimit, readSignInSettings, requireOwnRecord } from '../auth/accounts.js';
import { phoneOnlyAccounts } from '../auth/phoneOnlyAccounts.js';
import { signupCodeRequired } from '../auth/signupOtp.js';
import { refuse } from '../auth/refusal.js';
import { db } from '../init.js';
import { requireAdmin } from '../search/auth.js';
import { cancelReferral as cancel, settleByAdmin } from './admin.js';
import { countReferral } from './count.js';
import { codeFor, codeWorks, joinWithCode } from './join.js';
import { DEFAULT_MAX_AMOUNT, referralHooks, TELL_ADMIN, words } from './kinds.js';
import { readReferralSettings, RuleProblem, settingsFrom, settingsRef, settingsToSave } from './settings.js';

const HOUR_MS = 60 * 60 * 1000;
const TOO_MANY = 'Too many tries. Please wait a while.';

export const myReferralCode = onCall(async (request) => {
    const record = await requireOwnRecord(request);
    if (!canSignIn(record.data)) throw new HttpsError('permission-denied', 'This account is blocked.');
    if (!(await readReferralSettings()).enabled) throw refuse('failed-precondition', 'referral-off', 'Codes are not used here at the moment.');
    return { code: await codeFor(record) };
});

export const useReferralCode = onCall(async (request) => {
    const record = await requireOwnRecord(request);
    if (!canSignIn(record.data)) throw new HttpsError('permission-denied', 'This account is blocked.');
    await consumeRateLimit(`referral-use-${record.ref.id}`, 20, HOUR_MS, TOO_MANY);
    const { countNow, ask } = await joinWithCode(record, (request.data as { code?: unknown } | undefined)?.code);
    if (countNow) {
        // Their place is saved; a count that fails now is finished by the scheduled task.
        await countReferral(record.ref.id).catch((err) => logger.error('referrals: a friend was not counted at sign-up', err));
    } else if (ask && (await (await referralHooks()).alreadyCounts?.(record.ref.id))) {
        // A failure reaches the person: the same code again is taken, and this is asked again.
        await countReferral(record.ref.id);
    }
    return { accepted: true };
});

export const checkReferralCode = onCall(async (request) => {
    // Many people can share one address (a school, an office), so the limit is wide; a right guess says only that a code exists.
    await consumeRateLimit(`referral-check-${callerKey(request)}`, 100, HOUR_MS, TOO_MANY);
    if (!(await readReferralSettings()).enabled) return { found: false };
    return { found: await codeWorks((request.data as { code?: unknown } | undefined)?.code) };
});

export const referralSetup = onCall(async (request) => {
    await requireAdmin(request);
    const [hooks, settings, codeRequired] = await Promise.all([referralHooks(), readSignInSettings(), signupCodeRequired()]);
    return {
        // A new email account proves its address with a code; a phone number and Google always do.
        emailProved: phoneOnlyAccounts() || settings.emailPin || codeRequired,
        kinds: [
            ...(hooks.kinds ?? []).map((kind) => ({ id: kind.id, label: kind.label, unit: kind.unit ?? null, maxAmount: kind.maxAmount ?? DEFAULT_MAX_AMOUNT })),
            { id: TELL_ADMIN, label: 'Tell the admin', unit: null, maxAmount: 0 },
        ],
        countsWhen: words(hooks.countsWhen) ? hooks.countsWhen : null,
    };
});

export const saveReferralSettings = onCall(async (request) => {
    await requireAdmin(request);
    const hooks = await referralHooks();
    const input = (request.data ?? {}) as Record<string, unknown>;
    try {
        const settings = await db.runTransaction(async (tx) => {
            const snap = await tx.get(settingsRef());
            const next = settingsToSave(input, hooks, settingsFrom(snap.data()));
            tx.set(settingsRef(), { ...next, updatedAt: Timestamp.now() });
            return next;
        });
        return { settings };
    } catch (err) {
        if (err instanceof RuleProblem) throw refuse('invalid-argument', 'referral-rule', `Check rule ${err.index + 1}.`, { index: err.index, field: err.field });
        throw err;
    }
});

const textOf = (data: unknown, key: string): string => {
    const value = (data as Record<string, unknown> | undefined)?.[key];
    if (typeof value !== 'string' || !value || value.length > 200 || value.includes('/')) throw new HttpsError('invalid-argument', `${key} is missing.`);
    return value;
};

export const cancelReferral = onCall(async (request) => {
    await requireAdmin(request);
    return cancel(textOf(request.data, 'referral'), request.auth!.uid);
});

export const settleReferralReward = onCall(async (request) => {
    await requireAdmin(request);
    const action = (request.data as { action?: unknown } | undefined)?.action === 'sent' ? 'sent' : 'retry';
    return { status: await settleByAdmin(textOf(request.data, 'reward'), action) };
});
