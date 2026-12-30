/**
 * The emails admins get (docs/app/admin-emails.html): which an app sends itself, which obey
 * their switch, who they go to, and what an app adds. Only Firebase is faked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: vi.fn((_path: string, handler: unknown) => handler), onDocumentWrittenWithAuthContext: vi.fn() }));
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }), serverTimestamp: () => ({}) } };
});
const app = vi.hoisted(() => ({ hooks: {} as import('../email-core/adminEmailHooks.js').AdminEmailHooks }));
vi.mock('../custom/admin-emails.js', () => ({ get ADMIN_EMAIL_HOOKS() { return app.hooks; } }));

import { db } from '../init.js';
import { adminEmailAddresses, emailAdmins, notifyAdmins, siteLink } from '../email-core/adminAlerts.js';
import { ABOUT_LINES, aboutSender } from '../email-core/adminEmailHooks.js';
import { notificationEmailTitle } from '../email-core/notificationEmail.js';
import { DEFAULT_NOTIFICATION_TYPES } from '../email-core/notifications.js';
import { itemEmail } from '../feedback/feedbackEmail.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const EMAIL = { isEnabled: true, activeProvider: 'debug_log', liveUrl: 'https://site.example.com', senderEmail: 'no-reply@example.com', senderName: 'Site' };
const own = { title: 'Long', body: 'The whole message', link: '/admin/messages?item=m1', key: 'k1' };
const bells = () => mem.all('Notifications').map((n) => n.data as Record<string, any>);
const emails = () => mem.all('EmailLogs').map((l) => l.data as Record<string, any>);

beforeEach(() => {
    mem.store.clear();
    app.hooks = {};
    mem.seed('Settings', 'email', EMAIL);
    mem.seed('users', 'a1', { uid: 'a1', email: 'One@Example.com', role: 'admin' });
    mem.seed('users', 'a2', { uid: 'a2', email: 'two@example.com', role: 'admin', isActive: false });
    mem.seed('users', 'a3', { uid: 'a3', role: 'admin' });
    mem.seed('users', 'p1', { uid: 'p1', email: 'p@example.com', role: 'user' });
});

describe('alerts an app emails itself', () => {
    it('ring the bell and send no email of Arc CMS\'s', async () => {
        app.hooks = { ownEmails: ['admin_new_signup'] };
        await notifyAdmins('admin_new_signup', { title: 'New signup', body: 'Asha' });
        await notifyAdmins('admin_new_signup', { title: 'New signup', body: 'Asha', email: own });
        await emailAdmins('admin_new_signup', own);
        expect(bells()).toHaveLength(6);
        expect(bells().every((bell) => bell['suppressEmail'] === true)).toBe(true);
        expect(emails()).toEqual([]);
    });

    it('leave every other alert as it was', async () => {
        app.hooks = { ownEmails: ['admin_new_signup'] };
        await notifyAdmins('admin_payment_received', { title: 'Payment received', body: 'x' });
        expect(bells().some((bell) => bell['suppressEmail'])).toBe(false);
    });
});

describe('an email of its own words that follows the switch', () => {
    const send = () => notifyAdmins('admin_contact_message', { title: 'New message', body: 'short', email: own, followSwitch: true });

    it('goes instead of the bell\'s short one', async () => {
        await send();
        expect(emails().map((e) => e['toEmail'])).toEqual(['One@Example.com']);
        expect(bells().every((bell) => bell['suppressEmail'] === true)).toBe(true);
    });

    it('does not go when an admin turned that type\'s Email off', async () => {
        const type = DEFAULT_NOTIFICATION_TYPES['admin_contact_message'];
        mem.seed('Settings', 'notification_types', { types: { admin_contact_message: { ...type, defaultChannels: { inApp: true, email: false } } } });
        await send();
        expect(emails()).toEqual([]);
        expect(bells()).toHaveLength(3);
    });
});

describe('what an app needs to write to the admins', () => {
    it('is every active admin with an address, and nobody while Admin alerts is off', async () => {
        expect(await adminEmailAddresses()).toEqual(['one@example.com']);
        mem.seed('Settings', 'email', { ...EMAIL, features: { adminAlerts: false } });
        expect(await adminEmailAddresses()).toEqual([]);
    });

    it('is the full address of a page', async () => {
        expect(await siteLink('/admin/users?view=u1')).toBe('https://site.example.com/admin/users?view=u1');
    });
});

describe('what an app says about someone who sent feedback', () => {
    it('comes after who they are and before their message', async () => {
        app.hooks = { aboutSender: async (id) => [`Member ${id}`, ' Plan:\n yearly ', '', 7 as unknown as string] };
        const about = await aboutSender('rec-1');
        expect(about).toEqual(['Member rec-1', 'Plan: yearly']);
        const lines = itemEmail('f1', { message: 'Hi' }, { name: 'Asha' }, about).body.split('\n');
        expect(lines).toEqual(['From: Asha', 'Member rec-1', 'Plan: yearly', '', 'Hi']);
    });

    it('is cut to a few lines, and a failure never stops the email', async () => {
        app.hooks = { aboutSender: async () => Array.from({ length: 9 }, (_, i) => `line ${i}`) };
        expect(await aboutSender('rec-1')).toHaveLength(ABOUT_LINES);
        app.hooks = { aboutSender: async () => { throw new Error('down'); } };
        expect(await aboutSender('rec-1')).toEqual([]);
        app.hooks = {};
        expect(await aboutSender('rec-1')).toEqual([]);
    });
});

describe('the subject of an alert that waits for an admin', () => {
    it('says so first', () => {
        expect(notificationEmailTitle('admin_sms_limit', 'Text messages stopped for today')).toBe('Action needed: Text messages stopped for today');
        expect(notificationEmailTitle('admin_new_signup', 'New signup')).toBe('New signup');
    });
});
