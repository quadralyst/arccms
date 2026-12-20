import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import type { EmailSettings } from '../types.js';
import { loadNotificationTemplate, queueNotificationEmail } from './notificationEmail.js';
import { createNotification, getNotificationTypeConfig } from './notifications.js';
import { computeEmailHash } from './unsubscribeToken.js';

/** An email to every admin with words of its own, longer than the bell's. */
export interface AdminEmail {
  title: string;
  /** Plain text: it is escaped when merged, and line breaks are kept. */
  body: string;
  link: string;
  /** Names this event: the same event handled twice sends one email to each admin. */
  key: string;
}

/**
 * Fan out an admin alert to every admin user (spec §Phase-5.5).
 *
 * In-app notifications are created for each admin; their email delivery is then
 * decided by onNotificationCreate (the admin_* types default to email on). With
 * `email`, each admin gets that email instead, whatever the type's Email switch says,
 * and the bell's own copy is not sent as well; with `noEmail` there is none at all. The whole alert is gated by the
 * `adminAlerts` feature toggle. Best-effort and non-throwing so it never breaks the
 * originating flow.
 */
export async function notifyAdmins(
  type: string,
  payload: { title: string; body: string; link?: string; email?: AdminEmail; noEmail?: boolean },
): Promise<void> {
  try {
    const settings = await readEmailSettings();
    if (settings?.features?.adminAlerts === false) return;

    const admins = await readAdmins();
    await allOf([
      ...admins.map((d) =>
        createNotification({
          userId: d.data()['uid'],
          type,
          title: payload.title,
          body: payload.body,
          link: payload.link,
          createdBy: 'system',
          ...(payload.email || payload.noEmail ? { suppressEmail: true } : {}),
        }),
      ),
      ...(payload.email ? [sendToAdmins(type, payload.email, admins, settings)] : []),
    ]);
  } catch (err) {
    logger.warn(`notifyAdmins(${type}) failed`, err);
  }
}

/**
 * Email every admin without ringing the bell, behind the same switches as notifyAdmins.
 * Throws when an email could not be queued, so a caller that keeps its work can try again:
 * `key` keeps the admins who already have it from getting it twice.
 */
export async function emailAdmins(type: string, email: AdminEmail): Promise<void> {
  const settings = await readEmailSettings();
  if (settings?.features?.adminAlerts === false) return;
  await sendToAdmins(type, email, await readAdmins(), settings);
}

async function sendToAdmins(
  type: string,
  email: AdminEmail,
  admins: QueryDocumentSnapshot[],
  settings: EmailSettings | undefined,
): Promise<void> {
  if (settings?.features?.notificationEmails === false) return;
  const config = await getNotificationTypeConfig(type);
  const template = config && (await loadNotificationTemplate(config));
  if (!config || !template) {
    logger.warn(`${type}: no email sent to the admins, its ${config ? 'email template is' : 'notification type is'} missing`);
    return;
  }
  await allOf(
    admins
      .map((d) => d.data())
      // An account an admin blocked must not go on receiving what people write.
      .filter((admin) => admin['email'] && admin['isActive'] !== false)
      .map((admin) =>
        queueNotificationEmail({
          config,
          template,
          toEmail: admin['email'],
          role: 'admin',
          title: email.title,
          body: email.body,
          link: email.link,
          settings,
          dedupeKey: `${computeEmailHash(admin['email'])}-${email.key}`,
        }),
      ),
  );
}

async function readEmailSettings(): Promise<EmailSettings | undefined> {
  return (await db.collection('Settings').doc('email').get()).data() as EmailSettings | undefined;
}

async function readAdmins(): Promise<QueryDocumentSnapshot[]> {
  return (await db.collection('users').where('role', '==', 'admin').get()).docs;
}

/** Waits for every one, then throws the first failure: one admin's never stops the others'. */
async function allOf(work: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(work)).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}
