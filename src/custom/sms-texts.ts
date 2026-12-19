/**
 * The text messages this app sends from its own Cloud Functions with sendAppSms():
 * each one's exact wording, as registered with the SMS provider, with its blanks and a
 * sample for each. An admin enters the provider's template ids on Settings > Text
 * messages. How, with an example: docs/app/app-sms.html. Arc CMS ships this empty and
 * never edits it again.
 */
import type { AppSmsText } from '../shared/utils/sms-texts';

export const CUSTOM_SMS_TEXTS: readonly AppSmsText[] = [];
