/**
 * Admin, Feedback: deleting asks with Arc CMS's own dialog and says when it fails (RF4, 4.10 and 4.11).
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import FeedbackInboxPage from './feedback.page';
import { FeedbackAdminService, type FeedbackEmailProblem, type FeedbackItem } from './feedback-admin.service';
import { headerTestProviders } from '../../../../test/header-test-providers';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../shared/services/notify.service';

const ITEM = { id: 'f1', text: 'The button is hidden', status: 'new' } as unknown as FeedbackItem;

describe('FeedbackInboxPage delete', () => {
    let fixture: ComponentFixture<FeedbackInboxPage>;
    const service = {
        items: signal<FeedbackItem[]>([]), loading: signal(false), hasMore: signal(false), enabled: signal(true), adminPages: signal(false),
        emailAdmins: signal(false), emailProblem: signal<FeedbackEmailProblem | null>(null), setEmailAdmins: vi.fn(async () => undefined), loadOne: vi.fn(async () => undefined),
        load: vi.fn(async () => undefined), loadSetting: vi.fn(async () => undefined),
        setEnabled: vi.fn(async () => undefined), setAdminPages: vi.fn(async () => undefined), setStatus: vi.fn(async () => undefined), remove: vi.fn(async () => undefined),
    };
    const confirmDialog = { ask: vi.fn(async () => true) };
    const notify = { error: vi.fn(), success: vi.fn() };
    const address = new BehaviorSubject(convertToParamMap({}));

    beforeEach(async () => {
        vi.clearAllMocks();
        address.next(convertToParamMap({}));
        await TestBed.configureTestingModule({
            imports: [FeedbackInboxPage, NoopAnimationsModule],
            providers: [
                { provide: FeedbackAdminService, useValue: service },
                { provide: ConfirmService, useValue: confirmDialog },
                { provide: NotifyService, useValue: notify },
                ...headerTestProviders(),
                { provide: ActivatedRoute, useValue: { queryParamMap: address } },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(FeedbackInboxPage);
        fixture.detectChanges();
        await fixture.whenStable();
    });

    afterEach(() => vi.restoreAllMocks());

    it('asks first with the dialog, never the browser confirm(), and says what goes with it', async () => {
        const nativeConfirm = vi.spyOn(window, 'confirm');
        confirmDialog.ask.mockResolvedValueOnce(false);
        await fixture.componentInstance.remove(ITEM);
        expect(service.remove).not.toHaveBeenCalled();

        await fixture.componentInstance.remove(ITEM);
        expect(service.remove).toHaveBeenCalledWith(ITEM);
        expect(nativeConfirm).not.toHaveBeenCalled();
        expect(confirmDialog.ask).toHaveBeenCalledWith(expect.objectContaining({
            dialogMessage: 'Delete this feedback, with its screenshot and voice note?', panelType: 'warn',
        }));
    });

    it('says so when the delete fails', async () => {
        service.remove.mockRejectedValueOnce(new Error('denied'));
        await fixture.componentInstance.remove(ITEM);
        expect(notify.error).toHaveBeenCalledWith('admin.feedback.delete_failed');
    });

    it('says the list did not load, with Retry, rather than "no feedback"', async () => {
        service.load.mockRejectedValueOnce(new Error('FirebaseError: permission-denied'));
        await fixture.componentInstance.load();
        fixture.detectChanges();
        const root = fixture.nativeElement as HTMLElement;
        const alert = root.querySelector('[role="alert"]')!;
        expect(alert.textContent).toContain('This list did not load');
        expect(root.textContent).not.toContain('permission-denied');
        expect(root.querySelector('.fb-empty')).toBeNull();

        service.load.mockClear();
        (alert.querySelector('button') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(service.load).toHaveBeenCalledWith('new', false);
        expect(fixture.componentInstance.loadError()).toBe(false);
    });

    it('says so when the switch or a mark does not save', async () => {
        service.setEnabled.mockRejectedValueOnce(new Error('denied'));
        await fixture.componentInstance.toggle(false);
        expect(notify.error).toHaveBeenCalledWith('admin.feedback.toggle_failed');
        expect(fixture.componentInstance.saving()).toBe(false);

        service.setStatus.mockRejectedValueOnce(new Error('denied'));
        await fixture.componentInstance.mark(ITEM, 'done');
        expect(notify.error).toHaveBeenCalledWith('admin.feedback.status_failed');
    });

    const option = (index: number) => fixture.nativeElement.querySelectorAll('.fb-option button[role=switch]')[index] as HTMLButtonElement;

    it('turns the button on for admin pages, and puts the switch back when that does not save', async () => {
        fixture.detectChanges(); // the setting is in
        expect(option(0).getAttribute('aria-checked')).toBe('false');
        option(0).click();
        await fixture.whenStable();
        expect(service.setAdminPages).toHaveBeenCalledWith(true);

        option(0).click(); // off again: the mock keeps no state
        await fixture.whenStable();
        service.setAdminPages.mockRejectedValueOnce(new Error('denied'));
        option(0).click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(notify.error).toHaveBeenCalledWith('admin.feedback.setting_failed');
        expect(option(0).getAttribute('aria-checked')).toBe('false');
    });

    it('waits for the feedback button itself to be on', async () => {
        service.enabled.set(false);
        fixture.detectChanges();
        expect(option(0).disabled).toBe(true);
        expect(fixture.nativeElement.querySelector('.fb-option').textContent).toContain('Turn on the feedback button first');
        service.enabled.set(true);
    });

    it('turns the emails to admins on, and says beside the switch why none goes out', async () => {
        fixture.detectChanges();
        option(1).click();
        await fixture.whenStable();
        expect(service.setEmailAdmins).toHaveBeenCalledWith(true);
        const warning = () => fixture.nativeElement.querySelector('.fb-option .alert-warning') as HTMLElement | null;
        service.emailProblem.set('off');
        fixture.detectChanges();
        expect(warning()).toBeNull(); // the switch is still off
        service.emailAdmins.set(true);
        fixture.detectChanges();
        expect(warning()!.textContent).toContain('email sending is off or not set up');
        expect(warning()!.querySelector('a')!.getAttribute('href')).toBe('/admin/settings/email');
        service.emailProblem.set(null);
        fixture.detectChanges();
        expect(warning()).toBeNull();
        service.emailAdmins.set(false);
    });

    it('shows the one item an email links to, then the whole inbox again', async () => {
        expect(service.load).toHaveBeenCalledTimes(1);
        service.items.set([]);
        address.next(convertToParamMap({ item: 'f9' }));
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(service.loadOne).toHaveBeenCalledWith('f9');
        const page = fixture.nativeElement as HTMLElement;
        expect(page.textContent).toContain('This feedback is not here any more');
        expect(page.querySelector('mat-button-toggle-group')).toBeNull();
        expect(page.querySelector('.fb-one a')!.getAttribute('href')).toBe('/admin/feedback');

        address.next(convertToParamMap({}));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(service.load).toHaveBeenCalledTimes(2);
    });

    it('clears the previous filter when the next one fails, and Retry after a failed Load more asks for the next page', async () => {
        service.items.set([{ id: 'old', status: 'new' } as any]);
        service.hasMore.set(true);
        service.load.mockRejectedValueOnce(new Error('offline'));
        await fixture.componentInstance.load();
        expect(service.items()).toEqual([]);
        expect(service.hasMore()).toBe(false);

        service.items.set([{ id: 'a', status: 'new' } as any]);
        service.load.mockRejectedValueOnce(new Error('offline'));
        await fixture.componentInstance.load(true);
        // The page already shown stays.
        expect(service.items()).toHaveLength(1);
        service.load.mockClear();
        fixture.componentInstance.retry();
        await fixture.whenStable();
        expect(service.load).toHaveBeenCalledWith('new', true);
        service.items.set([]);
    });
});
