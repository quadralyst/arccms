import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import type {
  EmailCategory,
  EmailSource,
  EmailSkipReason,
  EmailSettings,
} from '../types.js';
import { computeEmailHash } from './unsubscribeToken.js';
import { getContactGateState } from './contacts.js';
import { usedAppFields } from '../app-audience/mergeFields.js';
import { appUserSubscribed } from './appUserConsent.js';
import { isFeatureOn } from '../feature-flags.js';
import { sendMail, skippedLogFields } from '../mail-config/mailConfig.js';
import type { EmailLogData } from '../types.js';
import { deleteStoredAttachments, listedAttachments, storeAttachments, type PreparedAttachment, type StoredAttachment } from './emailAttachments.js';
import { emitEmailOutcome } from './appEmailOutcome.js';

/** Default max delivery attempts before an email is marked `failed`. */
export const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * Map an email source to its feature toggle key under `Settings/email.features`.
 * Sources with no dedicated toggle (`event`, `test`) are always allowed when the
 * master switch is on.
 */
const SOURCE_FEATURE_KEY: Partial<Record<EmailSource, keyof NonNullable<EmailSettings['features']>>> = {
  waitlist: 'waitlistEmails',
  auth: 'authEmails',
  payment: 'paymentEmails',
  notification: 'notificationEmails',
  broadcast: 'broadcasts',
  drip: 'drips',
  app: 'appEmails',
};

/** A tag value an app gives: text (escaped when merged) or `{ html }`, put in as written. */
export type AppTagValue = string | number | boolean | { html: string };

export interface QueueEmailParams {
  /** Which feature is producing this email (drives the feature-toggle gate). */
  source: EmailSource;
  /** transactional vs marketing (drives consent/suppression rules). */
  category: EmailCategory;
  /** Recipient. */
  toEmail: string;
  toName?: string;
  /** Sender identity (from the template). */
  senderEmail: string;
  senderName: string;
  /** Raw subject / template HTML, still containing ##TAG## tokens. */
  subject: string;
  template: string;
  /** Plain-text/preview fallback. */
  text?: string;
  /** Template type key (e.g. `waitlist_verify_otp_email`). */
  type: string;
  /** BCC address (admin copy). Resolved from settings when omitted. */
  bcc?: string;
  /**
   * Whether the caller's template is active. Pass `false` to have the send
   * skipped with `template_inactive`. Defaults to active.
   */
  templateIsActive?: boolean;
  /**
   * Marketing consent for this recipient (Phase 1: waitlist `isSubscribed`).
   * When `false` and category is marketing, the send is skipped `unsubscribed`.
   * Transactional emails ignore this.
   */
  isSubscribed?: boolean;
  /**
   * The app user this email goes to (App audience, CO6.5a): their `AppAudience`
   * id and their host fields for `##APP.<path>##`. The id rides on every log,
   * including skipped ones, so an unsubscribe from this email reaches their record.
   */
  appUser?: {
    id: string;
    /**
     * Their host document, so a later unsubscribe from this address can check
     * the person still has it (recipientConsent.ts, review C7).
     */
    docId?: string;
    fields: Record<string, string>;
  };
  /** Extra tag data merged onto the log (otp, currency, price, waitlistName…). */
  data?: Record<string, unknown>;
  /** Override default max delivery attempts. */
  maxAttempts?: number;
  /**
   * Pre-loaded `Settings/email` document (avoids a per-recipient read in hot
   * paths such as broadcasts). When omitted, it is read once here.
   */
  emailSettings?: EmailSettings;
  /**
   * Stable per-event key. When given, the `pending` log's document id is
   * derived from `type` + key, so re-processing the same event (a webhook
   * trigger that retries on failure) can never enqueue a second copy. A
   * blocked send still gets an auto-id log: the block is a decision made
   * now, and a retry after the cause is fixed must be free to send.
   */
  dedupeKey?: string;
  /**
   * Send it from this call instead of waiting for onEmailLogCreate, for mail a
   * person is waiting on (a sign-in code): it saves the trigger's cold start.
   * The trigger still runs and sends it only if this call did not.
   */
  sendNow?: boolean;
  /** The language the email is written in (specs/app-email-spec.md, AE-D4), kept on the log. */
  language?: string;
  /** Reply-To for this email; else Settings, Email's reply-to address. */
  replyTo?: string;
  /**
   * An app's email (source `app`, sendAppEmail): its reference (`businesses/b1/closings/c9`),
   * template key and tag data, kept on the log as `appRef`, `appTemplate` and `appData`.
   * Its outcome is written to AppEvents (appEmailOutcome.ts).
   */
  app?: { ref?: string; template?: string; data?: Record<string, AppTagValue> };
  /**
   * Files, checked by prepareAttachments. A send that passes the gates stores them
   * beside its log before writing it; a blocked one lists them and stores none.
   */
  attachments?: PreparedAttachment[];
}

