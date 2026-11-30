/**
 * What a username may be (specs/usernames-terms-dark-spec.md, U-D5, U-D6): this file's source
 * is src/shared/utils/username-rule.ts, and functions/src/shared/username-rule.ts its mirror.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanUsername, isReservedUsername, looksLikeUsername, maskEmail, usernameKey, usernameProblem } from './username-rule';
import { resolveFixedSignIn, resolveUsernames } from './sign-in-strength';
import * as server from '../../../functions/src/shared/username-rule';

describe('usernameProblem', () => {
    it('takes 3 to 20 letters, digits or underscores with a letter', () => {
        for (const ok of ['abc', 'brick_fan', 'Ann_2026', 'a'.repeat(20), '_x_', '@ann']) expect(usernameProblem(ok)).toBeNull();
    });

    it('says what is wrong', () => {
        expect(usernameProblem('ab')).toBe('short');
        expect(usernameProblem('a'.repeat(21))).toBe('long');
        expect(usernameProblem('ann smith')).toBe('characters');
        expect(usernameProblem('ann.smith')).toBe('characters');
        expect(usernameProblem('anné')).toBe('characters');
        expect(usernameProblem('12345')).toBe('letter');
        expect(usernameProblem('___')).toBe('letter');
        expect(usernameProblem(undefined)).toBe('short');
    });
});

describe('the key, reserved names and the first field', () => {
    it('is unique without regard to case, and cleans an @ in front', () => {
        expect(usernameKey(' Brick_Fan ')).toBe('brick_fan');
        expect(cleanUsername('@Ann ')).toBe('Ann');
    });

    it("reserves Arc CMS's names and the app's, in any case", () => {
        expect(isReservedUsername('Admin')).toBe(true);
        expect(isReservedUsername('support')).toBe(true);
        expect(isReservedUsername('acme')).toBe(false);
        expect(isReservedUsername('ACME', ['acme'])).toBe(true);
    });

    it('reads text with no @ and a letter as a username, never a number or an email', () => {
        expect(looksLikeUsername('brick_fan')).toBe(true);
        expect(looksLikeUsername('ann@example.com')).toBe(false);
        expect(looksLikeUsername('98765 43210')).toBe(false);
        expect(looksLikeUsername('+44 7700 900123')).toBe(false);
        expect(looksLikeUsername('')).toBe(false);
    });

    it('hides most of an address', () => {
        expect(maskEmail('alex@example.com')).toBe('a•••@example.com');
        expect(maskEmail('nope')).toBe('•••');
    });

    it('the server copy is this file, line for line after its opening comment', () => {
        const body = (path: string) => readFileSync(resolve(__dirname, path), 'utf8').replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');
        expect(body('../../../functions/src/shared/username-rule.ts')).toBe(body('./username-rule.ts'));
        expect(server.usernameProblem('12345')).toBe('letter');
    });
});

describe('resolveUsernames', () => {
    it('is off unless the app chose usernames', () => {
        expect(resolveUsernames(undefined)).toEqual({ mode: 'off', reserved: [] });
        expect(resolveUsernames({ usernames: 'required', reservedUsernames: [' Acme ', 'acme', 'Team'] })).toEqual({ mode: 'required', reserved: ['acme', 'team'] });
    });

    it('stops the build on a value that is not one, saying what to write', () => {
        expect(() => resolveUsernames({ usernames: 'yes' } as never)).toThrow(/usernames: 'optional' or 'required'/);
        expect(() => resolveUsernames({ usernames: 'optional', reservedUsernames: 'acme' } as never)).toThrow(/reservedUsernames/);
        expect(() => resolveUsernames({ usernames: 'optional', emailSignIn: 'pin' })).toThrow(/emailSignIn: 'pin'/);
    });

    it('keeps email accounts on passwords while usernames are on', () => {
        expect(resolveFixedSignIn({ usernames: 'optional' }).emailSignIn).toBe('password');
        expect(resolveFixedSignIn({}).emailSignIn).toBeNull();
    });
});
