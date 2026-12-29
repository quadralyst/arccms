/**
 * Every function that scrambles a PIN has room for it (auth/pinFunction.ts,
 * docs/app/functions.html#pin-memory): on 256 MiB they ran out while a right PIN was checked.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const AUTH = join(__dirname, '../auth');

describe('functions that scramble a PIN', () => {
    it('all ask for more memory', () => {
        const found: string[] = [];
        for (const file of readdirSync(AUTH).filter((f) => f.endsWith('.ts'))) {
            for (const part of readFileSync(join(AUTH, file), 'utf8').split(/^export const /m).slice(1)) {
                const callable = /^(\w+) = onCall\(/.exec(part);
                if (!callable || !/\b(storePin|setPin|checkPin)\(/.test(part)) continue;
                found.push(callable[1]);
                expect(part, `${file}: ${callable[1]} needs PIN_FUNCTION`).toMatch(/^\w+ = onCall\(PIN_FUNCTION, /);
            }
        }
        expect(found.sort()).toEqual(['completeEmailSignup', 'completePhoneSignup', 'linkPhone', 'resetEmailPin', 'resetPin', 'setPin', 'signInWithEmailPin', 'signInWithPin']);
    });
});
