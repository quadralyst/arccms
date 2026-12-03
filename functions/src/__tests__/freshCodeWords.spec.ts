/**
 * What a code is for, in its email (docs/app/fresh-code.html#the-email): Arc CMS's own
 * purposes, an app's in functions/src/custom/fresh-code-purposes.ts, by language, and the
 * checks that fail a deploy on a mistake.
 */
import { describe, expect, it } from 'vitest';
import { ARC_CODE_FOR, codeForWords, freshCodePurposeProblems, NEW_DEVICE_PURPOSE } from '../auth/freshCodeWords.js';
import { DELETE_ACCOUNT_PURPOSE } from '../auth/freshCode.js';
import { LINK_FRESH_PURPOSE } from '../auth/linkIdentifiers.js';

describe('codeForWords', () => {
    it("words Arc CMS's own purposes", () => {
        expect(codeForWords(DELETE_ACCOUNT_PURPOSE)).toBe('delete your account');
        expect(codeForWords(LINK_FRESH_PURPOSE.email)).toBe('add or change the email on your account');
        expect(codeForWords(LINK_FRESH_PURPOSE.phone)).toBe('add or change the phone number on your account');
        expect(codeForWords(NEW_DEVICE_PURPOSE)).toBe('sign in on a new device');
    });

    it('leaves a purpose nobody worded to the email, which says "confirm it\'s you"', () => {
        expect(codeForWords('pos-setup')).toBeUndefined();
    });

    it("takes the app's words, which can reword Arc CMS's", () => {
        const app = { 'pos-setup': 'set up a new till', 'delete-account': 'close your account' };
        expect(codeForWords('pos-setup', 'en', app)).toBe('set up a new till');
        expect(codeForWords('delete-account', 'en', app)).toBe('close your account');
        expect(codeForWords('link-email', 'en', app)).toBe(ARC_CODE_FOR['link-email']);
    });

    it("picks the person's language, then its base, then English, then the first given", () => {
        const app = { 'pos-setup': { en: 'set up a new till', de: 'eine neue Kasse einrichten', 'pt-BR': 'configurar um novo caixa' } };
        expect(codeForWords('pos-setup', 'de', app)).toBe('eine neue Kasse einrichten');
        expect(codeForWords('pos-setup', 'de-CH', app)).toBe('eine neue Kasse einrichten');
        expect(codeForWords('pos-setup', 'PT-br', app)).toBe('configurar um novo caixa');
        expect(codeForWords('pos-setup', 'fr', app)).toBe('set up a new till');
        expect(codeForWords('pos-setup', undefined, { 'pos-setup': { de: 'eine neue Kasse einrichten' } })).toBe('eine neue Kasse einrichten');
        // Words in English only: the same in any language.
        expect(codeForWords('pos-setup', 'de', { 'pos-setup': 'set up a new till' })).toBe('set up a new till');
    });
});

describe('the checks on functions/src/custom/fresh-code-purposes.ts', () => {
    it("finds nothing wrong with Arc CMS's own words, or an app's that are fine", () => {
        expect(freshCodePurposeProblems(ARC_CODE_FOR)).toEqual([]);
        expect(freshCodePurposeProblems({})).toEqual([]);
        expect(freshCodePurposeProblems({ 'pos-setup': 'set up a new till', export_all: { en: 'export everything', 'pt-BR': 'exportar tudo' } })).toEqual([]);
    });

    it('names each mistake, so the deploy fails saying what to fix', () => {
        expect(freshCodePurposeProblems([])).toEqual(["FRESH_CODE_PURPOSES must be an object, such as { 'pos-setup': 'set up a new till' }."]);
        expect(freshCodePurposeProblems({
            'POS setup': 'x',
            empty: ' ',
            long: 'x'.repeat(81),
            tagged: 'see ##NAME##',
            html: 'set <b>up</b>',
            none: {},
            'bad-lang': { english: 'x' },
            'no-text': { de: '' },
        })).toEqual([
            "'POS setup' is not a purpose: lower case letters, digits, - and _, starting with a letter.",
            "'empty': give the words, such as 'set up a new till'.",
            "'long': keep it under 80 characters; it goes in the subject line.",
            "'tagged': plain words only, no tags or HTML.",
            "'html': plain words only, no tags or HTML.",
            "'none': give the words, or the words by language such as { en: '...', de: '...' }.",
            "'bad-lang': 'english' is not a language code, such as de or pt-BR.",
            "'no-text' in de: give the words, such as 'set up a new till'.",
        ]);
    });
});
