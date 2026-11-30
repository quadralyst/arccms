import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { EDIT_STATE_KEYS, type EditState } from './edit-state';

/**
 * The status of VE-D70 as one badge, for an editor's bar. On the Visual Editor's
 * dark strip `dark` gives it the strip's colours.
 */
@Component({
    selector: 'arc-edit-state',
    standalone: true,
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<span class="badge-state" [class]="'badge-state state-' + state()" [class.dark]="dark()" role="status" data-testid="edit-state">{{ key() | transloco }}</span>`,
    styles: [`
        :host { display: inline-flex; min-width: 0; }
        .badge-state { font-size: .8rem; padding: 2px 10px; border-radius: 999px; white-space: nowrap; background: light-dark(#eef0f2, #292d30); color: light-dark(#495057, #a1a8af); }
        .state-published { background: light-dark(#e3f4e8, #2c3034); color: light-dark(#1e6b34, #8fe0a6); }
        .state-changes, .state-never { background: light-dark(#fff3cd, #4a3f1c); color: light-dark(#6b4e00, #e2cb8d); }
        .state-not_saved { background: light-dark(#f8d7da, #4a1c20); color: #842029; }
        .state-publishing { background: light-dark(#e7f0ff, #1c2d4a); color: #084298; }
        .dark { font-size: 13px; padding: 1px 8px; background: light-dark(#4b5563, #9ba3aa); color: #fff; }
        .dark.state-published { background: #15803d; }
        .dark.state-changes, .dark.state-never { background: #fbbf24; color: light-dark(#1f2937, #a4b4cc); }
        .dark.state-not_saved { background: #b91c1c; }
        .dark.state-publishing { background: #1d4ed8; }
    `],
})
export class EditStateComponent {
    readonly state = input.required<EditState>();
    readonly dark = input(false);
    readonly key = computed(() => EDIT_STATE_KEYS[this.state()]);
}

/** The top of Page settings' Basic tab (VE-D67): Status and Last published, the same on every kind of page. */
@Component({
    selector: 'arc-page-status',
    standalone: true,
    imports: [ArcTimePipe, TranslocoPipe, EditStateComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="status-row">
            <span class="status-label">{{ 'admin.edit_page.status' | transloco }}</span>
            <arc-edit-state [state]="state()" />
        </div>
        @if (lastPublished() || !fromFile()) {
        <div class="status-row">
            <span class="status-label">{{ 'admin.edit_page.last_published' | transloco }}</span>
            <span data-testid="last-published">@if (lastPublished()) { {{ lastPublished() | arcTime: 'dateTime' }} } @else { {{ 'admin.edit_page.never_published' | transloco }} }</span>
        </div>
        }
    `,
    styles: [`
        :host { display: block; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid var(--bs-border-color, light-dark(#dee2e6, #33383c)); }
        .status-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; font-size: .9rem; }
        .status-label { font-size: .85rem; font-weight: 600; }
    `],
})
export class PageStatusComponent {
    readonly state = input.required<EditState>();
    readonly lastPublished = input<Date | number | null>(null);
    /** A page that is live from its file: with no publish of its own yet, the date is left out rather than "Never". */
    readonly fromFile = input(false);
}
