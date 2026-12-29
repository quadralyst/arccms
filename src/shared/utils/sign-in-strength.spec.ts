/**
 * The app's password and PIN strength (specs/sign-in-strength-spec.md): this file's
 * source is src/shared/utils/sign-in-strength.ts, and
 * functions/src/shared/sign-in-strength.ts its mirror for the server.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveFixedSignIn, resolveNewAccounts, resolvePinHash, resolvePinStrength, resolveSignInStrength } from './sign-in-strength';
import * as server from '../../../functions/src/shared/sign-in-strength';
import { CUSTOM_SIGN_IN } from '../../custom/sign-in';

describe('resolveSignInStrength', () => {
    it('is strict when the app chose nothing, as Arc CMS ships it', () => {
        expect(resolveSignInStrength(undefined)).toBe('strict');
        expect(resolveSignInStrength({})).toBe('strict');
        expect(resolveSignInStrength(CUSTOM_SIGN_IN)).toBe('strict');
    });

    it('takes the two strengths', () => {
        expect(resolveSignInStrength({ strength: 'simple' })).toBe('simple');
        expect(resolveSignInStrength({ strength: 'strict' })).toBe('strict');
    });

    it('stops the build on anything else, saying what to write', () => {
        for (const strength of ['Simple', 'easy', '', null]) {
            expect(() => resolveSignInStrength({ strength } as never)).toThrow(/src\/custom\/sign-in\.ts.*strength: 'simple'/);
        }
    });

    it('the server copy is this file, line for line after its opening comment', () => {
        const body = (path: string) => readFileSync(resolve(__dirname, path), 'utf8').replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');
        expect(body('../../../functions/src/shared/sign-in-strength.ts')).toBe(body('./sign-in-strength.ts'));
        expect(server.resolveSignInStrength({ strength: 'simple' })).toBe('simple');
    });
});

describe('resolveFixedSignIn (F31)', () => {
    it('leaves both choices to the admin when the app fixed none, as Arc CMS ships it', () => {
        expect(resolveFixedSignIn(undefined)).toEqual({ emailSignIn: null, newDeviceCode: null });
        expect(resolveFixedSignIn(CUSTOM_SIGN_IN)).toEqual({ emailSignIn: null, newDeviceCode: null });
    });

    it('takes what the app fixed', () => {
        expect(resolveFixedSignIn({ emailSignIn: 'pin', newDeviceCode: true })).toEqual({ emailSignIn: 'pin', newDeviceCode: true });
        expect(resolveFixedSignIn({ emailSignIn: 'password', newDeviceCode: false })).toEqual({ emailSignIn: 'password', newDeviceCode: false });
    });

    it('stops the build on anything else, saying what to write', () => {
        expect(() => resolveFixedSignIn({ emailSignIn: 'PIN' } as never)).toThrow(/emailSignIn: 'pin' or 'password'/);
        expect(() => resolveFixedSignIn({ newDeviceCode: 'on' } as never)).toThrow(/newDeviceCode: true or false/);
    });
});

describe("resolvePinStrength (F44: weakPins: 'refuse')", () => {
    it('follows the strength when the app said nothing about PINs, as Arc CMS ships it', () => {
        expect(resolvePinStrength(CUSTOM_SIGN_IN)).toBe('strict');
        expect(resolvePinStrength({ strength: 'simple' })).toBe('simple');
    });

    it('refuses easy PINs while passwords stay simple, on both sides', () => {
        expect(resolvePinStrength({ strength: 'simple', weakPins: 'refuse' })).toBe('strict');
        expect(server.resolvePinStrength({ strength: 'simple', weakPins: 'refuse' })).toBe('strict');
        expect(resolveSignInStrength({ strength: 'simple', weakPins: 'refuse' })).toBe('simple');
    });

    it('stops the build on anything else, saying what to write', () => {
        expect(() => resolvePinStrength({ weakPins: 'allow' } as never)).toThrow(/weakPins: 'refuse'/);
        expect(() => server.resolvePinStrength({ weakPins: true } as never)).toThrow(/weakPins: 'refuse'/);
    });
});

describe("resolvePinHash (pinHash: 'light')", () => {
    it('is the full work when the app said nothing, as Arc CMS ships it', () => {
        expect(resolvePinHash(undefined)).toBe('full');
        expect(resolvePinHash(CUSTOM_SIGN_IN)).toBe('full');
    });

    it('takes light, on both sides, and stops the build on anything else', () => {
        expect(resolvePinHash({ pinHash: 'light' })).toBe('light');
        expect(server.resolvePinHash({ pinHash: 'light' })).toBe('light');
        expect(() => resolvePinHash({ pinHash: 'none' } as never)).toThrow(/pinHash: 'light'/);
    });
});

describe("resolveNewAccounts (newAccounts: 'phone')", () => {
    it('is any method when the app said nothing, as Arc CMS ships it', () => {
        expect(resolveNewAccounts(undefined)).toBe('any');
        expect(resolveNewAccounts(CUSTOM_SIGN_IN)).toBe('any');
        expect(resolveNewAccounts({ newAccounts: 'any' })).toBe('any');
    });

    it('takes a mobile number only, on both sides', () => {
        expect(resolveNewAccounts({ newAccounts: 'phone' })).toBe('phone');
        expect(server.resolveNewAccounts({ newAccounts: 'phone' })).toBe('phone');
    });

    it('stops the build on anything else, saying what to write', () => {
        for (const newAccounts of ['mobile', 'email', '', null, true]) {
            expect(() => resolveNewAccounts({ newAccounts } as never)).toThrow(/src\/custom\/sign-in\.ts.*newAccounts: 'phone'/);
        }
    });
});
