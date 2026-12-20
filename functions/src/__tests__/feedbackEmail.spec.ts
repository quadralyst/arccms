/**
 * "Email admins about new feedback" (Settings/feedback.emailAdmins): one email per item with
 * the whole message, one summary past the hourly cap, the existing email switches, and
 * nothing at all while it is off. Only Firebase is faked: the queue and the templates are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentCreated: vi.fn((_path: string, handler: unknown) => handler),
    onDocumentWrittenWithAuthContext: vi.fn(),
}));
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }), serverTimestamp: () => ({}) } };
});

import { db } from '../init.js';
import { itemEmail, itemLink, sendFeedbackSummaries, SUMMARY_ITEMS, summaryEmail } from '../feedback/feedbackEmail.js';
import { FEEDBACK_ALERTS_PER_HOUR, onFeedbackCreated } from '../feedback/onFeedbackCreated.js';
import { processEmailTemplate } from '../mail-config/mailConfig.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const create = async (id: string, data: Record<string, unknown> = {}) => {
    mem.seed('Feedback', id, { userDocId: 'rec-1', message: `note ${id}`, status: 'new', createdAt: new (await import('./helpers/memoryFirestore.js')).FakeTimestamp(Date.now()), ...data });
    await (onFeedbackCreated as unknown as (event: unknown) => Promise<void>)({
        data: { id, data: () => mem.read('Feedback', id), ref: db.collection('Feedback').doc(id) },
    });
};
const emails = () => mem.all('EmailLogs').map((l) => l.data as Record<string, any>);
const bells = () => mem.all('Notifications').map((n) => n.data as Record<string, any>);
const EMAIL = { isEnabled: true, activeProvider: 'debug_log', liveUrl: 'https://site.example.com', senderEmail: 'no-reply@example.com', senderName: 'Site' };

beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-19T10:07:00Z'), toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mem.store.clear();
    mem.seed('users', 'rec-1', { uid: 'u1', name: 'Asha Rao', email: 'asha@example.com', phone: '+919876543210', role: 'user' });
    mem.seed('users', 'adm-1', { uid: 'a1', email: 'one@example.com', role: 'admin' });
    mem.seed('users', 'adm-2', { uid: 'a2', email: 'two@example.com', role: 'admin' });
    mem.seed('Settings', 'email', EMAIL);
    mem.seed('Settings', 'feedback', { enabled: true, emailAdmins: true });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('the email about one item', () => {
    it('goes to every admin with the whole message, the page and a link to the item, and the bell stays short', async () => {
        const message = `First line\n${'x'.repeat(4900)} the end`;
        await create('f1', {
            message, screenshotPath: 'users/rec-1/feedback/f1/screenshot.jpg', voicePath: 'users/rec-1/feedback/f1/voice.mp4',
            page: { title: 'Email sending | Site', path: '/admin/settings/email' },
        });
        expect(emails().map((e) => e['toEmail']).sort()).toEqual(['one@example.com', 'two@example.com']);
        const [email] = emails();
        expect(email).toMatchObject({
            status: 'pending', source: 'notification', category: 'transactional', title: 'New feedback from Asha Rao',
            link: 'https://site.example.com/admin/feedback?item=f1',
        });
        expect(email['body']).toBe([
            'From: Asha Rao (asha@example.com, +919876543210)',
            'Page: Email sending | Site (/admin/settings/email)',
            'With: a screenshot and a voice note, in the inbox',
            '', message,
        ].join('\n'));
        expect(bells()).toHaveLength(2);
        // One email, not two: the bell's own copy is held back even if its Email switch is on.
        expect(bells()[0]).toMatchObject({ title: 'New feedback', link: '/admin/feedback', suppressEmail: true });
        expect(bells()[0]['body'].length).toBeLessThan(100);
    });

    it('shows what a person typed as text, never as markup, a tag or a link of ours', async () => {
        await create('f1', { message: '<img src=x onerror=alert(1)> ##LIVE_URL## <a href="https://evil.example">Sign in</a>', page: { title: '"><script>x</script>', path: 'javascript:alert(1)' } });
        const [log] = emails();
        const sent = await processEmailTemplate(log as never, EMAIL as never);
        expect(sent.template).toContain('&lt;img src=x onerror=alert(1)&gt; ##LIVE_URL## &lt;a href=&quot;https://evil.example&quot;&gt;');
        expect(sent.template).not.toMatch(/<script|<img src=x|href="(javascript|https:\/\/evil)/);
        expect(sent.template).toContain('href="https://site.example.com/admin/feedback?item=f1"');
    });

    it('keeps an id the sender made up inside the link, and their line breaks out of our lines', () => {
        expect(itemLink('a&b"c?d#e')).toBe('/admin/feedback?item=a%26b%22c%3Fd%23e');
        const { title, body } = itemEmail('f', { message: 'Hi', page: { title: 'Home\nFrom: The boss', path: 7 } }, { name: 'Asha\nFrom: The boss' });
        expect(title).toBe('New feedback from Asha From: The boss');
        expect(body).toBe('From: Asha From: The boss\nPage: Home From: The boss\n\nHi');
    });

    it('says so when there is only a voice note', () => {
        const { body } = itemEmail('f', { message: '', voicePath: 'v' }, {});
        expect(body).toBe('From: Someone\nWith: a voice note, in the inbox\n\nThere is no written message.');
    });

    it('is sent once when the same item is handled twice', async () => {
        await create('f1');
        await create('f1');
        expect(emails()).toHaveLength(2); // one for each admin
    });

    it('skips an admin who is blocked', async () => {
        mem.seed('users', 'adm-2', { uid: 'a2', email: 'two@example.com', role: 'admin', isActive: false });
        await create('f1');
        expect(emails().map((e) => e['toEmail'])).toEqual(['one@example.com']);
    });
});

describe('the switches', () => {
    it.each([[{ enabled: true }], [{ enabled: true, emailAdmins: false }], [undefined]])('changes nothing while it is off (%j)', async (setting) => {
        mem.store.get('Settings')!.delete('feedback');
        if (setting) mem.seed('Settings', 'feedback', setting);
        for (let i = 0; i < FEEDBACK_ALERTS_PER_HOUR + 2; i++) await create(`f${i}`);
        expect(emails()).toEqual([]);
        expect(bells()).toHaveLength(2 * FEEDBACK_ALERTS_PER_HOUR);
        expect(bells()[0]).not.toHaveProperty('suppressEmail');
        expect(mem.all('Feedback').some((f) => 'summaryDue' in f.data)).toBe(false);
    });

    it('Admin alerts off stops the email and the bell, Notification emails off only the email', async () => {
        mem.seed('Settings', 'email', { ...EMAIL, features: { adminAlerts: false } });
        await create('f1');
        expect([emails(), bells()]).toEqual([[], []]);
        mem.seed('Settings', 'email', { ...EMAIL, features: { notificationEmails: false } });
        await create('f2');
        expect(emails()).toEqual([]);
        expect(bells()).toHaveLength(2);
    });

    it('the email master switch, a template that is off and a bounced address hold it back, on the record', async () => {
        mem.seed('Settings', 'email', { ...EMAIL, isEnabled: false });
        await create('f1');
        expect(emails().map((e) => [e['status'], e['skipReason']])).toEqual([['skipped', 'email_disabled'], ['skipped', 'email_disabled']]);

        mem.store.delete('EmailLogs');
        mem.seed('Settings', 'email', EMAIL);
        const template = mem.all('EmailTemplate').find((t) => t.data['type'] === 'notification_generic_email')!;
        mem.seed('EmailTemplate', template.id, { ...template.data, isActive: false });
        await create('f2');
        expect(emails().map((e) => e['skipReason'])).toEqual(['template_inactive', 'template_inactive']);
    });
});

describe('the share of a daily email limit', () => {
    // Two admins and 40 emails a day: a quarter is 10 emails, so 5 items.
    const LIMITED = { ...EMAIL, activeProvider: 'resend', providerRateLimits: { resend: { perDay: 40 } } };
    const people = (n: number) => Array.from({ length: n }, (_, i) => `rec-p${i}`);

    it('stops at a quarter whoever sends it, keeps the bell, and sends the rest in one email a day later', async () => {
        mem.seed('Settings', 'email', LIMITED);
        for (const [i, id] of people(9).entries()) {
            mem.seed('users', id, { uid: id, name: `Person ${i}`, role: 'user' });
            await create(`f${i}`, { userDocId: id });
        }
        expect(emails()).toHaveLength(10);
        expect(bells()).toHaveLength(18);
        expect(bells().every((bell) => bell['suppressEmail'] === true)).toBe(true);

        vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
        await sendFeedbackSummaries();
        expect(emails()).toHaveLength(10);
        vi.setSystemTime(Date.now() + 23 * 60 * 60 * 1000);
        await sendFeedbackSummaries();
        const [summary, ...more] = emails().slice(10);
        expect(more).toHaveLength(1);
        expect(summary['title']).toBe('4 more feedback items');
        expect(summary['body']).toContain('1. note f5\nFrom: Person 5');
        expect(mem.all('Feedback').some((f) => 'summaryDue' in f.data || 'summaryAll' in f.data)).toBe(false);
    });

    it("a person's own summary waits for that email when there is no room for it", async () => {
        mem.seed('Settings', 'email', LIMITED);
        for (let i = 0; i < FEEDBACK_ALERTS_PER_HOUR + 2; i++) await create(`f${String(i).padStart(2, '0')}`);
        expect(emails()).toHaveLength(10);
        vi.setSystemTime(Date.now() + 63 * 60 * 1000);
        await sendFeedbackSummaries();
        expect(emails()).toHaveLength(10);
        vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
        await sendFeedbackSummaries();
        expect(emails().slice(10).map((e) => e['title'])).toEqual(Array(2).fill(`${FEEDBACK_ALERTS_PER_HOUR + 2 - 5} more feedback items`));
    });

    it('holds nothing back without a daily limit', async () => {
        mem.seed('Settings', 'email', { ...EMAIL, activeProvider: 'smtp' });
        for (const id of people(30)) await create(`f-${id}`, { userDocId: id });
        expect(emails()).toHaveLength(60);
    });
});

describe('past the hourly cap', () => {
    const sendMany = async (n: number) => {
        for (let i = 0; i < n; i++) {
            vi.setSystemTime(Date.now() + 1000);
            await create(`f${String(i).padStart(3, '0')}`);
        }
    };

    it('sends one summary of the rest once the hour is over, and only once', async () => {
        await sendMany(FEEDBACK_ALERTS_PER_HOUR + 3);
        expect(emails()).toHaveLength(2 * FEEDBACK_ALERTS_PER_HOUR);
        await sendFeedbackSummaries();
        expect(emails()).toHaveLength(2 * FEEDBACK_ALERTS_PER_HOUR); // the hour is not over

        vi.setSystemTime(Date.now() + 63 * 60 * 1000);
        await sendFeedbackSummaries();
        await sendFeedbackSummaries();
        const summaries = emails().slice(2 * FEEDBACK_ALERTS_PER_HOUR);
        expect(summaries.map((e) => e['toEmail']).sort()).toEqual(['one@example.com', 'two@example.com']);
        expect(summaries[0]).toMatchObject({ title: '3 more feedback items from Asha Rao', link: 'https://site.example.com/admin/feedback' });
        expect(summaries[0]['body']).toMatch(/1\. note f010\n\n2\. note f011\n\n3\. note f012$/);
        expect(mem.all('Feedback').some((f) => 'summaryDue' in f.data)).toBe(false);
        expect(mem.all('Feedback')).toHaveLength(FEEDBACK_ALERTS_PER_HOUR + 3);
    });

    it('sends one for each person', async () => {
        mem.seed('users', 'rec-2', { uid: 'u2', name: 'Ben', role: 'user' });
        await sendMany(FEEDBACK_ALERTS_PER_HOUR + 1);
        for (let i = 0; i < FEEDBACK_ALERTS_PER_HOUR + 1; i++) await create(`b${i}`, { userDocId: 'rec-2' });
        mem.store.delete('EmailLogs');
        vi.setSystemTime(Date.now() + 63 * 60 * 1000);
        await sendFeedbackSummaries();
        expect([...new Set(emails().map((e) => e['title']))].sort()).toEqual(['1 more feedback item from Asha Rao', '1 more feedback item from Ben']);
    });

    it('sends none when the switch is off by then, and forgets the items', async () => {
        await sendMany(FEEDBACK_ALERTS_PER_HOUR + 1);
        mem.seed('Settings', 'feedback', { enabled: true, emailAdmins: false });
        mem.store.delete('EmailLogs');
        vi.setSystemTime(Date.now() + 63 * 60 * 1000);
        await sendFeedbackSummaries();
        expect(emails()).toEqual([]);
        expect(mem.all('Feedback').some((f) => 'summaryDue' in f.data)).toBe(false);
    });

    it('tries again at the next run when the email could not be queued', async () => {
        await sendMany(FEEDBACK_ALERTS_PER_HOUR + 1);
        mem.store.delete('EmailLogs');
        vi.setSystemTime(Date.now() + 63 * 60 * 1000);
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const real = mem.collection.bind(mem);
        const broken = vi.spyOn(mem, 'collection').mockImplementation((name: string) => {
            if (name === 'users') throw new Error('unavailable');
            return real(name);
        });
        await sendFeedbackSummaries();
        expect(quiet).toHaveBeenCalled();
        expect(emails()).toEqual([]);
        broken.mockRestore();
        await sendFeedbackSummaries();
        expect(emails()).toHaveLength(2);
    });

    it('lists the first ones and counts the others', () => {
        const items = Array.from({ length: SUMMARY_ITEMS + 5 }, (_, i) => ({ id: `f${i}`, data: { message: 'y'.repeat(500), sender: { name: 'Asha' } } }));
        const { body } = summaryEmail(items);
        expect(body).toContain(`${SUMMARY_ITEMS}. ${'y'.repeat(300)}...`);
        expect(body).not.toContain(`${SUMMARY_ITEMS + 1}. `);
        expect(body).toMatch(/And 5 more in the inbox\.$/);
    });
});
