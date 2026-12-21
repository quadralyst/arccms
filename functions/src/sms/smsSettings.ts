/**
 * SMS settings (`Settings/sms`), shared by every feature that sends a text.
 *
 * With no document the provider is `log`: nothing leaves the system and every
 * message is written to `SmsLogs`, so a new site can exercise phone sign-in
 * before it has an SMS account. The MSG91 auth key is admin-only like every
 * other `Settings` field and is masked when the admin page reads it back.
 */
import { db } from '../init.js';
import { DEFAULT_COUNTRY_CODE } from '../auth/phoneNumber.js';
import { DEFAULT_SMS_DAILY_LIMIT, MAX_SMS_DAILY_LIMIT } from './smsDailyLimit.js';

export const SMS_PROVIDERS = ['log', 'msg91'] as const;
export type SmsProviderId = (typeof SMS_PROVIDERS)[number];

export interface SmsSettings {
    provider: SmsProviderId;
    /** Country code added to numbers typed without one. Digits only, e.g. `91`. */
    defaultCountryCode: string;
    /** Numbers outside these codes are refused, so nobody can run up an SMS bill abroad. */
    allowedCountryCodes: string[];
    msg91AuthKey: string;
    /** The MSG91 Template ID of the DLT-approved SMS template for codes; its text must contain `##OTP##`. */
    msg91OtpTemplateId: string;
    /**
     * Test provider only: the sign-in page also shows PIN reset codes. Off by default,
     * since anyone who knows a number could then reset its PIN (Settings, SMS warns).
     */
    showResetCodes: boolean;
    /** The provider's template id for each of the app's own texts (src/custom/sms-texts.ts), by text id. */
    textTemplateIds: Record<string, string>;
    /** Texts the site may send in a day (smsDailyLimit.ts); 300 unless an admin changes it. */
    dailyLimit: number;
}

export const DEFAULT_SMS_SETTINGS: SmsSettings = {
    provider: 'log',
    defaultCountryCode: DEFAULT_COUNTRY_CODE,
    allowedCountryCodes: [DEFAULT_COUNTRY_CODE],
    msg91AuthKey: '',
    msg91OtpTemplateId: '',
    showResetCodes: false,
    textTemplateIds: {},
    dailyLimit: DEFAULT_SMS_DAILY_LIMIT,
};

/** A whole number from 1 to the highest the settings take, else the default. */
export function readDailyLimit(value: unknown): number {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
    return Number.isInteger(n) && n >= 1 && n <= MAX_SMS_DAILY_LIMIT ? n : DEFAULT_SMS_DAILY_LIMIT;
}

function digits(value: unknown): string {
    return String(value ?? '').replace(/\D/g, '');
}

/** The saved template ids, trimmed, without the empty ones. */
function readTemplateIds(value: unknown): Record<string, string> {
    if (typeof value !== 'object' || value === null) return {};
    return Object.fromEntries(Object.entries(value)
        .map(([id, template]) => [id, typeof template === 'string' ? template.trim() : ''])
        .filter(([, template]) => template));
}

/** Stored settings with every gap filled from the defaults. */
export function resolveSmsSettings(raw: Record<string, unknown> | undefined): SmsSettings {
    const data = raw ?? {};
    const provider = SMS_PROVIDERS.includes(data['provider'] as SmsProviderId)
        ? (data['provider'] as SmsProviderId)
        : DEFAULT_SMS_SETTINGS.provider;
    const defaultCountryCode = digits(data['defaultCountryCode']) || DEFAULT_SMS_SETTINGS.defaultCountryCode;
    const listed = Array.isArray(data['allowedCountryCodes'])
        ? (data['allowedCountryCodes'] as unknown[]).map(digits).filter(Boolean)
        : [];
    // No list (or an emptied one) means the default country only, never everywhere.
    const allowed = listed.length ? listed : [defaultCountryCode];
    return {
        provider,
        defaultCountryCode,
        allowedCountryCodes: allowed,
        msg91AuthKey: typeof data['msg91AuthKey'] === 'string' ? data['msg91AuthKey'].trim() : '',
        msg91OtpTemplateId: typeof data['msg91OtpTemplateId'] === 'string' ? data['msg91OtpTemplateId'].trim() : '',
        showResetCodes: data['showResetCodes'] === true,
        textTemplateIds: readTemplateIds(data['textTemplateIds']),
        dailyLimit: readDailyLimit(data['dailyLimit']),
    };
}

export async function readSmsSettings(): Promise<SmsSettings> {
    const snap = await db.collection('Settings').doc('sms').get();
    return resolveSmsSettings(snap.data());
}
