import { Timestamp } from 'firebase-admin/firestore';
import { constant } from '../constant.js';
import { db } from '../init.js';
import nodemailer from 'nodemailer';
import { EmailLogData, EmailSettings, ProcessedTemplate } from '../types.js';
import { checkQuota, incrementSendCount, resolveProviderLimits } from './emailCounter.js';
import { getMiscSettings } from '../shared/site-settings.js';
import { addressLine, senderNameFor, siteName } from '../email-core/sender.js';
import { POWERED_BY_EMAIL_HTML } from '../shared/html-document.js';
import { buildUnsubscribeUrl, buildPreferencesUrl } from '../email-core/unsubscribeToken.js';
import { getUnsubscribeSecret } from '../email-core/unsubscribeSecret.js';
import { APP_TAG_PATTERN } from '../app-audience/mergeFields.js';
import { loadAttachments } from '../email-core/emailAttachments.js';
import { emitEmailOutcome } from '../email-core/appEmailOutcome.js';
import { codeHidden } from '../email-core/codeHidden.js';
import { DEFAULT_CODE_FOR } from '../auth/freshCodeWords.js';

/** A file as the providers take it. */
type MailAttachment = { filename: string; contentType: string; content: Buffer };

/** Base retry backoff unit: 5 minutes. */
const RETRY_BASE_MS = 5 * 60 * 1000;
/** Delay before re-checking a quota-deferred send. */
const QUOTA_DEFER_MS = 15 * 60 * 1000;
/** Default max delivery attempts (mirrors queueEmail DEFAULT_MAX_ATTEMPTS). */
const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * Custom contact-field merge tag (U4.5): `##FIELD:key##`, optionally with a
 * fallback — `##FIELD:company|your company##`.
 *
 * The fallback is why this exists: two forms feeding one list collect different
 * fields, so a template referencing a field only some recipients have would
 * otherwise render a blank gap for the rest.
 */
const FIELD_TAG_PATTERN = /##FIELD:([a-zA-Z0-9_]+)(?:\|([^#]*))?##/g;

// App user field merge tag (App audience, CO6.5a): APP_TAG_PATTERN in
// app-audience/mergeFields.ts, resolved from the host fields the queue copied
// onto the log (`appFields`).

/**
 * Every merge tag form in one pattern, so a template is resolved in a single
 * pass: `##FIELD:key|fb##` (groups 1, 2), `##APP.path|fb##` (3, 4) and
 * `##TAG##` (5). A resolved value is never scanned again, so a value that
 * itself looks like a tag (a host user named `##UNSUBSCRIBE_SECRET##`) stays
 * plain text.
 */
const MERGE_TAG_PATTERN = new RegExp(
    `${FIELD_TAG_PATTERN.source}|${APP_TAG_PATTERN.source}|##([A-Z_]+)##`,
    'g',
);

/**
 * The only `Settings/email` keys a `##TAG##` may read (`##SENDER_NAME##`,
 * `##LIVE_URL##`...). The rest of that document holds provider credentials
 * and the unsubscribe signing secret.
 */
const SETTINGS_TAG_KEYS = ['companyName', 'senderName', 'senderEmail', 'replyToEmail', 'liveUrl'] as const;

/** Log fields that are plumbing, not merge data: never read by a `##TAG##`. */
const LOG_KEYS_NEVER_MERGED = new Set(['bcc', 'template', 'text', 'emailHash', 'contactFields', 'appFields', 'appData', 'attachments']);

/**
 * A merge value as HTML text. Values come from people (names, host app
 * fields, event data), so markup in them is shown, never rendered. Line
 * breaks become `<br>` so multi-line values keep their shape.
 */
export function mergeValueHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\r?\n/g, '<br>');
}

/** A merge value for the subject line: plain text on one line. */
function mergeValueSubject(value: string): string {
    return value.replace(/[\r\n]+/g, ' ');
}

/**
 * Build a 1x1 tracking-pixel <img> tag.
 * Returns an empty string when TRACKING_PIXEL_URL is not configured.
 */
