import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { firstValueFrom, map } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { FormsModule } from '@angular/forms';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatTableModule } from '@angular/material/table';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { roleGuard } from '../../../guards/role.guard';
import { ITransaction } from './transaction.model';
import { TransactionsService } from './transactions.service';
import { TransactionsStore } from './transactions.store';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';

export const routeMeta: RouteMeta = {
    title: 'Transactions',
    canActivate: [roleGuard],
    data: { allowedRoles: ['admin'] },
};

@Component({
    standalone: true,
    imports: [LoaderComponent, CommonModule, FormsModule, RouterLink, MatButtonModule, MatCardModule, MatTableModule, MatFormFieldModule, MatSelectModule, PageHeaderComponent, TranslocoPipe, ArcTimePipe],
    template: `
        <div class="transactions-page">
            <arc-page-header [title]="'admin.transactions.title' | transloco"
                [subtitle]="'admin.transactions.subtitle' | transloco">
                @if (!itemId()) {
                <mat-form-field appearance="outline" class="mb-0">
                    <mat-label>{{ 'common.table.status' | transloco }}</mat-label>
                    <mat-select [ngModel]="statusFilter()" (ngModelChange)="onStatusChange($event)">
                        <mat-option value="">{{ 'common.filters.all' | transloco }}</mat-option>
                        <mat-option value="succeeded">{{ 'admin.transactions.succeeded' | transloco }}</mat-option>
                        <mat-option value="failed">{{ 'admin.transactions.failed' | transloco }}</mat-option>
                        <mat-option value="refunded">{{ 'admin.transactions.refunded' | transloco }}</mat-option>
                        <mat-option value="pending">{{ 'admin.transactions.pending' | transloco }}</mat-option>
                    </mat-select>
                </mat-form-field>
                }
            </arc-page-header>

            @if (itemId()) {
                <div class="tx-one" role="status">
                    <span>@if (rows().length) { {{ 'admin.transactions.one_item' | transloco }} }</span>
                    <a mat-stroked-button routerLink="/admin/transactions">{{ 'admin.transactions.show_all' | transloco }}</a>
                </div>
            }

            <mat-card>
                <mat-card-content class="pt-3">
                    @if (loading()) {
                        <arc-loader kind="rows"></arc-loader>
                    } @else if (!itemId() && needsIndex()) {
                        <!-- Shipped in firestore.indexes.json: not deployed yet, or still building. -->
                        <div class="alert alert-warning d-flex flex-wrap align-items-center gap-2 mb-0" role="status">
                            <span class="flex-grow-1">{{ 'admin.transactions.index_needed' | transloco }}</span>
                            @if (indexConsoleLink()) {
                                <a class="btn btn-sm btn-outline-secondary" [href]="indexConsoleLink()" target="_blank" rel="noopener noreferrer">{{ 'admin.contents.list.index_open_console' | transloco }}</a>
                            }
                        </div>
                    } @else if (itemId() ? oneFailed() : store.error()) {
                        <!-- The detail is in the console; the admin reads a plain sentence and can try again. -->
                        <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2 mb-0" role="alert">
                            <span class="flex-grow-1"><strong>{{ 'common.table.load_failed_title' | transloco }}.</strong> {{ 'common.table.load_failed_text' | transloco }}</span>
                            <button type="button" class="btn btn-sm btn-outline-danger" (click)="reload()">{{ 'common.table.retry' | transloco }}</button>
                        </div>
                    } @else if (rows().length === 0) {
                        @if (itemId()) {
                            <p class="text-muted">{{ 'admin.transactions.item_missing' | transloco }}</p>
                        } @else if (statusFilter()) {
                            <p class="text-muted mb-2">{{ 'admin.transactions.none_match' | transloco }}</p>
                            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="onStatusChange('')">{{ 'common.table.clear_filters' | transloco }}</button>
                        } @else {
                            <p class="text-muted">{{ 'admin.transactions.none' | transloco }}</p>
                        }
                    } @else {
                        <table mat-table [dataSource]="rows()" class="w-100">
                            <ng-container matColumnDef="createdAt"><th mat-header-cell *matHeaderCellDef>{{ 'admin.transactions.col_date' | transloco }}</th><td mat-cell *matCellDef="let t">{{ t.createdAt | arcTime: 'short' }}</td></ng-container>
                            <ng-container matColumnDef="userEmail"><th mat-header-cell *matHeaderCellDef>{{ 'admin.transactions.col_customer' | transloco }}</th><td mat-cell *matCellDef="let t">{{ t.userEmail }}</td></ng-container>
                            <ng-container matColumnDef="amount"><th mat-header-cell *matHeaderCellDef>{{ 'admin.transactions.col_amount' | transloco }}</th><td mat-cell *matCellDef="let t">{{ t.currency }} {{ t.amount }}</td></ng-container>
                            <ng-container matColumnDef="premiumType"><th mat-header-cell *matHeaderCellDef>{{ 'admin.transactions.col_plan' | transloco }}</th><td mat-cell *matCellDef="let t">{{ t.premiumType }}</td></ng-container>
                            <ng-container matColumnDef="status"><th mat-header-cell *matHeaderCellDef>{{ 'common.table.status' | transloco }}</th><td mat-cell *matCellDef="let t"><span class="status status-{{ t.status }}">{{ statusLabel(t.status) }}</span>@if (t.isTest) {<span class="status status-test" [title]="'admin.transactions.test_badge_hint' | transloco">{{ 'admin.transactions.test_badge' | transloco }}</span>}@if (t.productMismatch) {<span class="status status-failed" [title]="'admin.transactions.mismatch_badge_hint' | transloco">{{ 'admin.transactions.mismatch_badge' | transloco }}</span>}@if (t.failureReason) {<div class="reason">{{ t.failureReason }}</div>}</td></ng-container>
                            <ng-container matColumnDef="eventType"><th mat-header-cell *matHeaderCellDef>{{ 'admin.transactions.col_event' | transloco }}</th><td mat-cell *matCellDef="let t">{{ t.eventType }}</td></ng-container>
                            <tr mat-header-row *matHeaderRowDef="columns"></tr>
                            <tr mat-row *matRowDef="let row; columns: columns"></tr>
                        </table>
                    }
                </mat-card-content>
            </mat-card>
        </div>
    `,
    styles: [`
        .transactions-page { padding: 24px; }
        .tx-one { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; margin-bottom: 1rem; }
        .reason { font-size: 0.8rem; max-width: 22rem; overflow-wrap: anywhere; }
        table { background: light-dark(#fff, #1e2124); }
        .status { padding: 2px 8px; border-radius: 10px; font-size: 0.75rem; text-transform: capitalize; }
        .status-succeeded { background: light-dark(#d1e7dd, #373c41); color: light-dark(#0f5132, #8de2ba); }
        .status-failed { background: light-dark(#f8d7da, #4a1c20); color: #842029; }
        .status-refunded { background: light-dark(#fff3cd, #4a3f1c); color: light-dark(#664d03, #e2cd8d); }
        .status-pending { background: light-dark(#e2e3e5, #32363b); color: light-dark(#41464b, #a9b0b6); }
        .status-test { background: light-dark(#e7e0f5, #2d3135); color: #432874; margin-left: 6px; }
    `],
})
export default class TransactionsPageComponent extends BaseComponent {
    store = inject(TransactionsStore);
    private transactions = inject(TransactionsService);
    /** The one transaction asked for (`?item=`), as the alerts' links do, or null for the list. */
    readonly itemId = toSignal(this.activatedRoute.queryParamMap.pipe(map((params) => params.get('item'))), { initialValue: null });
    private readonly one = signal<ITransaction | null>(null);
    private readonly oneLoading = signal(false);
    readonly oneFailed = signal(false);
    readonly loading = computed(() => (this.itemId() ? this.oneLoading() : this.store.isLoading()));
    readonly rows = computed(() => { const one = this.one(); return this.itemId() ? (one ? [one] : []) : this.store.items(); });
    columns = ['createdAt', 'userEmail', 'amount', 'premiumType', 'status', 'eventType'];
    statusFilter = signal('');
    /** A filter's read failed for want of its index: not the same as there being no transactions. */
    readonly needsIndex = computed(() => /requires an index/i.test(this.store.error() ?? ''));
    readonly indexConsoleLink = computed(() => this.store.error()?.match(/https:\/\/console\.firebase\.google\.com\/\S+/)?.[0] ?? '');

