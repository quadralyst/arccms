import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, Injector, runInInjectionContext, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { Firestore, collection, query, where, getCountFromServer } from '@angular/fire/firestore';
import { RouterLink } from '@angular/router';
import { environment } from '../../../../environments/environment';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { AnalyticsConnectionStatusService } from '../../../../shared/services/analytics-connection-status.service';
import { GoogleOAuthService } from '../../../../shared/services/google-oauth.service';
import { AnalyticsStore } from './analytics.store';
import { ContentTypesStore } from '../contents/content-types/content-types.store';
import { DraftContentsService } from '../contents/draft-content-store/draft-contents.service';
import { MediaManagerService } from '../(media)/media-manager.service';
import { WaitlistAdminStore } from '../(waitlists)/waitlist.store';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AudienceService } from '../(audience)/audience.service';
import { UserService } from '../users/user.service';
import { roleGuard } from '../../../guards/role.guard';
import { PWA } from '../../../core/pwa/pwa.service';
import { isOn } from '../../../core/features/features';
import { AnalyticsTrackingStatusComponent } from '../../../core/analytics/analytics-status.component';
import { PwaStatsService } from '../../../core/pwa/pwa-stats.service';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { SetupPanelComponent } from '../../../core/setup/setup-panel.component';
import { SetupStatusService } from '../../../core/setup/setup-status.service';

export const routeMeta: RouteMeta = {
  title: 'Dashboard',
  canActivate: [roleGuard],
  data: { allowedRoles: ['admin'] },
};

@Component({
  selector: 'arc-dashboard',
  standalone: true,
  imports: [LoaderComponent, CommonModule, RouterLink, PageHeaderComponent, TranslocoPipe, AnalyticsTrackingStatusComponent, SetupPanelComponent],
  templateUrl: './dashboard.html',
  styleUrls: ['./dashboard.scss'],
})
export default class DashboardComponent extends BaseComponent {
  // Auto-refresh throttle: skip if last sync was less than 5 minutes ago
  private static readonly REFRESH_THROTTLE_MS = 5 * 60 * 1000;

  // Analytics
  analyticsStore = inject(AnalyticsStore);
  analyticsData = computed(() => this.analyticsStore.items());

  // Google Analytics OAuth
  analyticsConnectionStatus = inject(AnalyticsConnectionStatusService);
  private googleOAuthService = inject(GoogleOAuthService);
  isRefreshing = signal(false);
 
  // True only when the cached analytics data belongs to the currently configured GA property.
  // Prevents showing stale data from a previously connected property while a refresh is in flight.
  isAnalyticsDataCurrent = computed(() => {
    if (this.analyticsConnectionStatus.isLoading()) return false;

    const data = this.analyticsStore.items();
    if (!data?.length || !data[0]?.metrics?.length) return false;

    const configuredPropertyId = this.analyticsConnectionStatus.propertyId();
    if (!configuredPropertyId) return false;

    const cachedPropertyId = (data[0] as any).propertyId;
    // Data without a stored propertyId cannot be verified — show skeleton instead of stale data
    if (!cachedPropertyId) return false;

    return cachedPropertyId === configuredPropertyId;
  });

  // Content & Media - using services for efficient count queries
  contentTypesStore = inject(ContentTypesStore);
  contentsService = inject(DraftContentsService);
  mediaService = inject(MediaManagerService);

  // Growth & Leads - using services for efficient count queries
  waitlistAdminStore = inject(WaitlistAdminStore);
  userService = inject(UserService);
  private audienceService = inject(AudienceService);
  private destroyRef = inject(DestroyRef);
  private firestore = inject(Firestore);
  private injector = inject(Injector);

