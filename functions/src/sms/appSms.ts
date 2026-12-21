/**
 * An app sends its own text messages (docs/app/app-sms.html).
 *
 * `sendAppSms` is the app kit's way for an app's Cloud Functions to send one of the
 * texts it declared in src/custom/sms-texts.ts, with its blanks filled, through the
 * provider in Settings, Text messages. Every text that gets as far as the provider, or
 * is held back by the day's limit, has a record in `SmsLogs`.
 */
import { logger } from 'firebase-functions/v2';
import { isAllowedCountry, maskPhone, normalizePhone } from '../auth/phoneNumber.js';
import { isFeatureOn } from '../feature-flags.js';
import { cleanSmsValue, fillSmsText, smsBlanks } from '../shared/sms-texts.js';
import { smsTexts } from '../sms-texts-choice.js';
import { sendSms } from './sendSms.js';
import { claimSmsSend, type SmsSendClaim } from './smsSendOnce.js';
import { DEFAULT_SMS_SETTINGS, readSmsSettings, type SmsSettings } from './smsSettings.js';

export interface SendAppSmsInput {
    /** The number, in any usual shape; without a country code it is in the site's default country. */
    to: string;
    /** The id of one of the app's texts (src/custom/sms-texts.ts). */
    text: string;
    /** A value for each blank of the text, and no others: one line, cut at 30 characters (MAX_SMS_BLANK). */
    values?: Readonly<Record<string, string | number>>;
    /**
     * A stable key naming the person and the occasion, such as `trial-ending-u1-2026-11-20`:
     * the same key never sends twice, whatever the number or the values.
     */
    dedupeKey?: string;
}

export type AppSmsRefusal = 'bad-number' | 'country-not-allowed' | 'empty-value';

export interface SendAppSmsResult {
    /**
     * - `sent`: the provider took it. `logged`: the Test provider, only recorded in SMS logs.
     * - `duplicate`: this `dedupeKey` was used before, or another run is sending it now.
     * - `limited`: app texts have stopped for today, for every number or, past the text's
     *   `perNumberPerDay`, for this one. `failed`: the provider did not take it.
     * - `refused`: not tried, see `reason`. `off`: the app has the sms feature off.
     */
    status: 'sent' | 'logged' | 'duplicate' | 'limited' | 'failed' | 'refused' | 'off';
    /** Its record in `SmsLogs`; null when there is none. */
    logId: string | null;
    /** With `refused`. */
    reason?: AppSmsRefusal;
    /** What went wrong, for the app's own logs. */
    error?: string;
    /** With `failed`: no clear answer from the provider, so it may still arrive, and its `dedupeKey` stays used. */
    maybeSent?: boolean;
}

/** A text as captureAppSms records it. */
export interface CapturedAppSms {
    /** E.164, e.g. `+919876543210`. */
    to: string;
    /** The text's id, and its wording with the blanks filled. */
    text: string;
    message: string;
    /** The values as sent: one line, trimmed and cut. */
    values: Record<string, string>;
    dedupeKey: string | null;
}

const MAX_KEY = 300;

function fail(message: string): never {
    throw new Error(`sendAppSms: ${message}`);
}

interface Composed {
    textId: string;
    perNumberPerDay?: number;
    message: string;
    values: Record<string, string>;
    empty?: string;
    dedupeKey?: string;
}

/** Check the text, its blanks and the key; a mistake in the app's code throws. */
function compose(input: SendAppSmsInput): Composed {
    if (!input || typeof input !== 'object') fail('give it { to, text, values }.');
    const declared = smsTexts().find((t) => t.id === input.text);
    if (!declared) fail(`there is no text '${String(input.text)}' in CUSTOM_SMS_TEXTS (src/custom/sms-texts.ts).`);
    const given = input.values ?? {};
    if (typeof given !== 'object' || Array.isArray(given)) fail("values is one value per blank, such as { name: 'Asha' }.");
    const blanks = smsBlanks(declared.text);
    const unknown = Object.keys(given).find((key) => !blanks.includes(key));
    if (unknown !== undefined) fail(`'${declared.id}' has no blank {${unknown}}.`);
    const values: Record<string, string> = {};
    for (const blank of blanks) {
        const value = Object.hasOwn(given, blank) ? given[blank] : undefined;
        if (typeof value !== 'string' && !Number.isFinite(value)) fail(`'${declared.id}' needs a value for {${blank}}: text or a number.`);
        values[blank] = cleanSmsValue(value as string | number);
    }
    const { dedupeKey } = input;
    if (dedupeKey !== undefined && (typeof dedupeKey !== 'string' || !dedupeKey.trim() || dedupeKey.length > MAX_KEY)) {
        fail(`dedupeKey must be text of 1 to ${MAX_KEY} characters.`);
    }
    return { textId: declared.id, perNumberPerDay: declared.perNumberPerDay, message: fillSmsText(declared.text, values), values, empty: blanks.find((b) => !values[b]), dedupeKey };
}

