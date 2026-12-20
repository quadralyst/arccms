/** The admin's settings and rules (Settings/referrals): read with care, and checked before they are saved. */
import { randomBytes } from 'node:crypto';
import { db } from '../init.js';
import { DEFAULT_MAX_AMOUNT, TELL_ADMIN, words } from './kinds.js';
import { REFERRAL_SETTINGS, type ReferralHooks, type ReferralRule, type ReferralSettings } from './types.js';

export const DEFAULT_LATE_DAYS = 7;
export const MAX_LATE_DAYS = 90;
export const MAX_RULES = 20;
export const MAX_FRIENDS = 1000;
export const MAX_LABEL = 80;

const RULE_ID = /^[a-z0-9]{6,32}$/;

const whole = (value: unknown, min: number, max: number): number | null =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;

export const settingsRef = () => db.collection('Settings').doc(REFERRAL_SETTINGS);

export async function readReferralSettings(): Promise<ReferralSettings> {
    return settingsFrom((await settingsRef().get()).data());
}

/** The saved settings, off when there are none. A rule that cannot be read is left out. */
export function settingsFrom(data: Record<string, unknown> | undefined): ReferralSettings {
    const rules = Array.isArray(data?.['rules']) ? (data['rules'] as Record<string, unknown>[]) : [];
    return {
        enabled: data?.['enabled'] === true,
        askAtSignUp: data?.['askAtSignUp'] !== false,
        lateDays: whole(data?.['lateDays'], 0, MAX_LATE_DAYS) ?? DEFAULT_LATE_DAYS,
        countsAt: data?.['countsAt'] === 'project' ? 'project' : 'sign-up',
        rules: rules.flatMap((rule) => {
            const read = readRule(rule);
            return read ? [read] : [];
        }),
    };
}

function readRule(rule: Record<string, unknown> | null): ReferralRule | null {
    if (!rule || typeof rule['id'] !== 'string' || !RULE_ID.test(rule['id']) || typeof rule['kind'] !== 'string') return null;
    const when = rule['when'] === 'at' ? 'at' : 'every';
    const at = when === 'at' ? whole(rule['at'], 1, MAX_FRIENDS) : 0;
    if (at === null) return null;
    return {
        id: rule['id'],
        kind: rule['kind'],
        label: String(rule['label'] ?? ''),
        unit: String(rule['unit'] ?? ''),
        amount: typeof rule['amount'] === 'number' ? rule['amount'] : 0,
        who: rule['who'] === 'friend' || rule['who'] === 'both' ? rule['who'] : 'inviter',
        when,
        at,
    };
}

/** What is wrong with a rule an admin sent, for the page to point at. */
export class RuleProblem extends Error {
    constructor(readonly index: number, readonly field: 'kind' | 'amount' | 'at' | 'label' | 'count') {
        super(`rule ${index + 1}: ${field}`);
    }
}

/**
 * The settings to save, from what the admin page sent. A rule keeps its id when it has one
 * of the saved ones, so people who already have a reward from it do not get it twice.
 */
export function settingsToSave(input: Record<string, unknown>, hooks: ReferralHooks, saved: ReferralSettings): ReferralSettings {
    const sent = Array.isArray(input['rules']) ? (input['rules'] as Record<string, unknown>[]) : [];
    if (sent.length > MAX_RULES) throw new RuleProblem(MAX_RULES, 'count');
    const free = new Set(saved.rules.map((rule) => rule.id));
    const rules = sent.map((rule, index): ReferralRule => {
        const kindId = String(rule?.['kind'] ?? '');
        const kind = hooks.kinds?.find((k) => k.id === kindId);
        if (!kind && kindId !== TELL_ADMIN) throw new RuleProblem(index, 'kind');
        const label = kind ? words(kind.label) : String(rule['label'] ?? '').trim().slice(0, MAX_LABEL);
        if (!label) throw new RuleProblem(index, 'label');
        const unit = words(kind?.unit);
        const amount = unit ? whole(rule['amount'], 1, kind?.maxAmount ?? DEFAULT_MAX_AMOUNT) : 0;
        if (amount === null) throw new RuleProblem(index, 'amount');
        const when = rule['when'] === 'at' ? 'at' : 'every';
        const at = when === 'at' ? whole(rule['at'], 1, MAX_FRIENDS) : 0;
        if (at === null) throw new RuleProblem(index, 'at');
        const id = String(rule['id'] ?? '');
        return {
            id: free.delete(id) ? id : randomBytes(8).toString('hex'),
            kind: kindId, label, unit, amount, when, at,
            who: rule['who'] === 'friend' || rule['who'] === 'both' ? rule['who'] : 'inviter',
        };
    });
    return {
        enabled: input['enabled'] === true,
        askAtSignUp: input['askAtSignUp'] !== false,
        lateDays: whole(input['lateDays'], 0, MAX_LATE_DAYS) ?? DEFAULT_LATE_DAYS,
        countsAt: words(hooks.countsWhen) && input['countsAt'] !== 'sign-up' ? 'project' : 'sign-up',
        rules,
    };
}