export interface QueueEmailResult {
  id: string;
  status: 'pending' | 'skipped' | 'suppressed';
  skipReason?: EmailSkipReason;
  /** True when `dedupeKey` matched a log already enqueued; nothing was written. */
  duplicate?: boolean;
}

/**
 * The ONLY sanctioned way to create an `EmailLogs` document.
 *
 * Runs the kill-switch → feature-toggle → template-active → consent →
 * suppression gates in order (spec §Phase-1). A blocked send is still written
 * to `EmailLogs` (status `skipped`/`suppressed` + `skipReason`) so every
 * decision is auditable — nothing is ever silently dropped.
 *
 * A `pending` doc fires `onEmailLogCreate` → `sendMail()`, or is sent here
 * with `sendNow`. Blocked docs are ignored by that trigger.
 */
export async function queueEmail(params: QueueEmailParams): Promise<QueueEmailResult> {
  const settings = params.emailSettings ?? (await readEmailSettings());
  const emailHash = computeEmailHash(params.toEmail);

  const base = {
    senderEmail: params.senderEmail,
    senderName: params.senderName,
    toName: params.toName || params.toEmail.split('@')[0] || '',
    name: params.toName || params.toEmail.split('@')[0] || '',
    toEmail: params.toEmail,
    subject: params.subject,
    template: params.template,
    text: params.text || '',
    bcc: params.bcc ?? settings?.bccEmail ?? '',
    type: params.type,
    category: params.category,
    source: params.source,
    emailHash,
    attempts: 0,
    maxAttempts: params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    createdAt: Timestamp.now(),
    ...(params.appUser ? { appUserId: params.appUser.id } : {}),
    ...(params.appUser?.docId ? { appDocId: params.appUser.docId } : {}),
    ...(params.data || {}),
    ...(params.language ? { language: params.language } : {}),
    ...(params.replyTo ? { replyTo: params.replyTo } : {}),
    ...(params.app?.ref ? { appRef: params.app.ref } : {}),
    ...(params.app?.template ? { appTemplate: params.app.template } : {}),
    ...(params.app?.data ? { appData: params.app.data } : {}),
  };
  const files = params.attachments ?? [];

  const blocked = async (
    status: 'skipped' | 'suppressed',
    skipReason: EmailSkipReason,
  ): Promise<QueueEmailResult> => {
    // A blocked email is never sent or retried, so a one-time code on it is never needed;
    // its tags are filled in, so Email Logs shows it as it would have read.
    const log = {
      ...base, status, skipReason,
      ...(await skippedLogFields(base as unknown as EmailLogData, settings)),
      ...(files.length ? { attachments: listedAttachments(files) } : {}),
    };
    const id = await writeLog(log);
    await emitEmailOutcome(id, log);
    return { id, status, skipReason };
  };

  // 1. Master kill-switch — email disabled (or no provider configured).
  if (!settings?.isEnabled || !settings?.activeProvider) {
    return blocked('skipped', 'email_disabled');
  }

  // 2. Feature toggle — a feature OFF disables only that feature.
  const featureKey = SOURCE_FEATURE_KEY[params.source];
  if (featureKey && settings.features?.[featureKey] === false) {
    return blocked('skipped', 'feature_disabled');
  }

  // 3. Template active check.
  if (params.templateIsActive === false) {
    return blocked('skipped', 'template_inactive');
  }

  // Single read of the contact for the next two gates (consent + disabled).
  // Without the audience feature there are no contacts to manage, so a contact
  // left from before cannot block mail nobody can unblock; an unsubscribe still
  // stops marketing through the Suppression gate below. The suppression for gate
  // 6 is read at the same time; the gates still run in order
  // (specs/sign-in-speed-spec.md, SP-D12).
  const [contact, suppression] = await Promise.all([
    isFeatureOn('audience')
      ? getContactGateState(emailHash)
      : Promise.resolve({ exists: false, consent: null, disabled: false } as Awaited<ReturnType<typeof getContactGateState>>),
    getSuppression(emailHash),
  ]);

  // 4. Admin disabled this contact (U-D12) — an absolute block, both categories.
  //    Deliberately stronger than consent: a disabled contact receives nothing,
  //    including transactional mail such as a signup OTP. That is the intended
  //    semantics of the admin switch ("disabled users do not get emails"); it
  //    does mean a disabled person cannot verify a new signup until re-enabled.
  if (contact.disabled) {
    return blocked('skipped', 'contact_disabled');
  }

  // 5. Category / consent check (marketing only).
  //    Prefer the unified Contacts consent (Phase 3); fall back to the caller's
  //    legacy `isSubscribed` signal when no contact exists yet. An app user
  //    follows appUserSubscribed(): only a contact that unsubscribed blocks them.
  if (params.category === 'marketing') {
    const subscribed = params.appUser
      ? appUserSubscribed(contact.consent, params.isSubscribed !== false)
      : contact.consent !== null
        ? contact.consent === 'subscribed'
        : params.isSubscribed !== false;
    if (!subscribed) {
      return blocked('skipped', 'unsubscribed');
    }
  }

  // 6. Suppression check.
  //    marketing ⇒ any suppression reason blocks;
  //    transactional ⇒ only hard bounce/complaint block (protect reputation).
  if (suppression) {
    const hardReason = suppression.reason === 'bounce' || suppression.reason === 'complaint';
    if (params.category === 'marketing' || hardReason) {
      return blocked('suppressed', 'suppressed');
    }
  }

  // 7. Passed all gates — enqueue for delivery.
  //    Custom field values ride along on the log (U4.5) so ##FIELD:key## tags
  //    resolve without a second read at send time, and the log records exactly
  //    what was merged into the message.
  const pending = {
    ...base,
    status: 'pending',
    // Sent by this call (sendFromCaller), so written already claimed: onEmailLogCreate
    // sees the claim and leaves it (specs/sign-in-speed-spec.md, SP-D13).
    ...(params.sendNow ? { sendNow: true, sendClaimedAt: Timestamp.now() } : {}),
    ...(contact.fields ? { contactFields: contact.fields } : {}),
    // Only the host fields this email's ##APP.*## tags use, never the whole document.
    ...(params.appUser ? { appFields: usedAppFields(params.appUser.fields, params.template, params.subject) } : {}),
  };
  if (!params.dedupeKey && !files.length) {
    const id = await writeLog(pending);
    if (params.sendNow) await sendFromCaller(id, pending, settings);
    return { id, status: 'pending' };
  }

  // create() fails with ALREADY_EXISTS if this email was already enqueued for
  // this event — the idempotent no-op wanted when a trigger retries.
  const ref = params.dedupeKey
    ? db.collection('EmailLogs').doc(emailLogId(params.type, params.dedupeKey))
    : db.collection('EmailLogs').doc();
  const id: string = params.dedupeKey ? emailLogId(params.type, params.dedupeKey) : ref.id;
  let stored: StoredAttachment[] = [];
  try {
    if (files.length) {
      // The files go first, so the send (onEmailLogCreate) never runs ahead of them.
      // A duplicate keeps the files of the email already queued.
      if (params.dedupeKey && (await ref.get()).exists) return { id, status: 'pending', duplicate: true };
      stored = await storeAttachments(id, files);
      (pending as Record<string, unknown>)['attachments'] = stored;
    }
    await ref.create(pending);
    if (params.sendNow) await sendFromCaller(id, pending, settings);
    return { id, status: 'pending' };
  } catch (error) {
    if (isAlreadyExists(error)) {
      return { id, status: 'pending', duplicate: true };
    }
    // No log was written: its files would never be sent or purged.
    await deleteStoredAttachments(stored);
    throw error;
  }
}

