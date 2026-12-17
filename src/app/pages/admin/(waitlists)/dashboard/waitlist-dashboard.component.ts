import { CommonModule } from '@angular/common';
import { Component, OnInit, Injector, inject, runInInjectionContext, signal, computed } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Firestore, collection, getDocs, orderBy, query, doc, getDoc, getCountFromServer, updateDoc } from '@angular/fire/firestore';
import { WaitlistEditDrawerComponent, WaitlistEditInput, WaitlistFormData } from '../edit-drawer/waitlist-edit-drawer.component';
import { PageHeaderComponent } from '../../../../../shared/components/page-header/page-header.component';
import { NotifyService } from '../../../../../shared/services/notify.service';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { toSignal } from '@angular/core/rxjs-interop';
import { formatDuration } from '../../../../core/visit/visit-detail-rows';

interface WaitlistUser {
    id: string;
    email: string;
    firstName: string;
    emailVerified: boolean;
    isConfirmed: boolean;
    signupTimestamp: any;
    source?: string;
    signupMetadata?: {
        utmSource?: string;
        deviceType?: string;
        timeOnPageMs?: number;
        totalTimeOnPageMs?: number;
        visitCount?: number;
        isReturnVisitor?: boolean;
    };
}

interface WaitlistInfo {
    id: string;
    name: string;
    slug: string;
    description?: string;
    coverImage?: string;
    isActive: boolean;
    disabledMessage?: string;
    totalSignups: number;
    defaultTagId?: string;
}

@Component({
    selector: 'arc-waitlist-dashboard',
    templateUrl: './waitlist-dashboard.component.html',
    styleUrls: ['./waitlist-dashboard.component.scss'],
    standalone: true,
    imports: [CommonModule, RouterLink, WaitlistEditDrawerComponent, PageHeaderComponent, TranslocoPipe],
})
export default class WaitlistDashboardComponent implements OnInit {
    private route = inject(ActivatedRoute);
    private firestore = inject(Firestore);
    private injector = inject(Injector);
    private notify = inject(NotifyService);
    private transloco = inject(TranslocoService);
    /** The admin language, so the computed labels below follow a change of it. */
    private lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

    waitlistId = signal('');
    waitlist = signal<WaitlistInfo | null>(null);
    users = signal<WaitlistUser[]>([]);
    loading = signal(true);

    // Settings drawer
    isDrawerOpen = signal(false);

    // Key Metrics
    totalCount = signal(0);
    verifiedCount = computed(() => this.users().filter(u => u.isConfirmed).length);
    pendingCount = computed(() => this.totalCount() - this.verifiedCount());

    // Growth Insights
    signupsThisWeek = computed(() => {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        return this.users().filter(u => {
            const date = this.toDate(u.signupTimestamp);
            return date && date >= sevenDaysAgo;
        }).length;
    });

    verificationRate = computed(() => {
        const total = this.totalCount();
        if (total === 0) return 0;
        return Math.round((this.verifiedCount() / total) * 100);
    });

    // Source Breakdown
    sourceBreakdown = computed(() => {
        this.lang();
        const direct = this.transloco.translate('admin.forms.dash.direct');
        const sources: Record<string, number> = {};
        this.users().forEach(u => {
            const source = u.signupMetadata?.utmSource || u.source || direct;
            sources[source] = (sources[source] || 0) + 1;
        });
        const total = this.users().length || 1;
        return Object.entries(sources)
            .map(([name, count]) => ({ name, count, percent: Math.round((count / total) * 100) }))
            .sort((a, b) => b.count - a.count);
    });

    // Device Breakdown
    deviceBreakdown = computed(() => {
        this.lang();
        const unknown = this.transloco.translate('admin.forms.detail.unknown');
        const devices: Record<string, number> = {};
        this.users().forEach(u => {
            const device = u.signupMetadata?.deviceType;
            const label = device ? device.charAt(0).toUpperCase() + device.slice(1) : unknown;
            devices[label] = (devices[label] || 0) + 1;
        });
        const total = this.users().length || 1;
        return Object.entries(devices)
            .map(([name, count]) => ({ name, count, percent: Math.round((count / total) * 100) }))
            .sort((a, b) => b.count - a.count);
    });

    // Avg Return Visits (average visitCount across users with data)
    avgReturnVisits = computed(() => {
        const usersWithData = this.users().filter(u => u.signupMetadata?.visitCount != null);
        if (usersWithData.length === 0) return '-';
        const total = usersWithData.reduce((sum, u) => sum + (u.signupMetadata!.visitCount || 0), 0);
        return (total / usersWithData.length).toFixed(1);
    });

    // Average time on the site before signing up (totalTimeOnPageMs, which visit details
    // count on every page), or on the form's page for a signup that has only that, written
    // as the visit details panel writes it: 1h 5m, 4m 10s, 12s.
    avgTimeOnPage = computed(() => {
        const timeOf = (u: WaitlistUser) => u.signupMetadata?.totalTimeOnPageMs ?? u.signupMetadata?.timeOnPageMs;
        const usersWithData = this.users().filter(u => timeOf(u) != null);
        if (usersWithData.length === 0) return '-';
        const totalMs = usersWithData.reduce((sum, u) => sum + (timeOf(u) || 0), 0);
        return formatDuration(totalMs / usersWithData.length);
    });