function buildTrackingPixel(emailId: string, trackingUrl?: string): string {
    const url = trackingUrl || constant.TRACKING_PIXEL_URL;
    if (!url) return '';
    return `<img src="${url}?emailId=${emailId}" width="1" height="1" style="opacity:0; position:absolute; top:-9999px; left:-9999px;" alt=""/>`;
}

// The code redaction lives in its own module so queueEmail can use it on a blocked send.
export { CODE_PLACEHOLDER, codeHidden } from '../email-core/codeHidden.js';

/**
 * A log that is never sent (a gate in queueEmail or the kill switch below stopped
 * it), with its tags filled in as the email would have read: Email Logs then shows
 * the subject and body, not a raw `##TITLE##`. A one-time code in it is hidden, as
 * on a sent email. Filling in fails only on a broken template, and a skipped email
 * is never worth an error: the log then keeps the template, the code still hidden.
 */
export async function skippedLogFields(log: EmailLogData, settings: EmailSettings | undefined): Promise<Record<string, unknown>> {
    if (!log.template && !log.subject) return codeHidden(log.otp, undefined);
    try {
        const composed = await processEmailTemplate(log, settings);
        return {
            processedSubject: composed.subject,
            processedTemplate: composed.template,
            usedTags: composed.usedTags,
            unmappedTags: composed.unmappedTags,
            ...codeHidden(log.otp, composed),
        };
    } catch (err) {
        console.warn('skippedLogFields: could not fill in the tags', err);
        return codeHidden(log.otp, undefined);
    }
}

/**
 * `readSettings`: Settings/email as the caller read it a moment ago (a sign-in
 * code sent by the call that queued it, specs/sign-in-speed-spec.md SP-D13).
 * Without it, as from the trigger and the retries, they are read here.
 */
