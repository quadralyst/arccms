import { db } from '../init.js';
import type { EmailSettings, EmailTemplateData } from '../types.js';
import type { NotificationTypeConfig } from './notifications.js';
import { ensureDefaultTemplates } from './defaultTemplates.js';
import { emailLink, notificationsPage } from './emailLinks.js';
import { queueEmail, type QueueEmailResult } from './queueEmail.js';
import { getPublicBaseUrl } from './unsubscribeToken.js';

const GENERIC_TEMPLATE_TYPE = 'notification_generic_email';

type Template = EmailTemplateData & { isActive?: boolean };

/** Alerts about something that stopped, or waits for an admin: their emails say so first. */
const NEEDS_ACTION: ReadonlySet<string> = new Set([
  'admin_payment_check', 'admin_sign_in_setup', 'admin_sms_limit', 'admin_ai_budget', 'admin_ai_balance', 'admin_ai_credit',
  'admin_referral_reward', 'admin_webhook_failure',
]);

/** A notification's title as its email's subject. The bell keeps the short one. */
export function notificationEmailTitle(type: string, title: string): string {
  return NEEDS_ACTION.has(type) ? `Action needed: ${title}` : title;
}

/** The template a notification type is emailed with, or null when its own template is gone. */
export interface NotificationTemplate {
  type: string;
  template: Template;
}

/** The type's own template, else the generic one (default emails are added if they are missing). */
export async function loadNotificationTemplate(config: NotificationTypeConfig): Promise<NotificationTemplate | null> {
  const type = config.emailTemplateType || GENERIC_TEMPLATE_TYPE;
  let template = await readTemplate(type);
  if (!template && type === GENERIC_TEMPLATE_TYPE) {
    await ensureDefaultTemplates();
    template = await readTemplate(type);
  }
  return template && { type, template };
}

/**
 * Queue one notification's email. queueEmail enforces the master switch, the Notification
 * emails switch, the template's own switch and suppression.
 *
 * A notification's link is an in-app path, such as /admin/users, which a mail client
 * cannot open: the email carries it as a full address on the site. One with no link
 * goes to the recipient's own notifications, so "View details" always leads somewhere.
 */
export function queueNotificationEmail(params: {
  config: NotificationTypeConfig;
  template: NotificationTemplate;
  toEmail: string;
  role: unknown;
  title: string;
  body: string;
  link?: unknown;
  settings: EmailSettings | undefined;
  dedupeKey?: string;
}): Promise<QueueEmailResult> {
  const { template, type } = params.template;
  return queueEmail({
    source: 'notification',
    category: params.config.category,
    toEmail: params.toEmail,
    senderEmail: template.senderEmail,
    senderName: template.senderName,
    subject: template.subject,
    template: template.template,
    text: template.previewText || '',
    type,
    templateIsActive: template.isActive !== false,
    isSubscribed: true, // marketing consent still checked against Contacts inside queueEmail
    emailSettings: params.settings,
    ...(params.dedupeKey ? { dedupeKey: params.dedupeKey } : {}),
    data: {
      title: params.title,
      body: params.body,
      link: emailLink(params.link, getPublicBaseUrl(params.settings?.liveUrl), notificationsPage(params.role)),
    },
  });
}

async function readTemplate(type: string): Promise<Template | null> {
  const snap = await db.collection('EmailTemplate').where('type', '==', type).limit(1).get();
  return snap.empty ? null : (snap.docs[0].data() as Template);
}
