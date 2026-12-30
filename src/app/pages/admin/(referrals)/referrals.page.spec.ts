/** Admin, Referrals (docs/features/referrals.html). */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ReferralsAdminPage from './referrals.page';
import { ReferralsAdminService, ruleProblem, TELL_ADMIN, toRewardRow, wordsFor, type InviterRow, type RewardRow } from './referrals-admin.service';
import type { ReferralRule, ReferralSettings } from '../../../core/referrals/referral-model';
import { headerTestProviders } from '../../../../test/header-test-providers';
import { english } from '../../../../test/english';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../shared/services/notify.service';

const KINDS = [
    { id: TELL_ADMIN, label: 'Something you send yourself', unit: null, maxAmount: 0 },
    { id: 'days', label: { en: 'Free days', hi: 'मुफ़्त दिन' }, unit: { en: 'days', hi: 'दिन' }, maxAmount: 60 },
];
const RULE: ReferralRule = { id: 'r1', kind: 'days', label: 'Free days', unit: 'days', amount: 7, who: 'both', when: 'every', at: 0 };
const SETTINGS: ReferralSettings = { enabled: true, askAtSignUp: true, lateDays: 7, countsAt: 'project', rules: [RULE] };
const INVITER: InviterRow = { id: 'asha', name: 'Asha', code: 'BCDF34', joined: 3, counted: 1, invited: false, rewards: [], totals: {}, reached: {} };
const reward = (extra: Partial<RewardRow>): RewardRow =>
    ({ ...toRewardRow('w1', { person: 'asha', kind: 'days', label: 'Free days', unit: 'days', amount: 7, status: 'failed', error: 'No plan.' }), name: 'Asha', ...extra });