  /** Finish setting up: the outside services still to connect, read each time the dashboard opens. */
  readonly setupStatus = inject(SetupStatusService);
  /** The app may turn the panel off (feature `setup-panel`): then it, and its folded button, never show. */
  readonly setupPanelOn = isOn('setup-panel');
  readonly showSetup = computed(() => this.setupPanelOn && this.setupStatus.loaded() && this.setupStatus.rows().length > 0);
  /** The open panel takes a right-hand column; folded, it is a small button above the cards. */
  readonly setupColumn = computed(() => this.showSetup() && !this.setupStatus.collapsed());
  /** The panel's Google Analytics row, while it shows. */
  private readonly analyticsRow = computed(() => (this.showSetup() ? this.setupStatus.rows().find((r) => r.item.id === 'analytics') : undefined));
  /** The panel already asks to connect Google Analytics, so its numbers section shrinks to one line rather than a second Set up button. */
  readonly analyticsInSetup = computed(() => !!this.analyticsRow() && !this.analyticsRow()!.need.warning);
  /** The panel already warns that nobody is tracked, so the same warning is not repeated above the numbers. */
  readonly trackingWarningInSetup = computed(() => !!this.analyticsRow()?.need.warning);

  // App installs (docs/features/pwa.html), when this install's PWA is on
  readonly pwaEnabled = PWA.enabled;

  // Sections follow the features this app has (specs/feature-flags-spec.md).
  readonly contentOn = isOn('content');
  readonly formsOn = isOn('forms');
  readonly audienceOn = isOn('audience');
  /** Google Analytics: the numbers section, its header buttons and the auto-refresh. */
  readonly analyticsOn = isOn('analytics');
  /** Where "View all" in Growth & Leads goes: the richest list this app has. */
  readonly growthLink = this.formsOn ? '/admin/waitlists' : this.audienceOn ? '/admin/contacts' : '/admin/users';
  pwaStats = inject(PwaStatsService);

  // Content types list (need actual items for names/icons)
  contentTypes = computed(() => this.contentTypesStore.items());

  // Content type names as comma-separated string (for template display)
  contentTypeNames = computed(() => {
    const types = this.contentTypesStore.items();
    return types?.map(ct => ct.name).join(', ') || '';
  });

  // Media count (using efficient server-side count)
  mediaCount = signal(0);

  // Content counts per type (will be populated after loading)
  contentCounts = signal<Record<string, { total: number; published: number; draft: number }>>({});
  /**
   * Content types whose published count really arrived. A failed count is not
   * an answer, so a read that fails never makes an established site look new.
   */
  private publishedKnown = signal<ReadonlySet<string>>(new Set());

  /**
   * A new install: the content feature is on and nothing is live yet (no content
   * type, or every type counted with nothing published). Setup writes the
   * standard pages as drafts, so drafts alone still count as a new install. The
   * dashboard then opens with one clear first step above everything else.
   */
  firstRun = computed(() => {
    if (!this.contentOn) return false;
    // Trust the type list only once the store has really answered: a failed
    // read also leaves it empty.
    if (this.contentTypesStore.isLoading() || !this.contentTypesStore.isSuccess()) return false;
    const types = this.contentTypesStore.items() ?? [];
    if (!types.length) return true;
    const known = this.publishedKnown();
    if (!types.every((t) => known.has(t.slug))) return false;
    const counts = this.contentCounts();
    return types.every((t) => (counts[t.slug]?.published ?? 0) === 0);
  });

  /** The standard pages type, else the first type: where the first page waits as a draft. */
  private firstPageType = computed(() => {
    const types = this.contentTypesStore.items() ?? [];
    return types.find((t) => t.standard === 'pages') ?? types[0];
  });

  /** The first step's button: that type's entries, or the types page (Add standard pages) when there is none. */
  firstPageLink = computed(() => {
    const type = this.firstPageType();
    return type ? ['/admin/contents', type.slug] : ['/admin/contents/content-types'];
  });

  /** Whether there is a type to open, which decides the first step's words. */
  hasFirstPageType = computed(() => !!this.firstPageType());

  // Growth & Leads counts
  totalWaitlistCount = signal(0);
  last7DaysWaitlistCount = signal(0);
  totalUsersCount = signal(0);
  verifiedUsersCount = signal(0);

  // Recent data for tables
  recentWaitlistSignups = signal<any[]>([]);
  recentActivity = signal<any[]>([]);

  // Waitlists list for Growth & Leads cards
  waitlists = computed(() => this.waitlistAdminStore.items());

  // Per-waitlist user counts (queried from subcollections)
  waitlistCounts = signal<Record<string, { total: number; thisWeek: number }>>({});
  private waitlistCountsLoaded = false;

