/**
 * Admin, Private files (docs/features/private-files.html, specs/private-files-spec.md): browse
 * the private Storage folder, view, download and delete a file, and read the record of every
 * view, download and delete. Admins only (the route guard here, the callables on the server).
 *
 * The browser never reads the folder: each view and download is a 15 minute link the server
 * hands out after recording it, and the page asks for a new one each time.
 */
import {
    ChangeDetectionStrategy, Component, computed, DOCUMENT, effect, HostListener, inject, OnDestroy, OnInit, signal, TemplateRef, untracked, viewChild,
    ViewContainerRef,
} from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { A11yModule } from '@angular/cdk/a11y';
import { Overlay, type OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatTabsModule } from '@angular/material/tabs';
import { TranslocoPipe } from '@jsverse/transloco';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../shared/services/notify.service';
import { escapeHtml } from '../../../../shared/utils/escape-html';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { injectT } from '../../../core/i18n/inject-t';
import { roleGuard } from '../../../guards/role.guard';
import {
    crumbs, fileSize, PrivateFilesService, refusalReason, signingSetupOf, viewerKind,
    type ActivityFilter, type AdminOption, type PrivateFileAction, type PrivateFileActivity, type PrivateFileEntry,
    type PrivateFolderEntry, type SigningSetupProblem, type ViewerKind,
} from './private-files.service';

export const routeMeta = {
    title: 'Private files',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.nav.private_files', allowedRoles: ['admin'] },
};

const ROOT = 'private';

/**
 * Whether a link is one the server makes for a private file: Cloud Storage's own address, or
 * the Storage emulator on this computer. Only such a link is shown in a frame.
 */
export function isStorageLink(url: string): boolean {
    return /^https:\/\/storage\.googleapis\.com\//.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url);
}

interface Viewing { name: string; path: string; url: string; kind: ViewerKind | null; frameUrl: SafeResourceUrl | null }

