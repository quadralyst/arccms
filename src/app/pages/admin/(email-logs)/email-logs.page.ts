import { CommonModule, DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, Injector, OnDestroy, OnInit, runInInjectionContext, signal, untracked, ViewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatPaginatorModule, PageEvent } from '@angular/material/paginator';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatDrawer, MatSidenavModule } from '@angular/material/sidenav';
import { MatSelectModule } from '@angular/material/select';
import { MatFormFieldModule } from '@angular/material/form-field';
import { ActivatedRoute, Router } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Firestore, collection, collectionData, doc, getDoc, query, where } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { followLandedPage } from '../../../../shared/services/generic-store.service';
import { statusBadgeClass, statusBadgeLabel } from '../../../../shared/utils/status-badge';
import { Subscription } from 'rxjs';
import { TranslocoPipe } from '@jsverse/transloco';
import { injectT } from '../../../core/i18n/inject-t';
import { isTranslationKey } from '../../../core/i18n/translatable.pipe';

import { ConfirmationPopupComponent } from '../../../../shared/components/confirmation-popup/confirmation-popup.component';
import { GlobalTableComponent, TableColumn } from '../../../../shared/components/global-table/global-table.component';
import { ToastService } from '../../../../shared/services/toast.service';

import { EmailLogStore } from './email-log.store';
import { IEmailLog, sentSubject } from './email-log.model';
import ViewEmailLogComponent from './(view-email-log)/view-email-log.component';
import { EmailHealthCardComponent } from '../../../../shared/components/email-health-card/email-health-card.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { arcCallable } from '../../../core/config/arc-functions';

interface ActiveBroadcast {
    id: string;
    subject: string;
    status: string;
    totalCount: number;
    sentCount: number;
    failedCount: number;
}

@Component({
    selector: 'arc-email-logs',
    standalone: true,
    imports: [
        CommonModule,
        MatSidenavModule,
        MatIconModule,
        MatButtonModule,
        MatPaginatorModule,
        MatProgressBarModule,
        MatDialogModule,
        MatSelectModule,
        MatFormFieldModule,
        GlobalTableComponent,
        ViewEmailLogComponent,
        EmailHealthCardComponent,
        PageHeaderComponent,
        TranslocoPipe,
    ],
    providers: [DatePipe],
    templateUrl: './email-logs.html',
    styleUrl: './email-logs.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
})
export default class EmailLogsComponent implements OnInit, OnDestroy {
    @ViewChild('drawer') drawer!: MatDrawer;

    emailLogStore = inject(EmailLogStore);
    private functions = inject(Functions);
    private firestore = inject(Firestore);
    private route = inject(ActivatedRoute);
    private router = inject(Router);
    private injector = inject(Injector);
    dialog = inject(MatDialog);
    sanitizer = inject(DomSanitizer);
    toastService = inject(ToastService);
    private readonly t = injectT();

    // State signals
    currentId = signal('');
    currentPage = signal(0);
    pageSize = signal(10);
    sortField = signal('createdAt');
    sortOrder = signal<'asc' | 'desc'>('desc');
    statusFilter = signal('');
    isPurging = signal(false);
    retentionDays = signal(60);

    /**
     * Set when the list did not load: the table says so and offers Retry. Kept here, not
     * read from the store's error, which the log drawer's own read also sets.
     */
    loadError = signal<string | boolean | null>(null);
    private awaitingList = false;

    // Active broadcast progress
    activeBroadcasts = signal<ActiveBroadcast[]>([]);
    private broadcastSub?: Subscription;

    allLogs = computed(() => this.emailLogStore.items() || []);

    // Table columns
    tableColumns: TableColumn[] = [];

    constructor() {
        // The page the list landed on, which a removed record can change.
        followLandedPage(this.emailLogStore.currentPageNumber, this.currentPage);

        // When a read of the list ends, whether it failed.
        effect(() => {
            const loading = this.emailLogStore.isLoading();
            const error = this.emailLogStore.error();
            untracked(() => this.noteListRead(loading, error));
        });

        // Initialize from URL query params (Fix 10: plain code instead of effect). A list opens on
        // its first page: a page in the middle cannot be reached without the ones before it (page-cursors.ts).
        const params = this.route.snapshot.queryParams;
        if (params['pageSize']) this.pageSize.set(+params['pageSize']);
        if (params['sortField']) this.sortField.set(params['sortField']);
        if (params['sortOrder']) this.sortOrder.set(params['sortOrder'] as 'asc' | 'desc');
        if (params['status']) this.statusFilter.set(params['status']);
    }

