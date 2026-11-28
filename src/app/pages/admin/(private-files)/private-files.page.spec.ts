/**
 * Admin, Private files (specs/private-files-spec.md): admins only in the menu and the route,
 * a confirmation before delete, the signing setup problem with its fix, and the empty, error
 * and gone states.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PrivateFilesPage, { isStorageLink, routeMeta } from './private-files.page';
import { crumbs, fileSize, PrivateFilesService, signingSetupOf, viewerKind, type PrivateFileEntry, type PrivateFolderPage } from './private-files.service';
import { headerTestProviders } from '../../../../test/header-test-providers';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../shared/services/notify.service';
import { coreAdminItems } from '../../../core/nav/admin-menu';
import { roleGuard } from '../../../guards/role.guard';
import { routes } from '../../../app.routes';

const PDF: PrivateFileEntry = { name: 'brief<b>.pdf', path: 'private/clients/brief<b>.pdf', size: 2048, contentType: 'application/pdf', updated: '2026-11-20T10:00:00Z' };
const ZIP: PrivateFileEntry = { name: 'raw.zip', path: 'private/clients/raw.zip', size: 10, contentType: 'application/zip', updated: '2026-11-20T10:00:00Z' };
const page = (over: Partial<PrivateFolderPage> = {}): PrivateFolderPage => ({ folder: 'private', folders: [], files: [], nextPageToken: null, ...over });
const SETUP = Object.assign(new Error('FirebaseError: failed-precondition'), {
    code: 'functions/failed-precondition',
    details: {
        reason: 'signing-setup', problem: 'token-creator-missing', serviceAccount: 'fn@demo.iam.gserviceaccount.com',
        command: 'gcloud iam service-accounts add-iam-policy-binding fn@demo.iam.gserviceaccount.com --role=roles/iam.serviceAccountTokenCreator --project=demo',
        consoleUrl: 'https://console.cloud.google.com/iam-admin/iam?project=demo',
    },
});

describe('Private files: who sees it', () => {
    it('is in the admin menu right under Media, for admins only', () => {
        const items = coreAdminItems();
        const media = items.findIndex((i) => i.id === 'media');
        expect(items[media + 1]).toMatchObject({ id: 'private-files', route: '/admin/private-files', allowRoles: ['admin'] });
    });

    it('lets only admins through the route guard', () => {
        expect(routeMeta.canActivate).toContain(roleGuard);
        expect(routeMeta.data.allowedRoles).toEqual(['admin']);
        const admin = routes.find((r) => r.path === 'admin')!;
        const route = admin.children!.find((r) => r.path === 'private-files')!;
        expect(route.canActivate).toContain(roleGuard);
        expect(route.data?.['allowedRoles']).toEqual(['admin']);
    });
});

describe('Private files: helpers', () => {
    it('reads the setup problem from the callable error, and nothing else as one', () => {
        expect(signingSetupOf(SETUP)).toMatchObject({ problem: 'token-creator-missing', command: SETUP.details.command, consoleUrl: SETUP.details.consoleUrl });
        expect(signingSetupOf({ details: { reason: 'gone' } })).toBeNull();
        expect(signingSetupOf(new Error('x'))).toBeNull();
    });

    it('opens images, video, audio and PDFs on the page, and nothing else', () => {
        for (const t of ['image/png', 'image/jpeg', 'video/mp4', 'audio/mpeg', 'application/pdf']) expect(viewerKind(t), t).not.toBeNull();
        for (const t of ['image/svg+xml', 'text/html', 'application/zip', '']) expect(viewerKind(t), t).toBeNull();
    });

    it('frames only a link to Cloud Storage or the local emulator', () => {
        expect(isStorageLink('https://storage.googleapis.com/b/o?X-Goog-Signature=1')).toBe(true);
        expect(isStorageLink('http://127.0.0.1:9199/storage/v1/b/x/o/p?alt=media')).toBe(true);
        for (const url of ['javascript:alert(1)', 'https://evil.example/x.pdf', 'https://storage.googleapis.com.evil.example/x', 'http://storage.googleapis.com/x']) {
            expect(isStorageLink(url), url).toBe(false);
        }
    });

    it('builds the path bar and sizes', () => {
        expect(crumbs('private/clients/c1')).toEqual([
            { name: 'private', path: 'private' }, { name: 'clients', path: 'private/clients' }, { name: 'c1', path: 'private/clients/c1' },
        ]);
        expect(fileSize(3 * 1024 ** 3)).toBe('3.0 GB');
        expect(fileSize(2048)).toBe('2 KB');
    });
});

describe('PrivateFilesPage', () => {
    let fixture: ComponentFixture<PrivateFilesPage>;
    const service = {
        list: vi.fn(async (): Promise<PrivateFolderPage> => page()),
        open: vi.fn(async () => ({ url: 'https://storage.googleapis.com/signed', expiresAt: '', name: 'x', contentType: 'application/pdf', size: 1 })),
        remove: vi.fn(async () => undefined),
        activity: vi.fn(async () => ({ entries: [], next: null as string | null })),
        admins: vi.fn(async () => []),
    };
    const confirmDialog = { ask: vi.fn(async () => true) };
    const notify = { error: vi.fn(), success: vi.fn(), info: vi.fn() };
    const root = () => fixture.nativeElement as HTMLElement;
    const render = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };

    beforeEach(async () => {
        vi.clearAllMocks();
        service.list.mockResolvedValue(page({ files: [PDF, ZIP] }));
        await TestBed.configureTestingModule({
            imports: [PrivateFilesPage, NoopAnimationsModule],
            providers: [
                { provide: PrivateFilesService, useValue: service },
                { provide: ConfirmService, useValue: confirmDialog },
                { provide: NotifyService, useValue: notify },
                ...headerTestProviders(),
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(PrivateFilesPage);
        await render();
    });

    afterEach(() => vi.restoreAllMocks());

    it('lists the private folder with View only for what it can show, and Download and Delete for every file', () => {
        expect(service.list).toHaveBeenCalledWith('private', null);
        const rows = [...root().querySelectorAll('tbody tr')];
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('brief<b>.pdf');
        expect(rows[0].textContent).toContain('View');
        expect(rows[1].textContent).not.toContain('View');
        expect(rows[1].textContent).toContain('Download');
        expect(rows[1].textContent).toContain('Delete');
    });

    it('asks before deleting, naming the file safely and saying it cannot be undone', async () => {
        confirmDialog.ask.mockResolvedValueOnce(false);
        await fixture.componentInstance.remove(PDF);
        expect(service.remove).not.toHaveBeenCalled();
        expect(confirmDialog.ask).toHaveBeenCalledWith(expect.objectContaining({
            dialogMessage: 'Delete <strong>brief&lt;b&gt;.pdf</strong>? This cannot be undone.', panelType: 'warn',
        }));

        await fixture.componentInstance.remove(PDF);
        expect(service.remove).toHaveBeenCalledWith(PDF.path);
        expect(notify.success).toHaveBeenCalledWith('admin.private_files.deleted');
        await render();
        expect(root().querySelectorAll('tbody tr')).toHaveLength(1);
    });

    it('shows the signing setup problem with its command and console link, and no viewer', async () => {
        service.open.mockRejectedValueOnce(SETUP);
        await fixture.componentInstance.view(PDF);
        await render();
        const alert = root().querySelector('.pf-setup')!;
        expect(alert.textContent).toContain('The server cannot make links to private files yet.');
        expect(alert.textContent).toContain('fn@demo.iam.gserviceaccount.com');
        expect(alert.querySelector('pre')!.textContent).toBe(SETUP.details.command);
        expect(alert.querySelector('a')!.getAttribute('href')).toBe(SETUP.details.consoleUrl);
        expect(fixture.componentInstance.viewing()).toBeNull();
        expect(notify.error).not.toHaveBeenCalled();

        // A link that works again clears it.
        await fixture.componentInstance.view(PDF);
        await render();
        expect(root().querySelector('.pf-setup')).toBeNull();
    });

    it('opens a viewer with a fresh link, and closes it with Escape', async () => {
        service.open.mockResolvedValueOnce({ url: 'https://storage.googleapis.com/signed', expiresAt: '', name: 'x', contentType: 'application/pdf', size: 1 });
        await fixture.componentInstance.view(PDF);
        await render();
        expect(service.open).toHaveBeenCalledWith(PDF.path, false);
        expect(document.querySelector('.pf-viewer iframe')).not.toBeNull();
        // In the overlay container on <body>, not inside the page, which the admin menu stacks above.
        expect(root().querySelector('.pf-viewer')).toBeNull();
        expect(document.querySelector('.cdk-overlay-container .pf-viewer')).not.toBeNull();
        // Focus moves into the viewer, stays there and comes back on close (the CDK focus trap;
        // jsdom has no layout, so the move itself is not seen here).
        expect(document.querySelector('.pf-viewer')!.hasAttribute('cdktrapfocus')).toBe(true);
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await render();
        expect(document.querySelector('.pf-viewer')).toBeNull();

        // The View button had focus when it was pressed, lost it while disabled, and gets it back.
        const viewButton = root().querySelector<HTMLButtonElement>('button[aria-label="View brief<b>.pdf"]')!;
        viewButton.focus();
        const opening = fixture.componentInstance.view(PDF);
        // A browser takes focus off a button once it is disabled; jsdom does not, so do it here.
        viewButton.blur();
        await opening;
        await render();
        fixture.componentInstance.closeViewer();
        await render();
        expect(document.activeElement).toBe(viewButton);
    });

    it('shows no frame for a link that is not Cloud Storage\'s', async () => {
        service.open.mockResolvedValueOnce({ url: 'https://evil.example/x.pdf', expiresAt: '', name: 'x', contentType: 'application/pdf', size: 1 });
        await fixture.componentInstance.view(PDF);
        await render();
        expect(document.querySelector('.pf-viewer')).not.toBeNull();
        expect(document.querySelector('.pf-viewer iframe')).toBeNull();
        expect(document.querySelector('.pf-viewer')!.textContent).toContain('cannot be shown here');
    });

    it('asks for a download link for Download', async () => {
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        await fixture.componentInstance.download(ZIP);
        expect(service.open).toHaveBeenCalledWith(ZIP.path, true);
        expect(click).toHaveBeenCalledTimes(1);
    });

    it('says when a file is gone, and takes only its row away', async () => {
        service.open.mockRejectedValueOnce({ details: { reason: 'gone' } });
        service.list.mockClear();
        await fixture.componentInstance.view(PDF);
        await render();
        expect(notify.error).toHaveBeenCalledWith('admin.private_files.gone');
        // No new listing from page 1: what Load more brought in stays.
        expect(service.list).not.toHaveBeenCalled();
        const rows = [...root().querySelectorAll('tbody tr')];
        expect(rows.map((r) => r.querySelector('.pf-name')!.textContent!.trim())).toEqual(['raw.zip']);
    });

    it('offers nothing for a file named outside Arc CMS, and says where to open it', async () => {
        const odd: PrivateFileEntry = { ...ZIP, name: 'a\u0007.zip', path: 'private/a\u0007.zip', openable: false };
        service.list.mockResolvedValueOnce(page({ files: [odd] }));
        await fixture.componentInstance.loadFolder();
        await render();
        const row = root().querySelector('tbody tr')!;
        expect(row.querySelectorAll('button')).toHaveLength(0);
        expect(row.textContent).toContain('Named outside Arc CMS');
    });

    it('keeps the page behind the viewer from scrolling while it is open', async () => {
        document.body.style.overflow = 'auto';
        await fixture.componentInstance.view(PDF);
        await render();
        expect(document.body.style.overflow).toBe('hidden');
        fixture.componentInstance.closeViewer();
        await render();
        expect(document.body.style.overflow).toBe('auto');
        await fixture.componentInstance.view(PDF);
        await render();
        fixture.destroy();
        expect(document.body.style.overflow).toBe('auto');
        document.body.style.overflow = '';
    });

    it('says an empty folder is empty, and a folder that did not load did not, with Try again', async () => {
        service.list.mockResolvedValueOnce(page({ folder: 'private/x' }));
        fixture.componentInstance.openFolder('private/x');
        await render();
        expect(root().querySelector('.pf-empty')!.textContent).toContain('This folder is empty.');
        expect([...root().querySelectorAll('.pf-path li')].map((li) => li.textContent!.trim())).toEqual(['private', 'x']);

        service.list.mockRejectedValueOnce(new Error('FirebaseError: internal'));
        await fixture.componentInstance.loadFolder();
        await render();
        const alert = root().querySelector('[role="alert"]')!;
        expect(alert.textContent).toContain('This folder did not load.');
        expect(root().textContent).not.toContain('FirebaseError');
        service.list.mockClear();
        (alert.querySelector('button') as HTMLButtonElement).click();
        await render();
        expect(service.list).toHaveBeenCalledWith('private/x', null);
    });

    it('loads the record on the Activity tab, with its filters', async () => {
        service.admins.mockResolvedValueOnce([{ uid: 'u1', label: 'Ada' }] as never);
        service.activity.mockResolvedValueOnce({
            entries: [
                { id: 'e1', uid: 'u1', email: 'ada@x.com', action: 'download', path: 'private/a.pdf', size: 10, contentType: 'application/pdf', at: '2026-11-20T10:00:00Z' },
                { id: 'e2', uid: 'u9', email: 'gone@x.com', action: 'view', path: 'private/a.pdf', size: 10, contentType: 'application/pdf', at: '2026-11-19T10:00:00Z' },
            ],
            next: 'e2',
        });
        fixture.componentInstance.selectTab(1);
        await render();
        expect(service.activity).toHaveBeenCalledWith({}, null);
        expect(service.admins).toHaveBeenCalled();
        expect(root().textContent).toContain('ada@x.com');
        expect(root().textContent).toContain('Downloaded');
        // Someone the record names who is no longer an admin can still be picked.
        expect(fixture.componentInstance.formerAdmins()).toEqual([{ uid: 'u9', label: 'gone@x.com' }]);

        // Load more continues after the last entry.
        await fixture.componentInstance.loadActivity(true);
        expect(service.activity).toHaveBeenLastCalledWith({}, 'e2');

        fixture.componentInstance.setFilter({ action: 'delete' });
        expect(service.activity).toHaveBeenLastCalledWith({ action: 'delete' }, null);
    });

    it('starts the record again from the newest entry when the one Load more continued after is gone', async () => {
        const row = { id: 'e1', uid: 'u1', email: 'ada@x.com', action: 'view' as const, path: 'private/a.pdf', size: 1, contentType: 'application/pdf', at: '2026-11-20T10:00:00Z' };
        service.activity.mockResolvedValueOnce({ entries: [row], next: 'e1' });
        fixture.componentInstance.selectTab(1);
        await render();
        service.activity.mockRejectedValueOnce({ details: { reason: 'gone' } }).mockResolvedValueOnce({ entries: [row], next: null });
        await fixture.componentInstance.loadActivity(true);
        await render();
        expect(notify.info).toHaveBeenCalledWith('admin.private_files.activity_reloaded');
        expect(service.activity).toHaveBeenLastCalledWith({}, null);
        expect(fixture.componentInstance.activityError()).toBe(false);
        expect(fixture.componentInstance.activityLoading()).toBe(false);
        expect(fixture.componentInstance.moreActivity()).toBe(false);
    });

    it('calls nobody a former admin until the admin list has answered', async () => {
        service.admins.mockRejectedValueOnce(new Error('offline'));
        service.activity.mockResolvedValueOnce({
            entries: [{ id: 'e1', uid: 'u1', email: 'ada@x.com', action: 'view', path: 'private/a.pdf', size: 1, contentType: 'application/pdf', at: '2026-11-20T10:00:00Z' }],
            next: null,
        });
        fixture.componentInstance.selectTab(1);
        await render();
        expect(fixture.componentInstance.formerAdmins()).toEqual([]);
        expect(root().textContent).not.toContain('no longer an admin');
    });

    it('says the upload folder setting is why the folder did not load', async () => {
        service.list.mockRejectedValueOnce({ details: { reason: 'upload-folder' } });
        await fixture.componentInstance.loadFolder();
        await render();
        expect(root().querySelector('[role="alert"]')!.textContent).toContain('upload folder setting (ARC_STORAGE_PREFIX)');
    });

    it('closes the viewer when the file it shows is gone at Download', async () => {
        await fixture.componentInstance.view(PDF);
        await render();
        expect(fixture.componentInstance.viewing()).not.toBeNull();
        service.open.mockRejectedValueOnce({ details: { reason: 'gone' } });
        await fixture.componentInstance.download(PDF);
        await render();
        expect(fixture.componentInstance.viewing()).toBeNull();
        expect(notify.error).toHaveBeenCalledWith('admin.private_files.gone');
    });
});
