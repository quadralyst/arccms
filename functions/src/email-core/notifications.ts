import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import type { EmailCategory } from '../types.js';

/**
 * Notification core (spec §3.8–3.9, Phase 5).
 *
 * `createNotification()` writes a `Notifications` doc; the `onNotificationCreate`
 * trigger then decides whether to also deliver it by email. The type registry
 * (`Settings/notification_types`) controls channels, category and whether users
 * can configure it.
 */

export interface NotificationTypeConfig {
  label: string;
  description: string;
  category: EmailCategory;
  defaultChannels: { inApp: boolean; email: boolean };
  userConfigurable: boolean;
  emailTemplateType?: string;
  enabled: boolean;
}

export type NotificationCreatedBy = 'system' | `admin:${string}` | `event:${string}`;

export interface CreateNotificationParams {
  userId: string;
  type: string;
  title: string;
  body: string;
  link?: string;
  icon?: string;
  createdBy?: NotificationCreatedBy;
  announcementId?: string;
  /** The notification's own id: the same event delivered twice then makes one (nothing is written the second time). */
  id?: string;
  /** Force in-app only for this notification (e.g. an announcement with email off). */
  suppressEmail?: boolean;
}

/** Seeded notification types (spec §3.9). */
export const DEFAULT_NOTIFICATION_TYPES: Record<string, NotificationTypeConfig> = {
  payment_succeeded: {
    label: 'Payment succeeded', description: 'A payment or renewal went through.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  payment_failed: {
    label: 'Payment failed', description: 'A payment could not be processed.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  subscription_changed: {
    label: 'Subscription changed', description: 'Your subscription status changed.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: true, enabled: true,
  },
  trial_ending: {
    label: 'Trial ending', description: 'Your free trial is ending soon.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: true, enabled: true,
  },
  updates_ending: {
    label: 'Updates ending', description: 'Your included updates window is ending.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: true, enabled: true,
  },
  announcement: {
    label: 'Announcements', description: 'News and announcements from the team.',
    category: 'marketing', defaultChannels: { inApp: true, email: true },
    userConfigurable: true, enabled: true,
  },
  admin_new_signup: {
    label: 'New signup (admin)', description: 'A new user signed up.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_payment_received: {
    label: 'Payment received (admin)', description: 'A customer paid.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_payment_failed: {
    label: 'Payment failed (admin)', description: 'A customer payment failed.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_payment_check: {
    label: 'Payment to check (admin)', description: "A payment's product did not match the site's product.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  account_security: {
    label: 'Account security', description: 'Your email or phone number was moved to another account.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_account_detached: {
    label: 'Account detached (admin)', description: "An account lost its only sign-in to another account.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  draft_taken_over: {
    label: 'Work taken over', description: 'Someone else took over an entry or a page you were editing.',
    category: 'transactional', defaultChannels: { inApp: true, email: false },
    userConfigurable: false, enabled: true,
  },
  admin_content_review: {
    label: 'Entry to review (admin)', description: 'An AI assistant wrote or changed an entry and asks for a review.',
    category: 'transactional', defaultChannels: { inApp: true, email: false },
    userConfigurable: false, enabled: true,
  },
  admin_content_not_published: {
    label: 'Entry not published at its time (admin)', description: 'An approved entry did not go live: it was changed since, or its page could not be published.',
    category: 'transactional', defaultChannels: { inApp: true, email: false },
    userConfigurable: false, enabled: true,
  },
  admin_new_feedback: {
    label: 'New feedback (admin)', description: 'Someone sent feedback with the feedback button.',
    category: 'transactional', defaultChannels: { inApp: true, email: false },
    userConfigurable: false, enabled: true,
  },
  admin_contact_message: {
    label: 'Contact form message (admin)', description: 'Someone wrote with the contact form on the site.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_sign_in_setup: {
    label: 'Phone sign-in setup (admin)', description: "Phone sign-in can't sign people in until a Google Cloud setting is fixed.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_ai_budget: {
    label: 'AI budget (admin)', description: "The month's AI spending reached 80% or all of its budget.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_ai_balance: {
    label: 'AI balance low (admin)', description: "An AI provider's balance fell below the low mark set in Settings, AI.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_ai_credit: {
    label: 'AI credit gone (admin)', description: 'An AI provider says its account has no credit left.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_sms_limit: {
    label: 'Text limit reached (admin)', description: "The site sent its texts for the day; more go out tomorrow.",
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_referral_reward: {
    label: 'Referral reward (admin)', description: 'A reward for inviting someone waits for an admin: to send by hand, or because giving it failed.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
  admin_webhook_failure: {
    label: 'Webhook failure (admin)', description: 'A provider webhook failed to process.',
    category: 'transactional', defaultChannels: { inApp: true, email: true },
    userConfigurable: false, enabled: true,
  },
};

/** Idempotently seed the notification-type registry (missing keys only). */
export async function ensureNotificationTypes(): Promise<void> {
  const ref = db.collection('Settings').doc('notification_types');
  const snap = await ref.get();
  const existing = (snap.data()?.['types'] as Record<string, NotificationTypeConfig>) || {};
  const merged = { ...DEFAULT_NOTIFICATION_TYPES };
  // Keep any admin-customised configs; only add missing defaults.
  for (const [k, v] of Object.entries(existing)) merged[k] = v;
  await ref.set({ types: merged }, { merge: true });
}

/** Read a single notification type's config (null if unknown). */
export async function getNotificationTypeConfig(type: string): Promise<NotificationTypeConfig | null> {
  const snap = await db.collection('Settings').doc('notification_types').get();
  const types = (snap.data()?.['types'] as Record<string, NotificationTypeConfig>) || {};
  return types[type] || DEFAULT_NOTIFICATION_TYPES[type] || null;
}

/**
 * Create a `Notifications` doc (in-app). Email delivery, if any, is decided by
 * the `onNotificationCreate` trigger. Returns the new doc id.
 */
export async function createNotification(params: CreateNotificationParams): Promise<string> {
  const doc: Record<string, unknown> = {
    userId: params.userId,
    type: params.type,
    title: params.title,
    body: params.body,
    read: false,
    createdAt: Timestamp.now(),
    createdBy: params.createdBy || 'system',
  };
  if (params.link) doc['link'] = params.link;
  if (params.icon) doc['icon'] = params.icon;
  if (params.announcementId) doc['announcementId'] = params.announcementId;
  if (params.suppressEmail) doc['suppressEmail'] = true;

  if (params.id) {
    try {
      await db.collection('Notifications').doc(params.id).create(doc);
    } catch (error) {
      const code = (error as { code?: unknown })?.code;
      if (code !== 6 && code !== 'already-exists') throw error;
    }
    return params.id;
  }
  const ref = await db.collection('Notifications').add(doc);
  return ref.id;
}
