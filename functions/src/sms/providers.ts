/**
 * SMS providers. Each one takes a message and either delivers it or throws.
 *
 * `log` delivers nothing: `sendSms` records the full text in `SmsLogs`, which is
 * how codes are read while testing. `msg91` uses MSG91's OTP API, which sends
 * the site's DLT-approved template with the code in `##OTP##` (Indian
 * regulation allows only registered templates, so free text cannot be sent), and its
 * template ("flow") API for an app's own texts (sendAppSms).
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
     * One of the app's own texts (src/custom/sms-texts.ts) instead of a code: its id and the
     * values of its blanks, for providers that send a registered template. `text` has them filled in.
     */
    /** An app's own text; `perNumberPerDay` from its declaration (src/custom/sms-texts.ts). */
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

export const MSG91_OTP_URL = 'https://control.msg91.com/api/v5/otp';

/** The request MSG91's OTP API expects. Pure, so it is tested without the network. */
export function buildMsg91OtpRequest(message: SmsMessage, settings: SmsSettings): { url: string; init: RequestInit } {
    const params = new URLSearchParams({
        template_id: settings.msg91OtpTemplateId,
        mobile: message.to.replace(/^\+/, ''),
        otp: message.code ?? '',
    });
    return {
        url: `${MSG91_OTP_URL}?${params.toString()}`,
        init: {
            method: 'POST',
            headers: { authkey: settings.msg91AuthKey, 'Content-Type': 'application/json', accept: 'application/json' },
            body: '{}',
        },
    };
}

export const MSG91_FLOW_URL = 'https://control.msg91.com/api/v5/flow';
/** An app's text that has had no answer by now is given up on. */
const MSG91_TIMEOUT_MS = 15_000;

/** The request MSG91's template API expects: each blank under its own name, beside the number. Pure. */
export function buildMsg91FlowRequest(message: SmsMessage, settings: SmsSettings): { url: string; init: RequestInit } {
    const { id, values } = message.appText!;
    return {
        url: MSG91_FLOW_URL,
        init: {
            method: 'POST',
            headers: { authkey: settings.msg91AuthKey, 'Content-Type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
                template_id: settings.textTemplateIds[id],
                recipients: [{ ...values, mobiles: message.to.replace(/^\+/, '') }],
            }),
        },
    };
}

/** Failures before a connection was made: the provider cannot have the text. */
const NEVER_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];

async function sendMsg91Template(message: SmsMessage, settings: SmsSettings): Promise<SmsDelivery> {
    if (!settings.msg91AuthKey) throw new SmsSendError('MSG91 is not set up: add the auth key in Settings, Text messages.');
    if (!settings.textTemplateIds[message.appText!.id]) {
        throw new SmsSendError(`'${message.appText!.id}' has no template id: add it in Settings, Text messages.`);
    }
    const { url, init } = buildMsg91FlowRequest(message, settings);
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
        if (message.appText) return sendMsg91Template(message, settings);
        if (!settings.msg91AuthKey || !settings.msg91OtpTemplateId) {
            throw new Error('MSG91 is not set up: add the auth key and the OTP template id in Settings, SMS.');
        }
        if (!message.code) throw new Error('MSG91 sends only one-time codes and the app\'s registered texts.');
        const { url, init } = buildMsg91OtpRequest(message, settings);
        const response = await fetch(url, init);
        const body = (await response.json().catch(() => ({}))) as { type?: string; message?: string; request_id?: string };
        if (!response.ok || body.type !== 'success') {
            throw new Error(`MSG91: ${body.message || `HTTP ${response.status}`}`);
        }
        return { providerMessageId: body.request_id || body.message };
    },
};

export const SMS_PROVIDER_REGISTRY: Record<SmsProviderId, SmsProvider> = {
    log: logProvider,
    msg91: msg91Provider,
};
