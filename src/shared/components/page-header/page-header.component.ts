import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { NotificationBellComponent } from '../notification-bell/notification-bell.component';
import { AdminLanguagePickerComponent } from '../admin-language-picker/admin-language-picker.component';
import { AdminSearchComponent } from '../admin-search/admin-search.component';
import { TranslocoPipe } from '@jsverse/transloco';
import { isOn } from '../../../app/core/features/features';

/**
 * Unified page header used across the admin AND signed-in user areas.
 *
 * One row: title (+ optional subtitle) on the left, projected page actions and
 * the notification bell on the right. Carries its own styles (not the global
 * `.arc-admin .page-header` rules) so it renders identically inside the admin
 * shell and the user shell. Deliberately NOT sticky — it scrolls away with the
 * page so content gets maximum vertical space.
 *
 * Usage:
 *   <arc-page-header title="Contacts" subtitle="The unified audience.">
 *     <button mat-flat-button color="primary">Add</button>
 *   </arc-page-header>
 */
@Component({
    selector: 'arc-page-header',
    standalone: true,
    imports: [NotificationBellComponent, AdminLanguagePickerComponent, AdminSearchComponent, TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <header class="arc-page-header">
            <div class="lead">
                @if (showBack) {
                <button type="button" class="back-btn" (click)="back.emit()" [attr.aria-label]="backLabel || ('common.actions.back' | transloco)">
                    <i class="fas fa-arrow-left" aria-hidden="true"></i>
                </button>
                }
                <div class="titles">
                    <h1>{{ title }}</h1>
                    @if (subtitle) { <p class="subtitle">{{ subtitle }}</p> }
                </div>
            </div>
            <div class="actions">
                <ng-content></ng-content>
                @if (showSearch && searchOn) {
                <arc-admin-search class="search-slot"></arc-admin-search>
                }
                @if (showLanguagePicker) {
                <arc-admin-language-picker></arc-admin-language-picker>
                }
                @if (showBell) {
                <span class="bell-slot"><arc-notification-bell></arc-notification-bell></span>
                }
            </div>
        </header>
    `,
    styles: [`
        .arc-page-header {
            display: flex;
            flex-wrap: wrap;
            align-items: flex-start;
            justify-content: space-between;
            gap: 1rem;
            margin-bottom: 24px;
        }
        /*
         * The title keeps at least 280px. When it and the actions cannot share a
         * row, the actions wrap onto their own. They used to refuse to shrink,
         * which on a page with several actions (Contacts, at about 1000px) left
         * the subtitle one word per line and pushed buttons out of view.
         */
        .lead { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1 1 280px; }
        .back-btn {
            flex-shrink: 0;
            width: 36px;
            height: 36px;
            border-radius: 8px;
            border: 1px solid light-dark(#e0e0e0, #34393e);
            background: light-dark(#fff, #1e2124);
            color: light-dark(#495057, #a1a8af);
            cursor: pointer;
            transition: all 0.2s;
        }
        .back-btn:hover { background: light-dark(#f1f3f5, #272b2e); color: light-dark(#1a1a1a, #ced2d5); }
        .titles { min-width: 0; }
        .titles h1 {
            margin: 0;
            font-size: 28px;
            font-weight: 600;
            color: light-dark(#1a1a1a, #ced2d5);
            line-height: 1.2;
        }
        .subtitle {
            margin: 4px 0 0;
            color: light-dark(#666, #8f979f);
            font-size: 14px;
        }
        .actions {
            display: flex;
            align-items: center;
            gap: 8px;
            flex: 0 1 auto;
            max-width: 100%;
            flex-wrap: wrap;
            justify-content: flex-end;
        }
        .search-slot { width: 260px; max-width: 100%; }
        .search-slot:empty { display: none; }
        /* Separate the persistent bell from page-specific actions. */
        .bell-slot {
            display: inline-flex;
            align-items: center;
            margin-inline-start: 4px;
            padding-inline-start: 8px;
            border-inline-start: 1px solid light-dark(#e9ecef, #2c3034);
        }
        .actions:only-child .bell-slot,
        .bell-slot:only-child {
            border-inline-start: none;
            padding-inline-start: 0;
            margin-inline-start: 0;
        }
        /*
         * A phone: still a row, so the title and the bell share a line. The title takes the
         * room the actions leave and the actions wrap onto their own line only when they
         * do not fit beside it (search, several buttons). The header used to stack as a
         * column, where the title's 280px flex-basis became its HEIGHT: an empty band.
         */
        @media (max-width: 768px) {
            .arc-page-header {
                align-items: center;
                gap: 8px 12px;
                margin-bottom: 16px;
            }
            .lead { flex: 1 1 8rem; }
            .titles h1 { font-size: 22px; }
            .actions { justify-content: flex-start; }
            .search-slot { width: 100%; order: -1; }
            /* With the admin search box shown, the actions keep a line of their own, as they always did. */
            .actions:has(.search-slot:not(:empty)) { flex: 1 1 100%; }
        }
    `],
})
export class PageHeaderComponent {
    @Input() title = '';
    @Input() subtitle?: string;
    /** Bell shows by default; set false for contexts without notifications (e.g. onboarding). */
    @Input() showBell = true;
    /**
     * The admin UI language picker, shown by default so someone who has landed
     * in a language they cannot read can get out of it from wherever they are.
     * Turn it off alongside the bell in contexts with no signed-in admin.
     */
    @Input() showLanguagePicker = true;
    /**
     * The admin search box (specs/search-spec.md, S-D17). Shown to admins by
     * default from every page header; off where the header has no room or
     * no admin, such as onboarding.
     */
    @Input() showSearch = true;
    /** The admin search box needs the search feature (specs/feature-flags-spec.md). */
    readonly searchOn = isOn('search');
    /** Show an inline back button before the title (for detail/sub pages). */
    @Input() showBack = false;
    /** What the back button is called, such as "Back to Broadcasts"; "Back" when not set. */
    @Input() backLabel = '';
    @Output() back = new EventEmitter<void>();
}