  // Track if content counts have been loaded
  private countsLoaded = false;
  // Track if auto-refresh has already been triggered this visit
  private autoRefreshTriggered = false;

  constructor() {
    super();

    // Use effect to reactively load counts and recent activity when content types become available
    effect(() => {
      const types = this.contentTypesStore.items();
      if (types?.length && !this.countsLoaded) {
        this.countsLoaded = true;
        this.fetchContentCountsForTypes(types);
        this.loadRecentActivity();
      }
    });

    // Reactively load per-waitlist user counts when waitlists become available
    effect(() => {
      const wls = this.waitlistAdminStore.items();
      if (wls?.length && !this.waitlistCountsLoaded) {
        this.waitlistCountsLoaded = true;
        this.loadPerWaitlistCounts(wls);
      }
    });

    // Reactively auto-refresh analytics when connection status becomes available
    effect(() => {
      if (!this.analyticsOn) return;
      const connected = this.analyticsConnectionStatus.isConnected();
      const loading = this.analyticsConnectionStatus.isLoading();
      if (loading || this.autoRefreshTriggered) return;
      this.autoRefreshTriggered = true;

      if (connected) {
        const lastSync = this.analyticsConnectionStatus.lastSyncDate();
        const lastSyncMs = lastSync?.seconds ? lastSync.seconds * 1000 : 0;
        const elapsed = Date.now() - lastSyncMs;
        if (elapsed >= DashboardComponent.REFRESH_THROTTLE_MS) {
          this.refreshAnalytics();
        }
      }
    });
  }

  ngOnInit(): void {
    if (this.analyticsOn) this.subscribeToData(this.analyticsStore);
    // Every content type, through the store's own no-limit default. The
    // BaseComponent helper pages at ten, which silently dropped the oldest
    // types from the cards and the "Managing N content types" line on a
    // site with more than ten (the same bug the public pages had).
    // Each read feeds a section of its feature, so a feature that is off costs none.
    // Every type, first page, no filter: the content types page may have left its
    // status filter on the shared store. limitCount 0 is "no limit" (DbService.getAll).
    if (this.contentOn) this.contentTypesStore.getAll({ whereConditions: [], limitCount: 0, currentPageNumber: 0, previousPageNumber: 0 });
    if (this.formsOn) this.waitlistAdminStore.subscribe();
    this.loadMediaCount();
    this.loadGrowthAndLeadsCounts();
    if (this.formsOn) this.loadRecentWaitlistSignups();
    if (this.pwaEnabled) void this.pwaStats.load();
    if (this.setupPanelOn) void this.setupStatus.load();
    // Auto-refresh is handled reactively by the effect in the constructor
  }

  /**
   * Load actual user counts per waitlist from subcollections
   */
  private async loadPerWaitlistCounts(waitlists: any[]): Promise<void> {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const counts: Record<string, { total: number; thisWeek: number }> = {};

    for (const wl of waitlists) {
      const usersRef = runInInjectionContext(this.injector, () => collection(this.firestore, `Waitlists/${wl.id}/users`));

      try {
        // Total users in this waitlist
        const totalSnap = await runInInjectionContext(this.injector, () => getCountFromServer(usersRef));
        const total = totalSnap.data().count;

        // Users signed up in last 7 days
        const weekQuery = runInInjectionContext(this.injector, () => query(usersRef, where('signupTimestamp', '>=', sevenDaysAgo)));
        const weekSnap = await runInInjectionContext(this.injector, () => getCountFromServer(weekQuery));
        const thisWeek = weekSnap.data().count;

        counts[wl.id] = { total, thisWeek };
        this.waitlistCounts.set({ ...counts });
      } catch (err) {
        console.error(`Error loading counts for waitlist ${wl.id}:`, err);
        counts[wl.id] = { total: 0, thisWeek: 0 };
        this.waitlistCounts.set({ ...counts });
      }
    }
  }

  getWaitlistCount(waitlistId: string): { total: number; thisWeek: number } {
    return this.waitlistCounts()[waitlistId] || { total: 0, thisWeek: 0 };
  }