export async function sendMail(emailLogsData: EmailLogData, emailLogsId: string, readSettings?: EmailSettings): Promise<void> {
    const logRef = db.collection('EmailLogs').doc(emailLogsId);

    const currentAttempts = emailLogsData.attempts || 0;
    const maxAttempts = emailLogsData.maxAttempts || DEFAULT_MAX_ATTEMPTS;

    let updatedTemplate: ProcessedTemplate | undefined;
    let activeProvider = 'smtp';

    const settings = readSettings ?? ((await db.collection('Settings').doc('email').get()).data() as EmailSettings | undefined);

    // Belt-and-braces kill-switch (chokepoint 2): if email was disabled after
    // this doc was queued, mark it skipped rather than sending. Re-checked on
    // every retry attempt too.
    if (!settings?.isEnabled || !settings?.activeProvider) {
        console.log('Email sending is disabled in settings.');
        // Never sent and never retried, so the code it carries is not needed again.
        await logRef.update({
            status: 'skipped',
            skipReason: 'email_disabled',
            sendingTime: Timestamp.now(),
            ...(await skippedLogFields(emailLogsData, settings)),
        });
        await emitEmailOutcome(emailLogsId, { ...emailLogsData, status: 'skipped', skipReason: 'email_disabled' });
        return;
    }

    activeProvider = settings.activeProvider || 'smtp';

    // Debug Provider (Log Only): a SIMULATED provider — record the composed
    // email, never call a network provider, and never consume quota.
    const isDebugProvider = activeProvider === 'debug_log';

    // Universal quota/rate-limit enforcement for ALL real sends (spec §Phase-1.3).
    // Exhausted ⇒ defer and let retryPendingEmails pick it up when quota resets.
    if (!isDebugProvider) try {
        const limits = resolveProviderLimits(activeProvider, settings.providerRateLimits);
        const quota = await checkQuota(activeProvider, limits);
        if (!quota.ok) {
            console.warn(`sendMail: quota exhausted for ${activeProvider}; deferring ${emailLogsId}.`);
            await logRef.update({
                status: 'deferred',
                skipReason: 'quota',
                nextAttemptAt: Timestamp.fromMillis(Date.now() + QUOTA_DEFER_MS),
                activeProvider,
            });
            return;
        }
    } catch (quotaErr) {
        console.warn('sendMail: quota check failed, proceeding with send:', quotaErr);
    }

    // Unsubscribe and preference links need the site's secret; it is created
    // on first use rather than expected in Settings/email (see unsubscribeSecret.ts).
    settings.unsubscribeSecret = await getUnsubscribeSecret(settings.unsubscribeSecret);

    // Who it comes from, decided here so every kind of email and every provider agrees, and
    // the log records what went out. A template can have no sender of its own.
    const senderName = await senderNameFor(emailLogsData.senderName, settings);
    const senderEmail = emailLogsData.senderEmail || settings.senderEmail || '';
    const senderChanged = senderName !== emailLogsData.senderName || senderEmail !== emailLogsData.senderEmail;
    const senderFields = senderChanged ? { senderName, senderEmail } : {};
    emailLogsData = { ...emailLogsData, senderName, senderEmail };

    try {
        updatedTemplate = await processEmailTemplate(emailLogsData, settings);

        // Conditionally append the "Built with Arc CMS" line
        try {
            const miscSettings = await getMiscSettings();
            if (miscSettings.showPoweredBy) {
                updatedTemplate.template += POWERED_BY_EMAIL_HTML;
            }
        } catch (brandingErr) {
            console.warn('Failed to check showPoweredBy setting, skipping branding:', brandingErr);
        }

        // Marketing sends carry List-Unsubscribe headers (RFC 2369 / 8058).
        const unsubHeaders = buildListUnsubscribeHeaders(emailLogsData, settings);

        // Debug Provider (Log Only): record the fully-composed email but never
        // call a provider. The stored processedTemplate/processedSubject is the
        // exact message that would have been sent — verifiable from EmailLogs alone.
        const logOnly = isDebugProvider;

        // The files beside the log (emailAttachments.ts), read on every attempt. The
        // Simulated provider sends nothing, so it leaves them where Email Logs shows them.
        const attachments: MailAttachment[] = logOnly ? [] : await loadAttachments(emailLogsData.attachments);

        let result: { messageId?: string } | undefined;

        if (logOnly) {
            result = { messageId: `debug-log-provider:${emailLogsId}` };
            console.log(`sendMail: Debug Provider (Log Only) — recorded ${emailLogsId} without sending.`);
        } else {
            switch (activeProvider) {
                case 'resend':
                    result = await sendResendMail(emailLogsData, updatedTemplate, settings, unsubHeaders, attachments);
                    break;
                case 'gmail':
                    result = await sendGmailMail(emailLogsData, updatedTemplate, settings, unsubHeaders, attachments);
                    break;
                case 'smtp':
                default:
                    result = await sendSmtpMail(emailLogsData, updatedTemplate, settings, unsubHeaders, attachments);
                    break;
            }
        }

        const updateData: Record<string, any> = {
            status: 'success',
            attempts: currentAttempts + 1,
            sendingTime: Timestamp.now(),
            processedSubject: updatedTemplate.subject,
            processedTemplate: updatedTemplate.template,
            usedTags: updatedTemplate.usedTags,
            unmappedTags: updatedTemplate.unmappedTags,
            activeProvider,
            ...senderFields,
        };
        if (logOnly) updateData.logOnly = true;
        else Object.assign(updateData, codeHidden(emailLogsData.otp, updatedTemplate));

        if (result?.messageId) {
            updateData.messageId = result.messageId;
        }

        await logRef.update(updateData);
        await emitEmailOutcome(emailLogsId, { ...emailLogsData, ...updateData });

        // Increment daily/hourly send counters (skip in log-only — no real send).
        if (!logOnly) {
            try {
                await incrementSendCount(activeProvider);
            } catch (counterErr) {
                console.warn('Failed to increment email counter:', counterErr);
            }
        }
    } catch (err) {
        // Transient failure ⇒ retry with exponential backoff until maxAttempts.
        const newAttempts = currentAttempts + 1;
        const exhausted = newAttempts >= maxAttempts;

        const failData: Record<string, any> = {
            status: exhausted ? 'failed' : 'retrying',
            attempts: newAttempts,
            sendingTime: Timestamp.now(),
            activeProvider,
            errorMessage: err instanceof Error ? err.message : String(err),
            ...senderFields,
        };
        if (!exhausted) {
            failData.nextAttemptAt = Timestamp.fromMillis(
                Date.now() + RETRY_BASE_MS * Math.pow(2, newAttempts),
            );
        }
        if (updatedTemplate) {
            failData.processedSubject = updatedTemplate.subject;
            failData.processedTemplate = updatedTemplate.template;
            failData.usedTags = updatedTemplate.usedTags;
            failData.unmappedTags = updatedTemplate.unmappedTags;
        }
        // A retry still needs the code; one that will not be tried again does not.
        if (exhausted && !isDebugProvider) Object.assign(failData, codeHidden(emailLogsData.otp, updatedTemplate));
        await logRef.update(failData);
        if (exhausted) await emitEmailOutcome(emailLogsId, { ...emailLogsData, ...failData });
        console.error(
            `Error sending email ${emailLogsId} (attempt ${newAttempts}/${maxAttempts}, ${exhausted ? 'failed' : 'will retry'}):`,
            err,
        );
    }
}

