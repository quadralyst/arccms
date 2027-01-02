/** Review and schedule: the dialog, the bar and the publishing times (docs/features/content.html#review). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { translocoTestingModule } from '../../../../test/transloco-test-providers';
import { readPublishingTimes as serverReads } from '../../../../../functions/src/publishQueue/schedule/slots';
import { ArcZones } from '../../../core/time/arc-zones.service';
import { reasonKey, reviewBadge, reviewOf, versionOf, wasAsked, type EntryReview } from './entry-review';
import { PublishingTimesDialogComponent } from './publishing-times-dialog.component';
import { ReviewBarComponent } from './review-bar.component';
import { ScheduleDialogComponent, type ScheduleData } from './schedule-dialog.component';
import { readPublishingTimes, ScheduleService, type PublishingTimes } from './schedule.service';

const NINE = Date.parse('2099-01-05T03:30:00Z');
const schedule = {
    plan: vi.fn(), approve: vi.fn(), sendBack: vi.fn(), cancel: vi.fn(), checkLinks: vi.fn(), changedSince: vi.fn(), saveTimes: vi.fn(),
};
const close = vi.fn();
const zones = { site: () => 'Asia/Kolkata', member: () => 'Asia/Kolkata', device: () => 'Asia/Kolkata', siteIsSet: () => true };

beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    schedule.plan.mockResolvedValue({ times: [NINE], zone: 'Asia/Kolkata', paused: false });
    schedule.changedSince.mockResolvedValue(false);
});

function providers(data?: unknown) {
    return [{ provide: ScheduleService, useValue: schedule }, { provide: ArcZones, useValue: zones }, { provide: MAT_DIALOG_DATA, useValue: data }, { provide: MatDialogRef, useValue: { close } }];
}

const ASKED: EntryReview = {
    state: 'pending', assistant: 'Claude', byName: 'Asha', note: 'Please check the dates',
    claims: [{ claim: 'Roses bloom in May', source: 'https://roses.example.org/may' }, { claim: 'We open at 9', source: 'the admin said so' }],
    knownGaps: [{ check: 'cover_image', why: 'No picture fits' }], similar: [{ id: 'old', title: 'Older roses' }],
};

async function dialog(part: Partial<ScheduleData> = {}) {
    const data: ScheduleData = { entry: { type: 'articles', id: 'a', version: '7' }, title: 'Roses', review: null, checks: null, problem: '', ...part };
    TestBed.configureTestingModule({ imports: [ScheduleDialogComponent, translocoTestingModule()], providers: providers(data) });
    const fixture = TestBed.createComponent(ScheduleDialogComponent);
    const show = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    await show();
    await show();
    const el = fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement = HTMLButtonElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
    return { el, find, show, press: async (id: string) => { find(id)!.click(); await show(); } };
}

describe('the review and schedule dialog', () => {
    it('only asks when, for an entry a person wrote, and schedules it for the next free time', async () => {
        const { el, find, press } = await dialog();
        expect(el.textContent).toContain('Jan 5, 2099, 9:00');
        expect(find('schedule-claims')).toBeNull();
        expect(find('schedule-back')).toBeNull();
        expect(find('schedule-go')!.textContent).toBe('Schedule');
        schedule.approve.mockResolvedValue([{ type: 'articles', id: 'a', at: NINE }]);
        await press('schedule-go');
        expect(schedule.approve).toHaveBeenCalledWith([{ type: 'articles', id: 'a', version: '7' }], undefined);
        expect(close).toHaveBeenCalledWith('approved');
    });

    it('shows what an assistant\'s entry can be judged by, and checks its links', async () => {
        const { el, find, press } = await dialog({ review: { ...ASKED, sensitive: true }, checks: { score: 40, passed: 0, total: 1, results: [{ id: 'cover_image', ok: false, severity: 'low', labelKey: 'admin.contents.checklist.cover_image', fixKey: '' }] } });
        expect(el.textContent).toContain('cover image: No picture fits');
        for (const words of ['Please check the dates', 'Roses bloom in May', 'the admin said so', 'No picture fits', 'Older roses']) expect(el.textContent).toContain(words);
        expect(find('schedule-sensitive')).not.toBeNull();
        expect(el.querySelectorAll('[data-testid="schedule-claims"] a')).toHaveLength(1);
        schedule.checkLinks.mockResolvedValue({ 'https://roses.example.org/may': 'gone' });
        await press('schedule-check-links');
        expect(el.textContent).toContain('No such page');
        schedule.checkLinks.mockRejectedValue(new Error('offline'));
        await press('schedule-check-links');
        expect(el.textContent).toContain('could not be checked');
    });

    it('draws no link for a source that is not a web address', async () => {
        const { el } = await dialog({ review: { ...ASKED, claims: [{ claim: 'x', source: 'javascript:alert(1)' }] } });
        expect(el.querySelector('[data-testid="schedule-claims"] a')).toBeNull();
    });

    it('starts from the time the assistant suggested, on the site\'s clock', async () => {
        const { find, press } = await dialog({ review: { ...ASKED, suggestedAt: NINE } });
        expect(find<HTMLInputElement>('schedule-at')!.value).toBe('2099-01-05T09:00');
        schedule.approve.mockResolvedValue([{ type: 'articles', id: 'a', why: 'past' }]);
        await press('schedule-go');
        expect(schedule.approve).toHaveBeenCalledWith([expect.anything()], '2099-01-05T09:00');
        expect(find('schedule-refused')!.textContent).toContain('That time has passed');
        expect(close).not.toHaveBeenCalled();
    });

    it('names who has changes in it when that is why', async () => {
        const { find, press } = await dialog();
        schedule.approve.mockResolvedValue([{ type: 'articles', id: 'a', why: 'held', name: 'Priya' }]);
        await press('schedule-go');
        expect(find('schedule-refused')!.textContent).toContain('Priya has unpublished changes');
    });

    it('leaves publishing now to the editor, and needs a day for a picked time', async () => {
        const { find, press } = await dialog();
        await press('schedule-picked');
        expect(find('schedule-go')!.disabled).toBe(true);
        await press('schedule-now');
        expect(find('schedule-go')!.textContent).toBe('Publish');
        await press('schedule-go');
        expect(close).toHaveBeenCalledWith('publish');
        expect(schedule.approve).not.toHaveBeenCalled();
    });

    it('sends back with a note, also an entry that could not be approved', async () => {
        const { find, show, press } = await dialog({ review: ASKED, problem: 'Title is required' });
        expect(find('schedule-go')!.disabled).toBe(true);
        expect(find('schedule-problem')!.textContent).toBe('Title is required');
        await press('schedule-back');
        expect(find('schedule-back-send')!.disabled).toBe(true);
        const note = find<HTMLTextAreaElement & HTMLButtonElement>('schedule-note')!;
        note.value = ' Shorter ';
        note.dispatchEvent(new Event('input'));
        await show();
        await press('schedule-back-send');
        expect(schedule.sendBack).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'Shorter');
        expect(close).toHaveBeenCalledWith('back');
    });

    it('takes an approved entry out of the schedule, and says why when the server refuses', async () => {
        schedule.cancel.mockRejectedValueOnce({ details: { reason: 'publishing' } });
        const { el, find, press } = await dialog({ review: { state: 'approved', publishAt: NINE + 86_400_000 } });
        // It keeps its own time, not the next free one.
        expect(el.textContent).toContain('Jan 6, 2099, 9:00');
        await press('schedule-cancel');
        expect(find('schedule-refused')!.textContent).toContain('being published right now');
        await press('schedule-cancel');
        expect(close).toHaveBeenCalledWith('cancelled');
    });
});

describe('the bar over the editors', () => {
    async function bar(review: EntryReview) {
        TestBed.configureTestingModule({ imports: [ReviewBarComponent, translocoTestingModule()], providers: providers() });
        const fixture = TestBed.createComponent(ReviewBarComponent);
        fixture.componentRef.setInput('review', review);
        fixture.componentRef.setInput('entry', { type: 'articles', id: 'a', version: '1' });
        fixture.detectChanges();
        return { fixture, text: () => (fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ').trim() };
    }

    it.each([
        [{ ...ASKED }, 'Claude, connected by Asha, asks for a review.', 'Review'],
        [{ ...ASKED, state: 'back', answer: 'Shorter' }, 'Shorter', 'Review'],
        [{ ...ASKED, state: 'held', heldWhy: 'changed' }, 'changed after it was approved', 'Approve again'],
        [{ state: 'held', heldWhy: 'unfinished' }, 'still has text to fill in', 'Schedule again'],
        [{ state: 'failed', heldWhy: 'failed' }, 'three times in a row', 'Schedule again'],
    ] as [EntryReview, string, string][])('says where the entry stands: %#', async (review, says, button) => {
        const { text } = await bar(review);
        expect(text()).toContain(says);
        expect(text().endsWith(button)).toBe(true);
        expect(schedule.changedSince).not.toHaveBeenCalled();
    });

    it('says when it goes live, and asks the server after a save whether it still will', async () => {
        vi.useFakeTimers();
        try {
            const { fixture, text } = await bar({ state: 'approved', publishAt: NINE });
            expect(text()).toContain('Jan 5, 2099, 9:00');
            await vi.advanceTimersByTimeAsync(3000);
            expect(schedule.changedSince).toHaveBeenCalledTimes(1);
            schedule.changedSince.mockResolvedValue(true);
            for (const version of ['2', '3']) { fixture.componentRef.setInput('entry', { type: 'articles', id: 'a', version }); fixture.detectChanges(); }
            await vi.advanceTimersByTimeAsync(3000);
            fixture.detectChanges();
            // Two saves in a row ask once.
            expect(schedule.changedSince).toHaveBeenCalledTimes(2);
            expect(text()).toContain('will not go live until it is approved again');
            expect(text().endsWith('Schedule again')).toBe(true);
            // Approved again, at the time it had: the words are the approved ones now.
            schedule.changedSince.mockResolvedValue(false);
            fixture.componentRef.setInput('review', { state: 'approved', publishAt: NINE, approvedAt: 2 });
            fixture.detectChanges();
            await vi.advanceTimersByTimeAsync(0);
            fixture.detectChanges();
            expect(text().endsWith('Change')).toBe(true);
            await vi.advanceTimersByTimeAsync(3000);
            expect(schedule.changedSince).toHaveBeenCalledTimes(3);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('the publishing times', () => {
    async function times(stored: PublishingTimes) {
        TestBed.configureTestingModule({ imports: [PublishingTimesDialogComponent, translocoTestingModule()], providers: providers(stored) });
        const fixture = TestBed.createComponent(PublishingTimesDialogComponent);
        fixture.detectChanges();
        return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
    }

    it('saves the times in order, and not without a day or with an empty time', async () => {
        const { fixture, page, el } = await times({ times: ['09:00'], days: [1], paused: false });
        expect(el.textContent).toContain('Monday');
        const save = () => { fixture.detectChanges(); return el.querySelector<HTMLButtonElement>('[data-testid="publishing-save"]')!; };
        page.addTime();
        expect(save().disabled).toBe(true);
        page.setTime(1, '07:30');
        page.toggle(1);
        expect(save().disabled).toBe(true);
        page.toggle(5);
        save().click();
        await fixture.whenStable();
        expect(schedule.saveTimes).toHaveBeenCalledWith({ times: ['07:30', '09:00'], days: [5], paused: false });
        expect(close).toHaveBeenCalled();
    });

    it('reads what is stored as the server does', () => {
        for (const data of [undefined, {}, { times: ['17:30', '9', '08:00', '17:30', 7], days: [5, 1, 9], paused: true }, { times: [], days: 'x' }]) {
            expect(readPublishingTimes(data as never)).toEqual(serverReads(data as never));
        }
    });
});

describe('what a draft says of its review', () => {
    it('reads only a state it knows', () => {
        expect(reviewOf({ review: { state: 'pending' } })?.state).toBe('pending');
        for (const review of [null, 'x', {}, { state: 'made-up' }]) expect(reviewOf({ review })).toBeNull();
        expect(reviewBadge({})).toBeNull();
        expect(reviewBadge({ review: { state: 'failed' } })?.key).toBe('admin.schedule.badge.held');
        expect([wasAsked(ASKED), wasAsked({ state: 'approved' }), wasAsked(null)]).toEqual([true, false, false]);
    });

    it('names a version as the server does, and every reason in words', () => {
        expect(versionOf({ modifiedAt: { toDate: () => new Date(5) } })).toBe('5');
        // Whole milliseconds, as the server counts them.
        expect(versionOf({ modifiedAt: { seconds: 1, nanoseconds: 123_789_000 } })).toBe('1123');
        for (const modifiedAt of [undefined, null, '2026-01-01', 5]) expect(versionOf({ modifiedAt })).toBe('');
        expect(reasonKey('not-a-publisher')).toBe('admin.schedule.why.not_a_publisher');
        expect(reasonKey('something else')).toBe('admin.schedule.why.unknown');
    });
});

