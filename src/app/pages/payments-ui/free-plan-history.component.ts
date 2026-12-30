/**
 * The free plans an account was given, for its owner to see (the account page): what, for
 * whom, until when, every change and how each ended. Read from `users/{id}/freePlans`, which
 * the account may read and no browser writes (docs/features/entitlements.html#free-plans).
 * Shows nothing for an account that never had one.
 */
import { ChangeDetectionStrategy, Component, effect, inject, Injector, input, runInInjectionContext, signal } from '@angular/core';
import { collection, Firestore, getDocs } from '@angular/fire/firestore';
import { TranslocoPipe } from '@jsverse/transloco';
import type { TranslationKey } from '../../core/i18n/translation-keys';
import { ArcTimePipe } from '../../core/time/arc-time.pipe';
import type { MomentInput } from '../../core/time/arc-time';
import { toJsDate } from './date-utils';

interface FreePlanEntry {
    id: string;
    planFor: string | null;
    forName: string | null;
    plan: string;
    from: MomentInput;
    until: MomentInput;
    state: 'running' | 'ended';
    changes?: { at: MomentInput; from: MomentInput; to: MomentInput }[];
    endedAt?: MomentInput;
    endedWhy?: 'ran-out' | 'ended' | 'paid';
}

const ENDED: Record<string, TranslationKey> = {
    'ran-out': 'user.free_plans.ran_out',
    ended: 'user.free_plans.ended',
    paid: 'user.free_plans.paid',
};

@Component({
    selector: 'arc-free-plan-history',
    imports: [TranslocoPipe, ArcTimePipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (entries().length) {
        <section class="free-plans" data-free-plans>
            <h3>{{ 'user.free_plans.title' | transloco }}</h3>
            <ul>
                @for (entry of entries(); track entry.id) {
                <li>
                    <strong>{{ entry.plan }}</strong>@if (entry.forName) {<span> {{ 'user.free_plans.for' | transloco: { name: entry.forName } }}</span>}
                    <p>{{ 'user.free_plans.given' | transloco: { date: (entry.from | arcTime: 'date' : 'site') } }}</p>
                    @for (change of entry.changes ?? []; track $index) {
                    <p>{{ 'user.free_plans.changed' | transloco: { date: (change.at | arcTime: 'date' : 'site'), from: (change.from | arcTime: 'date' : 'site'), to: (change.to | arcTime: 'date' : 'site') } }}</p>
                    }
                    @if (entry.state === 'ended') {
                    <p>{{ endedKey(entry) | transloco: { date: (entry.endedAt | arcTime: 'date' : 'site') } }}</p>
                    } @else {
                    <p class="running">{{ 'user.free_plans.until' | transloco: { date: (entry.until | arcTime: 'date' : 'site') } }}</p>
                    }
                </li>
                }
            </ul>
        </section>
        }
    `,
    styles: [`
        .free-plans { margin-top: 24px; }
        h3 { font-size: 1.05rem; font-weight: 700; margin: 0 0 12px; }
        ul { list-style: none; margin: 0; padding: 0; }
        li { padding: 14px 16px; border: 1px solid light-dark(#e2e8f0, #2e3236); border-radius: 12px; background: light-dark(#fff, #1e2124); overflow-wrap: anywhere; }
        li + li { margin-top: 10px; }
        p { margin: 4px 0 0; font-size: 0.9rem; color: light-dark(#475569, #94a3b8); }
        .running { font-weight: 600; color: light-dark(#0f5132, #8de2ba); }
    `],
})
export class FreePlanHistoryComponent {
    /** The account's record id in `users`. */
    readonly accountId = input<string | null | undefined>(null);
    /** Changes when the page reads afresh, so the history does too. */
    readonly refreshed = input<unknown>(null);

    private readonly injector = inject(Injector);
    readonly entries = signal<FreePlanEntry[]>([]);

    constructor() {
        effect(() => {
            this.refreshed();
            void this.load(this.accountId());
        });
    }

    endedKey(entry: FreePlanEntry): TranslationKey {
        return ENDED[entry.endedWhy ?? 'ended'] ?? ENDED['ended'];
    }

    private async load(accountId: string | null | undefined): Promise<void> {
        const firestore = this.injector.get(Firestore, null);
        if (!firestore || !accountId) return this.entries.set([]);
        try {
            const snap = await runInInjectionContext(this.injector, () => getDocs(collection(firestore, 'users', accountId, 'freePlans')));
            if (accountId !== this.accountId()) return;
            const entries = snap.docs.map((d) => ({ ...(d.data() as Omit<FreePlanEntry, 'id'>), id: d.id }));
            this.entries.set(entries.sort((a, b) => (toJsDate(b.from)?.getTime() ?? 0) - (toJsDate(a.from)?.getTime() ?? 0)));
        } catch (error) {
            // The rest of the page stands without it.
            console.warn('Could not read the free plans of this account.', error);
        }
    }
}