function refused(reason: AppSmsRefusal, error: string): SendAppSmsResult {
    return { status: 'refused', logId: null, reason, error };
}

type Countries = Pick<SmsSettings, 'defaultCountryCode' | 'allowedCountryCodes'>;

/** The number in E.164 and every blank filled, or why this text is not sent. */
function checkedNumber(to: unknown, text: Composed, countries: Countries): string | SendAppSmsResult {
    if (text.empty) return refused('empty-value', `The value for {${text.empty}} of '${text.textId}' is empty.`);
    const number = normalizePhone(to, countries.defaultCountryCode);
    if (!number) return refused('bad-number', 'The phone number is not valid.');
    if (!isAllowedCountry(number, countries.allowedCountryCodes)) {
        return refused('country-not-allowed', 'The phone number is outside the countries in Settings, Text messages.');
    }
    return number;
}

let captured: { texts: CapturedAppSms[]; countries: Countries } | null = null;

/**
 * For an app's unit tests: while it runs, sendAppSms checks its input exactly as for
 * real, then records the text here (status `sent`) instead of touching Firestore or a
 * provider; a `dedupeKey` already in `texts` is a `duplicate`. `stop()` ends it.
 * Numbers are Indian unless the options say otherwise.
 *
 *   const sms = captureAppSms();
 *   await remindParents();
 *   expect(sms.texts[0].message).toContain('ends in 2 days');
 *   sms.stop();
 */
export function captureAppSms(options: Partial<Countries> = {}): { texts: CapturedAppSms[]; stop: () => void } {
    const defaultCountryCode = options.defaultCountryCode ?? DEFAULT_SMS_SETTINGS.defaultCountryCode;
    const sink = { texts: [] as CapturedAppSms[], countries: { defaultCountryCode, allowedCountryCodes: options.allowedCountryCodes ?? [defaultCountryCode] } };
    captured = sink;
    return {
        texts: sink.texts,
        stop: () => {
            if (captured === sink) captured = null;
        },
    };
}

/**
 * Send one of the app's own texts. Throws, saying what to fix, when the app's code is
 * wrong: an unknown text, a blank with no value or one the text does not have. Anything
 * about this number, this value or the delivery comes back as the result, so one bad
 * number never stops a loop over many people.
 */
export async function sendAppSms(input: SendAppSmsInput): Promise<SendAppSmsResult> {
    const text = compose(input);
    if (!isFeatureOn('sms')) return { status: 'off', logId: null };
    const { dedupeKey, textId, values, message, perNumberPerDay } = text;

    if (captured) {
        const { texts, countries } = captured;
        const to = checkedNumber(input.to, text, countries);
        if (typeof to !== 'string') return to;
        if (dedupeKey && texts.some((t) => t.dedupeKey === dedupeKey)) return { status: 'duplicate', logId: null };
        texts.push({ to, text: textId, message, values, dedupeKey: dedupeKey ?? null });
        return { status: 'sent', logId: `captured-${texts.length}` };
    }

    let claim: SmsSendClaim | null = null;
    try {
        const settings = await readSmsSettings();
        const to = checkedNumber(input.to, text, settings);
        if (typeof to !== 'string') {
            logger.warn(`sendAppSms: '${textId}' not sent: ${to.error}`);
            return to;
        }
        if (dedupeKey) {
            claim = await claimSmsSend(dedupeKey, textId);
            if (!claim) return { status: 'duplicate', logId: null };
        }
        const result = await sendSms({ to, purpose: 'app', text: message, appText: { id: textId, values, ...(perNumberPerDay ? { perNumberPerDay } : {}) } }, settings);
        const went = result.status === 'sent' || result.status === 'logged' || result.maybeSent;
        await (went ? claim?.keep(result.logId) : claim?.giveBack());
        return result;
    } catch (err) {
        // Firestore failed before anything was sent (sendSms never throws after a send).
        await claim?.giveBack();
        const error = err instanceof Error ? err.message : String(err);
        logger.error(`sendAppSms: '${textId}' not sent to ${maskPhone(String(input.to ?? ''))}: ${error}`);
        return { status: 'failed', logId: null, error };
    }
}