/**
 * Build List-Unsubscribe / List-Unsubscribe-Post headers for marketing sends.
 * Returns an empty object for transactional email or when no unsubscribe URL
 * can be built (missing secret).
 */
function buildListUnsubscribeHeaders(
    emailLogsData: EmailLogData,
    settings: EmailSettings,
): Record<string, string> {
    if (emailLogsData.category !== 'marketing') return {};
    const url = buildUnsubscribeUrl(emailLogsData.toEmail, settings.unsubscribeSecret, settings.liveUrl);
    if (!url) return {};
    return {
        'List-Unsubscribe': `<${url}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
}

async function sendSmtpMail(emailLogsData: EmailLogData, updatedTemplate: ProcessedTemplate, settings: EmailSettings, extraHeaders: Record<string, string> = {}, attachments: MailAttachment[] = []) {
    const smtpSettings = settings?.smtp || {} as Partial<import('../types.js').SmtpConfig>;

    const transporterMail = nodemailer.createTransport({
        host: smtpSettings.host,
        port: smtpSettings.port || 587,
        secure: smtpSettings.secure || false,
        auth: {
            user: smtpSettings.user || settings?.smtpUser,
            pass: smtpSettings.password || settings?.smtpPassword,
        },
    });

    return await transporterMail.sendMail({
        from: addressLine(emailLogsData.senderName, emailLogsData.senderEmail),
        to: addressLine(emailLogsData.toName, emailLogsData.toEmail),
        subject: updatedTemplate.subject,
        text: emailLogsData.text,
        replyTo: emailLogsData.replyTo || settings.replyToEmail,
        html: updatedTemplate.template + buildTrackingPixel(emailLogsData.id ?? '', settings.trackingPixelUrl),
        bcc: emailLogsData.bcc || undefined,
        headers: extraHeaders,
        ...(attachments.length ? { attachments } : {}),
    });
}

async function sendResendMail(emailLogsData: EmailLogData, updatedTemplate: ProcessedTemplate, settings: EmailSettings, extraHeaders: Record<string, string> = {}, attachments: MailAttachment[] = []) {
    const resendConfig = settings?.resend;
    if (!resendConfig?.apiKey) {
        throw new Error('Resend API Key is missing');
    }

    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${resendConfig.apiKey}`,
        },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
            from: addressLine(emailLogsData.senderName, emailLogsData.senderEmail),
            to: [emailLogsData.toEmail],
            subject: updatedTemplate.subject,
            html: updatedTemplate.template + buildTrackingPixel(emailLogsData.id ?? '', settings.trackingPixelUrl),
            text: emailLogsData.text,
            reply_to: emailLogsData.replyTo || settings.replyToEmail,
            ...(Object.keys(extraHeaders).length ? { headers: extraHeaders } : {}),
            ...(attachments.length ? {
                attachments: attachments.map((a) => ({ filename: a.filename, content: a.content.toString('base64'), content_type: a.contentType })),
            } : {}),
        }),
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(`Resend Error: ${JSON.stringify(error)}`);
    }

    const data = await response.json();
    return { messageId: data.id };
}

