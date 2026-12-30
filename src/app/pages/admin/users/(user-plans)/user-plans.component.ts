/**
 * The plans of one account, in a person's details (Admin, Users): its own and one row for each
 * person it looks after (PLAN_HOOKS.peopleOf). An admin gives a free plan here, changes its end
 * or ends it, and stops a paid one renewing or lets it renew again
 * (docs/features/entitlements.html#free-plans).
 */
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { ToastService } from '../../../../../shared/services/toast.service';
import { escapeHtml } from '../../../../../shared/utils/escape-html';
import { injectT } from '../../../../core/i18n/inject-t';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { ArcTime } from '../../../../core/time/arc-time.service';
import { latestDay, suggestedEnd } from '../../(free-plans)/free-plan-dates';
import { FreePlansService, GIVE_REFUSALS, refusalKey, type PlanRow, type PlansOfPerson } from '../../(free-plans)/free-plans.service';
import { UserService } from '../user.service';

/** A row's key: the account's own plan has no id. */
const keyOf = (row: PlanRow): string => row.planFor ?? '';

@Component({
    selector: 'arc-user-plans',
    imports: [RouterLink, TranslocoPipe],
    templateUrl: './user-plans.html',
    styleUrl: './user-plans.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UserPlansComponent {
    /** The person's record id in `users`. */
    readonly userId = input.required<string>();
    readonly personName = input('');

    private readonly api = inject(FreePlansService);
    private readonly users = inject(UserService);
    private readonly confirm = inject(ConfirmService);
    private readonly toast = inject(ToastService);
    private readonly arcTime = inject(ArcTime);
    private readonly t = injectT();

    readonly plans = signal<PlansOfPerson | null>(null);
    readonly loadFailed = signal(false);
    readonly busy = signal(false);
    readonly error = signal('');

    /** The account's own row, unless the app gives plans only to its people and it never had one. */
    readonly rows = computed(() => {
        const plans = this.plans();
        if (!plans) return [];
        const { own, people } = plans;
        const noPlace = own.refusal === 'not-needed' && own.state === 'none' && own.renewal === 'none';
        return noPlace && people.length ? people : [own, ...people];
    });
    /** Rows say whose they are, unless the account's own is the only one. */
    readonly several = computed(() => this.rows().some((row) => row.planFor !== null));
    readonly renewsFirst = computed(() => this.rows().some((row) => row.refusal === 'renews' || row.refusal === 'past-due'));
    readonly canGive = computed(() => this.rows().some((row) => row.refusal === null));

    /** The row whose end date is being changed, and the day typed. */
    readonly changing = signal<string | null>(null);
    readonly newEnd = signal('');

    // The Give form
    readonly giving = signal(false);
    readonly ticked = signal<readonly string[]>([]);
    readonly productId = signal('');
    readonly until = signal('');
    readonly note = signal('');
    /** The admin typed a date of their own: a tick no longer moves it. Another plan does. */
    private readonly ownDate = signal(false);
    /** Who got none, after others did. */
    readonly notGiven = signal<string[]>([]);

    readonly paidUntil = computed(() => latestDay(...this.rows().filter((row) => this.isTicked(row)).map((row) => row.paidUntil)));
    readonly earliest = computed(() => latestDay(this.plans()?.today, this.paidUntil()));
    readonly ready = computed(() => this.ticked().length > 0 && !!this.productId() && this.until() >= this.earliest() && this.until() <= (this.plans()?.lastDay ?? ''));

    /** Another person was opened meanwhile: an answer about the one before is dropped. */
    private asked = 0;

    constructor() {
        effect(() => {
            this.userId();
            untracked(() => {
                this.plans.set(null);
                this.closeForms();
                this.notGiven.set([]);
                void this.load();
            });
        });
    }

    async load(): Promise<void> {
        const mine = ++this.asked;
        this.loadFailed.set(false);
        try {
            const plans = await this.api.read(this.userId());
            if (mine === this.asked) this.plans.set(plans);
        } catch (error) {
            console.error('Could not read the plans:', error);
            if (mine === this.asked) this.loadFailed.set(true);
        }
    }

    /** A day of the site's calendar, in the admin's words. */
    day(day: string | null): string {
        return day ? this.arcTime.format(`${day}T12:00:00Z`, { year: 'numeric', month: 'short', day: 'numeric' }, 'UTC') : '';
    }

    nameOf(row: PlanRow): string {
        return row.planFor === null ? this.t('admin.free_plans.the_account') : row.name;
    }

    /** What a row says about its plan. */
    stateText(row: PlanRow): string {
        const date = this.day(row.until);
        const say = (key: TranslationKey) => this.t(key, { date });
        if (row.renewal === 'on-hold') return say('admin.free_plans.state.on_hold');
        switch (row.state) {
            case 'none': return say('admin.free_plans.state.none');
            case 'free': return say('admin.free_plans.state.free');
            case 'ended': return row.endedFree ? say('admin.free_plans.state.ended_free') : date ? say('admin.free_plans.state.ended') : say('admin.free_plans.state.ended_no_date');
        }
        if (row.renewal === 'renews') return say('admin.users.view.plan_renews');
        if (row.renewal === 'past-due') return say('admin.free_plans.state.past_due');
        return date ? say('admin.users.view.plan_ends') : say('admin.free_plans.state.lifetime');
    }

    refusalText(row: PlanRow): string {
        return row.notNeeded || (row.refusal ? this.t(GIVE_REFUSALS[row.refusal]) : '');
    }

    canStop = (row: PlanRow): boolean => ['renews', 'past-due', 'on-hold'].includes(row.renewal);
    canRenew = (row: PlanRow): boolean => row.renewal === 'stopped' && row.state === 'paid';

    // ── Giving ──

    openGive(): void {
        this.closeForms();
        this.notGiven.set([]);
        const free = this.rows().filter((row) => row.refusal === null);
        this.ticked.set(free.length === 1 ? [keyOf(free[0])] : []);
        const products = this.plans()?.products ?? [];
        this.giving.set(true);
        if (products.length === 1) this.choosePlan(products[0].id);
    }

    isTicked(row: PlanRow): boolean {
        return this.ticked().includes(keyOf(row));
    }

    tick(row: PlanRow, on: boolean): void {
        this.ticked.update((keys) => [...keys.filter((key) => key !== keyOf(row)), ...(on ? [keyOf(row)] : [])]);
        // What they paid for may run for a while yet: the date counts from its end.
        if (!this.ownDate()) this.fillDate();
    }

    choosePlan(id: string): void {
        this.productId.set(id);
        this.ownDate.set(false);
        this.fillDate();
    }

    private fillDate(): void {
        const product = this.plans()?.products.find((p) => p.id === this.productId());
        this.until.set(product ? suggestedEnd(product, this.earliest(), this.plans()!.lastDay) : '');
    }

    typeDate(day: string): void {
        this.until.set(day);
        this.ownDate.set(true);
    }

    async give(): Promise<void> {
        if (!this.ready()) return;
        await this.run(async (userId) => {
            const results = await this.api.give({
                userId,
                people: this.ticked().map((key) => key || null),
                productId: this.productId(),
                until: this.until(),
                note: this.note(),
            });
            const refused = results.filter((r) => !r.given);
            if (refused.length < results.length) this.toast.success(this.t('admin.free_plans.given'));
            if (userId !== this.userId()) return;
            const before = new Map(this.rows().map((row) => [keyOf(row), row]));
            this.notGiven.set(refused.map((r) => {
                const row = before.get(r.planFor ?? '');
                return this.t('admin.free_plans.not_given', { name: row ? this.nameOf(row) : '', reason: this.t(GIVE_REFUSALS[r.reason ?? 'failed']) });
            }));
        });
    }

    // ── Changing and ending ──

    openChange(row: PlanRow): void {
        this.closeForms();
        this.newEnd.set(row.until ?? '');
        this.changing.set(keyOf(row));
    }

    /** The first day a running free plan may end on: never before days they paid for. */
    firstEnd(row: PlanRow): string {
        return latestDay(this.plans()?.today, row.paidUntil);
    }

    endAllowed(row: PlanRow): boolean {
        const day = this.newEnd();
        return day >= this.firstEnd(row) && day <= (this.plans()?.lastDay ?? '') && day !== row.until;
    }

    async saveEnd(row: PlanRow): Promise<void> {
        if (!row.freePlanId || !this.endAllowed(row)) return;
        await this.run(async (userId) => {
            await this.api.setEnd({ userId, planFor: row.planFor, freePlanId: row.freePlanId!, until: this.newEnd() });
            this.toast.success(this.t('admin.free_plans.end_changed'));
        });
    }

    async endNow(row: PlanRow): Promise<void> {
        if (!row.freePlanId || this.busy()) return;
        const about = this.userId();
        if (!(await this.confirm.ask({
            titleKey: 'admin.free_plans.end_title',
            dialogMessage: this.t('admin.free_plans.end_message', { name: escapeHtml(this.saidName(row)), plan: escapeHtml(row.plan) }),
            btnText: this.t('admin.free_plans.end_now'),
            panelType: 'warn',
        }))) return;
        await this.run(async (userId) => {
            await this.api.end({ userId, planFor: row.planFor, freePlanId: row.freePlanId! });
            this.toast.success(this.t('admin.free_plans.ended_toast'));
        }, undefined, about);
    }

    // ── Renewal of a paid plan (adminSetPlanRenewal) ──

    async setRenews(row: PlanRow, renews: boolean): Promise<void> {
        if (this.busy()) return;
        const about = this.userId();
        if (!renews && !(await this.confirm.ask({
            titleKey: 'admin.users.view.plan_stop_title',
            dialogMessage: row.renewal === 'renews'
                ? this.t('admin.users.view.plan_stop_message', { name: escapeHtml(this.saidName(row)), date: this.day(row.until) })
                : this.t('admin.free_plans.stop_message', { name: escapeHtml(this.saidName(row)) }),
            btnText: this.t('admin.users.view.plan_stop'),
            panelType: 'warn',
        }))) return;
        await this.run((userId) => this.users.setPlanRenewal(userId, renews, row.planFor), 'admin.users.view.plan_failed', about);
    }

    /** Whoever a question is about: the person's own name for the account itself. */
    private saidName(row: PlanRow): string {
        return row.planFor === null ? this.personName() || this.nameOf(row) : row.name;
    }

    closeForms(): void {
        this.giving.set(false);
        this.changing.set(null);
        this.ticked.set([]);
        this.productId.set('');
        this.until.set('');
        this.note.set('');
        this.ownDate.set(false);
        this.error.set('');
    }

    /**
     * One change at a time, then the plans as they now are. A failure is said, and the form
     * stays. When another person is opened meanwhile, their panel is left alone; `about` is who
     * a question was asked about, and nothing is done when that is no longer the one open.
     */
    private async run(change: (userId: string) => Promise<unknown>, failed?: TranslationKey, about = this.userId()): Promise<void> {
        const userId = this.userId();
        if (this.busy() || about !== userId) return;
        this.busy.set(true);
        this.error.set('');
        try {
            await change(userId);
            if (userId === this.userId()) this.closeForms();
        } catch (error) {
            console.error('Plan:', error);
            if (userId === this.userId()) this.error.set(this.t(failed ?? refusalKey(error)));
        } finally {
            this.busy.set(false);
        }
        // Also after a failure: what the admin saw may be out of date.
        if (userId === this.userId()) await this.load();
    }
}
