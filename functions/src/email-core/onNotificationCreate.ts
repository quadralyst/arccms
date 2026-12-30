import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import type { EmailSettings } from '../types.js';
import { getNotificationTypeConfig } from './notifications.js';
import { loadNotificationTemplate, notificationEmailTitle, queueNotificationEmail } from './notificationEmail.js';
import { computeEmailHash } from './unsubscribeToken.js';
import { arcDocument } from '../arc-config.js';

/**
 * Decide whether a newly-created notification is also delivered by email, and
 * record the outcome (spec §Phase-5.1).
 *
 * Email is sent only when ALL hold: the type's email channel is on, the user's
 * per-type preference allows it (when configurable), the notificationEmails
 * feature is on, and the master switch is on (enforced by queueEmail). Every
 * "no" is recorded in `emailDelivery.skippedReason` — never silent.
 */
export const onNotificationCreate = onDocumentCreated(arcDocument('Notifications/{id}'), async (event) => {
  const notif = event.data?.data();
  const id = event.params.id;
  if (!notif?.['userId'] || !notif?.['type']) return;

  const ref = db.collection('Notifications').doc(id);
  const type: string = notif['type'];

  const record = (requested: boolean, extra: Record<string, unknown> = {}) =>
    ref.update({ emailDelivery: { requested, ...extra } });

  try {
    // Per-notification override (e.g. an announcement sent with email off).
    if (notif['suppressEmail'] === true) return record(false, { skippedReason: 'suppressed_by_sender' });

    const config = await getNotificationTypeConfig(type);
    // Unknown type: keep the in-app notification, but don't surprise-email.
    if (!config) return record(false, { skippedReason: 'unknown_type' });

    // 1. Type-level email channel.
    if (!config.defaultChannels?.email) return record(false, { skippedReason: 'type_channel_off' });

    // 2. Resolve the recipient user + email.
    const userSnap = await db.collection('users').where('uid', '==', notif['userId']).limit(1).get();
    const user = userSnap.empty ? undefined : userSnap.docs[0].data();
    const email: string | undefined = user?.['email'];
    if (!email) return record(false, { skippedReason: 'no_email' });

    // 3. Per-user preference (only when the type is user-configurable).
    if (config.userConfigurable) {
      const contact = await db.collection('Contacts').doc(computeEmailHash(email)).get();
      const prefs = contact.data()?.['notificationPrefs'] as Record<string, { email?: boolean }> | undefined;
      if (prefs?.[type]?.email === false) return record(false, { skippedReason: 'user_pref_off' });
    }

    // 4. Feature toggle.
    const settings = (await db.collection('Settings').doc('email').get()).data() as EmailSettings | undefined;
    if (settings?.features?.notificationEmails === false) {
      return record(false, { skippedReason: 'feature_disabled' });
    }

    // 5. Resolve the template (seed defaults if needed).
    const template = await loadNotificationTemplate(config);
    if (!template) return record(false, { skippedReason: 'no_template' });

    // 6. Queue — queueEmail enforces the master switch + suppression. A blocked
    //    send (e.g. master off) comes back non-pending; record why.
    const result = await queueNotificationEmail({
      config,
      template,
      toEmail: email,
      role: user?.['role'],
      title: notificationEmailTitle(type, notif['title']),
      body: notif['body'],
      link: notif['link'],
      settings,
    });

    if (result.status === 'pending') {
      return record(true, { emailLogId: result.id });
    }
    return record(true, { emailLogId: result.id, skippedReason: result.skipReason });
  } catch (err) {
    logger.error(`onNotificationCreate: failed for ${id}`, err);
  }
  return undefined;
});
