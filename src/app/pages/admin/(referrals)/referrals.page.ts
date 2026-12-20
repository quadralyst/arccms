/**
 * Admin, Referrals (docs/features/referrals.html): the switch, the settings and the rules;
 * rewards that need someone; and who invited how many, with their friends and rewards.
 */
import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import type { QueryDocumentSnapshot } from '@angular/fire/firestore';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { NotifyService } from '../../../../shared/services/notify.service';
import { escapeHtml } from '../../../../shared/utils/escape-html';
import { injectT } from '../../../core/i18n/inject-t';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import type { ReferralRule, ReferralSettings } from '../../../core/referrals/referral-model';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import {
    DETAIL_SIZE, MAX_FRIENDS, MAX_LATE_DAYS, MAX_RULES, ReferralsAdminService, ruleProblem, TELL_ADMIN, wordsFor,
    type FriendRow, type InviterRow, type Newest, type ReferralSetup, type RewardKind, type RewardRow,
} from './referrals-admin.service';

@Component({
    selector: 'arc-referrals-admin',
    imports: [LoaderComponent, ArcTimePipe, MatButtonModule, MatSlideToggleModule, NgTemplateOutlet, RouterLink, TranslocoPipe, PageHeaderComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    templateUrl: './referrals.page.html',
    styleUrl: './referrals.page.css',
})
export default class ReferralsAdminPage implements OnInit {
    private readonly admin = inject(ReferralsAdminService);
    private readonly confirm = inject(ConfirmService);
    private readonly notify = inject(NotifyService);
    private readonly transloco = inject(TranslocoService);
    private readonly t = injectT();
    readonly tellAdmin = TELL_ADMIN;
    readonly maxRules = MAX_RULES;
    readonly maxFriends = MAX_FRIENDS;
    readonly maxLateDays = MAX_LATE_DAYS;

    readonly setup = signal<ReferralSetup | null>(null);
    /** What is on screen, and what is saved, to say when they differ. */
    readonly draft = signal<ReferralSettings | null>(null);
    private readonly saved = signal('');
    readonly changed = computed(() => !!this.draft() && JSON.stringify(this.draft()) !== this.saved());
    readonly tried = signal(false);
    readonly saving = signal(false);
    readonly settingsFailed = signal(false);

    readonly attention = signal<Newest<RewardRow>>({ rows: [], more: false });
    readonly inviters = signal<InviterRow[]>([]);
    readonly listLoading = signal(true);
    readonly listFailed = signal(false);
    private last: QueryDocumentSnapshot | null = null;
    readonly hasMore = signal(false);

    readonly open = signal('');
    readonly friends = signal<Newest<FriendRow> | null>(null);
    readonly rewards = signal<Newest<RewardRow>>({ rows: [], more: false });
    /** The list whose "Load more" is working. */
    readonly loadingMore = signal<'' | 'attention' | 'friends' | 'rewards'>('');
    readonly detailFailed = signal(false);
    /** The row a button is working on. */
    readonly busy = signal('');

    ngOnInit(): void {
        void this.loadSettings();
        void this.loadLists();
    }

    async loadSettings(): Promise<void> {
        this.settingsFailed.set(false);
        try {
            const [setup, settings] = await Promise.all([this.admin.setup(), this.admin.settings()]);
            this.setup.set(setup);
            this.keep(setup.countsWhen ? settings : { ...settings, countsAt: 'sign-up' });
        } catch (err) {
            console.error('Referral settings:', err);
            this.settingsFailed.set(true);
        }
    }

    async loadLists(): Promise<void> {
        this.listFailed.set(false);
        this.listLoading.set(true);
        this.open.set('');
        try {
            const [attention, page] = await Promise.all([this.admin.attention(), this.admin.inviters(null)]);
            this.attention.set(attention);
            this.inviters.set(page.rows);
            this.setLast(page.last);
        } catch (err) {
            console.error('Referrals:', err);
            this.listFailed.set(true);
        } finally {
            this.listLoading.set(false);
        }
    }

    async loadMore(): Promise<void> {
        this.listLoading.set(true);
        try {
            const page = await this.admin.inviters(this.last);
            this.inviters.update((rows) => [...rows, ...page.rows.filter((row) => !rows.some((r) => r.id === row.id))]);
            this.setLast(page.last);
        } catch (err) {
            console.error('Referrals:', err);
            this.notify.error('common.table.load_failed_text');
        } finally {
            this.listLoading.set(false);
        }
    }

    // --- The settings and the rules ----------------------------------------------

    set(change: Partial<ReferralSettings>): void {
        this.draft.update((draft) => (draft ? { ...draft, ...change } : draft));
    }

    addRule(): void {
        const kind = this.setup()?.kinds[0];
        if (!kind) return;
        this.set({ rules: [...(this.draft()?.rules ?? []), this.withKind({ id: '', kind: '', label: '', unit: '', amount: 0, who: 'inviter', when: 'every', at: 0 }, kind.id)] });
    }

    removeRule(index: number): void {
        this.set({ rules: (this.draft()?.rules ?? []).filter((_, i) => i !== index) });
    }

    setRule(index: number, change: Partial<ReferralRule>): void {
        this.set({ rules: (this.draft()?.rules ?? []).map((rule, i) => (i === index ? { ...rule, ...change } : rule)) });
    }

    setKind(index: number, kindId: string): void {
        const rule = this.draft()?.rules[index];
        if (rule) this.setRule(index, this.withKind(rule, kindId));
    }

    private withKind(rule: ReferralRule, kindId: string): ReferralRule {
        const kind = this.kind(kindId);
        return {
            ...rule, kind: kindId,
            label: kindId === TELL_ADMIN ? '' : wordsFor(kind?.label ?? '', 'en'),
            unit: wordsFor(kind?.unit ?? '', 'en'),
            amount: kind?.unit ? Math.min(rule.amount || 1, kind.maxAmount) : 0,
        };
    }

    kind(id: string): RewardKind | undefined {
        return this.setup()?.kinds.find((kind) => kind.id === id);
    }

    kindLabel(kind: RewardKind): string {
        return kind.id === TELL_ADMIN ? this.t('admin.referrals.tell_admin') : this.words(kind.label);
    }

    words(words: RewardKind['label']): string {
        return wordsFor(words, this.transloco.getActiveLang());
    }

    /** What is wrong with a rule, once Save was pressed. */
    problem(rule: ReferralRule): string | null {
        return this.tried() ? ruleProblem(rule, this.setup()?.kinds ?? []) : null;
    }

    number(event: Event): number {
        return (event.target as HTMLInputElement).valueAsNumber;
    }

    text(event: Event): string {
        return (event.target as HTMLInputElement | HTMLSelectElement).value;
    }

    lateDaysWrong(): boolean {
        const days = this.draft()?.lateDays;
        return typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > MAX_LATE_DAYS;
    }

    async save(): Promise<void> {
        const draft = this.draft();
        if (!draft || this.saving()) return;
        this.tried.set(true);
        if (this.lateDaysWrong() || draft.rules.some((rule) => this.problem(rule))) {
            this.notify.error('admin.referrals.check_rules');
            return;
        }
        this.saving.set(true);
        try {
            this.keep(await this.admin.save(draft));
            this.tried.set(false);
            this.notify.success('common.messages.saved');
        } catch (err) {
            console.error('Referral settings:', err);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.saving.set(false);
        }
    }

    private keep(settings: ReferralSettings): void {
        this.draft.set(settings);
        this.saved.set(JSON.stringify(settings));
    }

    // --- People and rewards --------------------------------------------------------

    rewardWords(reward: Pick<RewardRow, 'label' | 'unit' | 'amount' | 'kind'>): string {
        const kind = this.kind(reward.kind);
        const label = kind && kind.id !== TELL_ADMIN ? this.words(kind.label) : reward.label;
        return reward.unit ? `${label}: ${reward.amount} ${kind?.unit ? this.words(kind.unit) : reward.unit}` : label;
    }

    rewardFor(reward: RewardRow): string {
        if (reward.side === 'friend') return this.t('admin.referrals.for_being_invited');
        return reward.at ? this.t('admin.referrals.for_friends', { count: reward.at }) : this.t('admin.referrals.for_a_friend');
    }

    async toggle(inviter: InviterRow): Promise<void> {
        if (this.open() === inviter.id) {
            this.open.set('');
            return;
        }
        this.open.set(inviter.id);
        await this.loadDetail(inviter.id);
    }

    async loadDetail(id: string, keep = false): Promise<void> {
        // After a change, as many rows as were open, and the old ones on screen until then.
        const shown = (list: Newest<unknown> | null) => Math.max(DETAIL_SIZE, keep ? (list?.rows.length ?? 0) : 0);
        const [friendCount, rewardCount] = [shown(this.friends()), shown(this.rewards())];
        if (!keep) {
            this.friends.set(null);
            this.rewards.set({ rows: [], more: false });
        }
        this.detailFailed.set(false);
        try {
            const [friends, rewards] = await Promise.all([this.admin.friendsOf(id, friendCount), this.admin.rewardsOf(id, rewardCount)]);
            // Another person may have been opened meanwhile.
            if (this.open() !== id) return;
            this.friends.set(friends);
            this.rewards.set(rewards);
        } catch (err) {
            console.error('Referrals:', err);
            if (this.open() === id) this.detailFailed.set(true);
        }
    }

    /** More of a list that shows its newest rows first. */
    async more(list: 'attention' | 'friends' | 'rewards'): Promise<void> {
        if (this.loadingMore()) return;
        this.loadingMore.set(list);
        const person = this.open();
        try {
            if (list === 'attention') {
                this.attention.set(await this.admin.attention(this.attention().rows.length + DETAIL_SIZE));
            } else if (list === 'friends') {
                const friends = await this.admin.friendsOf(person, (this.friends()?.rows.length ?? 0) + DETAIL_SIZE);
                if (this.open() === person) this.friends.set(friends);
            } else {
                const rewards = await this.admin.rewardsOf(person, this.rewards().rows.length + DETAIL_SIZE);
                if (this.open() === person) this.rewards.set(rewards);
            }
        } catch (err) {
            console.error('Referrals:', err);
            this.notify.error('common.table.load_failed_text');
        } finally {
            this.loadingMore.set('');
        }
    }

    async cancel(inviter: InviterRow, friend: FriendRow): Promise<void> {
        const confirmed = await this.confirm.ask({
            titleKey: 'admin.referrals.cancel_title',
            dialogMessage: this.t('admin.referrals.cancel_confirm', { name: escapeHtml(friend.name || this.t('admin.referrals.deleted_account')) }),
            btnText: this.t('admin.referrals.cancel_button'),
            panelType: 'warn',
        });
        if (!confirmed) return;
        await this.work(friend.id, async () => {
            const { cancelled, kept } = await this.admin.cancel(friend.id);
            const key: TranslationKey = kept ? 'admin.referrals.cancelled_kept' : cancelled ? 'admin.referrals.cancelled_rewards' : 'admin.referrals.cancelled_done';
            this.notify.success(key);
            await this.refresh(inviter.id);
        });
    }

    async settle(reward: RewardRow, action: 'retry' | 'sent'): Promise<void> {
        await this.work(reward.id, async () => {
            const status = await this.admin.settle(reward.id, action);
            if (status === 'failed') this.notify.error('admin.referrals.still_failed');
            else this.notify.success(status === 'given' ? 'admin.referrals.now_given' : 'admin.referrals.status_changed');
            await this.refresh(reward.person);
        });
    }

    /** The lists as they are now, the open person kept open. */
    private async refresh(person: string): Promise<void> {
        const [attention, row] = await Promise.all([
            this.admin.attention(Math.max(DETAIL_SIZE, this.attention().rows.length)), this.admin.inviter(person),
        ]);
        this.attention.set(attention);
        this.inviters.update((rows) => rows.map((r) => (r.id === person ? row : r)));
        if (this.open() === person) await this.loadDetail(person, true);
    }

    private async work(row: string, run: () => Promise<void>): Promise<void> {
        if (this.busy()) return;
        this.busy.set(row);
        try {
            await run();
        } catch (err) {
            console.error('Referrals:', err);
            this.notify.error('admin.referrals.action_failed');
        } finally {
            this.busy.set('');
        }
    }

    private setLast(last: QueryDocumentSnapshot | null): void {
        this.last = last;
        this.hasMore.set(!!last);
    }
}