@Component({
    selector: 'arc-private-files',
    standalone: true,
    imports: [A11yModule, MatButtonModule, MatFormFieldModule, MatSelectModule, MatTabsModule, TranslocoPipe, PageHeaderComponent, LoaderComponent, ArcTimePipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    template: `
        <div class="content-area">
            <arc-page-header [title]="'admin.private_files.title' | transloco" [subtitle]="'admin.private_files.subtitle' | transloco"></arc-page-header>

            @if (setup(); as fix) {
                <div class="alert alert-warning pf-setup" role="alert">
                    <p class="mb-1"><strong>{{ 'admin.private_files.setup_title' | transloco }}</strong></p>
                    <p class="mb-2">
                        @if (fix.problem === 'api-disabled') {
                            {{ 'admin.private_files.setup_api_disabled' | transloco }}
                        } @else {
                            {{ 'admin.private_files.setup_token_creator' | transloco: { account: fix.serviceAccount || '' } }}
                        }
                    </p>
                    <p class="mb-1">{{ 'admin.private_files.setup_fix' | transloco }}</p>
                    <pre class="pf-command"><code>{{ fix.command }}</code></pre>
                    @if (fix.consoleUrl) {
                        <a [href]="fix.consoleUrl" target="_blank" rel="noopener">{{ 'admin.private_files.setup_console' | transloco }}</a>
                    }
                </div>
            }

            <mat-tab-group [selectedIndex]="tab()" (selectedIndexChange)="selectTab($event)" animationDuration="0ms">
                <mat-tab [label]="'admin.private_files.tab_files' | transloco">
                    <div class="pf-body">
                        <nav class="pf-path" [attr.aria-label]="'admin.private_files.path_label' | transloco">
                            <ol>
                                @for (crumb of path(); track crumb.path; let last = $last) {
                                    <li>
                                        @if (last) {
                                            <span aria-current="page">{{ crumb.name }}</span>
                                        } @else {
                                            <button type="button" class="pf-crumb" (click)="openFolder(crumb.path)">{{ crumb.name }}</button>
                                        }
                                    </li>
                                }
                            </ol>
                        </nav>

                        @if (listError() && !listing()) {
                            <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2" role="alert">
                                <span class="flex-grow-1">{{ listErrorKey() | transloco }}</span>
                                <button type="button" class="btn btn-sm btn-outline-danger" (click)="retryList()">{{ 'admin.private_files.retry' | transloco }}</button>
                            </div>
                        } @else if (!listing() && !folders().length && !files().length) {
                            <div class="pf-empty">
                                <i class="fa-solid fa-lock" aria-hidden="true"></i>
                                <p>{{ (folder() === root ? 'admin.private_files.empty_root' : 'admin.private_files.empty_folder') | transloco }}</p>
                            </div>
                        }

                        @if (folders().length || files().length) {
                            <div class="table-responsive">
                                <table class="table align-middle pf-table">
                                    <thead>
                                        <tr>
                                            <th scope="col">{{ 'admin.private_files.col_name' | transloco }}</th>
                                            <th scope="col" class="pf-hide-sm">{{ 'admin.private_files.col_type' | transloco }}</th>
                                            <th scope="col">{{ 'admin.private_files.col_size' | transloco }}</th>
                                            <th scope="col" class="pf-hide-sm">{{ 'admin.private_files.col_date' | transloco }}</th>
                                            <th scope="col" class="text-end"><span class="visually-hidden">{{ 'admin.private_files.col_actions' | transloco }}</span></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        @for (f of folders(); track f.path) {
                                            <tr>
                                                <td colspan="5">
                                                    <button type="button" class="pf-folder" (click)="openFolder(f.path)"
                                                        [attr.aria-label]="'admin.private_files.open_folder' | transloco: { name: f.name }">
                                                        <i class="fa-solid fa-folder" aria-hidden="true"></i> {{ f.name }}
                                                    </button>
                                                </td>
                                            </tr>
                                        }
                                        @for (file of files(); track file.path) {
                                            <tr>
                                                <td class="pf-name"><i class="fa-regular fa-file me-1" aria-hidden="true"></i>{{ file.name }}</td>
                                                <td class="pf-hide-sm text-muted">{{ file.contentType }}</td>
                                                <td class="text-nowrap">{{ size(file.size) }}</td>
                                                <td class="pf-hide-sm text-nowrap">{{ file.updated | arcTime: 'dateTime' }}</td>
                                                <td class="text-end">
                                                    @if (file.openable === false) {
                                                        <span class="pf-odd text-muted">{{ 'admin.private_files.odd_name' | transloco }}</span>
                                                    } @else {
                                                    <div class="pf-actions">
                                                        @if (canView(file)) {
                                                            <button mat-stroked-button type="button" (click)="view(file)" [disabled]="isBusy(file.path)"
                                                                [attr.aria-label]="'admin.private_files.view_name' | transloco: { name: file.name }">{{ 'admin.private_files.view' | transloco }}</button>
                                                        }
                                                        <button mat-stroked-button type="button" (click)="download(file)" [disabled]="isBusy(file.path)"
                                                            [attr.aria-label]="'admin.private_files.download_name' | transloco: { name: file.name }">{{ 'admin.private_files.download' | transloco }}</button>
                                                        <button mat-button color="warn" type="button" (click)="remove(file)" [disabled]="isBusy(file.path)"
                                                            [attr.aria-label]="'admin.private_files.delete_name' | transloco: { name: file.name }">{{ 'common.actions.delete' | transloco }}</button>
                                                    </div>
                                                    }
                                                </td>
                                            </tr>
                                        }
                                    </tbody>
                                </table>
                            </div>
                        }

                        @if (listing()) {
                            <arc-loader kind="block" [count]="2"></arc-loader>
                        } @else if (nextPage()) {
                            <button mat-stroked-button type="button" (click)="loadMore()">{{ 'admin.private_files.load_more' | transloco }}</button>
                        }
                    </div>
                </mat-tab>

                <mat-tab [label]="'admin.private_files.tab_activity' | transloco">
                    <div class="pf-body">
                        <p class="text-muted">{{ 'admin.private_files.activity_note' | transloco }}</p>
                        <div class="pf-filters">
                            <mat-form-field appearance="outline" subscriptSizing="dynamic">
                                <mat-label>{{ 'admin.private_files.filter_admin' | transloco }}</mat-label>
                                <mat-select [value]="filter().uid ?? ''" (selectionChange)="setFilter({ uid: $event.value || undefined })">
                                    <mat-option value="">{{ 'admin.private_files.all_admins' | transloco }}</mat-option>
                                    @for (a of admins(); track a.uid) {
                                        <mat-option [value]="a.uid">{{ a.label }}</mat-option>
                                    }
                                    @for (p of formerAdmins(); track p.uid) {
                                        <mat-option [value]="p.uid">{{ 'admin.private_files.former_admin' | transloco: { name: p.label } }}</mat-option>
                                    }
                                </mat-select>
                            </mat-form-field>
                            <mat-form-field appearance="outline" subscriptSizing="dynamic">
                                <mat-label>{{ 'admin.private_files.filter_action' | transloco }}</mat-label>
                                <mat-select [value]="filter().action ?? ''" (selectionChange)="setFilter({ action: $event.value || undefined })">
                                    <mat-option value="">{{ 'admin.private_files.all_actions' | transloco }}</mat-option>
                                    <mat-option value="view">{{ 'admin.private_files.action_view' | transloco }}</mat-option>
                                    <mat-option value="download">{{ 'admin.private_files.action_download' | transloco }}</mat-option>
                                    <mat-option value="delete">{{ 'admin.private_files.action_delete' | transloco }}</mat-option>
                                </mat-select>
                            </mat-form-field>
                        </div>

                        @if (activityError() && !activityLoading()) {
                            <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2" role="alert">
                                <span class="flex-grow-1">{{ 'admin.private_files.activity_failed' | transloco }}</span>
                                <button type="button" class="btn btn-sm btn-outline-danger" (click)="retryActivity()">{{ 'admin.private_files.retry' | transloco }}</button>
                            </div>
                        } @else if (!activityLoading() && activityLoaded() && !entries().length) {
                            <div class="pf-empty">
                                <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>
                                <p>{{ (filter().uid || filter().action ? 'admin.private_files.activity_empty_filtered' : 'admin.private_files.activity_empty') | transloco }}</p>
                            </div>
                        }

                        @if (entries().length) {
                            <div class="table-responsive">
                                <table class="table align-middle pf-table">
                                    <thead>
                                        <tr>
                                            <th scope="col">{{ 'admin.private_files.col_when' | transloco }}</th>
                                            <th scope="col">{{ 'admin.private_files.col_admin' | transloco }}</th>
                                            <th scope="col">{{ 'admin.private_files.col_action' | transloco }}</th>
                                            <th scope="col">{{ 'admin.private_files.col_file' | transloco }}</th>
                                            <th scope="col" class="pf-hide-sm">{{ 'admin.private_files.col_size' | transloco }}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        @for (e of entries(); track e.id) {
                                            <tr>
                                                <td class="text-nowrap">{{ e.at | arcTime: 'dateTime' }}</td>
                                                <td class="pf-wrap">{{ e.email || e.uid }}</td>
                                                <td class="text-nowrap">
                                                    <span [class]="'badge pf-badge-' + (e.failed ? 'delete' : e.action)">{{ actionLabel(e) | transloco }}</span>
                                                </td>
                                                <td class="pf-wrap">{{ e.path }}</td>
                                                <td class="pf-hide-sm text-nowrap">{{ size(e.size) }}</td>
                                            </tr>
                                        }
                                    </tbody>
                                </table>
                            </div>
                        }

                        @if (activityLoading()) {
                            <arc-loader kind="block" [count]="2"></arc-loader>
                        } @else if (moreActivity()) {
                            <button mat-stroked-button type="button" (click)="loadActivity(true)">{{ 'admin.private_files.load_more' | transloco }}</button>
                        }
                    </div>
                </mat-tab>
            </mat-tab-group>
        </div>

        <!-- Shown in the CDK overlay container on <body>, so the admin menu never covers it. -->
        <ng-template #viewerTpl>
        @if (viewing(); as v) {
            <div class="pf-viewer-backdrop" (click)="closeViewer()"></div>
            <!-- Focus moves into the viewer, stays there, and goes back to the View button on close. -->
            <div class="pf-viewer" role="dialog" aria-modal="true" [attr.aria-label]="v.name" tabindex="-1"
                cdkTrapFocus [cdkTrapFocusAutoCapture]="true">
                <div class="pf-viewer-bar">
                    <strong class="pf-viewer-title">{{ v.name }}</strong>
                    <button mat-stroked-button type="button" (click)="downloadPath(v.path, v.name)">{{ 'admin.private_files.download' | transloco }}</button>
                    <button mat-button type="button" (click)="closeViewer()" class="pf-close">{{ 'admin.private_files.close_viewer' | transloco }}</button>
                </div>
                <div class="pf-viewer-body">
                    @switch (v.kind) {
                        @case ('image') { <img [src]="v.url" [alt]="v.name" /> }
                        @case ('video') { <video [src]="v.url" controls autoplay playsinline></video> }
                        @case ('audio') { <audio [src]="v.url" controls autoplay></audio> }
                        @case ('pdf') {
                            @if (v.frameUrl) { <iframe [src]="v.frameUrl" [title]="v.name"></iframe> }
                            @else { <p>{{ 'admin.private_files.no_preview' | transloco }}</p> }
                        }
                        @default { <p>{{ 'admin.private_files.no_preview' | transloco }}</p> }
                    }
                </div>
                <p class="pf-viewer-note text-muted">{{ 'admin.private_files.link_note' | transloco }}</p>
            </div>
        }
        </ng-template>
    `,
    styles: [`
        .pf-body { padding: 1rem 0; }
        .pf-path ol { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; list-style: none; padding: 0; margin: 0 0 1rem; }
        .pf-path li { display: flex; align-items: center; }
        .pf-path li + li::before { content: '/'; margin-right: 0.25rem; color: var(--bs-secondary-color, #6c757d); }
        .pf-path [aria-current] { padding: 0.25rem 0; font-weight: 500; }
        .pf-crumb, .pf-folder { background: none; border: 0; padding: 0.25rem 0; color: var(--arc-admin-accent); cursor: pointer; text-align: left; }
        .pf-crumb:hover, .pf-folder:hover { text-decoration: underline; }
        .pf-folder { font-weight: 500; width: 100%; }
        .pf-folder i { color: var(--bs-warning, #f0ad4e); margin-right: 0.35rem; }
        .pf-empty { text-align: center; padding: 3rem 1rem; color: var(--bs-secondary-color, #6c757d); }
        .pf-empty i { font-size: 2rem; margin-bottom: 0.75rem; }
        .pf-table td.pf-name, .pf-wrap { overflow-wrap: anywhere; }
        .pf-odd { font-size: 0.85rem; }
        .pf-actions { display: flex; flex-wrap: nowrap; gap: 0.5rem; justify-content: flex-end; }
        .pf-filters { display: flex; flex-wrap: wrap; gap: 1rem; margin-bottom: 1rem; }
        .pf-filters mat-form-field { min-width: 220px; }
        .pf-setup pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bs-body-bg, #fff); padding: 0.5rem; border-radius: 6px; user-select: all; }
        .pf-badge-view { background: var(--bs-info-bg-subtle, #cff4fc); color: var(--bs-info-text-emphasis, #055160); }
        .pf-badge-download { background: var(--bs-secondary-bg, #e9ecef); color: var(--bs-emphasis-color, #212529); }
        .pf-badge-delete { background: var(--bs-danger-bg-subtle, #f8d7da); color: var(--bs-danger-text-emphasis, #58151c); }
        .pf-viewer-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.55); z-index: 1050; }
        .pf-viewer {
            position: fixed; z-index: 1051; inset: 5vh 5vw; display: flex; flex-direction: column; overflow: hidden;
            background: var(--bs-body-bg, #fff); border-radius: 12px; padding: 1rem; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
        }
        .pf-viewer-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-bottom: 0.75rem; }
        .pf-viewer-title { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
        .pf-viewer-body { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center; overflow: auto; }
        .pf-viewer-body img, .pf-viewer-body video { min-width: 0; min-height: 0; max-width: 100%; max-height: 100%; object-fit: contain; }
        .pf-viewer-body audio { width: min(480px, 100%); }
        .pf-viewer-body iframe { width: 100%; height: 100%; border: 0; }
        .pf-viewer-note { margin: 0.5rem 0 0; font-size: 0.85rem; }
        @media (max-width: 575px) {
            .pf-hide-sm { display: none; }
            /* A phone gets one card per row: the table's head is read by screen readers only. */
            .pf-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
            .pf-table tr { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.75rem; padding: 0.6rem 0; border-bottom: 1px solid var(--bs-border-color, #dee2e6); }
            .pf-table td { display: block; border: 0; padding: 0; }
            .pf-table td.pf-name, .pf-table td.pf-wrap { flex: 1 1 100%; }
            .pf-table td.text-end { flex: 1 1 100%; text-align: left !important; }
            .pf-actions { justify-content: flex-start; flex-wrap: wrap; }
            .pf-viewer { inset: 0; border-radius: 0; }
            .pf-filters mat-form-field { min-width: 0; flex: 1 1 100%; }
        }
    `],
})
export default class PrivateFilesPage implements OnInit, OnDestroy {
    private service = inject(PrivateFilesService);
    private confirm = inject(ConfirmService);
    private notify = inject(NotifyService);
    private t = injectT();
    private sanitizer = inject(DomSanitizer);
    private document = inject(DOCUMENT);

    readonly root = ROOT;
    readonly tab = signal(0);

    readonly folder = signal(ROOT);
    readonly path = signal<PrivateFolderEntry[]>(crumbs(ROOT));
    readonly folders = signal<PrivateFolderEntry[]>([]);
    readonly files = signal<PrivateFileEntry[]>([]);
    readonly nextPage = signal<string | null>(null);
    readonly listing = signal(false);
    readonly listError = signal(false);
    /** What the list error says: the upload folder setting, when that is why. */
    readonly listErrorKey = signal<'admin.private_files.load_failed' | 'admin.private_files.upload_folder'>('admin.private_files.load_failed');
    private retryMore = false;

    /** The files being opened, downloaded or deleted. */
    readonly busy = signal<ReadonlySet<string>>(new Set());
    readonly viewing = signal<Viewing | null>(null);
    readonly setup = signal<SigningSetupProblem | null>(null);

    readonly filter = signal<ActivityFilter>({});
    readonly entries = signal<PrivateFileActivity[]>([]);
    readonly admins = signal<AdminOption[]>([]);
    /** Whether the admin list answered: until then nobody is called a former admin. */
    private readonly adminsLoaded = signal(false);
    /** Everyone the record names, from the entries loaded so far: an admin since removed stays filterable. */
    private readonly seen = signal<ReadonlyMap<string, string>>(new Map());
    readonly formerAdmins = computed<AdminOption[]>(() => {
        if (!this.adminsLoaded()) return [];
        const current = new Set(this.admins().map((a) => a.uid));
        return [...this.seen()]
            .filter(([uid]) => !current.has(uid))
            .map(([uid, label]) => ({ uid, label }))
            .sort((a, b) => a.label.localeCompare(b.label));
    });
    readonly activityLoading = signal(false);
    readonly activityLoaded = signal(false);
    readonly activityError = signal(false);
    readonly moreActivity = signal(false);
    private nextAfter: string | null = null;
    private scrollWas: string | null = null;
    private readonly overlay = inject(Overlay);
    private readonly viewContainer = inject(ViewContainerRef);
    private readonly viewerTpl = viewChild.required<TemplateRef<unknown>>('viewerTpl');
    private viewerRef: OverlayRef | null = null;
    private viewerOpener: HTMLElement | null = null;

    constructor() {
        // The viewer goes in the overlay container on <body>: inside the page it would sit under
        // the admin menu, whose drawer stacks above the page's content. The page behind it stays still.
        effect(() => {
            const open = !!this.viewing();
            untracked(() => (open ? this.showViewer() : this.hideViewer()));
        });
    }

    ngOnDestroy(): void {
        this.hideViewer();
    }

    private showViewer(): void {
        const body = this.document.body;
        if (this.scrollWas === null) this.scrollWas = body.style.overflow;
        body.style.overflow = 'hidden';
        if (this.viewerRef) return;
        this.viewerRef = this.overlay.create({ scrollStrategy: this.overlay.scrollStrategies.noop() });
        this.viewerRef.attach(new TemplatePortal(this.viewerTpl(), this.viewContainer));
    }

    private hideViewer(): void {
        const wasOpen = !!this.viewerRef;
        this.viewerRef?.dispose();
        this.viewerRef = null;
        const opener = this.viewerOpener;
        this.viewerOpener = null;
        if (wasOpen && opener?.isConnected) opener.focus();
        if (this.scrollWas === null) return;
        this.document.body.style.overflow = this.scrollWas;
        this.scrollWas = null;
    }
    private retryActivityMore = false;

    ngOnInit(): void {
        void this.loadFolder();
    }

    @HostListener('document:keydown.escape')
    onEscape(): void {
        if (this.viewing()) this.closeViewer();
    }

    selectTab(index: number): void {
        this.tab.set(index);
        if (index === 1 && !this.activityLoaded() && !this.activityLoading()) {
            void this.loadActivity();
            if (!this.adminsLoaded()) {
                void this.service.admins()
                    .then((a) => {
                        this.admins.set(a);
                        this.adminsLoaded.set(true);
                    })
                    .catch((err) => console.error('Private files, admins:', err));
            }
        }
    }

    openFolder(path: string): void {
        this.folder.set(path);
        this.path.set(crumbs(path));
        void this.loadFolder();
    }

    /** The folder's first page, or the next one with `more`. */
    async loadFolder(more = false): Promise<void> {
        this.listing.set(true);
        this.listError.set(false);
        const folder = this.folder();
        try {
            const page = await this.service.list(folder, more ? this.nextPage() : null);
            // A slow answer for a folder the admin has since left is dropped.
            if (folder !== this.folder()) return;
            this.folders.set(more ? [...this.folders(), ...page.folders] : page.folders);
            this.files.set(more ? [...this.files(), ...page.files] : page.files);
            this.nextPage.set(page.nextPageToken);
        } catch (err) {
            console.error('Private files:', err);
            if (folder !== this.folder()) return;
            this.retryMore = more;
            this.listErrorKey.set(refusalReason(err) === 'upload-folder' ? 'admin.private_files.upload_folder' : 'admin.private_files.load_failed');
            if (!more) {
                this.folders.set([]);
                this.files.set([]);
                this.nextPage.set(null);
            }
            this.listError.set(true);
        } finally {
            if (folder === this.folder()) this.listing.set(false);
        }
    }

    loadMore(): void {
        void this.loadFolder(true);
    }

    retryList(): void {
        void this.loadFolder(this.retryMore);
    }

    canView(file: PrivateFileEntry): boolean {
        return viewerKind(file.contentType) !== null;
    }

    size(bytes: number): string {
        return fileSize(bytes);
    }

    async view(file: PrivateFileEntry): Promise<void> {
        // The View button is disabled while the link loads, which takes focus off it: remember it
        // now, so closing the viewer puts focus back on it.
        const opener = this.document.activeElement;
        const opened = await this.openLink(file.path, false);
        if (!opened) return;
        this.viewerOpener = opener instanceof HTMLElement && opener !== this.document.body ? opener : null;
        const kind = viewerKind(opened.contentType || file.contentType);
        // A PDF shows in a frame: the link is the server's own signed Storage address.
        const frameUrl = kind === 'pdf' && isStorageLink(opened.url) ? this.sanitizer.bypassSecurityTrustResourceUrl(opened.url) : null;
        this.viewing.set({ name: file.name, path: file.path, url: opened.url, kind, frameUrl });
    }

    async download(file: PrivateFileEntry): Promise<void> {
        await this.downloadPath(file.path, file.name);
    }

    async downloadPath(path: string, name: string): Promise<void> {
        const opened = await this.openLink(path, true);
        if (!opened) return;
        // The link answers with "attachment", so the browser saves it and stays on this page.
        const a = document.createElement('a');
        a.href = opened.url;
        a.rel = 'noopener';
        a.download = name;
        a.click();
    }

    /** A fresh link from the server, recorded there first; null after saying what went wrong. */
    private async openLink(path: string, download: boolean) {
        this.markBusy(path, true);
        try {
            const opened = await this.service.open(path, download);
            this.setup.set(null);
            // The record has a new entry: the Activity tab reads it again when it opens.
            this.activityLoaded.set(false);
            return opened;
        } catch (err) {
            this.handleFileError(err, path, 'admin.private_files.open_failed');
            return null;
        } finally {
            this.markBusy(path, false);
        }
    }

    isBusy(path: string): boolean {
        return this.busy().has(path);
    }

    private markBusy(path: string, on: boolean): void {
        const next = new Set(this.busy());
        if (on) next.add(path); else next.delete(path);
        this.busy.set(next);
    }

    async remove(file: PrivateFileEntry): Promise<void> {
        const confirmed = await this.confirm.ask({
            titleKey: 'common.dialog.delete',
            dialogMessage: this.t('admin.private_files.delete_confirm', { name: escapeHtml(file.name) }),
            btnText: this.t('common.actions.delete'),
            panelType: 'warn',
        });
        if (!confirmed) return;
        this.markBusy(file.path, true);
        try {
            await this.service.remove(file.path);
            this.files.set(this.files().filter((f) => f.path !== file.path));
            if (this.viewing()?.path === file.path) this.closeViewer();
            this.notify.success('admin.private_files.deleted');
            this.activityLoaded.set(false);
        } catch (err) {
            this.handleFileError(err, file.path, 'admin.private_files.delete_failed');
        } finally {
            this.markBusy(file.path, false);
        }
    }

    private handleFileError(err: unknown, path: string, fallback: 'admin.private_files.open_failed' | 'admin.private_files.delete_failed'): void {
        const setup = signingSetupOf(err);
        if (setup) {
            this.setup.set(setup);
            return;
        }
        if (refusalReason(err) === 'upload-folder') {
            this.notify.error('admin.private_files.upload_folder');
            return;
        }
        if (refusalReason(err) === 'gone') {
            this.notify.error('admin.private_files.gone');
            // Only that row goes: the pages loaded with Load more stay.
            this.files.set(this.files().filter((f) => f.path !== path));
            if (this.viewing()?.path === path) this.closeViewer();
            return;
        }
        console.error('Private files:', err);
        this.notify.error(fallback);
    }

    closeViewer(): void {
        this.viewing.set(null);
    }

    setFilter(change: ActivityFilter): void {
        this.filter.set({ ...this.filter(), ...change });
        void this.loadActivity();
    }

    async loadActivity(more = false): Promise<void> {
        this.activityLoading.set(true);
        this.activityError.set(false);
        const filter = this.filter();
        try {
            const page = await this.service.activity(filter, more ? this.nextAfter : null);
            if (filter !== this.filter()) return;
            this.entries.set(more ? [...this.entries(), ...page.entries] : page.entries);
            this.nextAfter = page.next;
            this.moreActivity.set(!!page.next);
            const seen = new Map(this.seen());
            for (const e of page.entries) if (e.uid && !seen.has(e.uid)) seen.set(e.uid, e.email || e.uid);
            this.seen.set(seen);
            this.activityLoaded.set(true);
        } catch (err) {
            if (filter !== this.filter()) return;
            if (more && refusalReason(err) === 'gone') {
                // The entry this page continued after was cleaned up: start again from the newest.
                this.notify.info('admin.private_files.activity_reloaded');
                this.nextAfter = null;
                await this.loadActivity();
                return;
            }
            console.error('Private files, activity:', err);
            this.retryActivityMore = more;
            if (!more) {
                this.entries.set([]);
                this.moreActivity.set(false);
            }
            this.activityError.set(true);
        } finally {
            if (filter === this.filter()) this.activityLoading.set(false);
        }
    }

    retryActivity(): void {
        void this.loadActivity(this.retryActivityMore);
    }

    actionLabel(e: PrivateFileActivity): string {
        if (e.failed) return 'admin.private_files.action_failed';
        const labels: Record<PrivateFileAction, string> = {
            view: 'admin.private_files.action_view',
            download: 'admin.private_files.action_download',
            delete: 'admin.private_files.action_delete',
        };
        return labels[e.action] ?? e.action;
    }
}
