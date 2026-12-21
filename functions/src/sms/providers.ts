/**
 * SMS providers. Each one takes a message and either delivers it or throws.
 *
 * `log` delivers nothing: `sendSms` records the full text in `SmsLogs`, which is
 * how codes are read while testing. `msg91` sends registered (DLT-approved) templates
 * through MSG91's template ("flow") API, since Indian regulation allows no free text:
 * a one-time code goes in the site's code template under the blank `##OTP##`, and an
 * app's own text (sendAppSms) in its template with each blank under its own name.
 * Codes do not use MSG91's OTP API: that one needs MSG91's separate OTP service, and
 * an account without it answers success and sends nothing.
 */
import type { SmsProviderId, SmsSettings } from './smsSettings.js';

export type SmsPurpose = 'otp' | 'test' | 'app';

export interface SmsMessage {
    /** E.164, e.g. `+919876543210`. */
    to: string;
    purpose: SmsPurpose;
    /** What the person would read. Kept in full only by the `log` provider. */
    text: string;
    /** The one-time code, for providers that fill it into a template. */
    code?: string;
    /**
     * One of the app's own texts (src/custom/sms-texts.ts) instead of a code: its id, the values
     * of its blanks (`text` has them filled in) and `perNumberPerDay` from its declaration.
     */
    appText?: { id: string; values: Readonly<Record<string, string>>; perNumberPerDay?: number };
}

/** A send that did not succeed. `maybeSent`: the provider never clearly refused it, so it may still arrive. */
export class SmsSendError extends Error {
    constructor(message: string, readonly maybeSent = false) {
        super(message);
        this.name = 'SmsSendError';
    }
}

export interface SmsDelivery {
    /** The provider's own id for the text (MSG91's request id, say), shown in SMS logs to look it up there. */
    providerMessageId?: string;
}

export interface SmsProvider {
    id: SmsProviderId;
    /** A real provider: its log entries never hold the code. */
    delivers: boolean;
    send(message: SmsMessage, settings: SmsSettings): Promise<SmsDelivery>;
}

export const logProvider: SmsProvider = {
    id: 'log',
    delivers: false,
    async send() {
        return {};
    },
};

export const MSG91_FLOW_URL = 'https://control.msg91.com/api/v5/flow';
/** The blank a code template holds the code in: `##OTP##`. MSG91 names are case-sensitive. */
export const MSG91_CODE_BLANK = 'OTP';
/** A text that has had no answer by now is given up on. */
const MSG91_TIMEOUT_MS = 15_000;

/** One send through MSG91's template API: the template and each blank by name, beside the number. */
function flowRequest(templateId: string, to: string, values: Readonly<Record<string, string>>, authKey: string): { url: string; init: RequestInit } {
    return {
        url: MSG91_FLOW_URL,
        init: {
            method: 'POST',
            headers: { authkey: authKey, 'Content-Type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ template_id: templateId, recipients: [{ ...values, mobiles: to.replace(/^\+/, '') }] }),
        },
    };
}

/** The request for a one-time code: the site's code template, with the code in `##OTP##`. Pure. */
export function buildMsg91CodeRequest(message: SmsMessage, settings: SmsSettings): { url: string; init: RequestInit } {
    return flowRequest(settings.msg91OtpTemplateId, message.to, { [MSG91_CODE_BLANK]: message.code ?? '' }, settings.msg91AuthKey);
}

/** The request for an app's own text: its template, with each blank under its own name. Pure. */
export function buildMsg91FlowRequest(message: SmsMessage, settings: SmsSettings): { url: string; init: RequestInit } {
    const { id, values } = message.appText!;
    return flowRequest(settings.textTemplateIds[id], message.to, values, settings.msg91AuthKey);
}

/** Failures before a connection was made: the provider cannot have the text. */
const NEVER_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];

async function sendThroughMsg91({ url, init }: { url: string; init: RequestInit }): Promise<SmsDelivery> {
    let response: Response;
    try {
        response = await fetch(url, { ...init, signal: AbortSignal.timeout(MSG91_TIMEOUT_MS) });
    } catch (err) {
        const code = (err as { cause?: { code?: string } }).cause?.code ?? '';
        throw new SmsSendError(`MSG91 did not answer${code ? ` (${code})` : ''}.`, !NEVER_CONNECTED.includes(code));
    }
    const body = (await response.json().catch(() => ({}))) as { type?: string; message?: string; request_id?: string };
    if (response.ok && body.type === 'success') return { providerMessageId: body.request_id || body.message };
    // MSG91 says no with `type: error` (also under HTTP 200) or a 4xx. Anything else is no clear answer.
    const refused = body.type === 'error' || (response.status >= 400 && response.status < 500);
    throw new SmsSendError(`MSG91: ${body.message || `HTTP ${response.status}`}`, !refused);
}

export const msg91Provider: SmsProvider = {
    id: 'msg91',
    delivers: true,
    async send(message, settings) {
        if (!settings.msg91AuthKey) throw new SmsSendError('MSG91 is not set up: add the auth key in Settings, Text messages.');
        if (message.appText) {
            if (!settings.textTemplateIds[message.appText.id]) {
                throw new SmsSendError(`'${message.appText.id}' has no template id: add it in Settings, Text messages.`);
            }
            return sendThroughMsg91(buildMsg91FlowRequest(message, settings));
        }
        if (!settings.msg91OtpTemplateId) {
            throw new SmsSendError('MSG91 is not set up: add the code template id in Settings, Text messages.');
        }
        if (!message.code) throw new SmsSendError('MSG91 sends only one-time codes and the app\'s registered texts.');
        return sendThroughMsg91(buildMsg91CodeRequest(message, settings));
    },
};

export const SMS_PROVIDER_REGISTRY: Record<SmsProviderId, SmsProvider> = {
    log: logProvider,
    msg91: msg91Provider,
};
