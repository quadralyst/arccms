/**
 * The app's own text messages (src/custom/sms-texts.ts): the pages read them through
 * src/app/core/settings/sms-texts.ts, the functions through the copy
 * scripts/arc-features.mjs writes (functions/src/sms-texts.gen.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanSmsValue, fillSmsText, MAX_SMS_BLANK, resolveSmsTexts, smsBlanks, type AppSmsText } from './sms-texts';
import { CUSTOM_SMS_TEXTS } from '../../custom/sms-texts';

const ENDING: AppSmsText = { id: 'trial-ending', name: 'Free time ends', text: 'Hi {name}, {days} days left, {name}.', samples: { name: 'Asha', days: '2' } };
const broken = (change: Partial<AppSmsText>) => () => resolveSmsTexts([{ ...ENDING, ...change }]);

describe('resolveSmsTexts', () => {
    it('has no texts as Arc CMS ships it', () => {
        expect(resolveSmsTexts(CUSTOM_SMS_TEXTS)).toEqual([]);
        expect(resolveSmsTexts(undefined)).toEqual([]);
    });

    it('takes a text with its blanks, and one with none', () => {
        expect(resolveSmsTexts([ENDING, { id: 'hello', name: 'Hello', text: 'Welcome.' }])).toEqual([ENDING, { id: 'hello', name: 'Hello', text: 'Welcome.', samples: {} }]);
    });

    it('stops the build on a mistake, naming the file and the text', () => {
        expect(() => resolveSmsTexts([ENDING, ENDING])).toThrow("src/custom/sms-texts.ts: 'trial-ending' is listed twice.");
        for (const id of ['Trial', 'a b', '', '-a', 'a'.repeat(41), undefined]) expect(broken({ id: id as string })).toThrow(/lowercase letters/);
        expect(broken({ name: ' ' })).toThrow(/needs a name/);
        expect(broken({ text: '' })).toThrow(/needs its text/);
        expect(broken({ text: ' Hi {name} {days}' })).toThrow(/no space before or after/);
        expect(broken({ samples: { name: 'Asha' } })).toThrow(/needs a sample for \{days\}/);
        expect(broken({ samples: { name: 'Asha', days: '2', plan: 'Gold' } })).toThrow(/a sample for \{plan\}, which is not in its text/);
        expect(broken({ samples: { name: 'A'.repeat(31), days: '2' } })).toThrow(/at most 30 characters/);
        for (const text of ['Hi {name, {days}', 'Hi {first name} {name} {days}', 'Hi {{name}} {days}', 'Hi {} {name} {days}']) expect(broken({ text })).toThrow(/a brace that is not a blank/);
        expect(broken({ text: 'Hi {mobiles}', samples: { mobiles: 'x' } })).toThrow(/the SMS provider uses that name/);
        expect(() => resolveSmsTexts({} as never)).toThrow(/must be a list/);
        for (const perNumberPerDay of [0, 1.5, -1, 1001, '3']) expect(broken({ perNumberPerDay: perNumberPerDay as number })).toThrow(/perNumberPerDay .*a whole number from 1 to 1000/);
    });

    it('keeps a per-number limit when a text sets one, and adds none when it does not', () => {
        expect(resolveSmsTexts([{ ...ENDING, perNumberPerDay: 3 }])).toEqual([{ ...ENDING, perNumberPerDay: 3 }]);
        expect(resolveSmsTexts([ENDING])[0]).not.toHaveProperty('perNumberPerDay');
    });
});

describe('the blanks', () => {
    it('are listed once each, in order, and all filled in one pass', () => {
        expect(smsBlanks(ENDING.text)).toEqual(['name', 'days']);
        expect(fillSmsText(ENDING.text, { name: '{days} $&', days: '2' })).toBe('Hi {days} $&, 2 days left, {days} $&.');
        expect(fillSmsText('Hi {constructor}', {})).toBe('Hi {constructor}');
    });

    it('take one trimmed line of at most 30 characters, never half a letter', () => {
        expect(cleanSmsValue('  Asha\n  Rao\t')).toBe('Asha Rao');
        expect(cleanSmsValue(7)).toBe('7');
        expect(cleanSmsValue('a'.repeat(40))).toBe('a'.repeat(MAX_SMS_BLANK));
        expect(cleanSmsValue(`${'a'.repeat(29)} bcd`)).toBe('a'.repeat(29));
        expect(cleanSmsValue(`${'a'.repeat(29)}\u{1F600}`)).toBe('a'.repeat(29));
        expect(cleanSmsValue(`${'a'.repeat(29)}की`)).toBe('a'.repeat(29));
    });
});

it('the server copy is this file, line for line after its opening comment', () => {
    const body = (path: string) => readFileSync(resolve(__dirname, path), 'utf8').replace(/^\/\*\*[\s\S]*?\*\/\s*/, '');
    expect(body('../../../functions/src/shared/sms-texts.ts')).toBe(body('./sms-texts.ts'));
});
