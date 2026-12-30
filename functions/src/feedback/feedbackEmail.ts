/**
 * The emails of "Email admins about new feedback" (docs/features/feedback.html#emails):
 * one for each item with the whole message, and one summary of the items a person sent
 * past the hourly cap. All of them together use at most a quarter of the site's daily email
 * limit (emailRoom), so sign-in codes always have the rest; what did not fit comes in one
 * email for everyone. Everything here is plain text: queueEmail's merge escapes it, so
 * nothing a person typed can become a link, a tag or markup of ours.
 */
import { FieldValue, Timestamp, type DocumentReference, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { consumeRateLimit, RATE_LIMITS } from '../auth/accounts.js';
import { emailAdmins, type AdminEmail } from '../email-core/adminAlerts.js';
import { resolveProviderLimits } from '../mail-config/emailCounter.js';
import type { EmailSettings } from '../types.js';

export const FEEDBACK = 'Feedback';
export const FEEDBACK_NOTIFICATION = 'admin_new_feedback';
export const FEEDBACK_ALERTS_PER_HOUR = 10;
export const FEEDBACK_WINDOW_MS = 60 * 60 * 1000;
export const feedbackLimitKey = (userDocId: string) => `feedback-alerts-${userDocId || 'unknown'}`;

/** Feedback emails use at most one in this many of the emails the site may send in a day. */
export const FEEDBACK_EMAIL_SHARE = 4;
export const FEEDBACK_DAY_MS = 24 * 60 * 60 * 1000;
export const FEEDBACK_DAY_KEY = 'feedback-emails-day';

/** The inbox, and the inbox opened on one item. The sender's browser picks the id, so it is encoded. */
export const INBOX = '/admin/feedback';
export const itemLink = (id: string) => `${INBOX}?item=${encodeURIComponent(id)}`;

/** The longest message the rules accept. */
const MESSAGE_MAX = 5000;
/** Messages written out in a summary, and how much of each; the rest are counted. */
export const SUMMARY_ITEMS = 25;
const SUMMARY_MESSAGE_MAX = 300;
const CUT = 'Long messages are cut short here; the inbox has them in full.';
/** Items one run of the summary task reads. Only a script sends more, and the next run takes the rest. */
const SUMMARY_READS = 2000;
/** Time for the last items of an hour to be marked before their summary goes. */
const GRACE_MS = 2 * 60 * 1000;

type Data = Record<string, unknown>;

/** The summary of items from anyone, the ones the day had no room for. */
const EVERYONE = 'everyone';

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

/**
 * One item's email. What the server knows comes first, so a message cannot pass its own lines
 * off as ours. `about`: the app's lines on the sender (adminEmailHooks.ts).
 */
export function itemEmail(id: string, data: Data, sender: Data, about: string[] = []): AdminEmail {
    const page = pageLine(data);
    const attached = files(data);
    const message = typeof data['message'] === 'string' ? data['message'].trim().slice(0, MESSAGE_MAX) : '';
    return {
        title: `New feedback from ${senderName(sender)}`,
        body: [
            `From: ${senderLine(sender)}`,
            ...about,
            ...(page ? [`Page: ${page}`] : []),
            ...(attached ? [`With: ${attached}, in the inbox`] : []),
            '',
            message || 'There is no written message.',
        ].join('\n'),
        link: itemLink(id),
        key: `feedback-${id}`,
    };
}

/**
 * One email for the items a person sent past the cap, oldest first. With `everyone`, for the
 * items of anyone that the day's emails had no room for, each with its sender.
 */
export function summaryEmail(items: { id: string; data: Data }[], everyone = false): AdminEmail {
    const sender = (items[0].data['sender'] ?? {}) as Data;
    const shown = items.slice(0, SUMMARY_ITEMS);
    const more = items.length - shown.length;
    return {
        title: `${items.length} more feedback ${items.length === 1 ? 'item' : 'items'}${everyone ? '' : ` from ${senderName(sender)}`}`,
        body: [
            everyone
                ? `These came after feedback had used its share of the emails this site can send in a day. ${CUT}`
                : `From: ${senderLine(sender)}\nSent after the ${FEEDBACK_ALERTS_PER_HOUR} items of that hour that were emailed one by one. ${CUT}`,
            ...shown.flatMap(({ data }, index) => {
                const details = [everyone && `From: ${senderLine((data['sender'] ?? {}) as Data)}`, pageLine(data) && `Page: ${pageLine(data)}`, files(data) && `With: ${files(data)}`].filter(Boolean);
                return ['', `${index + 1}. ${line(data['message'], SUMMARY_MESSAGE_MAX) || 'There is no written message.'}`, ...details];
            }),
            ...(more ? ['', `And ${more} more in the inbox.`] : []),
        ].join('\n'),
        link: INBOX,
        key: `feedback-${everyone ? 'day' : 'more'}-${items[0].id}-${items.length}`,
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
 * Takes room for one more feedback email to the admins, and says whether there was any: all
 * of them together may use a quarter of the provider's emails for a day. Always, for a
 * provider with no daily limit. A failure to find out counts as room.
 */
export async function emailRoom(): Promise<boolean> {
    try {
        const settings = (await db.collection('Settings').doc('email').get()).data() as EmailSettings | undefined;
        const provider = settings?.activeProvider ?? '';
        const perDay = provider && provider !== 'debug_log' ? resolveProviderLimits(provider, settings?.providerRateLimits).perDay : undefined;
        if (!perDay) return true;
        const admins = (await db.collection('users').where('role', '==', 'admin').get()).docs
            .filter((doc) => doc.data()['email'] && doc.data()['isActive'] !== false).length;
        const items = Math.max(1, Math.floor(perDay / FEEDBACK_EMAIL_SHARE / Math.max(1, admins)));
        await consumeRateLimit(FEEDBACK_DAY_KEY, items, FEEDBACK_DAY_MS, 'No room');
        return true;
    } catch (err) {
        if ((err as { code?: unknown })?.code === 'resource-exhausted') return false;
        console.warn('feedback: could not read the daily email limit', err);
        return true;
    }
}

/** When the window of one limit is over, and its last items are marked. */
async function windowEnd(key: string, windowMs: number): Promise<Timestamp> {
    const limit = (await db.collection(RATE_LIMITS).doc(key).get()).data();
    return Timestamp.fromMillis(Number(limit?.['windowStart'] ?? Date.now()) + windowMs + GRACE_MS);
}

/**
 * Marks an item past the cap for the summary: `summaryDue`, just after the sender's hour
 * ends. Only the server can set it, since the rules refuse it on a new item.
 */
export async function markForSummary(id: string, userDocId: string): Promise<void> {
    await db.collection(FEEDBACK).doc(id).update({ summaryDue: await windowEnd(feedbackLimitKey(userDocId), FEEDBACK_WINDOW_MS) });
}

/** Marks items the day had no room for: they go in one email for everyone, once it is over. */
export async function markForDaySummary(ids: string[]): Promise<void> {
    const fields = { summaryDue: await windowEnd(FEEDBACK_DAY_KEY, FEEDBACK_DAY_MS), summaryAll: true };
    await updateEach(ids.map((id) => db.collection(FEEDBACK).doc(id)), fields);
}

/**
 * The scheduled task `sendFeedbackSummaries`: one email to each admin for each person
 * whose hour has ended with items past the cap, and one for everything the last day had no
 * room for. A person's summary with no room today joins that one. One query when there is
 * nothing to send.
 * With the switch off by now, or the admin alerts, the items are only unmarked.
 */
export async function sendFeedbackSummaries(): Promise<void> {
    const due = await db.collection(FEEDBACK).where('summaryDue', '<=', Timestamp.now()).limit(SUMMARY_READS).get();
    if (due.empty) return;

    const groups = new Map<string, QueryDocumentSnapshot[]>();
    for (const doc of due.docs) {
        const group = doc.data()['summaryAll'] === true ? EVERYONE : `sender ${doc.data()['userDocId'] ?? ''}`;
        groups.set(group, [...(groups.get(group) ?? []), doc]);
    }

    const on = await emailsAdmins();
    for (const [group, docs] of groups) {
        try {
            if (on) {
                const items = docs.map((doc) => ({ id: doc.id, data: doc.data() as Data })).sort((a, b) => sentAt(a.data) - sentAt(b.data));
                const everyone = group === EVERYONE;
                if (!everyone && !(await emailRoom())) {
                    await markForDaySummary(docs.map((doc) => doc.id));
                    continue;
                }
                await emailAdmins(FEEDBACK_NOTIFICATION, summaryEmail(items, everyone));
            }
            await unmark(docs);
        } catch (err) {
            // Still marked, so the next run tries again.
            console.error(`sendFeedbackSummaries: the summary for ${group} failed`, err);
        }
    }
}

const sentAt = (data: Data): number => (data['createdAt'] as Timestamp | undefined)?.toMillis?.() ?? 0;

const unmark = (docs: QueryDocumentSnapshot[]) =>
    updateEach(docs.map((doc) => doc.ref), { summaryDue: FieldValue.delete(), summaryAll: FieldValue.delete() });

/** One update each, not a batch: an item deleted meanwhile must not keep the others marked. */
async function updateEach(refs: DocumentReference[], fields: Record<string, unknown>): Promise<void> {
    for (let i = 0; i < refs.length; i += 100) {
        await Promise.all(refs.slice(i, i + 100).map((ref) =>
            ref.update(fields).catch((err: { code?: unknown }) => {
                if (err?.code !== 5) throw err;
            }),
        ));
    }
}
