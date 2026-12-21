/**
 * An app's own text messages (docs/app/app-sms.html), declared in
 * src/custom/sms-texts.ts. In India a text reaches a phone only when it matches a
 * template registered beforehand, with a few blanks, so the app declares the exact
 * wording and its functions fill only the blanks (sendAppSms).
 *
 * Source of truth; functions/src/shared/sms-texts.ts is a mirror for the Cloud
 * Functions build, which cannot import from src/. sms-texts.spec.ts checks the two agree.
 */

/** One text message an app sends, as it is registered with the SMS provider. */
export interface AppSmsText {
    /** Its name in the app's code: lowercase letters, digits and single hyphens, up to 40 characters. */
    id: string;
    /** What admins see on Settings > Text messages. */
    name: string;
    /** The exact wording, with each blank in braces: `Hi {name}, your free time ends in {days} days.` */
    text: string;
    /** A sample value for each blank, shown to admins and used by a test send. */
    samples?: Readonly<Record<string, string>>;
    /**
     * The most of this text one number gets in a day (the site's day), from 1 to
     * MAX_PER_NUMBER_PER_DAY. Left out, there is no such limit: only the site's daily
     * one. Set it where a mistake in a loop could send one person the same text again
     * and again.
     */
    perNumberPerDay?: number;
}

/** The highest `perNumberPerDay` a text takes. */
export const MAX_PER_NUMBER_PER_DAY = 1000;

/**
 * The most characters of a blank's value; a longer one is cut. India's registered
 * templates take about this many in one blank, and the networks drop a text past it.
 */
export const MAX_SMS_BLANK = 30;

const TEXT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID = 40;
const BLANK = /\{([A-Za-z][A-Za-z0-9_]{0,29})\}/g;
/** Names a provider keeps for itself: MSG91 puts the number beside the blanks under this one. */
const RESERVED = ['mobiles'];

/** The blanks of a wording, in order, each once. */
export function smsBlanks(text: string): string[] {
    return [...new Set([...text.matchAll(BLANK)].map((match) => match[1]))];
}

/** The wording with each blank filled from `values`; a blank with no value stays as it is. */
export function fillSmsText(text: string, values: Readonly<Record<string, string>>): string {
    return text.replace(BLANK, (blank, name: string) => (Object.hasOwn(values, name) ? values[name] : blank));
}

/** A blank's value as it is sent: one line, trimmed, and at most MAX_SMS_BLANK characters, never half a letter. */
export function cleanSmsValue(value: string | number): string {
    const line = String(value).replace(/\s+/g, ' ').trim();
    if (line.length <= MAX_SMS_BLANK) return line;
    let cut = '';
    for (const { segment } of new Intl.Segmenter().segment(line)) {
        if (cut.length + segment.length > MAX_SMS_BLANK) break;
        cut += segment;
    }
    return cut.trim();
}

/** The app's texts with every sample listed; a mistake stops the build, saying which text and what to write. */
export function resolveSmsTexts(declared: readonly AppSmsText[] | undefined): AppSmsText[] {
    const fail = (message: string): never => {
        throw new Error(`src/custom/sms-texts.ts: ${message}`);
    };
    const filled = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
    if (declared === undefined) return [];
    if (!Array.isArray(declared)) fail('CUSTOM_SMS_TEXTS must be a list.');
    const ids = new Set<string>();
    return declared.map((entry) => {
        const { id, name, text, samples = {}, perNumberPerDay } = (entry ?? {}) as AppSmsText;
        if (typeof id !== 'string' || id.length > MAX_ID || !TEXT_ID.test(id)) {
            fail(`the id ${JSON.stringify(id)} must be lowercase letters, digits and single hyphens, up to ${MAX_ID} characters.`);
        }
        if (ids.has(id)) fail(`'${id}' is listed twice.`);
        ids.add(id);
        if (!filled(name)) fail(`'${id}' needs a name for admins.`);
        if (!filled(text) || text !== text.trim()) fail(`'${id}' needs its text, with no space before or after it.`);
        if (/[{}]/.test(text.replace(BLANK, ''))) {
            fail(`'${id}' has a brace that is not a blank. Write a blank as {name}: letters, digits and _, starting with a letter, up to 30.`);
        }
        const blanks = smsBlanks(text);
        for (const blank of blanks) {
            if (RESERVED.includes(blank.toLowerCase())) fail(`'${id}' cannot have a blank called {${blank}}; the SMS provider uses that name.`);
            const sample = Object.hasOwn(samples, blank) ? samples[blank] : undefined;
            if (!filled(sample)) fail(`'${id}' needs a sample for {${blank}}.`);
            if (cleanSmsValue(sample as string) !== sample) fail(`the sample for {${blank}} of '${id}' must be one line of at most ${MAX_SMS_BLANK} characters.`);
        }
        const unknown = Object.keys(samples).find((key) => !blanks.includes(key));
        if (unknown !== undefined) fail(`'${id}' has a sample for {${unknown}}, which is not in its text.`);
        if (perNumberPerDay !== undefined && !(Number.isInteger(perNumberPerDay) && perNumberPerDay >= 1 && perNumberPerDay <= MAX_PER_NUMBER_PER_DAY)) {
            fail(`'${id}' has perNumberPerDay ${JSON.stringify(perNumberPerDay)}: a whole number from 1 to ${MAX_PER_NUMBER_PER_DAY}, or leave it out for no limit.`);
        }
        return { id, name, text, samples: { ...samples }, ...(perNumberPerDay === undefined ? {} : { perNumberPerDay }) };
    });
}