    // Recent Signups
    recentSignups = computed(() => this.users().slice(0, 10));

    ngOnInit(): void {
        this.route.paramMap.subscribe(params => {
            const id = params.get('waitlistId');
            if (id && id !== this.waitlistId()) {
                this.waitlistId.set(id);
                this.loadWaitlistInfo(id);
                this.loadUsers(id);
            }
        });
    }

    private async loadWaitlistInfo(waitlistId: string): Promise<void> {
        try {
            const waitlistRef = runInInjectionContext(this.injector, () => doc(this.firestore, 'Waitlists', waitlistId));
            const snap = await runInInjectionContext(this.injector, () => getDoc(waitlistRef));
            if (snap.exists()) {
                const data = snap.data();
                this.waitlist.set({
                    id: snap.id,
                    name: data['name'] || '',
                    slug: data['slug'] || '',
                    description: data['description'] || '',
                    coverImage: data['coverImage'] || '',
                    isActive: data['isActive'] ?? true,
                    disabledMessage: data['disabledMessage'] || '',
                    totalSignups: data['totalSignups'] || 0,
                    defaultTagId: data['defaultTagId'] || '',
                });
            }
        } catch (error) {
            console.error('Error loading waitlist info:', error);
        }
    }

    private async loadUsers(waitlistId: string): Promise<void> {
        this.loading.set(true);
        try {
            const usersRef = runInInjectionContext(this.injector, () => collection(this.firestore, `Waitlists/${waitlistId}/users`));
            const countSnap = await runInInjectionContext(this.injector, () => getCountFromServer(usersRef));
            this.totalCount.set(countSnap.data().count);

            const q = runInInjectionContext(this.injector, () => query(usersRef, orderBy('signupTimestamp', 'desc')));
            const snapshot = await runInInjectionContext(this.injector, () => getDocs(q));
            const usersList: WaitlistUser[] = [];
            snapshot.forEach((d) => {
                usersList.push({ id: d.id, ...d.data() } as WaitlistUser);
            });
            this.users.set(usersList);
        } catch (error) {
            console.error('Error loading users:', error);
            this.notify.error('admin.forms.dash.load_failed');
        } finally {
            this.loading.set(false);
        }
    }

    // Settings drawer
    openSettings(): void {
        this.isDrawerOpen.set(true);
    }

    closeDrawer(): void {
        this.isDrawerOpen.set(false);
    }

    async onDrawerSaved(formData: WaitlistFormData): Promise<void> {
        try {
            const docRef = doc(this.firestore, 'Waitlists', this.waitlistId());
            await updateDoc(docRef, { ...formData, updatedAt: new Date() });
            // Refresh local state
            this.waitlist.update(w => w ? { ...w, ...formData } : w);
            this.closeDrawer();
            this.notify.success('admin.forms.saved');
        } catch (error) {
            console.error('Saving the form failed:', error);
            this.notify.error('admin.forms.save_failed');
        }
    }

    getTimeAgo(date: any): string {
        const dateObj = this.toDate(date);
        if (!dateObj || isNaN(dateObj.getTime())) return '';

        const now = new Date();
        const diffMs = now.getTime() - dateObj.getTime();
        const diffMins = Math.floor(diffMs / 60000);
        const diffHours = Math.floor(diffMs / 3600000);
        const diffDays = Math.floor(diffMs / 86400000);

        if (diffMins < 60) return this.transloco.translate('admin.forms.dash.minutes_ago', { count: diffMins });
        if (diffHours < 24) return this.transloco.translate('admin.forms.dash.hours_ago', { count: diffHours });
        if (diffDays < 7) return this.transloco.translate('admin.forms.dash.days_ago', { count: diffDays });
        return dateObj.toLocaleDateString(this.transloco.getActiveLang());
    }

    private toDate(date: any): Date | null {
        if (!date) return null;
        if (date?.toDate && typeof date.toDate === 'function') return date.toDate();
        if (date?.seconds) return new Date(date.seconds * 1000);
        if (date instanceof Date) return date;
        return new Date(date);
    }

    exportUsers(): void {
        const t = (key: string) => this.transloco.translate(key);
        const headers = [t('admin.forms.signups.csv.name'), t('admin.forms.signups.csv.email'), t('common.table.status'), t('admin.forms.signups.col.signed_up')];
        const rows = this.users().map(u => [
            u.firstName,
            u.email,
            t(u.emailVerified ? 'admin.forms.status.verified' : (u.isConfirmed ? 'admin.forms.status.confirmed' : 'admin.forms.status.pending')),
            this.toDate(u.signupTimestamp)?.toISOString() || '',
        ]);
        const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const csv = [headers, ...rows].map(r => r.map(cell).join(',')).join('\n');

        const blob = new Blob([csv], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `form-${this.waitlistId()}-sign-ups.csv`;
        a.click();
        window.URL.revokeObjectURL(url);
    }

}
