/**
 * The plans in a person's details (Admin, Users): giving a free plan, changing and ending it,
 * and stopping or restarting a renewal, for the account and the people it looks after.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArcZones } from '../../../../core/time/arc-zones.service';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { ToastService } from '../../../../../shared/services/toast.service';
import { FreePlansService, type PlanRow, type PlansOfPerson } from '../../(free-plans)/free-plans.service';
import { UserService } from '../user.service';
import { UserPlansComponent } from './user-plans.component';

const row = (over: Partial<PlanRow> = {}): PlanRow => ({
    planFor: null, name: '', detail: '', listed: true, state: 'none', plan: '', until: null, renewal: 'none',
    freePlanId: null, endedFree: false, paidUntil: null, refusal: null, notNeeded: '', ...over,
});
const free = (over: Partial<PlanRow> = {}) => row({ state: 'free', plan: 'Gold', until: '2027-01-30', freePlanId: 'f1', refusal: 'has-free-plan', ...over });
const paid = (over: Partial<PlanRow> = {}) => row({ state: 'paid', plan: 'Gold', until: '2027-01-20', renewal: 'renews', refusal: 'renews', ...over });
const answer = (own: PlanRow, people: PlanRow[] = [], over: Partial<PlansOfPerson> = {}): PlansOfPerson => ({
    own, people, peopleFailed: false, today: '2026-12-31', lastDay: '2028-12-31',
    products: [{ id: 'm', name: 'Gold monthly', type: 'subscription', interval: 'month' }, { id: 'y', name: 'Gold yearly', type: 'subscription', interval: 'year' }], ...over,
});

describe('UserPlansComponent', () => {
    let fixture: ComponentFixture<UserPlansComponent>;
    const api = { read: vi.fn(), give: vi.fn(), setEnd: vi.fn(), end: vi.fn() };
    const users = { setPlanRenewal: vi.fn() };
    const confirm = { ask: vi.fn() };
    const toast = { success: vi.fn() };

    const el = () => fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement>(selector: string) => el().querySelector<T>(selector);
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    const press = async (selector: string) => { find<HTMLButtonElement>(selector)!.click(); await settle(); };
    const type = async (selector: string, value: string, event = 'input') => {
        const input = find<HTMLInputElement>(selector)!;
        input.value = value;
        input.dispatchEvent(new Event(event));
        await settle();
    };
    const tick = async (who: string) => press(`[data-tick="${who}"]`);
    const until = () => find<HTMLInputElement>('[data-give-until]')!.value;
    const open = async (plans: PlansOfPerson) => {
        api.read.mockResolvedValue(plans);
        fixture = TestBed.createComponent(UserPlansComponent);
        fixture.componentRef.setInput('userId', 'rec1');
        fixture.componentRef.setInput('personName', 'Pat');
        fixture.detectChanges();
        await settle();
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        confirm.ask.mockResolvedValue(true);
        api.give.mockResolvedValue([{ planFor: null, given: true, freePlanId: 'f1' }]);
        await TestBed.configureTestingModule({
            imports: [UserPlansComponent],
            providers: [
                provideRouter([]),
                { provide: ArcZones, useValue: { member: () => 'UTC', site: () => 'Asia/Kolkata', device: () => 'UTC' } },
                { provide: FreePlansService, useValue: api }, { provide: UserService, useValue: users },
                { provide: ConfirmService, useValue: confirm }, { provide: ToastService, useValue: toast },
            ],
        }).compileComponents();
    });

    it('fills in the end date from the plan chosen, and again for another plan', async () => {
        await open(answer(row()));
        await press('[data-give-open]');
        expect(until()).toBe('');
        expect(find<HTMLButtonElement>('[data-give-save]')!.disabled).toBe(true);
        await type('[data-give-plan]', 'm', 'change');
        expect(until()).toBe('2027-01-31');
        await type('[data-give-until]', '2027-03-15');
        await type('[data-give-plan]', 'y', 'change');
        expect(until()).toBe('2027-12-31');
        await type('[data-give-until]', '2027-06-30');
        await type('[data-give-note]', 'Early tester');
        api.read.mockResolvedValue(answer(free()));
        await press('[data-give-save]');
        expect(api.give).toHaveBeenCalledWith({ userId: 'rec1', people: [null], productId: 'y', until: '2027-06-30', note: 'Early tester' });
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(find('[data-give-form]')).toBeNull();
        expect(find('[data-plan-row="own"]')!.textContent).toContain('Gold');
        expect(find('[data-give-open]')).toBeNull();
    });

    it('has a tick for each person, says why one gets none, and gives several in one step', async () => {
        await open(answer(row(), [row({ planFor: 'p1', name: 'One', detail: 'Team A' }), paid({ planFor: 'p2', name: 'Two' }), row({ planFor: 'p3', name: 'Three', refusal: 'not-needed', notNeeded: 'Covered by the team plan' }), paid({ planFor: 'p4', name: 'p4', listed: false, refusal: 'not-listed' })]));
        expect(el().textContent).toContain('Team A');
        await press('[data-give-open]');
        expect(find('[data-tick="p4"]')).toBeNull();
        for (const id of ['p2', 'p3']) expect(find<HTMLInputElement>(`[data-tick="${id}"]`)!.disabled).toBe(true);
        expect(find('[data-give-form]')!.textContent).toContain('Covered by the team plan');
        expect(find('[data-give-form]')!.textContent).toContain('Stop it renewing first');
        await tick('own');
        await tick('p1');
        await type('[data-give-plan]', 'm', 'change');
        api.give.mockResolvedValue([{ planFor: null, given: true, freePlanId: 'f1' }, { planFor: 'p1', given: false, reason: 'gone' }]);
        await press('[data-give-save]');
        expect(api.give).toHaveBeenCalledWith(expect.objectContaining({ people: [null, 'p1'] }));
        expect(find('[data-not-given]')!.textContent).toContain('One: no plan given.');
    });

    describe('an app that gives plans only to the people an account looks after', () => {
        const noOwn = (over: Partial<PlanRow> = {}) => row({ refusal: 'not-needed', notNeeded: 'Plans are for each person.', ...over });

        it('leaves out the account that never had a plan, and names the one person there is', async () => {
            await open(answer(noOwn(), [row({ planFor: 'p1', name: 'One' })]));
            expect(find('[data-plan-row="own"]')).toBeNull();
            expect(find('[data-plan-row="p1"]')!.textContent).toContain('One');
            await press('[data-give-open]');
            expect(find('[data-tick="own"]')).toBeNull();
            expect(find<HTMLInputElement>('[data-tick="p1"]')!.checked).toBe(true);
        });

        it('keeps the row, without a tick to press, when the account has or had a plan', async () => {
            await open(answer(noOwn({ state: 'ended', until: '2026-12-01' }), [row({ planFor: 'p1', name: 'One' })]));
            await press('[data-give-open]');
            expect(find<HTMLInputElement>('[data-tick="own"]')!.disabled).toBe(true);
            expect(find('[data-give-form]')!.textContent).toContain('Plans are for each person.');
        });

        it('says why when there is nobody to give one to', async () => {
            await open(answer(noOwn()));
            expect(find('[data-plan-row="own"]')!.textContent).toContain('Plans are for each person.');
            expect(find('[data-give-open]')).toBeNull();
        });

        it('says to stop the renewal first when that is all that is in the way', async () => {
            await open(answer(noOwn(), [paid({ planFor: 'p1', name: 'One' })]));
            expect(find('[data-give-open]')).toBeNull();
            expect(el().textContent).toContain('stop the renewal first');
        });
    });

    it('counts the date from the end of what was paid for, until the admin types one', async () => {
        await open(answer(row(), [paid({ planFor: 'p1', name: 'One', renewal: 'stopped', refusal: null, paidUntil: '2027-03-31' })]));
        await press('[data-give-open]');
        await type('[data-give-plan]', 'm', 'change');
        await tick('own');
        expect(until()).toBe('2027-01-31');
        await tick('p1');
        expect(until()).toBe('2027-04-30');
        expect(find<HTMLInputElement>('[data-give-until]')!.min).toBe('2027-03-31');
        await type('[data-give-until]', '2027-05-05');
        await tick('p1');
        expect(until()).toBe('2027-05-05');
        await type('[data-give-until]', '2029-01-01');
        expect(find<HTMLButtonElement>('[data-give-save]')!.disabled).toBe(true);
    });

    it('sends one gift on a double press', async () => {
        await open(answer(row(), [], { products: [{ id: 'm', name: 'Gold monthly', type: 'subscription', interval: 'month' }] }));
        await press('[data-give-open]');
        // The only plan there is, is chosen.
        expect(until()).toBe('2027-01-31');
        const save = fixture.componentInstance;
        await Promise.all([save.give(), save.give()]);
        expect(api.give).toHaveBeenCalledTimes(1);
    });

    it('keeps the form and says why when the server refuses', async () => {
        await open(answer(row()));
        await press('[data-give-open]');
        await type('[data-give-plan]', 'm', 'change');
        api.give.mockRejectedValue({ details: { reason: 'no-product' } });
        await press('[data-give-save]');
        expect(find('[data-give-form] [role="alert"]')!.textContent).toContain('cannot be given any more');
    });

    it('changes the end date of a free plan, never to before paid days', async () => {
        await open(answer(free({ paidUntil: '2027-01-20' })));
        // Days they paid for cannot be taken away, so ending it now is not offered.
        expect(find('[data-end-now]')).toBeNull();
        await press('[data-change-end]');
        const save = () => find<HTMLButtonElement>('[data-save-end]')!;
        expect(save().disabled).toBe(true);
        await type('[data-new-end]', '2027-01-19');
        expect(save().disabled).toBe(true);
        await type('[data-new-end]', '2027-02-28');
        await press('[data-save-end]');
        expect(api.setEnd).toHaveBeenCalledWith({ userId: 'rec1', planFor: null, freePlanId: 'f1', until: '2027-02-28' });
        expect(find('[data-new-end]')).toBeNull();
    });

    it('asks before it ends one, and says when paid days stand in the way', async () => {
        await open(answer(row(), [free({ planFor: 'p1', name: 'One' })]));
        confirm.ask.mockResolvedValueOnce(false);
        await press('[data-end-now]');
        expect(api.end).not.toHaveBeenCalled();
        api.end.mockRejectedValueOnce({ details: { reason: 'before-paid-end' } });
        await press('[data-end-now]');
        expect(confirm.ask).toHaveBeenLastCalledWith(expect.objectContaining({ titleKey: 'admin.free_plans.end_title', panelType: 'warn' }));
        expect(api.end).toHaveBeenCalledWith({ userId: 'rec1', planFor: 'p1', freePlanId: 'f1' });
        expect(find('[role="alert"]')!.textContent).toContain('What they paid for runs longer');
    });

    it('stops a renewal after asking, for the account and for a person, and lets one renew again', async () => {
        await open(answer(paid(), [paid({ planFor: 'p1', name: 'One' }), paid({ planFor: 'p2', name: 'Two', renewal: 'stopped', refusal: null })]));
        await press('[data-plan-row="own"] [data-plan-stop]');
        expect(confirm.ask).toHaveBeenLastCalledWith(expect.objectContaining({ titleKey: 'admin.users.view.plan_stop_title', dialogMessage: expect.stringContaining('Pat') }));
        expect(users.setPlanRenewal).toHaveBeenLastCalledWith('rec1', false, null);
        await press('[data-plan-row="p1"] [data-plan-stop]');
        expect(users.setPlanRenewal).toHaveBeenLastCalledWith('rec1', false, 'p1');
        await press('[data-plan-row="p2"] [data-plan-renew]');
        expect(users.setPlanRenewal).toHaveBeenLastCalledWith('rec1', true, 'p2');
        confirm.ask.mockResolvedValueOnce(false);
        users.setPlanRenewal.mockClear();
        await press('[data-plan-row="own"] [data-plan-stop]');
        expect(users.setPlanRenewal).not.toHaveBeenCalled();
        users.setPlanRenewal.mockRejectedValueOnce(new Error('unavailable'));
        await press('[data-plan-row="own"] [data-plan-stop]');
        expect(find('[role="alert"]')!.textContent).toContain('payment provider');
    });

    it('offers no renewal for a plan already closed, only to stop one that could still charge', async () => {
        await open(answer(row({ state: 'ended', renewal: 'stopped' }), [row({ planFor: 'p1', name: 'One', state: 'ended', renewal: 'on-hold' })]));
        expect(find('[data-plan-renew]')).toBeNull();
        expect(find('[data-plan-row="own"] [data-plan-stop]')).toBeNull();
        expect(find('[data-plan-row="p1"] [data-plan-stop]')).not.toBeNull();
    });

    it('leaves the panel of another person alone when a gift for the one before is answered', async () => {
        await open(answer(row()));
        await press('[data-give-open]');
        await type('[data-give-plan]', 'm', 'change');
        let answered!: (results: unknown) => void;
        api.give.mockReturnValue(new Promise((resolve) => { answered = resolve; }));
        const giving = fixture.componentInstance.give();
        fixture.componentRef.setInput('userId', 'rec2');
        fixture.detectChanges();
        fixture.componentInstance.openGive();
        answered([{ planFor: null, given: false, reason: 'gone' }]);
        await giving;
        await settle();
        expect(api.give).toHaveBeenCalledWith(expect.objectContaining({ userId: 'rec1' }));
        expect(find('[data-not-given]')).toBeNull();
        expect(find('[data-give-form]')).not.toBeNull();
    });

    it('says so when the plans, or the people, cannot be read, and never shows another person\'s', async () => {
        await open(answer(row(), [], { peopleFailed: true }));
        expect(el().textContent).toContain('could not be read');
        let late!: (plans: PlansOfPerson) => void;
        api.read.mockReturnValueOnce(new Promise((resolve) => { late = resolve; })).mockRejectedValueOnce(new Error('down'));
        fixture.componentRef.setInput('userId', 'rec2');
        fixture.detectChanges();
        fixture.componentRef.setInput('userId', 'rec3');
        fixture.detectChanges();
        late(answer(free({ plan: 'Of rec2' })));
        await settle();
        expect(el().textContent).not.toContain('Of rec2');
        expect(find('[role="alert"]')!.textContent).toContain('The plans could not be read.');
    });
});