    constructor() {
        super();
        // The first read, and the next one when the address changes between one and all.
        effect(() => {
            const id = this.itemId();
            untracked(() => (id ? void this.loadOne(id) : this.onStatusChange(this.statusFilter())));
        });
    }

    private async loadOne(id: string): Promise<void> {
        this.one.set(null);
        this.oneFailed.set(false);
        this.oneLoading.set(true);
        try {
            // An id with a slash is no id, and doc() would throw on it.
            const found = id.includes('/') ? null : await firstValueFrom(this.transactions.getById(id));
            if (id === this.itemId()) this.one.set(found);
        } catch (err) {
            console.error('Transaction:', err);
            this.oneFailed.set(true);
        } finally {
            this.oneLoading.set(false);
        }
    }

    /** The status in the admin's language; one this page does not know shows as stored. */
    statusLabel(status: string): string {
        switch (status) {
            case 'succeeded': return this.t('admin.transactions.succeeded');
            case 'failed': return this.t('admin.transactions.failed');
            case 'refunded': return this.t('admin.transactions.refunded');
            case 'pending': return this.t('admin.transactions.pending');
            default: return status;
        }
    }

    /** Retry after a failed read, with the filter the admin chose. */
    reload(): void {
        const id = this.itemId();
        if (id) void this.loadOne(id);
        else this.onStatusChange(this.statusFilter());
    }

    /** On the server: the page holds the latest 50, and a filter is over all of them. */
    onStatusChange(status: string): void {
        this.statusFilter.set(status);
        this.store.getAll({
            limitCount: this.store.limit(),
            currentPageNumber: 0,
            previousPageNumber: -1,
            whereConditions: status ? [{ field: 'status', operator: '==', value: status }] : [],
        });
    }
}
