/**
 * What a code is for, as its email says it: "Use this code to <words>." and the subject
 * "Your code to <words>" (template `fresh_code_email`, tag `##CODE_FOR##`;
 * docs/app/fresh-code.html#the-email). Arc CMS words its own purposes; an app words its
 * own, or rewords Arc CMS's, in functions/src/custom/fresh-code-purposes.ts, in English
 * or by language. A purpose nobody worded says "confirm it's you".
 */
import { FRESH_CODE_PURPOSES } from '../custom/fresh-code-purposes.js';

/** Words for one purpose: English, or by language code (`{ en: '...', de: '...' }`). */
export type FreshCodeWords = string | Readonly<Record<string, string>>;
/** What `FRESH_CODE_PURPOSES` holds: words by purpose, such as `'pos-setup': 'set up a new till'`. */
export type FreshCodePurposes = Readonly<Record<string, FreshCodeWords>>;

/** For a purpose nobody worded. */
export const DEFAULT_CODE_FOR = "confirm it's you";

/** The purpose of a code that lets a PIN account in on a new device (signupOtp.ts, `device`). */
export const NEW_DEVICE_PURPOSE = 'new-device';

/** Arc CMS's own purposes (freshCode.ts, linkIdentifiers.ts, accountCallables.ts, setPin.ts). */
export const ARC_CODE_FOR: FreshCodePurposes = {
    'delete-account': 'delete your account',
    'link-email': 'add or change the email on your account',
    'link-phone': 'add or change the phone number on your account',
    'reset-pin': 'reset your PIN',
    [NEW_DEVICE_PURPOSE]: 'sign in on a new device',
};

const PURPOSE = /^[a-z][a-z0-9_-]{1,40}$/;
const LANGUAGE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;
/** Long enough for any action, short enough for a subject line. */
const MAX_WORDS = 80;

/**
 * The problems with an app's words, one line each; empty when they can be used. Checked
 * when the functions load, so a mistake fails the deploy with the reason.
 */
export function freshCodePurposeProblems(purposes: unknown): string[] {
    if (typeof purposes !== 'object' || purposes === null || Array.isArray(purposes)) {
        return [`FRESH_CODE_PURPOSES must be an object, such as { 'pos-setup': 'set up a new till' }.`];
    }
    const problems: string[] = [];
    const words = (where: string, text: unknown) => {
        if (typeof text !== 'string' || !text.trim()) problems.push(`${where}: give the words, such as 'set up a new till'.`);
        else if (text.length > MAX_WORDS) problems.push(`${where}: keep it under ${MAX_WORDS} characters; it goes in the subject line.`);
        else if (/##|[<>]/.test(text)) problems.push(`${where}: plain words only, no tags or HTML.`);
    };
    for (const [purpose, value] of Object.entries(purposes)) {
        if (!PURPOSE.test(purpose) || purpose.includes('__')) {
            problems.push(`'${purpose}' is not a purpose: lower case letters, digits, - and _, starting with a letter.`);
            continue;
        }
        if (typeof value === 'string') {
            words(`'${purpose}'`, value);
            continue;
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.keys(value).length) {
            problems.push(`'${purpose}': give the words, or the words by language such as { en: '...', de: '...' }.`);
            continue;
        }
        for (const [language, text] of Object.entries(value)) {
            if (!LANGUAGE.test(language)) problems.push(`'${purpose}': '${language}' is not a language code, such as de or pt-BR.`);
            else words(`'${purpose}' in ${language}`, text);
        }
    }
    return problems;
}

/** Throws with every problem in the app's words, so the functions do not load with a mistake. */
export function assertFreshCodePurposes(purposes: unknown): void {
    const problems = freshCodePurposeProblems(purposes);
    if (problems.length) throw new Error(`functions/src/custom/fresh-code-purposes.ts:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
}

assertFreshCodePurposes(FRESH_CODE_PURPOSES);

/**
 * The words for a purpose in a language: the app's, else Arc CMS's; that language, else
 * its base (`de` for `de-CH`), else English, else the first given. Undefined when nobody
 * worded the purpose: the email then says DEFAULT_CODE_FOR.
 */
export function codeForWords(purpose: string, language?: string, app: FreshCodePurposes = FRESH_CODE_PURPOSES): string | undefined {
    const entry = Object.prototype.hasOwnProperty.call(app, purpose) ? app[purpose] : ARC_CODE_FOR[purpose];
    if (entry === undefined) return undefined;
    if (typeof entry === 'string') return entry;
    const lang = (language || '').toLowerCase();
    const byLang = new Map(Object.entries(entry).map(([code, text]) => [code.toLowerCase(), text]));
    return byLang.get(lang) ?? byLang.get(lang.split('-')[0]) ?? byLang.get('en') ?? Object.values(entry)[0];
}
