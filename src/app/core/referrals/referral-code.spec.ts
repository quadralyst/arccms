import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    cleanReferralCode, CODE_LENGTH, CODE_LETTERS, forgetReferralCode, REMEMBER_DAYS, rememberedReferralCode, rememberReferralCode,
} from './referral-code';

const DAY = 24 * 60 * 60 * 1000;

describe('a referral code on this device', () => {
    beforeEach(() => forgetReferralCode());
    afterEach(() => vi.restoreAllMocks());

    it('has the same letters and length as the server makes', () => {
        const server = readFileSync('functions/src/referrals/join.ts', 'utf8');
        expect(server).toContain(`'${CODE_LETTERS}'`);
        expect(server).toMatch(new RegExp(`CODE_LENGTH = ${CODE_LENGTH}\\b`));
    });

    it('reads a code however it was typed, and refuses what cannot be one', () => {
        expect(cleanReferralCode(' bcd-f34 ')).toBe('BCDF34');
        for (const bad of ['', 'BCDF3', 'BCDF345', 'BCDF30', 'ABCDF3', null, 42, '<script>']) expect(cleanReferralCode(bad), String(bad)).toBeNull();
    });

    it('keeps the newest code for a month', () => {
        expect(rememberReferralCode('BCDF34', false, 0)).toBe(true);
        expect(rememberReferralCode('GHJK79', true, 1000)).toBe(true);
        expect(rememberReferralCode('nonsense', false, 2000)).toBe(false);
        expect(rememberedReferralCode(1000 + REMEMBER_DAYS * DAY - 1)).toEqual({ code: 'GHJK79', typed: true });
        expect(rememberedReferralCode(1000 + REMEMBER_DAYS * DAY)).toBeNull();
    });

    it('works for the page where the browser keeps nothing', () => {
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('private'); });
        rememberReferralCode('BCDF34');
        expect(rememberedReferralCode()).toEqual({ code: 'BCDF34', typed: false });
        forgetReferralCode();
        expect(rememberedReferralCode()).toBeNull();
    });

    it('takes nothing from a kept value that is not ours', () => {
        localStorage.setItem('arc-referral-code', '{"code":"../x","at":1}');
        expect(rememberedReferralCode()).toBeNull();
        localStorage.setItem('arc-referral-code', 'not json');
        expect(rememberedReferralCode()).toBeNull();
    });
});
