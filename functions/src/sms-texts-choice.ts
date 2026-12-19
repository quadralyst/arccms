/**
 * The app's own text messages (src/custom/sms-texts.ts, docs/app/app-sms.html).
 * APP_SMS_TEXTS is generated from that file by scripts/arc-features.mjs before every
 * build and test run.
 */
import { APP_SMS_TEXTS } from './sms-texts.gen.js';
import type { AppSmsText } from './shared/sms-texts.js';

export function smsTexts(): readonly AppSmsText[] {
    return APP_SMS_TEXTS;
}