  private fetchContentCountsForTypes(types: any[]): void {
    const counts: Record<string, { total: number; published: number; draft: number }> = {};

    types.forEach((contentType) => {
      const slug = contentType.slug;

      // Get total count — query the per-type collection (arc_{slug}_drafts) via collectionSuffix
      this.contentsService.getCollectionTotalCount({
        limitCount: 0,
        currentPageNumber: 0,
        previousPageNumber: 0
      }, slug).subscribe((total) => {
        if (!counts[slug]) {
          counts[slug] = { total: 0, published: 0, draft: 0 };
        }
        counts[slug].total = total;
        counts[slug].draft = Math.max(0, total - counts[slug].published);
        this.contentCounts.set({ ...counts });
      });

      // Published count, read here so a failed read is told apart from "none published".
      this.countPublished(slug).then((published) => {
        if (!counts[slug]) {
          counts[slug] = { total: 0, published: 0, draft: 0 };
        }
        counts[slug].published = published;
        counts[slug].draft = Math.max(0, counts[slug].total - published);
        this.contentCounts.set({ ...counts });
        this.publishedKnown.update((known) => new Set([...known, slug]));
      }).catch((err) => {
        console.error(`Counting published entries of ${slug} failed:`, err);
      });
    });
  }

  /** Published entries of one type (the per-type collection, so no type filter). Rejects when the read fails. */
  protected async countPublished(slug: string): Promise<number> {
    const ref = this.contentsService.getCollectionRef(slug);
    const published = runInInjectionContext(this.injector, () => query(ref, where('status', '==', 'publish')));
    const snap = await runInInjectionContext(this.injector, () => getCountFromServer(published));
    return snap.data().count;
  }

  getContentCount(slug: string): { total: number; published: number; draft: number } {
    return this.contentCounts()[slug] || { total: 0, published: 0, draft: 0 };
  }

  /**
   * Load media count using efficient server-side count
   */
  private loadMediaCount(): void {
    this.mediaService.getCollectionTotalCount({
      limitCount: 0,
      currentPageNumber: 0,
      previousPageNumber: 0
    }).subscribe((count) => {
      this.mediaCount.set(count);
    });
  }

  /**
   * Load Growth & Leads counts using efficient server-side queries
   */
  private loadGrowthAndLeadsCounts(): void {
    // Total users: every app has them.
    this.userService.getCollectionTotalCount({
      limitCount: 0,
      currentPageNumber: 0,
      previousPageNumber: 0
    }).subscribe((count) => {
      this.totalUsersCount.set(count);
    });

    if (!this.audienceOn) return;
    // U4: these read the unified `Contacts` audience rather than `WaitlistedUsers`,
    // which U6 retires. Contacts exist from the moment of signup (U2), so the
    // totals now include people mid-funnel who have not verified yet — which is
    // what "signups" always meant here.
    void this.audienceService.countContacts().then((c) => this.totalWaitlistCount.set(c));

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    void this.audienceService.countContactsSince(sevenDaysAgo).then((c) => this.last7DaysWaitlistCount.set(c));

    // "Verified" is now "mailable": U2 promotes a contact to `subscribed` exactly
    // when they confirm their address.
    void this.audienceService.countContactsByConsent('subscribed').then((c) => this.verifiedUsersCount.set(c));
  }

  /**
   * Maps metric titles to their icon and color classes
   */
  private metricStyleMap: Record<string, { color: string; icon: string }> = {
    'Users': { color: 'green', icon: 'fas fa-user' },
    'New Users': { color: 'teal', icon: 'fas fa-user-plus' },
    'Sessions': { color: 'blue', icon: 'fas fa-users' },
    'Bounce Rate': { color: 'red', icon: 'fas fa-percentage' },
    'Avg. Duration': { color: 'navy', icon: 'fas fa-clock' },
    'Pages/Session': { color: 'navy', icon: 'fas fa-layer-group' },
    'Pageviews': { color: 'orange', icon: 'fas fa-eye' },
    'Event Count': { color: 'blue', icon: 'fas fa-bolt' },
    'Engaged Sessions': { color: 'green', icon: 'fas fa-heart' },
  };

  // Color palette for content type cards
  private contentTypeColors = ['blue', 'navy', 'orange', 'teal', 'red', 'green'];

