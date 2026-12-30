import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import type { EmailSettings } from '../types.js';
import { appEmailsAlert } from './adminEmailHooks.js';
import { emailLink } from './emailLinks.js';
import { loadNotificationTemplate, notificationEmailTitle, queueNotificationEmail } from './notificationEmail.js';
import { createNotification, getNotificationTypeConfig } from './notifications.js';
import { computeEmailHash, getPublicBaseUrl } from './unsubscribeToken.js';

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
 * and the bell's own copy is not sent as well; `followSwitch` makes that email obey the
 * type's Email switch too. With `noEmail`, or for an alert the app emails itself
 * (adminEmailHooks.ts), there is none at all. The whole alert is gated by the
 * `adminAlerts` feature toggle. Best-effort and non-throwing so it never breaks the
 * originating flow.
 */
export async function notifyAdmins(
  type: string,
  payload: { title: string; body: string; link?: string; email?: AdminEmail; followSwitch?: boolean; noEmail?: boolean },
): Promise<void> {
  try {
    const settings = await readEmailSettings();
    if (settings?.features?.adminAlerts === false) return;

    const quiet = payload.noEmail === true || (await appEmailsAlert(type))
      || (payload.followSwitch === true && !(await getNotificationTypeConfig(type))?.defaultChannels?.email);
    const email = quiet ? undefined : payload.email;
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
          ...(email || quiet ? { suppressEmail: true } : {}),
        }),
      ),
      ...(email ? [sendToAdmins(type, email, admins, settings)] : []),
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
  if (settings?.features?.adminAlerts === false || (await appEmailsAlert(type))) return;
  await sendToAdmins(type, email, await readAdmins(), settings);
}

/**
 * Who an app's own email to the admins goes to: every admin with an address who is not
 * blocked, each address once. Nobody while the Admin alerts switch is off.
 */
export async function adminEmailAddresses(): Promise<string[]> {
  if ((await readEmailSettings())?.features?.adminAlerts === false) return [];
  return [...new Set(emailable(await readAdmins()).map((admin) => String(admin['email']).trim().toLowerCase()))];
}

/**
 * A page of the site, such as `/admin/users?view=abc`, as the full address an email needs,
 * on the site address in Settings, Email sending. Empty when no address is known.
 */
export async function siteLink(path: string): Promise<string> {
  return emailLink(path, getPublicBaseUrl((await readEmailSettings())?.liveUrl));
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
    emailable(admins).map((admin) =>
      queueNotificationEmail({
        config,
        template,
        toEmail: String(admin['email']),
        role: 'admin',
        title: notificationEmailTitle(type, email.title),
        body: email.body,
        link: email.link,
        settings,
        dedupeKey: `${computeEmailHash(String(admin['email']))}-${email.key}`,
      }),
    ),
  );
}

/** The admins an email can go to. An account an admin blocked must not go on receiving what people write. */
function emailable(admins: QueryDocumentSnapshot[]): Record<string, unknown>[] {
  return admins.map((d) => d.data()).filter((admin) => admin['email'] && admin['isActive'] !== false);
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