async function sendGmailMail(emailLogsData: EmailLogData, updatedTemplate: ProcessedTemplate, settings: EmailSettings, extraHeaders: Record<string, string> = {}, attachments: MailAttachment[] = []) {
    const gmailSettings = settings?.gmail || {} as Partial<import('../types.js').GmailConfig>;
    const transporter = nodemailer.createTransport({
        service: 'gmail',
        secure: true,
        auth: {
            user: gmailSettings.user,
            pass: gmailSettings.password,
        },
    });

    return await transporter.sendMail({
        from: addressLine(emailLogsData.senderName, emailLogsData.senderEmail),
        to: addressLine(emailLogsData.toName, emailLogsData.toEmail),
        subject: updatedTemplate.subject,
        text: emailLogsData.text,
        html: updatedTemplate.template + buildTrackingPixel(emailLogsData.id ?? '', settings.trackingPixelUrl),
        replyTo: emailLogsData.replyTo || settings.replyToEmail || undefined,
        bcc: emailLogsData.bcc || undefined,
        headers: extraHeaders,
        ...(attachments.length ? { attachments } : {}),
    });
}


export async function processEmailTemplate(
    emailLogsData: EmailLogData,
    configData: EmailSettings | undefined,
    customReplacements?: Record<string, string | (() => string)>
): Promise<ProcessedTemplate> {
    // HMAC-token unsubscribe link keyed by the recipient's emailHash — fixes the
    // historical empty-userId bug. Empty when no unsubscribeSecret is configured.
    const unsubscribe_link = buildUnsubscribeUrl(emailLogsData.toEmail, configData?.unsubscribeSecret, configData?.liveUrl);
    const preferences_link = buildPreferencesUrl(emailLogsData.toEmail, configData?.unsubscribeSecret, configData?.liveUrl);

    // The company name for ##COMPANY_NAME## (the footer, the logo's alt text): Settings,
    // Email's, else the site's name, so a site that never filled it in is still named
    // ("© 2026 My Site", not "© 2026 ."). The site is read only when the email needs it.
    const usesCompanyName = /##COMPANY_NAME##/.test(`${emailLogsData.template || ''}${emailLogsData.subject || ''}`);
    const companyName = configData?.companyName?.trim() || (usesCompanyName ? await siteName() : '');

    // Default tag mappings - automatically maps tags to data paths
    const defaultMappings: Record<string, () => string> = {
        OTP: () => emailLogsData.otp || '',
        RECEIVER_NAME: () =>
            emailLogsData?.toName ||
            emailLogsData?.toEmail?.split('@')[0] || '',
        // ##NAME## is an alias for ##RECEIVER_NAME## — both resolve the same way
        NAME: () =>
            emailLogsData?.toName ||
            emailLogsData?.toEmail?.split('@')[0] || '',
        COMPANY_NAME: () => companyName,
        // What a code is for, said in its email (fresh_code_email, auth/freshCodeWords.ts).
        CODE_FOR: () => emailLogsData.codeFor || DEFAULT_CODE_FOR,
        PAYMENT_AMOUNT: () => {
            const currency = emailLogsData?.currency || 'INR';
            const price = emailLogsData?.price || '';
            return price ? `${currency} ${price}` : '';
        },
        WAITLIST: () => emailLogsData?.waitlistName || '',
        UNSUBSCRIBE_LINK: () => unsubscribe_link || '',
        PREFERENCES_LINK: () => preferences_link || '',
    };

    const template = emailLogsData.template || '';
    const subject = emailLogsData.subject || '';

    // Custom contact fields (U4.5): ##FIELD:key## or ##FIELD:key|fallback##. An
    // explicit FIELD: prefix keeps custom fields from colliding with built-in
    // tags (a field named `company` vs ##COMPANY_NAME##).
    const fieldValues = (emailLogsData as unknown as { contactFields?: Record<string, unknown> }).contactFields || {};
    // App user fields (CO6.5a): ##APP.<path>##, from the host fields on the log.
    const appValues = (emailLogsData as unknown as { appFields?: Record<string, unknown> }).appFields || {};
    const orFallback = (raw: unknown, fallback?: string): string =>
        raw === undefined || raw === null || raw === '' ? fallback ?? '' : String(raw);

    // An app's tag data (sendAppEmail): text, or `{ html }` put in as written.
    const appData = (emailLogsData.appData || {}) as Record<string, unknown>;
    const logData = emailLogsData as unknown as Record<string, unknown>;
    const settingsData = pickSettingsTagData(configData);
    const foundTags = new Set<string>();
    const unmappedTags: string[] = [];
    const tagValues = new Map<string, string>();

    // Priority: custom > default > auto-detect from the log, then settings.
    const tagValue = (tag: string): string => {
        const known = tagValues.get(tag);
        if (known !== undefined) return known;
        let value: string;
        const custom = customReplacements?.[tag];
        if (custom) {
            value = typeof custom === 'function' ? custom() : String(custom);
        } else if (defaultMappings[tag]) {
            value = defaultMappings[tag]();
        } else {
            const autoValue = autoDetectValue(tag, logData, settingsData);
            if (autoValue === null) unmappedTags.push(tag);
            value = autoValue ?? ''; // Replace with empty string if not found
        }
        tagValues.set(tag, value);
        return value;
    };

    const valueOf = (
        fieldKey: string | undefined, fieldFallback: string | undefined,
        appPath: string | undefined, appFallback: string | undefined,
        tag: string | undefined,
    ): string | { html: string } => {
        if (fieldKey !== undefined) return orFallback(fieldValues[fieldKey], fieldFallback);
        if (appPath !== undefined) return orFallback(appValues[appPath], appFallback);
        foundTags.add(tag as string);
        const own = appData[tag as string];
        if (isHtmlValue(own)) return own;
        if (own !== undefined && own !== null && typeof own !== 'object') return String(own);
        return tagValue(tag as string);
    };

    const processedTemplate = template.replace(MERGE_TAG_PATTERN, (_m, f, ff, a, af, t) => {
        const value = valueOf(f, ff, a, af, t);
        return typeof value === 'string' ? mergeValueHtml(value) : value.html;
    });
    const processedSubject = subject.replace(MERGE_TAG_PATTERN, (_m, f, ff, a, af, t) => {
        const value = valueOf(f, ff, a, af, t);
        return mergeValueSubject(typeof value === 'string' ? value : htmlAsText(value.html));
    });

    // A link the email left with no address once its tags were filled in: the recipient
    // gets a link that goes nowhere. The email still goes, for the rest of what it says;
    // the warning names the template and the address as written, for the app's developer.
    const mergeHref = (href: string) => href.replace(MERGE_TAG_PATTERN, (_m, f, ff, a, af, t) => {
        const value = valueOf(f, ff, a, af, t);
        return typeof value === 'string' ? value : htmlAsText(value.html);
    });
    const emptyLinks = linksWithoutAddress(template, mergeHref);
    if (emptyLinks.length > 0) {
        const name = emailLogsData.appTemplate || emailLogsData.type || emailLogsData.source || 'email';
        const written = emptyLinks.map((href) => (href.trim() ? href : '(empty)')).join(', ');
        console.warn(
            `sendMail: template '${name}'${emailLogsData.id ? ` (log ${emailLogsData.id})` : ''} has ${emptyLinks.length} link(s) ` +
            `with no address after its tags were filled in: ${written}. A tag used as an address needs a full address, such as https://example.com/page.`,
        );
    }

    // A link that is only a path, such as /pricing: fine on a page of the site, but a mail
    // client has no page to read it against. The email still goes, as written.
    const pathLinks = linksWithPathOnly(template, mergeHref);
    if (pathLinks.length > 0) {
        const name = emailLogsData.appTemplate || emailLogsData.type || emailLogsData.source || 'email';
        console.warn(
            `sendMail: template '${name}'${emailLogsData.id ? ` (log ${emailLogsData.id})` : ''} has ${pathLinks.length} link(s) ` +
            `with a path but no site address: ${pathLinks.join(', ')}. In an email a link needs a full address, such as https://example.com/page.`,
        );
    }

    // Log unmapped tags for debugging
    if (unmappedTags.length > 0) {
        console.warn('Unmapped tags found:', unmappedTags);
        console.warn('Consider adding custom replacements for these tags');
    }

    return {
        template: processedTemplate,
        subject: processedSubject,
        usedTags: Array.from(foundTags),
        unmappedTags,
        ...(emptyLinks.length ? { emptyLinks } : {}),
        ...(pathLinks.length ? { pathLinks } : {}),
    };
}

