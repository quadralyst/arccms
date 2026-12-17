/**
 * The visit that led to a signup, as the admin sees it (specs/visit-details-spec.md,
 * VD-D17): on a form member's panel and on a user's View panel. Groups with no rows are
 * left out; a visitor who did not allow visit details gets one line saying so above
 * whatever was still recorded (the link's campaign, the time zone, maybe the place), and
 * a record kept in the support scope one line saying only support details were kept
 * (docs/features/visit-details.html#scope).
 */
import { Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import type { VisitDetails } from '../../../shared/utils/visit-details';
import type { TranslationKey } from '../i18n/translation-keys';
import { visitDetailGroups } from './visit-detail-rows';

@Component({
    selector: 'arc-visit-details',
    standalone: true,
    imports: [TranslocoPipe],
    template: `
        @if (notAllowed()) {
            <p class="visit-note" data-visit-not-allowed>{{ 'admin.visit_details.not_allowed' | transloco }}</p>
        }
        @if (supportOnly()) {
            <p class="visit-note" data-visit-support>{{ 'admin.visit_details.support_only' | transloco }}</p>
        }
        @for (group of groups(); track group.id) {
            <div class="visit-group" [attr.data-visit-group]="group.id">
                <div class="visit-group-title">{{ group.title }}</div>
                @for (row of group.rows; track row.key) {
                    <div class="visit-row" [attr.data-visit-field]="row.key">
                        <span class="visit-label"><i class="fas {{ row.icon }} me-1" aria-hidden="true"></i>{{ row.label }}</span>
                        <span class="visit-value">{{ row.value }}</span>
                    </div>
                }
            </div>
        } @empty {
            @if (!notAllowed() && !supportOnly()) {
                <p class="visit-note" data-visit-none>{{ 'admin.visit_details.none' | transloco }}</p>
            }
        }
    `,
    styles: [`
        :host { display: block; }
        .visit-note { font-size: 13px; color: light-dark(#666, #8f979f); margin: 0 0 8px; }
        .visit-group + .visit-group { margin-top: 12px; }
        .visit-group-title { font-size: 12px; font-weight: 600; color: light-dark(#444, #b5bcc2); margin-bottom: 4px; }
        .visit-row {
            display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
            padding: 6px 0; border-bottom: 1px solid light-dark(#f1f3f5, #272b2e);
        }
        .visit-row:last-child { border-bottom: none; }
        .visit-label { font-size: 13px; color: light-dark(#666, #8f979f); flex-shrink: 0; }
        .visit-value { font-size: 13px; color: light-dark(#1a1a1a, #ced2d5); text-align: right; word-break: break-word; }
    `],
})
export class VisitDetailsComponent {
    readonly details = input<VisitDetails | null | undefined>(null);

    private readonly transloco = inject(TranslocoService);
    /** The admin language, so the rows re-read their words when it changes. */
    private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

    readonly notAllowed = computed(() => this.details()?.detailsAllowed === false);
    readonly supportOnly = computed(() => this.details()?.visitScope === 'support');

    readonly groups = computed(() => {
        const lang = this.lang();
        return visitDetailGroups(this.details(), (key: TranslationKey, params?: Record<string, unknown>) => this.transloco.translate(key, params), lang);
    });

    /** Whether there is anything to show: a host can leave its section out otherwise. */
    static hasAny(details: VisitDetails | null | undefined): boolean {
        return !!details && Object.keys(details).length > 0;
    }
}
