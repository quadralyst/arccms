/**
 * Admin, Users, Team (docs/features/team.html): developers and testers, who use the site like
 * anyone else and are left out of emails and numbers. People are chosen from those who have
 * signed up, many at once, or added by number or email before they do.
 *
 * `?add=<record id>`, from an email about someone, asks before it adds them.
 */
import { RouteMeta } from '@analogjs/router';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';
import { PageHeaderComponent } from '../../../../../shared/components/page-header/page-header.component';
import { ToastService } from '../../../../../shared/services/toast.service';
import { escapeHtml } from '../../../../../shared/utils/escape-html';
import { injectT } from '../../../../core/i18n/inject-t';
import { ArcTimePipe } from '../../../../core/time/arc-time.pipe';
import { roleGuard } from '../../../../guards/role.guard';
import { MAX_CANDIDATES, teamRefusal, TeamService, type Candidate, type TeamAccountNow, type TeamKind, type TeamMember } from './team.service';

export const routeMeta: RouteMeta = {
    title: 'Team',
    canActivate: [roleGuard],
    data: { allowedRoles: ['admin'] },
};

/** What is open above the list. */
type Panel = '' | 'choose' | 'form';

interface Draft {
    id: string;
    name: string;
    kind: TeamKind;
    phones: string;
    emails: string;
    leaveOut: boolean;
    active: boolean;
}

const EMPTY: Draft = { id: '', name: '', kind: 'developer', phones: '', emails: '', leaveOut: true, active: true };
const split = (typed: string): string[] => typed.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean);

@Component({
    selector: 'arc-team',
    imports: [FormsModule, RouterLink, TranslocoPipe, ArcTimePipe, LoaderComponent, PageHeaderComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    templateUrl: './team.page.html',
    styleUrl: './team.page.css',
})
export default class TeamPageComponent {
    private readonly api = inject(TeamService);
    private readonly confirm = inject(ConfirmService);
    private readonly toast = inject(ToastService);
    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly t = injectT();

    readonly loading = signal(true);
    readonly failed = signal(false);
    readonly members = signal<TeamMember[]>([]);
    /** Each person's accounts now, by the person's id; missing while they are read. */
    readonly accounts = signal<Record<string, TeamAccountNow[]>>({});

    readonly panel = signal<Panel>('');
    readonly busy = signal(false);
    readonly error = signal('');

    readonly maxCandidates = MAX_CANDIDATES;
    readonly candidates = signal<Candidate[] | null>(null);
    readonly chosen = signal<ReadonlySet<string>>(new Set());
    readonly allChosen = computed(() => !!this.candidates()?.length && this.chosen().size === this.candidates()!.length);

    /** Someone an email's link asks about. */
    readonly asked = signal<{ id: string; name: string } | null>(null);

    draft: Draft = { ...EMPTY };

    constructor() {
        void this.start();
    }

    private async start(): Promise<void> {
        await this.load();
        const id = this.route.snapshot.queryParamMap.get('add');
        if (!id || this.failed()) return;
        const known = this.members().find((m) => m.accountIds.includes(id));
        if (known) {
            this.toast.info(this.t('admin.team.already', { name: known.name }));
            this.forget();
            return;
        }
        try {
            const person = await this.api.account(id);
            if (person) {
                this.panel.set('');
                this.asked.set(person);
            }
            else this.toast.error(this.t('admin.users.errors.not_found'));
        } catch (error) {
            console.error('Team: the person in the link was not read:', error);
            this.toast.error(this.t('admin.team.errors.failed'));
        }
    }

    async load(): Promise<void> {
        this.failed.set(false);
        try {
            const members = await this.api.list();
            this.members.set(members);
            void this.readAccounts(members);
        } catch (error) {
            console.error('Team:', error);
            this.failed.set(true);
        } finally {
            this.loading.set(false);
        }
    }

    private async readAccounts(members: TeamMember[]): Promise<void> {
        await Promise.all(members.map(async (member) => {
            try {
                const now = await this.api.accountsNow(member);
                this.accounts.update((all) => ({ ...all, [member.id]: now }));
            } catch (error) {
                console.error('Team: accounts were not read:', error);
            }
        }));
    }

    /** The link's question is answered: a reload must not ask it again. */
    private forget(): void {
        this.asked.set(null);
        void this.router.navigate([], { relativeTo: this.route, queryParams: { add: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }

    back(): void {
        void this.router.navigate(['/admin/users']);
    }

    async choose(): Promise<void> {
        this.open('choose');
        this.chosen.set(new Set());
        this.candidates.set(null);
        try {
            this.candidates.set(await this.api.candidates(this.members()));
        } catch (error) {
            this.say(error);
        }
    }

    toggle(id: string): void {
        this.chosen.update((was) => {
            const next = new Set(was);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }

    toggleAll(): void {
        this.chosen.set(this.allChosen() ? new Set() : new Set(this.candidates()?.map((c) => c.id)));
    }

    addChosen(): Promise<void> {
        return this.addAccounts([...this.chosen()]);
    }

    async addAsked(): Promise<void> {
        const person = this.asked();
        if (!person) return;
        await this.addAccounts([person.id]);
        if (!this.error()) this.forget();
    }

    skipAsked(): void {
        this.error.set('');
        this.forget();
    }

    private addAccounts(ids: string[]): Promise<void> {
        return this.work(async () => {
            const { added } = await this.api.add(ids, 'developer');
            this.toast.success(this.t('admin.team.added', { count: added }));
        });
    }

    edit(member?: TeamMember): void {
        this.draft = member
            ? { id: member.id, name: member.name, kind: member.kind, phones: member.phones.join(', '), emails: member.emails.join(', '), leaveOut: member.leaveOut, active: member.active }
            : { ...EMPTY };
        this.open('form');
        // The form opens above the list, which may be scrolled past it.
        setTimeout(() => {
            const name = document.getElementById('team-name');
            name?.scrollIntoView?.({ block: 'center' });
            name?.focus({ preventScroll: true });
        });
    }

    save(): Promise<void> {
        const { id, phones, emails, ...rest } = this.draft;
        return this.work(async () => {
            await this.api.save({ ...rest, ...(id ? { id } : {}), phones: split(phones), emails: split(emails) });
            this.toast.success(this.t('admin.team.saved'));
        });
    }

    async remove(member: TeamMember): Promise<void> {
        const yes = await this.confirm.ask({
            titleKey: 'admin.team.remove_title',
            dialogMessage: this.t('admin.team.remove_message', { name: `<strong>${escapeHtml(member.name)}</strong>` }),
            btnText: this.t('common.actions.remove'),
            panelType: 'warn',
        });
        if (!yes) return;
        await this.work(async () => {
            await this.api.remove(member.id);
            this.toast.success(this.t('admin.team.removed', { name: member.name }));
        });
        if (this.error()) this.toast.error(this.error());
    }

    close(): void {
        this.open('');
    }

    private open(panel: Panel): void {
        this.error.set('');
        this.panel.set(panel);
    }

    private async work(run: () => Promise<void>): Promise<void> {
        if (this.busy()) return;
        this.busy.set(true);
        this.error.set('');
        try {
            await run();
            this.panel.set('');
            await this.load();
        } catch (error) {
            this.say(error);
        } finally {
            this.busy.set(false);
        }
    }

    private say(error: unknown): void {
        console.error('Team:', error);
        const { key, params } = teamRefusal(error);
        this.error.set(this.t(key, params));
    }
}
