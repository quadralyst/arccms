/**
 * An app's own text messages (docs/app/app-sms.html): sendAppSms through the real
 * sendSms and providers, on an in-memory Firestore, and the admin's test of one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (handler: unknown) => handler,
    HttpsError: class extends Error {
        constructor(public code: string, message: string) { super(message); }
    },
}));
vi.mock('../search/auth', () => ({ requireAdmin: vi.fn(async () => undefined) }));
const h = vi.hoisted(() => ({ notifyAdmins: vi.fn(async () => undefined), on: true }));
vi.mock('../email-core/adminAlerts', () => ({ notifyAdmins: h.notifyAdmins }));
vi.mock('../feature-flags', () => ({ isFeatureOn: () => h.on }));
vi.mock('../sms-texts-choice', () => ({
    smsTexts: () => [
        { id: 'trial-ending', name: 'Free time ends', text: 'Hi {name}, your free time ends in {days} days.', samples: { name: 'Asha', days: '2' } },
        { id: 'welcome', name: 'Welcome', text: 'Welcome.', samples: {} },
        { id: 'order-ready', name: 'Order ready', text: 'Your order {order} is ready.', samples: { order: 'A12' }, perNumberPerDay: 3 },
    ],
}));

import { db } from '../init.js';
import { captureAppSms, sendAppSms } from '../sms/appSms.js';
import { buildMsg91FlowRequest } from '../sms/providers.js';
import { sendSms } from '../sms/sendSms.js';
import { sendTestSms } from '../sms/sendTestSms.js';
import { appSmsLimit, purgeSmsDailyNumbers, siteDate, SMS_DAILY, SMS_DAILY_NUMBERS } from '../sms/smsDailyLimit.js';
import { SMS_SENDS } from '../sms/smsSendOnce.js';
import { DEFAULT_SMS_SETTINGS, resolveSmsSettings } from '../sms/smsSettings.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body });
const MSG91 = { provider: 'msg91', msg91AuthKey: 'KEY', msg91OtpTemplateId: 'OTP', textTemplateIds: { 'trial-ending': 'TPL1', 'order-ready': 'TPL2' } };
const ENDING = { to: '98765 43210', text: 'trial-ending', values: { name: 'Asha', days: 2 } };
const TODAY = siteDate(new Date(), 'UTC');
const logs = () => mem.all('SmsLogs').map((l) => l.data);

beforeEach(() => {
    mem.store.clear();
    h.on = true;
    h.notifyAdmins.mockClear();
    fetchMock.mockReset().mockResolvedValue(answer({ type: 'success', message: 'req-1' }));
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('sendAppSms', () => {
    it('with the Test provider only records the filled text', async () => {
        const result = await sendAppSms(ENDING);
        expect(result).toEqual({ status: 'logged', logId: expect.any(String) });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(logs()).toEqual([expect.objectContaining({
            to: '+919876543210', purpose: 'app', textId: 'trial-ending', provider: 'log', status: 'logged', text: 'Hi Asha, your free time ends in 2 days.',
        })]);
        expect(mem.all(SMS_DAILY)).toEqual([]);
    });

    it('with MSG91 sends the registered template with each blank by name', async () => {
        mem.seed('Settings', 'sms', MSG91);
        expect((await sendAppSms({ ...ENDING, values: { name: `  Asha\n${'x'.repeat(40)}`, days: '2' } })).status).toBe('sent');
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://control.msg91.com/api/v5/flow');
        expect(init).toMatchObject({ method: 'POST', headers: { authkey: 'KEY', 'Content-Type': 'application/json' } });
        expect(JSON.parse(init.body)).toEqual({ template_id: 'TPL1', recipients: [{ mobiles: '919876543210', name: `Asha ${'x'.repeat(25)}`, days: '2' }] });
        expect(logs()[0]).toMatchObject({ status: 'sent', providerMessageId: 'req-1' });
    });

    it("never lets a blank replace the number", () => {
        const { init } = buildMsg91FlowRequest(
            { to: '+919876543210', purpose: 'app', text: '', appText: { id: 'a', values: { mobiles: '1' } } },
            { ...DEFAULT_SMS_SETTINGS, textTemplateIds: { a: 'T' } },
        );
        expect(JSON.parse(init.body as string).recipients[0].mobiles).toBe('919876543210');
    });

    it('throws on a mistake in the code, and writes nothing', async () => {
        await expect(sendAppSms({ to: ENDING.to, text: 'nope' })).rejects.toThrow("no text 'nope'");
        await expect(sendAppSms({ ...ENDING, values: { name: 'Asha' } })).rejects.toThrow('needs a value for {days}');
        await expect(sendAppSms({ ...ENDING, values: { name: 'Asha', days: undefined as never } })).rejects.toThrow('needs a value for {days}');
        await expect(sendAppSms({ ...ENDING, values: { name: 'Asha', days: NaN } })).rejects.toThrow('needs a value for {days}');
        await expect(sendAppSms({ ...ENDING, values: { ...ENDING.values, plan: 'Gold' } as never })).rejects.toThrow('no blank {plan}');
        await expect(sendAppSms({ ...ENDING, dedupeKey: ' ' })).rejects.toThrow('dedupeKey');
        expect(mem.all('SmsLogs')).toEqual([]);
    });

    it('answers refused, not an error, for a number or a value that cannot be used, and leaves the key free', async () => {
        expect(await sendAppSms({ ...ENDING, to: '12345', dedupeKey: 'k' })).toMatchObject({ status: 'refused', reason: 'bad-number', logId: null });
        expect(await sendAppSms({ ...ENDING, to: undefined as never })).toMatchObject({ status: 'refused', reason: 'bad-number' });
        expect(await sendAppSms({ ...ENDING, to: '+447700900123', dedupeKey: 'k' })).toMatchObject({ status: 'refused', reason: 'country-not-allowed' });
        expect(await sendAppSms({ ...ENDING, values: { name: ' \n ', days: 2 }, dedupeKey: 'k' })).toMatchObject({ status: 'refused', reason: 'empty-value' });
        expect(mem.all('SmsLogs')).toEqual([]);
        expect((await sendAppSms({ ...ENDING, dedupeKey: 'k' })).status).toBe('logged');
    });

    it('sends nothing with the sms feature off', async () => {
        h.on = false;
        expect(await sendAppSms(ENDING)).toEqual({ status: 'off', logId: null });
        expect(mem.all('SmsLogs')).toEqual([]);
    });

    it('fails, saying why, without a template id or an auth key', async () => {
        mem.seed('Settings', 'sms', { ...MSG91, textTemplateIds: {} });
        expect(await sendAppSms(ENDING)).toMatchObject({ status: 'failed', error: expect.stringContaining('template id') });
        mem.seed('Settings', 'sms', { ...MSG91, msg91AuthKey: '' });
        expect(await sendAppSms(ENDING)).toMatchObject({ status: 'failed', error: expect.stringContaining('auth key') });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(logs().map((l) => l['status'])).toEqual(['failed', 'failed']);
    });

    it('answers failed when Firestore is down, and sends nothing', async () => {
        const broken = vi.spyOn(mem, 'runTransaction').mockRejectedValue(new Error('unavailable'));
        expect(await sendAppSms({ ...ENDING, dedupeKey: 'k' })).toEqual({ status: 'failed', logId: null, error: 'unavailable' });
        broken.mockRestore();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('a dedupeKey', () => {
    const keyed = { ...ENDING, dedupeKey: 'trial-ending-u1' };
    beforeEach(() => mem.seed('Settings', 'sms', MSG91));

    it('sends once, whatever the number, and keeps neither the key nor the number', async () => {
        expect((await sendAppSms(keyed)).status).toBe('sent');
        expect(await sendAppSms({ ...keyed, to: '9876500000' })).toEqual({ status: 'duplicate', logId: null });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [claim] = mem.all(SMS_SENDS);
        expect(claim.data).toMatchObject({ state: 'done', textId: 'trial-ending' });
        expect(JSON.stringify(claim)).not.toMatch(/u1|9876543210/);
    });

    it('sends once when two runs overlap', async () => {
        let finish!: (value: unknown) => void;
        fetchMock.mockReturnValueOnce(new Promise((done) => { finish = done; }));
        const first = sendAppSms(keyed);
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect((await sendAppSms(keyed)).status).toBe('duplicate');
        finish(answer({ type: 'success', message: 'r' }));
        expect((await first).status).toBe('sent');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('can be tried again after the provider refused it, a connection was never made, or the limit held it back', async () => {
        fetchMock.mockResolvedValueOnce(answer({ type: 'error', message: 'Invalid authkey' }));
        expect(await sendAppSms(keyed)).toEqual({ status: 'failed', logId: expect.any(String), error: 'MSG91: Invalid authkey' });
        fetchMock.mockResolvedValueOnce(answer({ status: 'fail' }, 401));
        expect(await sendAppSms(keyed)).toMatchObject({ status: 'failed', error: 'MSG91: HTTP 401' });
        fetchMock.mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
        expect((await sendAppSms(keyed)).status).toBe('failed');
        mem.seed('Settings', 'sms', { ...MSG91, dailyLimit: 1 });
        expect((await sendAppSms(keyed)).status).toBe('limited');
        mem.seed('Settings', 'sms', MSG91);
        expect((await sendAppSms(keyed)).status).toBe('sent');
    });

    it('stays used when the text may have gone: no answer, a 5xx, or an answer nobody can read', async () => {
        const unclear = [
            () => fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError')),
            () => fetchMock.mockResolvedValueOnce(answer({}, 502)),
            () => fetchMock.mockResolvedValueOnce(answer({}, 200)),
        ];
        for (const [i, happens] of unclear.entries()) {
            happens();
            expect(await sendAppSms({ ...ENDING, dedupeKey: `k${i}` })).toMatchObject({ status: 'failed', maybeSent: true });
            expect((await sendAppSms({ ...ENDING, dedupeKey: `k${i}` })).status).toBe('duplicate');
        }
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

describe('sign-in codes come first', () => {
    const code = { to: '+919876543210', purpose: 'otp' as const, code: '123456', text: '123456 is your code' };

    it('app texts stop at 80% of the day\'s limit, quietly, and codes go on to all of it', async () => {
        expect([appSmsLimit(300), appSmsLimit(10), appSmsLimit(1)]).toEqual([240, 8, 0]);
        mem.seed('Settings', 'sms', { ...MSG91, dailyLimit: 10 });
        mem.seed(SMS_DAILY, TODAY, { day: TODAY, count: 7 });
        expect((await sendAppSms(ENDING)).status).toBe('sent');
        expect(await sendAppSms(ENDING)).toMatchObject({ status: 'limited', error: expect.stringContaining('stop at 8') });
        expect(h.notifyAdmins).not.toHaveBeenCalled();
        expect((await sendSms(code)).status).toBe('sent');
        expect((await sendSms(code)).status).toBe('sent');
        expect((await sendSms(code)).status).toBe('limited');
        expect(h.notifyAdmins).toHaveBeenCalledTimes(1);
        expect(logs().map((l) => l['status'])).toEqual(['sent', 'limited', 'sent', 'sent', 'limited']);
    });
});

describe('captureAppSms', () => {
    it('records what would go, with the same checks, and touches nothing', async () => {
        const sms = captureAppSms();
        try {
            expect((await sendAppSms({ ...ENDING, dedupeKey: 'k' })).status).toBe('sent');
            expect((await sendAppSms({ ...ENDING, dedupeKey: 'k' })).status).toBe('duplicate');
            expect((await sendAppSms({ ...ENDING, to: '+447700900123' })).reason).toBe('country-not-allowed');
            await expect(sendAppSms({ ...ENDING, values: {} })).rejects.toThrow('needs a value');
        } finally {
            sms.stop();
        }
        expect(sms.texts).toEqual([{ to: '+919876543210', text: 'trial-ending', message: 'Hi Asha, your free time ends in 2 days.', values: { name: 'Asha', days: '2' }, dedupeKey: 'k' }]);
        expect(mem.store.size).toBe(0);
        await sendAppSms(ENDING);
        expect(sms.texts).toHaveLength(1);
    });

    it('takes other countries', async () => {
        const sms = captureAppSms({ defaultCountryCode: '44' });
        await sendAppSms({ ...ENDING, to: '07700 900123' });
        sms.stop();
        expect(sms.texts[0].to).toBe('+447700900123');
    });
});

describe('sendTestSms', () => {
    const test = (data: Record<string, unknown>) => (sendTestSms as unknown as (r: unknown) => Promise<Record<string, unknown>>)({ data, auth: { uid: 'a' } });

    it("sends one of the app's texts with its samples", async () => {
        mem.seed('Settings', 'sms', MSG91);
        expect(await test({ phone: '9876543210', text: 'trial-ending' })).toMatchObject({ status: 'sent', provider: 'msg91' });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).recipients).toEqual([{ mobiles: '919876543210', name: 'Asha', days: '2' }]);
        expect(logs()[0]).toMatchObject({ purpose: 'test', textId: 'trial-ending', text: 'Hi Asha, your free time ends in 2 days.' });
        await expect(test({ phone: '9876543210', text: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' });
    });

    it('still sends a made-up code without one', async () => {
        await test({ phone: '9876543210' });
        expect(logs()[0]['text']).toMatch(/^\d{6} is your test code/);
    });
});

it('reads the saved template ids, trimmed, without the empty ones', () => {
    expect(resolveSmsSettings({ textTemplateIds: { a: ' T1 ', b: '', c: 4 } }).textTemplateIds).toEqual({ a: 'T1' });
    expect(resolveSmsSettings({ textTemplateIds: 'x' }).textTemplateIds).toEqual({});
});

describe('one number a day', () => {
    const code = { to: '+919876543210', purpose: 'otp' as const, code: '123456', text: '123456 is your code' };
    const READY = { to: '98765 43210', text: 'order-ready', values: { order: 'A12' } };

    it('has no limit for a text that sets none, as before', async () => {
        mem.seed('Settings', 'sms', MSG91);
        for (let i = 0; i < 12; i++) expect((await sendAppSms(ENDING)).status).toBe('sent');
        expect(mem.all(SMS_DAILY_NUMBERS)).toEqual([]);
    });

    it('stops a text at its perNumberPerDay for one number; other numbers, other texts and sign-in codes go on', async () => {
        mem.seed('Settings', 'sms', MSG91);
        for (let i = 0; i < 3; i++) expect((await sendAppSms(READY)).status).toBe('sent');
        expect(await sendAppSms(READY)).toMatchObject({ status: 'limited', error: expect.stringContaining("3 of 'order-ready'") });
        expect((await sendAppSms({ ...READY, to: '98765 43211' })).status).toBe('sent');
        expect((await sendAppSms(ENDING)).status).toBe('sent');
        expect((await sendSms(code)).status).toBe('sent');
        expect(h.notifyAdmins).not.toHaveBeenCalled();
        // An admin's test of the same text is not counted against the number
        const testSend = (sendTestSms as unknown as (r: unknown) => Promise<Record<string, unknown>>)({ data: { phone: '9876543210', text: 'order-ready' }, auth: { uid: 'a' } });
        await expect(testSend).resolves.toMatchObject({ status: 'sent' });
        expect(mem.all(SMS_DAILY_NUMBERS).map((d) => d.data['count']).sort()).toEqual([1, 3]);
        // The number is kept hashed, never as it is
        expect(JSON.stringify(mem.all(SMS_DAILY_NUMBERS))).not.toContain('9876543210');
    });

    it('gives a text the provider refused back to the number too', async () => {
        mem.seed('Settings', 'sms', MSG91);
        fetchMock.mockResolvedValueOnce(answer({ type: 'error', message: 'Invalid authkey' }));
        expect((await sendAppSms(READY)).status).toBe('failed');
        expect(mem.all(SMS_DAILY_NUMBERS).map((d) => d.data['count'])).toEqual([0]);
    });

    it('is forgotten after two days', async () => {
        mem.seed(SMS_DAILY_NUMBERS, '2026-12-01_a', { day: '2026-12-01', count: 3 });
        mem.seed(SMS_DAILY_NUMBERS, '2026-12-19_b', { day: '2026-12-19', count: 3 });
        mem.seed(SMS_DAILY_NUMBERS, '2026-12-20_c', { day: '2026-12-20', count: 3 });
        await expect(purgeSmsDailyNumbers(new Date('2026-12-21T12:00:00Z'))).resolves.toContain('1 count');
        expect(mem.all(SMS_DAILY_NUMBERS).map((d) => d.id).sort()).toEqual(['2026-12-19_b', '2026-12-20_c']);
    });
});
