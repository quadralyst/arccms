/**
 * Admin: send a test SMS with the current settings (Settings, SMS).
 *
 * MSG91 sends only registered templates, so the test is the code template with
 * a made-up code, or with `text` one of the app's own texts (src/custom/sms-texts.ts)
 * filled with its samples. The result is also in SMS logs.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { randomInt } from 'node:crypto';
import { requireAdmin } from '../search/auth.js';
import { normalizePhone } from '../auth/phoneNumber.js';
import { readSmsSettings } from './smsSettings.js';
import { sendSms, type SmsResult } from './sendSms.js';
import { smsTexts } from '../sms-texts-choice.js';
import { fillSmsText } from '../shared/sms-texts.js';

/**
 * What the test answers: the send's result (`logged`, `sent`, `failed`, or `limited`
 * when the day's limit of texts is reached and nothing went) and the provider.
 */
export interface SendTestSmsResult extends SmsResult {
    provider: string;
}

export const sendTestSms = onCall(async (request): Promise<SendTestSmsResult> => {
    await requireAdmin(request);
    const settings = await readSmsSettings();
    const to = normalizePhone(request.data?.phone, settings.defaultCountryCode);
    if (!to) throw new HttpsError('invalid-argument', 'Enter a valid phone number.');

    const textId = request.data?.text;
    if (textId !== undefined) {
        const declared = smsTexts().find((t) => t.id === textId);
        if (!declared) throw new HttpsError('invalid-argument', 'This app has no such text message.');
        const values = declared.samples ?? {};
        const sent = await sendSms({ to, purpose: 'test', text: fillSmsText(declared.text, values), appText: { id: declared.id, values } }, settings);
        return { ...sent, provider: settings.provider };
    }

    const code = String(randomInt(100000, 1000000));
    const result = await sendSms({ to, purpose: 'test', code, text: `${code} is your test code. This is a test message.` }, settings);
    return { ...result, provider: settings.provider };
});