    ngOnInit(): void {
        this.initColumns();
        this.fetchData();
        this.subscribeToActiveBroadcasts();
        this.loadRetentionDays();
    }

    /** Load retention days from Settings/email.autoPurge (Fix 9) */
    private loadRetentionDays(): void {
        runInInjectionContext(this.injector, () => getDoc(doc(this.firestore, 'Settings', 'email'))).then((snap) => {
            const data = snap.data() as Record<string, any> | undefined;
            if (data?.['autoPurge']?.retentionDays) {
                this.retentionDays.set(data['autoPurge'].retentionDays);
            }
        }).catch((err) => {
            console.warn('Could not load retention settings:', err);
        });
    }

    ngOnDestroy(): void {
        this.broadcastSub?.unsubscribe();
    }

    /** Subscribe to active broadcasts for progress banner */
    private subscribeToActiveBroadcasts(): void {
        const q = runInInjectionContext(this.injector, () => {
            const broadcastsRef = collection(this.firestore, 'BroadcastEmails');
            return query(
                broadcastsRef,
                where('status', 'in', ['queued', 'processing', 'paused']),
            );
        });
        this.broadcastSub = runInInjectionContext(this.injector, () => collectionData(q, { idField: 'id' })).subscribe({
            next: (docs) => {
                const typedDocs = docs as Record<string, any>[];
                this.activeBroadcasts.set(
                    typedDocs.map((d) => ({
                        id: d['id'] as string,
                        subject: d['subject'] || this.t('admin.email_logs.no_subject'),
                        status: d['status'],
                        totalCount: d['totalCount'] || 0,
                        sentCount: d['sentCount'] || 0,
                        failedCount: d['failedCount'] || 0,
                    })),
                );
            },
            error: (err: unknown) => {
                console.error('Error subscribing to active broadcasts:', err);
            },
        });
    }

    /** Read the current page of logs. Retry calls it again after a failed read. */
    fetchData(): void {
        this.loadError.set(null);
        this.awaitingList = true;
        const whereConditions: any[] = [];

        if (this.statusFilter()) {
            whereConditions.push({
                field: 'status',
                operator: '==',
                value: this.statusFilter(),
            });
        }

        this.emailLogStore.getAll({
            limitCount: this.pageSize(),
            currentPageNumber: this.currentPage(),
            previousPageNumber: this.currentPage() - 1,
            orderByField: this.sortField(),
            orderByDirection: this.sortOrder(),
            whereConditions,
        });
    }

    /** Once the list's read ends, keep whether it failed. Later reads (the drawer's) change nothing. */
    noteListRead(loading: boolean, error: string): void {
        if (!this.awaitingList || loading) return;
        this.awaitingList = false;
        this.loadError.set(error ? true : null);
    }

    // Drawer
    openView(id: string): void {
        this.currentId.set(id);
        this.drawer?.open();
    }

    closeDrawer(): void {
        this.drawer?.close();
        this.currentId.set('');
    }

