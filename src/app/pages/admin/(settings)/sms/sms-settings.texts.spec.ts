/** Settings, Text messages, in an app that declares texts of its own (src/custom/sms-texts.ts). */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';

const declared = vi.hoisted(() => ({ SMS_TEXTS: [] as unknown[] }));
vi.mock('../../../../core/settings/sms-texts', () => declared);

import { SmsSettingsPage } from './sms-settings.page';
import { DEFAULT_SMS_FORM, SmsSettingsForm, SmsSettingsService } from './sms-settings.service';
import { translocoTestingModule } from '../../../../../test/transloco-test-providers';

const TEXTS = [
    { id: 'ending', name: 'Free time ends', text: 'Hi {name}, {days} days left.', samples: { name: 'Asha', days: '2' } },
    { id: 'ended', name: 'Free time ended', text: 'Your free time has ended.', samples: {} },
];

async function render(texts: unknown[], form: Partial<SmsSettingsForm> = {}) {
    declared.SMS_TEXTS = texts;
    const service = {
        load: vi.fn(async () => ({ form: { ...DEFAULT_SMS_FORM, ...form }, hasAuthKey: true, phoneSignIn: true })),
        save: vi.fn(async (_form: SmsSettingsForm) => undefined),
        sendTest: vi.fn(async () => ({ status: 'limited' })),
    };
    await TestBed.configureTestingModule({
        imports: [SmsSettingsPage, translocoTestingModule()],
        providers: [provideRouter([]), { provide: SmsSettingsService, useValue: service }],
    }).compileComponents();
    const fixture = TestBed.createComponent(SmsSettingsPage);
    const settle = async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    };
    await settle();
    await settle();
    return { page: fixture.nativeElement as HTMLElement, service, fixture, settle };
}

describe("the app's own texts on the SMS settings page", () => {
    afterEach(() => TestBed.resetTestingModule());

    it('are not mentioned when the app declares none', async () => {
        const { page } = await render([]);
        expect(page.querySelector('.app-texts')).toBeNull();
        expect(page.querySelector('#smsTestText')).toBeNull();
    });

    it('show their wording and saved template id, and what is missing with a real provider', async () => {
        const { page } = await render(TEXTS, { provider: 'msg91', textTemplateIds: { ending: 'T1' } });
        const rows = [...page.querySelectorAll('.app-text')];
        expect(rows.map((r) => r.querySelector('.wording')?.textContent)).toEqual(['Hi {name}, {days} days left.', 'Your free time has ended.']);
        expect(rows.map((r) => r.querySelector('input')?.value)).toEqual(['T1', '']);
        expect(rows.map((r) => !!r.querySelector('.text-danger'))).toEqual([false, true]);
    });

    it('ask for nothing missing with the Test provider', async () => {
        const { page } = await render(TEXTS);
        expect(page.querySelector('.app-text .text-danger')).toBeNull();
    });

    it('save a typed template id with the others', async () => {
        const { page, service, settle } = await render(TEXTS, { provider: 'msg91', textTemplateIds: { ending: 'T1' } });
        const input = page.querySelector<HTMLInputElement>('#smsTemplate-ended')!;
        input.value = 'T2';
        input.dispatchEvent(new Event('input'));
        await settle();
        page.querySelector<HTMLButtonElement>('.btn-primary')!.click();
        expect(service.save).toHaveBeenCalledWith(expect.objectContaining({ textTemplateIds: { ending: 'T1', ended: 'T2' } }));
    });

    it('can each be sent as a test, showing the text with its samples', async () => {
        const { page, service, fixture, settle } = await render(TEXTS);
        expect([...page.querySelectorAll('#smsTestText option')].map((o) => o.textContent)).toEqual(['Sign-in code', 'Free time ends', 'Free time ended']);
        fixture.componentInstance.testText.set('ending');
        fixture.componentInstance.testPhone.set('98765 43210');
        await settle();
        expect(page.querySelector('.test-what .wording')?.textContent).toBe('Hi Asha, 2 days left.');
        await fixture.componentInstance.sendTest();
        expect(service.sendTest).toHaveBeenCalledWith('+919876543210', 'ending');
        expect(fixture.componentInstance.testMessage()).toContain('app messages have stopped for today');
    });
});
