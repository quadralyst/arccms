import { CommonModule } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { TranslatablePipe } from '../../../app/core/i18n/translatable.pipe';
import { Component, DoCheck, EventEmitter, Input, Output, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { BreakpointObserver } from '@angular/cdk/layout';
import { map } from 'rxjs';
import { RowActionsComponent, ROW_ACTIONS_COMPACT_QUERY } from '../row-actions/row-actions.component';
import { RowAction, RowActionsPlan, isActionVisible, planRowActions } from '../row-actions/row-actions';
import { ArcTimePipe } from '../../../app/core/time/arc-time.pipe';
import type { ZoneRef } from '../../../app/core/time/arc-time.service';
import { LoaderComponent } from '../../../shared/components/loader/loader.component';

/** A row action. See row-actions.ts for how a table lays them out. */
export type TableAction = RowAction;

export interface TableColumn {
    key: string;
    /**
     * The column heading.
     *
     * A translation key is resolved by the table (`| translatable`); anything
     * else — a content type's custom field label, say — is rendered as-is.
     *
     * Do not call `translate()` when defining columns: they are built in a
     * field initialiser, which runs before the translation file has loaded, so
     * you would store the key itself. Resolving here also means a language
     * switch updates the headings without every page rebuilding its columns.
     */
    header: string;
    type?: 'text' | 'badge' | 'actions' | 'code' | 'index' | 'date' | 'tags' | 'html' | 'icon' | 'image' | 'color'; // Added 'html', 'icon', 'image' and 'color'
    sortable?: boolean;

    // Config-driven options replacing TemplateRef
    /**
     * For 'date' type: an Angular date pattern (`'dd MMM yyyy'`) or an arcTime format
     * (`'dateTime'`, `'ago'`). Default `'MMM d, y'`.
     */
    dateFormat?: string;
    /**
     * For 'date' type: the zone to show it in (docs/app/clock-and-zones.html). The reader's
     * own by default; `'site'`, an IANA name, or a function of the row for a table of places:
     * `row => ({ zone: row.shopZone, name: row.shopName })`.
     */
    dateZone?: ZoneRef | ((row: any) => ZoneRef);
    transformFn?: (row: any) => any;
    classFn?: (row: any) => string;
    /** Hover text for the cell — useful when a short label needs explaining. */
    titleFn?: (row: any) => string;
    clickable?: boolean;

    actions?: TableAction[];
    /** For 'actions' columns: icons kept inline once the "more" menu is in use (default 2). */
    maxInline?: number;
    badgeConfig?: {
        trueClass?: string;
        falseClass?: string;
        trueText?: string;
        falseText?: string;
        /**
         * Multi-state badges. When set, the label comes from here instead of the
         * true/false pair and the boolean `active`/`inactive` classes are left off,
         * so `classFn` alone decides the tone. Needed for anything with more than
         * two states — an email log is sent, failed, retrying, deferred, skipped,
         * suppressed or pending, and collapsing that to a green/red pair is a lie.
         */
        textFn?: (row: any) => string;
    };
    tagConfig?: {
        labelKey?: string;
        colorKey?: string;
        class?: string;
    };
    /** For 'image' columns — a thumbnail is far more readable than a raw URL. */
    imageConfig?: {
        /** Rendered thumbnail height in px (default 40). */
        height?: number;
        /** Row field to use as alt text; falls back to the column header. */
        altKey?: string;
    };
}

@Component({
    selector: 'app-global-table',
    templateUrl: './global-table.component.html',
    styleUrls: ['./global-table.component.scss'],
    standalone: true,
    imports: [LoaderComponent, CommonModule, TranslocoPipe, TranslatablePipe, RowActionsComponent, ArcTimePipe]
})
export class GlobalTableComponent implements DoCheck {
    /**
     * Truthiness behind a `badge` column.
     *
     * Badge was the only column type that read `row[col.key]` directly and ignored
     * `transformFn`. That silently inverted any column whose raw field is a non-boolean:
     * an email log with `status: 'skipped'` is a truthy string, so the table showed a
     * green "Success" for a message that had in fact been gated and never sent.
     */
    badgeValue(col: TableColumn, row: any): boolean {
        return !!(col.transformFn ? col.transformFn(row) : row[col.key]);
    }

    /** Label for a `badge` column, honouring a multi-state `textFn` when present. */
    badgeText(col: TableColumn, row: any): string {
        if (col.badgeConfig?.textFn) return col.badgeConfig.textFn(row);
        return this.badgeValue(col, row)
            ? (col.badgeConfig?.trueText || 'Active')
            : (col.badgeConfig?.falseText || 'Inactive');
    }

    @Input() data: any[] = [];
    @Input() columns: TableColumn[] = [];
    @Input() loading = false;

    // Pagination Inputs (Required for 'index' type)
    @Input() pageIndex = 0;
    @Input() pageSize = 10;

    /** How many rows the loader draws in the place of the table. */
    get loadingRows(): number {
        return Math.min(this.pageSize || 5, 8);
    }


    // Empty State Inputs
    @Input() emptyTitle = 'No Items Yet';
    @Input() emptyDescription = 'Create your first item to get started.';
    @Input() emptyIcon = 'fas fa-list-alt'; // Font Awesome class
    @Input() showEmptyAction = true;
    @Input() emptyActionLabel = 'Create Item';
    @Input() emptyActionIcon = 'fas fa-plus';

    // Error state (load failure) and "nothing matches" state. See README.md.

    /**
     * The list failed to load. `true` shows the standard sentence; a string is
     * shown instead (a translation key, or a plain sentence: keep technical
     * detail in the console). With rows already on screen it shows as a line
     * above them, and the rows stay.
     */
    @Input() error: string | boolean | null | undefined = null;
    /** Emits when Retry is pressed. The Retry button shows only when this is bound. */
    @Output() retry = new EventEmitter<void>();

    /**
     * A search or filter is narrowing the rows. With no rows, the table then
     * says "Nothing matches" instead of the empty state, whose "create your
     * first" wording would be wrong.
     */
    @Input() filtered = false;
    /** Heading when `filtered` and no rows match: a translation key or plain text. */
    @Input() noMatchTitle = 'common.table.no_match_title';
    /** Line under it: a translation key or plain text. */
    @Input() noMatchDescription = 'common.table.no_match_text';
    /** Emits when "Clear filters" is pressed. The button shows only when this is bound. */
    @Output() clearFilters = new EventEmitter<void>();

    @Input() trackByFn: (index: number, item: any) => any = (index, item) => item.id || index;

    @Output() actionClick = new EventEmitter<{ action: string, row: any }>();
    @Output() cellClick = new EventEmitter<{ key: string, row: any }>();
    @Output() emptyActionClick = new EventEmitter<void>();

    /** Rows can be ticked, for something done to many at once. Turned on by binding `selected`. */
    @Input() selected: ReadonlySet<unknown> | null = null;
    /** The rows ticked now, by what `trackByFn` names them. */
    @Output() selectedChange = new EventEmitter<ReadonlySet<unknown>>();

    private rowIds(): unknown[] {
        return this.data.map((row, index) => this.trackByFn(index, row));
    }

    get allSelected(): boolean {
        return this.data.length > 0 && this.rowIds().every((id) => this.selected?.has(id));
    }

    toggleRow(id: unknown): void {
        const next = new Set(this.selected);
        if (!next.delete(id)) next.add(id);
        this.selectedChange.emit(next);
    }

    toggleAll(): void {
        // Only the rows on screen: what is ticked on another page stays.
        const next = new Set(this.selected);
        const clear = this.allSelected;
        for (const id of this.rowIds()) clear ? next.delete(id) : next.add(id);
        this.selectedChange.emit(next);
    }

    @Input() sortField: string = '';
    @Input() sortOrder: 'asc' | 'desc' = 'desc';
    @Output() sortChange = new EventEmitter<string>();

    private readonly compact = toSignal(
        inject(BreakpointObserver).observe(ROW_ACTIONS_COMPACT_QUERY).pipe(map(s => s.matches)),
        { initialValue: false },
    );
    private plans = new Map<TableColumn, RowActionsPlan>();

    /**
     * Work out each actions column's layout once per check, before the rows
     * render. Not cached across checks: `hide` often reads page state (the list
     * hub hides Remove on a form-fed list) or a row changed in place, and a plan
     * keyed on the `data` array would keep showing actions that are gone.
     * Once per check costs the same `hide` calls the old per-button template did.
     */
    ngDoCheck(): void {
        const compact = this.compact();
        this.plans = new Map(this.columns
            .filter(col => col.type === 'actions')
            .map(col => [col, planRowActions(col.actions, this.data, { compact, maxInline: col.maxInline })]));
    }

    /** One layout for the whole actions column, so every row lines up. */
    actionsPlan(col: TableColumn): RowActionsPlan {
        return this.plans.get(col)
            ?? planRowActions(col.actions, this.data, { compact: this.compact(), maxInline: col.maxInline });
    }

    onActionClick(action: TableAction, row: any) {
        if (action.onAction) {
            action.onAction(row);
        } else {
            this.actionClick.emit({ action: action.action, row });
        }
    }

    onCellClick(col: TableColumn, row: any) {
        if (col.clickable) {
            this.cellClick.emit({ key: col.key, row });
        }
    }

    onHeaderClick(col: TableColumn) {
        if (col.sortable) {
            this.sortChange.emit(col.key);
        }
    }

    /** The error sentence: the page's own, else the standard one. */
    get errorText(): string {
        return typeof this.error === 'string' && this.error.trim() ? this.error : 'common.table.load_failed_text';
    }

    /** Retry shows only when the page listens for it. */
    get canRetry(): boolean {
        return this.retry.observed;
    }

    /** "Clear filters" shows only when the page listens for it. */
    get canClearFilters(): boolean {
        return this.clearFilters.observed;
    }

    /** `aria-sort` for a header: its direction when the table is sorted by it, else none. Null when it cannot sort. */
    ariaSort(col: TableColumn): 'ascending' | 'descending' | 'none' | null {
        if (!col.sortable) return null;
        if (this.sortField !== col.key) return 'none';
        return this.sortOrder === 'asc' ? 'ascending' : 'descending';
    }

    /**
     * Whether a column is the actions column at the end of the row. That one
     * stays pinned to the right edge when the table scrolls sideways on a phone.
     */
    isStickyActions(col: TableColumn, last: boolean): boolean {
        return col.type === 'actions' && last;
    }

    onEmptyActionClick() {
        this.emptyActionClick.emit();
    }

    /**
     * The action a click on this row opens, or undefined when a click does nothing.
     *
     * The action marked `isRowClick` when this row shows it, else the first action
     * the row shows. None when the table has no actions column (a log you only
     * read) or this row hides every action. Asked for each row as it is drawn,
     * so only a row that opens something looks and acts like it.
     */
    rowClickAction(row: any): TableAction | undefined {
        const actions = this.columns.find(c => c.type === 'actions')?.actions;
        if (!actions?.length) return undefined;
        const marked = actions.find(a => a.isRowClick);
        if (marked && isActionVisible(marked, row)) return marked;
        return actions.find(a => isActionVisible(a, row));
    }

    onRowClick(row: any, event: Event) {
        const target = this.rowClickAction(row);
        if (!target) return;
        // Stop propagation to prevent any parent handlers
        event.stopPropagation();
        this.onActionClick(target, row);
    }

    /**
     * Enter or Space on a row that has the focus opens it, as a click does.
     * A key pressed on a button or link inside the row is that control's own.
     */
    onRowKeydown(row: any, event: KeyboardEvent) {
        if (event.target !== event.currentTarget) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        // A held key opens it once, not once per repeat.
        if (event.repeat || !this.rowClickAction(row)) return;
        // Space would scroll the page.
        event.preventDefault();
        this.onRowClick(row, event);
    }

    /** The zone a date cell is shown in: the column's, else the reader's. */
    zoneOf(col: TableColumn, row: any): ZoneRef {
        return typeof col.dateZone === 'function' ? col.dateZone(row) : col.dateZone ?? 'member';
    }

    resolveDate(date: any): any {
        if (!date) return null;

        // Handle Firestore Timestamp
        if (typeof date === 'object') {
            if (typeof date.toDate === 'function') {
                return date.toDate();
            } else if ('seconds' in date && typeof date.seconds === 'number') {
                return new Date(date.seconds * 1000);
            }
        }

        return date;
    }

    /**
     * Image URL for an 'image' column. Returns '' for anything that is not a
     * usable src, so the template falls back to a dash instead of rendering a
     * broken image.
     */
    resolveImageUrl(col: TableColumn, row: any): string {
        const value = col.transformFn ? col.transformFn(row) : row[col.key];
        return typeof value === 'string' && value.trim() ? value.trim() : '';
    }

    resolveImageAlt(col: TableColumn, row: any): string {
        const altKey = col.imageConfig?.altKey;
        const alt = altKey ? row[altKey] : '';
        return typeof alt === 'string' && alt.trim() ? alt : col.header;
    }
}