describe('ReferralsAdminPage', () => {
    let fixture: ComponentFixture<ReferralsAdminPage>;
    const service = {
        setup: vi.fn(), settings: vi.fn(), save: vi.fn(), attention: vi.fn(), inviters: vi.fn(), inviter: vi.fn(),
        friendsOf: vi.fn(), rewardsOf: vi.fn(), cancel: vi.fn(), settle: vi.fn(),
    };
    const confirm = { ask: vi.fn() };
    const notify = { error: vi.fn(), success: vi.fn() };
    const root = () => fixture.nativeElement as HTMLElement;
    const all = (id: string) => [...root().querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    const button = (host: HTMLElement, key: Parameters<typeof english>[0]) =>
        [...host.querySelectorAll('button')].find((b) => b.textContent!.trim() === english(key))!;

    async function render(): Promise<void> {
        fixture = TestBed.createComponent(ReferralsAdminPage);
        fixture.detectChanges();
        await settle();
    }

    beforeEach(async () => {
        vi.clearAllMocks();
        service.setup.mockResolvedValue({ emailProved: true, kinds: KINDS, countsWhen: 'they finish a lesson' });
        service.settings.mockResolvedValue(SETTINGS);
        service.save.mockImplementation(async (s: ReferralSettings) => s);
        service.attention.mockResolvedValue({ rows: [], more: false });
        service.inviters.mockResolvedValue({ rows: [INVITER], last: null });
        service.inviter.mockResolvedValue({ ...INVITER, joined: 2 });
        service.friendsOf.mockResolvedValue({ more: false, rows: [
            { id: 'bela', name: 'Bela', status: 'counted', joinedAt: new Date(), countedAt: new Date(), again: true },
            { id: 'gone', name: '', status: 'cancelled', joinedAt: new Date(), countedAt: null, again: false },
        ] });
        service.rewardsOf.mockResolvedValue({ rows: [reward({ status: 'given' })], more: false });
        service.cancel.mockResolvedValue({ cancelled: 0, kept: 1 });
        service.settle.mockResolvedValue('given');
        confirm.ask.mockResolvedValue(true);
        await TestBed.configureTestingModule({
            imports: [ReferralsAdminPage, NoopAnimationsModule],
            providers: [
                { provide: ReferralsAdminService, useValue: service },
                { provide: ConfirmService, useValue: confirm },
                { provide: NotifyService, useValue: notify },
                ...headerTestProviders(),
                provideRouter([]),
            ],
        }).compileComponents();
    });

    it('shows the settings, the rules and who invited how many', async () => {
        await render();
        expect(all('rule')).toHaveLength(1);
        expect(root().textContent).toContain('they finish a lesson');
        expect(all('inviter')[0].textContent).toContain('Asha');
        expect(all('attention')).toHaveLength(0);
        expect(all('unproved')).toHaveLength(0);
        expect((all('save')[0] as HTMLButtonElement).disabled).toBe(true);
    });

    it('adds a rule, says what is wrong with it, and saves once it is right', async () => {
        await render();
        all('add-rule')[0].click();
        fixture.detectChanges();
        expect(all('rule')).toHaveLength(2);
        // The first kind is the admin's own: it needs words for what to send.
        await fixture.componentInstance.save();
        fixture.detectChanges();
        expect(service.save).not.toHaveBeenCalled();
        expect(all('rule')[1].querySelector('.is-invalid')).not.toBeNull();
        fixture.componentInstance.setRule(1, { label: 'A book', when: 'at', at: 5 });
        await fixture.componentInstance.save();
        expect(service.save).toHaveBeenCalledWith({ ...SETTINGS, rules: [RULE, expect.objectContaining({ id: '', kind: TELL_ADMIN, label: 'A book', at: 5, amount: 0 })] });
        expect(fixture.componentInstance.changed()).toBe(false);
    });

    it('keeps what was typed when the save fails', async () => {
        service.save.mockRejectedValue(new Error('offline'));
        await render();
        fixture.componentInstance.set({ lateDays: 3 });
        await fixture.componentInstance.save();
        expect(notify.error).toHaveBeenCalledWith('common.messages.save_failed');
        expect(fixture.componentInstance.draft()?.lateDays).toBe(3);
        expect(fixture.componentInstance.changed()).toBe(true);
    });

    it('a project that never says a friend counts has sign-up alone to choose', async () => {
        service.setup.mockResolvedValue({ emailProved: false, kinds: KINDS, countsWhen: null });
        await render();
        expect(root().querySelector('#rf-counts')).toBeNull();
        expect(fixture.componentInstance.draft()?.countsAt).toBe('sign-up');
        // This one lets anyone sign up with any address, which the admin should know.
        expect(all('unproved')[0].querySelector('a')!.getAttribute('href')).toBe('/admin/settings/email');
    });

    it('opens a person, and cancels a referral only after asking', async () => {
        await render();
        all('inviter')[0].querySelector('button')!.click();
        await settle();
        expect(all('friend').map((f) => f.querySelector('strong')!.textContent)).toEqual(['Bela', english('admin.referrals.deleted_account')]);
        expect(button(all('friend')[1], 'admin.referrals.cancel_button')).toBeUndefined();
        // Only the one who came back says why the numbers do not add up.
        expect(all('friend').map((f) => f.textContent!.includes(english('admin.referrals.came_back')))).toEqual([true, false]);

        confirm.ask.mockResolvedValueOnce(false);
        button(all('friend')[0], 'admin.referrals.cancel_button').click();
        await settle();
        expect(service.cancel).not.toHaveBeenCalled();
        button(all('friend')[0], 'admin.referrals.cancel_button').click();
        await settle();
        expect(service.cancel).toHaveBeenCalledWith('bela');
        expect(confirm.ask.mock.lastCall![0].dialogMessage).toContain('Bela');
        await vi.waitFor(() => expect(notify.success).toHaveBeenCalledWith('admin.referrals.cancelled_kept'));
        await settle();
        expect(all('inviter')[0].textContent).toContain('2 joined');
    });

    it('loads more of a long list, and keeps it open after a cancel', async () => {
        const friends = (count: number) => Array.from({ length: count }, (_, i) =>
            ({ id: `f${i}`, name: `Friend ${i}`, status: 'joined', joinedAt: new Date(), countedAt: null }));
        service.friendsOf.mockImplementation(async (_id: string, count: number) => ({ rows: friends(Math.min(count, 60)), more: count < 60 }));
        await render();
        all('inviter')[0].querySelector('button')!.click();
        await settle();
        expect(all('friend')).toHaveLength(50);
        expect(all('more-rewards')).toHaveLength(0);
        all('more-friends')[0].click();
        await settle();
        expect(all('friend')).toHaveLength(60);
        expect(all('more-friends')).toHaveLength(0);

        button(all('friend')[59], 'admin.referrals.cancel_button').click();
        await settle();
        await vi.waitFor(() => expect(service.friendsOf).toHaveBeenLastCalledWith('asha', 60));
        await settle();
        expect(all('friend')).toHaveLength(60);
    });

    it('lists rewards that need someone, and tries one again', async () => {
        service.attention.mockResolvedValueOnce({ rows: [reward({}), reward({ id: 'w2', status: 'to-send', error: '' })], more: false })
            .mockResolvedValue({ rows: [], more: false });
        await render();
        const [failed, toSend] = all('reward');
        expect(failed.textContent).toContain('No plan.');
        expect(button(toSend, 'admin.referrals.mark_sent')).toBeTruthy();
        button(failed, 'admin.referrals.try_again').click();
        await settle();
        expect(service.settle).toHaveBeenCalledWith('w1', 'retry');
        await vi.waitFor(() => expect(notify.success).toHaveBeenCalledWith('admin.referrals.now_given'));
    });

    it('says when a list could not be loaded, with a way to try again', async () => {
        service.inviters.mockRejectedValueOnce(new Error('offline'));
        await render();
        const retry = button(root().querySelector('.alert-danger')!, 'common.table.retry');
        retry.click();
        await settle();
        expect(root().querySelector('.alert-danger')).toBeNull();
        expect(all('inviter')).toHaveLength(1);
    });
});

describe('referral admin helpers', () => {
    it('finds what is wrong with a rule', () => {
        expect(ruleProblem(RULE, KINDS)).toBeNull();
        expect(ruleProblem({ ...RULE, kind: 'gone' }, KINDS)).toBe('kind');
        expect(ruleProblem({ ...RULE, amount: 61 }, KINDS)).toBe('amount');
        expect(ruleProblem({ ...RULE, amount: NaN }, KINDS)).toBe('amount');
        expect(ruleProblem({ ...RULE, when: 'at', at: 0 }, KINDS)).toBe('at');
        expect(ruleProblem({ ...RULE, kind: TELL_ADMIN, label: ' ', amount: 0 }, KINDS)).toBe('label');
    });

    it('takes a project\'s words in the admin\'s language, else in English', () => {
        expect(wordsFor({ en: 'days', hi: 'दिन' }, 'hi')).toBe('दिन');
        expect(wordsFor({ en: 'days' }, 'hi')).toBe('days');
        expect(wordsFor(null, 'en')).toBe('');
    });
});
