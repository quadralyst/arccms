/**
 * Admin, Free plans (docs/features/entitlements.html#free-plans): everyone who has a plan that
 * was given without a payment, soonest end first, and apart from them those that ended. A
 * row opens the person's details, where the plan is changed or ended.
 */
import { RouteMeta } from '@analogjs/router';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { roleGuard } from '../../../guards/role.guard';
import { FreePlansService, type FreePlanListRow } from './free-plans.service';

export const routeMeta: RouteMeta = {
    title: 'Free plans',
    canActivate: [roleGuard],
    data: { allowedRoles: ['admin'] },
};

const WHY: Record<NonNullable<FreePlanListRow['endedWhy']>, TranslationKey> = {
    'ran-out': 'admin.free_plans.why.ran_out',
    ended: 'admin.free_plans.why.ended',
    paid: 'admin.free_plans.why.paid',
};

@Component({
    selector: 'arc-free-plans',
    imports: [RouterLink, TranslocoPipe, ArcTimePipe, LoaderComponent, PageHeaderComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    templateUrl: './free-plans.page.html',
    styleUrl: './free-plans.page.css',
})
export default class FreePlansPageComponent {
    private readonly api = inject(FreePlansService);

    readonly ended = signal(false);
    readonly rows = signal<FreePlanListRow[]>([]);
    readonly next = signal<string | null>(null);
    readonly loading = signal(true);
    readonly loadingMore = signal(false);
    readonly failed = signal<'' | 'index' | 'other'>('');

    /** The other list was opened meanwhile: an answer for the one before is dropped. */
    private asked = 0;

    constructor() {
        void this.load();
    }

    show(ended: boolean): void {
        if (ended === this.ended()) return;
        this.ended.set(ended);
        void this.load();
    }

    async load(more = false): Promise<void> {
        const mine = ++this.asked;
        this.failed.set('');
        (more ? this.loadingMore : this.loading).set(true);
        if (!more) this.rows.set([]);
        try {
            const page = await this.api.list(this.ended(), more ? this.next() : null);
            if (mine !== this.asked) return;
            this.rows.update((rows) => (more ? [...rows, ...page.rows] : page.rows));
            this.next.set(page.next);
        } catch (error) {
            if (mine !== this.asked) return;
            console.error('Free plans:', error);
            this.failed.set((error as { details?: { reason?: unknown } } | null)?.details?.reason === 'index-needed' ? 'index' : 'other');
        } finally {
            if (mine === this.asked) {
                this.loading.set(false);
                this.loadingMore.set(false);
            }
        }
    }

    whyKey(row: FreePlanListRow): TranslationKey {
        return WHY[row.endedWhy ?? 'ended'];
    }
}
