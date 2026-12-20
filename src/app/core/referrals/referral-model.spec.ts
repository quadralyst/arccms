import { describe, expect, it } from 'vitest';
import { codeAllowedUntil, NO_REFERRALS, NO_SETTINGS, nextReward, toMyReferrals, toReferralSettings, type ReferralRule } from './referral-model';

const rule = (extra: Partial<ReferralRule>): ReferralRule =>
    ({ id: 'r', kind: 'days', label: 'Free days', unit: 'days', amount: 7, who: 'inviter', when: 'at', at: 5, ...extra });

describe('referrals as screens read them', () => {
    it('is off, and empty, when nothing was saved', () => {
        expect(toReferralSettings(undefined)).toEqual(NO_SETTINGS);
        expect(toMyReferrals(undefined)).toEqual(NO_REFERRALS);
    });

    it('reads what the server wrote, and nothing odd', () => {
        const settings = toReferralSettings({ enabled: true, lateDays: 0, countsAt: 'project', rules: [{ id: 'a', kind: 'days', when: 'at', at: 3, who: 'x', amount: -1 }, 'bad'] });
        expect(settings).toMatchObject({ enabled: true, askAtSignUp: true, lateDays: 0, countsAt: 'project' });
        expect(settings.rules).toEqual([{ id: 'a', kind: 'days', label: '', unit: '', amount: 0, who: 'inviter', when: 'at', at: 3 }]);
        const mine = toMyReferrals({ code: 'BCDF34', joined: 2, counted: 1, rewards: [{ id: 'w', status: 'given', side: 'friend', at: { seconds: 60 } }] });
        expect(mine.rewards[0]).toMatchObject({ id: 'w', status: 'given', side: 'friend', at: new Date(60_000) });
    });

    it('says the nearest reward for a number of friends still to come', () => {
        const rules = [rule({ id: 'ten', at: 10 }), rule({ id: 'five' }), rule({ id: 'each', when: 'every', at: 0 }), rule({ id: 'theirs', who: 'friend', at: 4 })];
        expect(nextReward(rules, { counted: 3, reached: {} })).toEqual({ rule: rules[1], friendsToGo: 2 });
        expect(nextReward(rules, { counted: 5, reached: { five: true } })).toEqual({ rule: rules[0], friendsToGo: 5 });
        expect(nextReward(rules, { counted: 10, reached: { five: true, ten: true } })).toBeNull();
        // Added after they had that many: their next friend brings it.
        expect(nextReward(rules, { counted: 7, reached: {} })?.friendsToGo).toBe(1);
    });

    it('says until when a code can be added', () => {
        const settings = { ...NO_SETTINGS, enabled: true, lateDays: 7 };
        const joined = new Date(0);
        const day = 24 * 60 * 60 * 1000;
        expect(codeAllowedUntil(settings, { invited: false }, joined, 6 * day)).toEqual(new Date(7 * day));
        expect(codeAllowedUntil(settings, { invited: false }, joined, 7 * day)).toBeNull();
        expect(codeAllowedUntil(settings, { invited: true }, joined, day)).toBeNull();
        expect(codeAllowedUntil({ ...settings, enabled: false }, { invited: false }, joined, day)).toBeNull();
        expect(codeAllowedUntil({ ...settings, lateDays: 0 }, { invited: false }, joined, day)).toBeNull();
    });
});
