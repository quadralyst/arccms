import { IBaseModel } from '../../../../shared/models/base-model';

/** One SMS, sent or (with the Test provider) only recorded. Written by functions/src/sms/sendSms.ts. */
export interface ISmsLog extends IBaseModel {
    /** E.164, e.g. `+919876543210`. */
    to: string;
    purpose: 'otp' | 'test' | 'app' | string;
    /** One of the app's own texts (src/custom/sms-texts.ts): its id. */
    textId?: string;
    provider: 'log' | 'msg91' | string;
    /** The full text for the Test provider; the code is blanked for a real one. */
    text: string;
    /** `limited`: not sent, the site's daily limit of texts was reached (Settings, SMS). */
    status: 'logged' | 'sent' | 'failed' | 'limited';
    error?: string;
    /** The provider's own id for the text (MSG91's request id, a Twilio message SID), to look it up in the provider's logs. */
    providerMessageId?: string;
}

export const SMS_LOGS_COLLECTION = 'SmsLogs';
