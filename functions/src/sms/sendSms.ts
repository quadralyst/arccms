/**
 * Send one SMS through the configured provider and record it in `SmsLogs`.
 *
 * Every message is logged, sent or not, so an admin can see what went out.
 * The log keeps the full text only for the `log` provider (nothing was sent,
 * and reading the code there is the point); for a real provider the code is
 * blanked out of the stored text.
 *
 * A real provider sends only while the day's limit allows (smsDailyLimit.ts): past
 * it the text is logged as `limited` and not sent. One the provider refuses is given
 * back to the day's count. An app's own text (`appText`, sendAppSms) stops earlier in the
 * day than a code does, and one declared with `perNumberPerDay` stops for a number
 * that had that many of it today (an admin's test send is not counted).
 */
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { maskPhone } from '../auth/phoneNumber.js';
import { SMS_PROVIDER_REGISTRY, SmsSendError, type SmsMessage } from './providers.js';
import { readSmsSettings, type SmsSettings } from './smsSettings.js';
import { appSmsLimit, countDailySms } from './smsDailyLimit.js';

export const SMS_LOGS_COLLECTION = 'SmsLogs';

export interface SmsResult {
    /**
     * `limited`: not sent, the day's limit of texts (for an app's own text, its share of it)
     * is reached, or this number had the text's `perNumberPerDay` of it today.
     */
    status: 'logged' | 'sent' | 'failed' | 'limited';
    logId: string;
    error?: string;
    /** With `failed`: the provider never clearly refused the text, so it may still arrive. */
    maybeSent?: boolean;
}

/** The text as stored in the log. */
export function loggedText(message: SmsMessage, keepCode: boolean): string {
    if (keepCode || !message.code) return message.text;
    return message.text.split(message.code).join('••••••');
}

/** The per-number limit an app's own text declared; an admin's test send is never counted. */
function perNumberLimit(message: SmsMessage): { to: string; textId: string; max: number } | undefined {
    const max = message.appText?.perNumberPerDay;
    return message.purpose === 'app' && message.appText && max ? { to: message.to, textId: message.appText.id, max } : undefined;
}

export async function sendSms(message: SmsMessage, settings?: SmsSettings): Promise<SmsResult> {
    const resolved = settings ?? (await readSmsSettings());
    const provider = SMS_PROVIDER_REGISTRY[resolved.provider];
    const ref = db.collection(SMS_LOGS_COLLECTION).doc();

    let status: SmsResult['status'] = provider.delivers ? 'sent' : 'logged';
    let error: string | undefined;
    let maybeSent = false;
    let providerMessageId: string | undefined;
    const counted = provider.delivers ? await countDailySms(resolved.dailyLimit, new Date(), !!message.appText, perNumberLimit(message)) : null;
    if (counted && !counted.ok) {
        status = 'limited';
        error = counted.reached === 'number'
            ? `This number had ${message.appText?.perNumberPerDay} of '${message.appText?.id}' today, the most its perNumberPerDay allows.`
            : message.appText
            ? `App messages stop at ${appSmsLimit(resolved.dailyLimit)} of the day's ${resolved.dailyLimit} texts, so sign-in codes still go out.`
            : `The daily limit of ${resolved.dailyLimit} texts is reached.`;
    } else {
        try {
            ({ providerMessageId } = await provider.send(message, resolved));
        } catch (err) {
            status = 'failed';
            error = err instanceof Error ? err.message : String(err);
            maybeSent = err instanceof SmsSendError && err.maybeSent;
            logger.error(`sendSms: ${provider.id} failed for ${maskPhone(message.to)}: ${error}`);
            // A text that may have gone out stays in the day's count: it may be billed.
            if (counted?.ok && !maybeSent) await counted.release();
        }
    }

    const record = {
        to: message.to,
        purpose: message.purpose,
        ...(message.appText ? { textId: message.appText.id } : {}),
        provider: provider.id,
        text: loggedText(message, !provider.delivers),
        status,
        ...(error ? { error } : {}),
        ...(providerMessageId ? { providerMessageId } : {}),
        createdAt: Timestamp.now(),
    };
    try {
        await ref.set(record);
    } catch (err) {
        // A text that went out is never reported as failed because its record was not written.
        if (status !== 'sent' && !maybeSent) throw err;
        logger.error(`sendSms: a text to ${maskPhone(message.to)} has no SMS log`, err);
    }

    return { status, logId: ref.id, ...(error ? { error } : {}), ...(maybeSent ? { maybeSent } : {}) };
}
