/**
 * The emails of "Email admins about new feedback" (docs/features/feedback.html#emails):
 * one for each item with the whole message, and one summary of the items a person sent
 * past the hourly cap. Everything here is plain text: queueEmail's merge escapes it, so
 * nothing a person typed can become a link, a tag or markup of ours.
 */
import { FieldValue, Timestamp, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { RATE_LIMITS } from '../auth/accounts.js';
import { emailAdmins, type AdminEmail } from '../email-core/adminAlerts.js';

export const FEEDBACK = 'Feedback';
export const FEEDBACK_NOTIFICATION = 'admin_new_feedback';
export const FEEDBACK_ALERTS_PER_HOUR = 10;
export const FEEDBACK_WINDOW_MS = 60 * 60 * 1000;
export const feedbackLimitKey = (userDocId: string) => `feedback-alerts-${userDocId || 'unknown'}`;

/** The inbox, and the inbox opened on one item. The sender's browser picks the id, so it is encoded. */
export const INBOX = '/admin/feedback';
export const itemLink = (id: string) => `${INBOX}?item=${encodeURIComponent(id)}`;

/** The longest message the rules accept. */
const MESSAGE_MAX = 5000;
/** Messages written out in a summary, and how much of each; the rest are counted. */
export const SUMMARY_ITEMS = 25;
const SUMMARY_MESSAGE_MAX = 300;
/** Items one run of the summary task reads. Only a script sends more, and the next run takes the rest. */
const SUMMARY_READS = 2000;
/** Time for the last items of an hour to be marked before their summary goes. */
const GRACE_MS = 2 * 60 * 1000;

type Data = Record<string, unknown>;

const line = (value: unknown, max: number): string => {
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    return text.length > max ? `${text.slice(0, max)}...` : text;
};

export function senderName(sender: Data): string {
    return line(sender['name'], 100) || line(sender['email'], 200) || line(sender['phone'], 50) || 'Someone';
}

/** "Asha Rao (asha@example.com, +91 98765 43210)". */
function senderLine(sender: Data): string {
    const who = senderName(sender);
    const contact = [line(sender['email'], 200), line(sender['phone'], 50)].filter((part) => part && part !== who);
    return contact.length ? `${who} (${contact.join(', ')})` : who;
}

/** "Email sending | My site (/admin/settings/email)", from what the browser sent; empty when it sent neither. */
function pageLine(data: Data): string {
    const page = (data['page'] ?? {}) as Data;
    const title = line(page['title'], 200);
    const path = line(page['path'], 500);
    return title && path ? `${title} (${path})` : title || path;
}

function files(data: Data): string {
    return [
        typeof data['screenshotPath'] === 'string' ? 'a screenshot' : '',
        typeof data['voicePath'] === 'string' ? 'a voice note' : '',
    ].filter(Boolean).join(' and ');
}

/** One item's email. What the server knows comes first, so a message cannot pass its own lines off as ours. */
export function itemEmail(id: string, data: Data, sender: Data): AdminEmail {
    const page = pageLine(data);
    const attached = files(data);
    const message = typeof data['message'] === 'string' ? data['message'].trim().slice(0, MESSAGE_MAX) : '';
    return {
        title: `New feedback from ${senderName(sender)}`,
        body: [
            `From: ${senderLine(sender)}`,
            ...(page ? [`Page: ${page}`] : []),
            ...(attached ? [`With: ${attached}, in the inbox`] : []),
            '',
            message || 'There is no written message.',
        ].join('\n'),
        link: itemLink(id),
        key: `feedback-${id}`,
    };
}

/** One email for the items a person sent past the cap, oldest first. */
export function summaryEmail(items: { id: string; data: Data }[]): AdminEmail {
    const sender = (items[0].data['sender'] ?? {}) as Data;
    const shown = items.slice(0, SUMMARY_ITEMS);
    const more = items.length - shown.length;
    return {
        title: `${items.length} more feedback ${items.length === 1 ? 'item' : 'items'} from ${senderName(sender)}`,
        body: [
            `From: ${senderLine(sender)}`,
            `Sent after the ${FEEDBACK_ALERTS_PER_HOUR} items of that hour that were emailed one by one. Long messages are cut short here; the inbox has them in full.`,
            ...shown.flatMap(({ data }, index) => {
                const details = [pageLine(data) && `Page: ${pageLine(data)}`, files(data) && `With: ${files(data)}`].filter(Boolean);
                return ['', `${index + 1}. ${line(data['message'], SUMMARY_MESSAGE_MAX) || 'There is no written message.'}`, ...details];
            }),
            ...(more ? ['', `And ${more} more in the inbox.`] : []),
        ].join('\n'),
        link: INBOX,
        key: `feedback-more-${items[0].id}-${items.length}`,
    };
}

/** Whether admins asked for the emails. Off when the setting cannot be read: the bell still rings. */
export async function emailsAdmins(): Promise<boolean> {
    try {
        return (await db.collection('Settings').doc('feedback').get()).data()?.['emailAdmins'] === true;
    } catch (err) {
        console.warn('feedback: could not read Settings/feedback', err);
        return false;
    }
}

/**
 * Marks an item past the cap for the summary: `summaryDue`, just after the sender's hour
 * ends. Only the server can set it, since the rules refuse it on a new item.
 */
export async function markForSummary(id: string, userDocId: string): Promise<void> {
    const limit = (await db.collection(RATE_LIMITS).doc(feedbackLimitKey(userDocId)).get()).data();
    const hourStart = Number(limit?.['windowStart'] ?? Date.now());
    await db.collection(FEEDBACK).doc(id).update({ summaryDue: Timestamp.fromMillis(hourStart + FEEDBACK_WINDOW_MS + GRACE_MS) });
}

/**
 * The scheduled task `sendFeedbackSummaries`: one email to each admin for each person
 * whose hour has ended with items past the cap. One query when there is nothing to send.
 * With the switch off by now, or the admin alerts, the items are only unmarked.
 */
export async function sendFeedbackSummaries(): Promise<void> {
    const due = await db.collection(FEEDBACK).where('summaryDue', '<=', Timestamp.now()).limit(SUMMARY_READS).get();
    if (due.empty) return;

    const bySender = new Map<string, QueryDocumentSnapshot[]>();
    for (const doc of due.docs) {
        const sender = String(doc.data()['userDocId'] ?? '');
        bySender.set(sender, [...(bySender.get(sender) ?? []), doc]);
    }

    const on = await emailsAdmins();
    for (const [sender, docs] of bySender) {
        try {
            if (on) {
                const items = docs.map((doc) => ({ id: doc.id, data: doc.data() as Data })).sort((a, b) => sentAt(a.data) - sentAt(b.data));
                await emailAdmins(FEEDBACK_NOTIFICATION, summaryEmail(items));
            }
            await unmark(docs);
        } catch (err) {
            // Still marked, so the next run tries again.
            console.error(`sendFeedbackSummaries: the summary for ${sender} failed`, err);
        }
    }
}

const sentAt = (data: Data): number => (data['createdAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;

/** One update each, not a batch: an item deleted meanwhile must not keep the others marked. */
async function unmark(docs: QueryDocumentSnapshot[]): Promise<void> {
    for (let i = 0; i < docs.length; i += 100) {
        await Promise.all(docs.slice(i, i + 100).map((doc) =>
            doc.ref.update({ summaryDue: FieldValue.delete() }).catch((err: { code?: unknown }) => {
                if (err?.code !== 5) throw err;
            }),
        ));
    }
}