/**
 * Send a `sendNow` email from the call that queued it, which wrote it claimed,
 * with the settings that call read a moment ago. A failure is logged, never
 * thrown: the log is written, and sendMail records a failed send there and
 * retries it like any other.
 */
async function sendFromCaller(id: string, data: Record<string, unknown>, settings: EmailSettings): Promise<void> {
  try {
    await sendMail(data as EmailLogData, id, settings);
  } catch (error) {
    console.error(`queueEmail: sending ${id} now failed`, error);
  }
}

async function writeLog(data: Record<string, unknown>): Promise<string> {
  const ref = await db.collection('EmailLogs').add(data);
  return ref.id;
}

/** Deterministic EmailLogs doc id. `/` is illegal in a doc id; keys may contain it. */
function emailLogId(type: string, dedupeKey: string): string {
  return `${type}__${dedupeKey}`.replace(/\//g, '_').slice(0, 1500);
}

/** True for a Firestore ALREADY_EXISTS error (gRPC status 6). */
function isAlreadyExists(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return code === 6 || code === 'already-exists';
}

async function readEmailSettings(): Promise<EmailSettings | undefined> {
  try {
    const snap = await db.collection('Settings').doc('email').get();
    return snap.data() as EmailSettings | undefined;
  } catch (err) {
    console.error('queueEmail: failed to read Settings/email', err);
    return undefined;
  }
}

async function getSuppression(
  emailHash: string,
): Promise<{ reason: string } | undefined> {
  try {
    const snap = await db.collection('Suppression').doc(emailHash).get();
    return snap.exists ? (snap.data() as { reason: string }) : undefined;
  } catch (err) {
    console.error('queueEmail: failed to read Suppression', err);
    return undefined;
  }
}