/** A link's `href` in an opening `<a>` tag: quoted, bare, or written with no value at all. */
const LINK_HREF = /\shref(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?(?=[\s/>])/i;

/**
 * The addresses, as written, of the links in `html` whose address is blank once `merge`
 * has filled in its tags: `href=""`, or `href="##LINK##"` filled with nothing. A link with
 * no `href` at all (a named anchor) is not a link and is left out.
 */
export function linksWithoutAddress(html: string, merge: (href: string) => string): string[] {
    const empty: string[] = [];
    for (const tag of html.match(/<a\b[^>]*>/gi) ?? []) {
        const href = LINK_HREF.exec(tag);
        if (!href) continue;
        const written = href[1] ?? href[2] ?? href[3] ?? '';
        if (!merge(written).trim()) empty.push(written);
    }
    return empty;
}

/**
 * The addresses, as written, of the links in `html` that are only a path once `merge` has
 * filled in their tags, such as `/pricing` or `##LINK##` filled with `/admin/users`. A mail
 * client cannot open one. `//host` and `#part` are not paths here.
 */
export function linksWithPathOnly(html: string, merge: (href: string) => string): string[] {
    const paths: string[] = [];
    for (const tag of html.match(/<a\b[^>]*>/gi) ?? []) {
        const href = LINK_HREF.exec(tag);
        if (!href) continue;
        const written = href[1] ?? href[2] ?? href[3] ?? '';
        if (/^\/(?!\/)/.test(merge(written).trim())) paths.push(written);
    }
    return paths;
}

/** A tag value an app gave as `{ html }`. */
function isHtmlValue(value: unknown): value is { html: string } {
    return typeof value === 'object' && value !== null && typeof (value as { html?: unknown }).html === 'string';
}

/** HTML as subject text: tags dropped, common entities read. */
function htmlAsText(html: string): string {
    return html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

/** The `Settings/email` values a `##TAG##` may read (see SETTINGS_TAG_KEYS). */
function pickSettingsTagData(configData: EmailSettings | undefined): Record<string, unknown> {
    const picked: Record<string, unknown> = {};
    for (const key of SETTINGS_TAG_KEYS) {
        if (configData?.[key] !== undefined) picked[key] = configData[key];
    }
    return picked;
}

// Auto-detect value from data objects. Only plain values merge: an object
// would print as "[object Object]", and plumbing fields stay out.
function autoDetectValue(
    tag: string,
    emailLogsData: Record<string, unknown>,
    configData: Record<string, unknown> | undefined
): string | null {
    // Convert TAG_NAME to camelCase (e.g., USER_EMAIL -> userEmail)
    const camelCase = tag
        .toLowerCase()
        .replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());

    // Convert TAG_NAME to snake_case (e.g., USER_EMAIL -> user_email)
    const snakeCase = tag.toLowerCase();

    // Try different key formats in emailLogsData first, then configData
    const sources = [emailLogsData, configData];
    const keyVariations = [
        camelCase,
        snakeCase,
        tag.toLowerCase(),
        tag,
    ];

    for (const source of sources) {
        if (!source) continue;

        for (const key of keyVariations) {
            if (source === emailLogsData && LOG_KEYS_NEVER_MERGED.has(key)) continue;
            const value = source[key];
            if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                return String(value);
            }
        }
    }

    return null;
}