    // Pagination
    onPageChange(event: PageEvent): void {
        this.currentPage.set(event.pageIndex);
        this.pageSize.set(event.pageSize);
        this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { page: null, pageSize: event.pageSize },
            queryParamsHandling: 'merge',
        });
        this.fetchData();
    }

    // Sorting
    setSortField(field: string): void {
        if (this.sortField() === field) {
            this.sortOrder.set(this.sortOrder() === 'asc' ? 'desc' : 'asc');
        } else {
            this.sortField.set(field);
            this.sortOrder.set('asc');
        }
        this.currentPage.set(0);
        this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { sortField: this.sortField(), sortOrder: this.sortOrder() },
            queryParamsHandling: 'merge',
        });
        this.fetchData();
    }

    // Status filter
    onStatusFilterChange(value: string): void {
        this.statusFilter.set(value);
        this.currentPage.set(0);
        this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { status: value || null, page: null },
            queryParamsHandling: 'merge',
        });
        this.fetchData();
    }

    // Record count helpers
    getStartRecord(): number {
        const total = this.emailLogStore.totalRecords();
        if (total === 0) return 0;
        return this.currentPage() * this.pageSize() + 1;
    }

    getEndRecord(): number {
        const total = this.emailLogStore.totalRecords();
        const end = (this.currentPage() + 1) * this.pageSize();
        return Math.min(end, total);
    }

    // Purge old logs
    purgeOldLogs(): void {
        const days = this.retentionDays();
        const msg: SafeHtml = this.sanitizer.bypassSecurityTrustHtml(
            this.t('admin.email_logs.purge_confirm', { days }),
        );

        const dialogRef = this.dialog.open(ConfirmationPopupComponent, {
            width: '400px',
            data: {
                dialogType: 'Purge',
                titleKey: 'admin.email_logs.purge_title',
                dialogMessage: msg,
                btnText: this.t('admin.email_logs.purge'),
                panelType: 'warn',
            },
        });

        dialogRef.afterClosed().subscribe((result: boolean) => {
            if (result) {
                this.isPurging.set(true);
                const callable = arcCallable(this.functions, 'purgeEmailLogs');
                callable({ daysOld: days })
                    .then((res: any) => {
                        this.toastService.success(this.t('admin.email_logs.purged', { count: res.data.deletedCount, days }));
                        this.fetchData();
                    })
                    .catch((err) => {
                        console.error('Purging email logs failed:', err);
                        this.toastService.error(this.t('admin.email_logs.purge_failed'));
                    })
                    .finally(() => {
                        this.isPurging.set(false);
                    });
            }
        });
    }

    /** A log's status in the admin's language. */
    statusText(status?: string): string {
        if (!status) return this.t('admin.email_logs.status.pending');
        const key = `admin.email_logs.status.${status}`;
        return isTranslationKey(key) ? this.t(key) : statusBadgeLabel(status);
    }

    /** A running broadcast's status in the admin's language. */
    broadcastStatus(status: string): string {
        const key = `admin.broadcasts.status.${status}`;
        return isTranslationKey(key) ? this.t(key) : statusBadgeLabel(status);
    }

    // Cell click handler
    onCellClick(event: { key: string; row: any }): void {
        if (event.key === 'toEmail') {
            this.openView(event.row.id);
        }
    }

    initColumns(): void {
        this.tableColumns = [
            {
                key: 'index',
                header: '#',
                type: 'index',
            },
            {
                key: 'toEmail',
                header: 'admin.email_logs.col_recipient',
                clickable: true,
                classFn: () => 'fw-bold cursor-pointer text-primary',
            },
            {
                key: 'processedSubject',
                header: 'admin.email_logs.col_subject',
                type: 'text',
                transformFn: (row: IEmailLog) => sentSubject(row, this.t('admin.email_logs.no_subject'), this.t('admin.email_logs.not_sent_subject')),
            },
            {
                key: 'type',
                header: 'common.table.type',
                type: 'text',
                transformFn: (row: IEmailLog) =>
                    (row.type || '')
                        .replace(/_/g, ' ')
                        .replace(/\b\w/g, (c) => c.toUpperCase()),
            },
            {
                // A delivery status is not a boolean. This column used to collapse all
                // seven states into Success/Failed, and because the badge read the raw
                // field it showed a green "Success" for `skipped`: the exact status a
                // queueEmail gate writes when it deliberately withholds a message. The
                // health strip above the table counted those skips correctly, so the
                // two disagreed on the same page.
                key: 'status',
                header: 'common.table.status',
                type: 'badge',
                badgeConfig: { textFn: (row: IEmailLog) => this.statusText(row.status) },
                classFn: (row: IEmailLog) => statusBadgeClass(row.status),
            },
            {
                key: 'activeProvider',
                header: 'admin.email_logs.col_provider',
                type: 'text',
                transformFn: (row: IEmailLog) =>
                    (row.activeProvider || '').toUpperCase() || '-',
            },
            {
                key: 'createdAt',
                header: 'admin.email_logs.col_sent',
                type: 'date',
                sortable: true,
                dateFormat: 'MMM d, y HH:mm',
            },
            {
                key: 'isOpened',
                header: 'admin.email_logs.col_opened',
                type: 'badge',
                badgeConfig: { textFn: (row: IEmailLog) => this.t(row.isOpened ? 'common.yes' : 'common.no') },
                classFn: (row: IEmailLog) => (row.isOpened ? 'active' : 'inactive'),
            },
            {
                key: 'actions',
                header: '',
                type: 'actions',
                actions: [
                    {
                        action: 'view',
                        icon: 'fas fa-eye text-secondary',
                        label: 'common.actions.view',
                        class: 'view',
                        onAction: (row: IEmailLog) => this.openView(row.id),
                    },
                ],
            },
        ];
    }
}