  getMetricColor(title: string): string {
    return this.metricStyleMap[title]?.color || 'blue';
  }

  /** The server names the Google Analytics numbers and panels in English; these have keys. */
  private metricTitleKeys: Record<string, string> = {
    'Users': 'users', 'New Users': 'new_users', 'Sessions': 'sessions', 'Bounce Rate': 'bounce_rate',
    'Avg. Duration': 'avg_duration', 'Pages/Session': 'pages_per_session', 'Pageviews': 'pageviews',
    'Event Count': 'event_count', 'Engaged Sessions': 'engaged_sessions',
    'Top Pages': 'top_pages', 'Traffic Sources': 'traffic_sources', 'Devices': 'devices',
    'Top Countries': 'top_countries', 'AI assistants': 'ai_assistants',
  };

  /** A Google Analytics number or panel title in the admin's language. */
  metricTitle(title: string): string {
    const key = this.metricTitleKeys[title];
    return key ? this.transloco.translate(`admin.dashboard.metric.${key}`) : title;
  }

  /** The form a recent sign-up came through, by name. */
  formName(waitlistId: string | undefined): string {
    if (!waitlistId) return this.t('admin.dashboard.no_form');
    return this.waitlists().find((w) => w.id === waitlistId)?.name || waitlistId;
  }

  getContentTypeColor(index: number): string {
    return this.contentTypeColors[index % this.contentTypeColors.length];
  }

  /**
   * Load recent waitlist signups (last 7, ordered by signupTimestamp desc)
   */
  private loadRecentWaitlistSignups(): void {
    // Contacts, newest first (U4) — same list, sourced from the audience layer.
    this.audienceService.getRecentContacts(7)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((contacts) => this.recentWaitlistSignups.set(contacts as any[]));
  }

  /**
   * Load recent activity (last 5 content items, ordered by modifiedAt desc)
   */
  private loadRecentActivity(): void {
    const types = this.contentTypesStore.items();
    if (!types.length) return;

    const allItems: any[] = [];
    let completed = 0;

    const finalizeIfDone = () => {
      if (completed === types.length) {
        allItems.sort((a, b) => {
          const dateA = a.modifiedAt?.toDate?.() ? a.modifiedAt.toDate() : new Date(a.modifiedAt || 0);
          const dateB = b.modifiedAt?.toDate?.() ? b.modifiedAt.toDate() : new Date(b.modifiedAt || 0);
          return dateB.getTime() - dateA.getTime();
        });
        this.recentActivity.set(allItems.slice(0, 5));
      }
    };

    types.forEach((contentType) => {
      this.contentsService.getAll({
        orderByField: 'modifiedAt',
        orderByDirection: 'desc',
        limitCount: 5,
        currentPageNumber: 0,
        previousPageNumber: 0
      }, contentType.slug).subscribe({
        next: (result) => {
          // Tag each item with its content type info
          const tagged = (result.collectionData || []).map((item: any) => ({
            ...item,
            _contentTypeName: contentType.singularName || contentType.name,
            _contentTypeSlug: contentType.slug,
            _contentTypeIcon: contentType.icon || 'bi bi-file-text',
          }));
          allItems.push(...tagged);
          completed++;
          finalizeIfDone();
        },
        error: () => {
          completed++;
          finalizeIfDone();
        }
      });
    });
  }

  /**
   * Get source badge class based on source type
   */
  getSourceBadgeClass(source: string | undefined): string {
    if (!source) return 'bg-secondary';
    const sourceLower = source.toLowerCase();
    if (sourceLower.includes('referral')) return 'bg-success';
    if (sourceLower.includes('product hunt')) return 'bg-primary';
    if (sourceLower.includes('google')) return 'bg-info';
    if (sourceLower.includes('twitter') || sourceLower.includes('x')) return 'bg-warning text-dark';
    return 'bg-secondary';
  }

