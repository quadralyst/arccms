/**
 * The app's own text messages (src/custom/sms-texts.ts, docs/app/app-sms.html), as
 * Settings, Text messages lists them. The functions read the same list from
 * functions/src/sms-texts.gen.ts, which scripts/arc-features.mjs writes.
 */
import { CUSTOM_SMS_TEXTS } from '../../../custom/sms-texts';
import { resolveSmsTexts, type AppSmsText } from '../../../shared/utils/sms-texts';

export const SMS_TEXTS: readonly AppSmsText[] = resolveSmsTexts(CUSTOM_SMS_TEXTS);
