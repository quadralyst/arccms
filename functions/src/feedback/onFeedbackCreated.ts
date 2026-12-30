/**
 * Feedback from the feedback button (docs/features/feedback.html).
 *
 * The browser writes `Feedback/{id}` itself (the rules check it is the sender's
 * own, and new). This trigger then:
 *   - adds `sender` (name, email, phone) from the sender's record, so the inbox
 *     shows who sent it without trusting what the browser said,
 *   - tells the admins, with a bell notification and, when they asked for it
 *     (`Settings/feedback.emailAdmins`), an email with the whole message, for up to
 *     FEEDBACK_ALERTS_PER_HOUR items an hour from one sender (review F): past
 *     that the feedback is still saved, but a script sending thousands of items
 *     cannot flood every admin's bell and inbox. The emails then end with one
 *     summary of the rest (feedbackEmail.ts). All feedback emails together use at most
 *     a quarter of the site's daily email limit: past that the bell rings with no email.
 */
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { db } from '../init.js';
import { arcDocument } from '../arc-config.js';
import { notifyAdmins } from '../email-core/adminAlerts.js';
import { aboutSender } from '../email-core/adminEmailHooks.js';
import { consumeRateLimit } from '../auth/accounts.js';
import {
    emailRoom, emailsAdmins, FEEDBACK, FEEDBACK_ALERTS_PER_HOUR, FEEDBACK_NOTIFICATION, FEEDBACK_WINDOW_MS, feedbackLimitKey, INBOX, itemEmail,
    markForDaySummary, markForSummary, senderName,
} from './feedbackEmail.js';

export { FEEDBACK, FEEDBACK_ALERTS_PER_HOUR };

/** The notification's one line: the start of the message, or that it is a voice note. */
export function feedbackSummary(who: string, message: unknown, hasVoice: boolean): string {
    const text = typeof message === 'string' ? message.trim().replace(/\s+/g, ' ') : '';
    const excerpt = text.length > 80 ? `${text.slice(0, 80)}...` : text;
    if (excerpt) return `${who}: ${excerpt}`;
    return hasVoice ? `${who} sent a voice note.` : `${who} sent feedback.`;
}

export const onFeedbackCreated = onDocumentCreated(arcDocument(`${FEEDBACK}/{id}`), async (event) => {
    const snap = event.data;
    const data = snap?.data();
    if (!snap || !data) return;

    const userDocId = typeof data['userDocId'] === 'string' ? data['userDocId'] : '';
    const record = userDocId ? (await db.collection('users').doc(userDocId).get()).data() : undefined;
    const sender = {
        name: typeof record?.['name'] === 'string' ? record['name'] : '',
        email: typeof record?.['email'] === 'string' ? record['email'] : '',
        phone: typeof record?.['phone'] === 'string' ? record['phone'] : '',
    };
    await snap.ref.set({ sender }, { merge: true });

    const emailAdmins = await emailsAdmins();
    try {
        await consumeRateLimit(feedbackLimitKey(userDocId), FEEDBACK_ALERTS_PER_HOUR, FEEDBACK_WINDOW_MS, 'Too many');
    } catch {
        if (emailAdmins) await markForSummary(snap.id, userDocId);
        console.warn(`onFeedbackCreated: ${userDocId} sent more than ${FEEDBACK_ALERTS_PER_HOUR} items this hour; saved ${snap.id} ${emailAdmins ? 'for the summary email' : 'without telling the admins'}.`);
        return;
    }

    const room = await emailRoom();
    if (!room && emailAdmins) await markForDaySummary([snap.id]);
    await notifyAdmins(FEEDBACK_NOTIFICATION, {
        title: 'New feedback',
        body: feedbackSummary(senderName(sender), data['message'], typeof data['voicePath'] === 'string'),
        link: INBOX,
        ...(!room ? { noEmail: true } : emailAdmins ? { email: itemEmail(snap.id, data, sender, await aboutSender(userDocId)) } : {}),
    });
});