  /**
   * Get time ago string from date
   */
  getTimeAgo(date: any): string {
    if (!date) return '';

    // Handle different Firestore timestamp formats
    let dateObj: Date;
    if (date?.toDate && typeof date.toDate === 'function') {
      dateObj = date.toDate();
    } else if (date?.seconds) {
      dateObj = new Date(date.seconds * 1000);
    } else if (date instanceof Date) {
      dateObj = date;
    } else {
      dateObj = new Date(date);
    }

    // Check for invalid date
    if (isNaN(dateObj.getTime())) {
      return '';
    }

    const now = new Date();
    const diffMs = now.getTime() - dateObj.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 60) return this.t('admin.dashboard.ago_minutes', { count: diffMins });
    if (diffHours < 24) return this.t('admin.dashboard.ago_hours', { count: diffHours });
    if (diffDays < 7) return this.t('admin.dashboard.ago_days', { count: diffDays });
    return dateObj.toLocaleDateString(this.locale());
  }

  /**
   * Get status badge class
   */
  getStatusBadgeClass(status: string): string {
    return status === 'publish' ? 'bg-success' : 'bg-warning text-dark';
  }

  /**
   * Standard fields to exclude when finding the first custom formData field
   */
  private standardFormFields = ['email', 'firstName', 'lastName', 'name'];

  /**
   * Get the first non-standard field name from the first signup's formData
   */
  getFormFieldColumnName(): string {
    const signups = this.recentWaitlistSignups();
    if (!signups?.length) return this.t('admin.dashboard.col_details');

    for (const signup of signups) {
      if (signup.formData) {
        const customField = Object.keys(signup.formData).find(
          key => !this.standardFormFields.includes(key) && signup.formData[key]
        );
        if (customField) {
          // Capitalize first letter
          return customField.charAt(0).toUpperCase() + customField.slice(1);
        }
      }
    }
    return this.t('admin.dashboard.col_details');
  }

  /**
   * Get the first non-standard field value from a signup's formData
   */
  getFirstFormFieldValue(signup: any): string {
    if (!signup?.formData) return '';

    const customField = Object.keys(signup.formData).find(
      key => !this.standardFormFields.includes(key) && signup.formData[key]
    );
    return customField ? signup.formData[customField] : '';
  }

  /**
   * Format a date as "Mon d, yyyy" for the date-range badge, handling Firestore timestamps.
   */
  formatShortDate(date: any): string {
    if (!date) return '';
    let d: Date;
    if (date?.toDate && typeof date.toDate === 'function') {
      d = date.toDate();
    } else if (date?.seconds) {
      d = new Date(date.seconds * 1000);
    } else if (date instanceof Date) {
      d = date;
    } else {
      d = new Date(date);
    }
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(this.locale(), { month: 'short', day: 'numeric', year: 'numeric' });
  }

  /**
   * Format date for display, handling Firestore timestamps
   */
  override formatDate(date: any): string {
    if (!date) return '';

    // Handle different Firestore timestamp formats
    let dateObj: Date;
    if (date?.toDate && typeof date.toDate === 'function') {
      // Firestore Timestamp with toDate() method
      dateObj = date.toDate();
    } else if (date?.seconds) {
      // Firestore Timestamp serialized as {seconds, nanoseconds}
      dateObj = new Date(date.seconds * 1000);
    } else if (date instanceof Date) {
      dateObj = date;
    } else {
      dateObj = new Date(date);
    }

    // Check for invalid date
    if (isNaN(dateObj.getTime())) {
      return '';
    }

    return dateObj.toLocaleDateString(this.locale(), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    });
  }

  /** Dates follow the admin's language (English stays en-US, as before). */
  private locale(): string {
    const lang = this.transloco.getActiveLang();
    return !lang || lang === 'en' ? 'en-US' : lang;
  }

  // ── Google Analytics OAuth ──

  getGa4Url(): string {
    const projectId = environment.firebaseConfig.projectId;
    return `https://console.firebase.google.com/u/0/project/${projectId}/analytics/`;
  }

  async refreshAnalytics(): Promise<void> {
    if (!this.analyticsConnectionStatus.isConnected() || this.isRefreshing()) return;
    this.isRefreshing.set(true);
    try {
      await this.googleOAuthService.refreshAnalyticsData();
    } catch (error: any) {
      // The server's reason stays in the console; the admin gets a plain sentence.
      console.error('Refresh analytics error:', error);
      this.notify.error('admin.dashboard.refresh_failed');
    } finally {
      this.isRefreshing.set(false);
    }
  }

}

