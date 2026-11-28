/**
 * Admin, Private files (docs/features/private-files.html): the page's calls. The browser never
 * reads the private folder itself (storage.rules closes it to everyone): it lists, opens and
 * deletes through the admin callables, and reads the record from `privateFileActivity`.
 */
import { inject, Injectable } from '@angular/core';
import { Functions } from '@angular/fire/functions';
import {
    collection, Firestore, getDocs, limit, orderBy, query, startAfter, where,
    type QueryConstraint, type QueryDocumentSnapshot,
} from '@angular/fire/firestore';
import { arcCallable } from '../../../core/config/arc-functions';
import type { MomentInput } from '../../../core/time/arc-time';

export interface PrivateFolderEntry { name: string; path: string }
export interface PrivateFileEntry { name: string; path: string; size: number; contentType: string; updated: string }
export interface PrivateFolderPage {
    folder: string;
    folders: PrivateFolderEntry[];
    files: PrivateFileEntry[];
    nextPageToken: string | null;
}
export interface OpenedPrivateFile { url: string; expiresAt: string; name: string; contentType: string; size: number }

export type PrivateFileAction = 'view' | 'download' | 'delete';
export interface PrivateFileActivity {
    id: string;
    uid: string;
    email: string;
    action: PrivateFileAction;
    path: string;
    size: number;
    contentType: string;
    /** A Firestore Timestamp. */
    at: MomentInput;
    failed?: boolean;
}
export interface ActivityFilter { uid?: string; action?: PrivateFileAction }
export interface AdminOption { uid: string; label: string }

/** What the server said when it cannot sign links yet (PF-D11), from the callable's error. */
export interface SigningSetupProblem {
    problem: 'token-creator-missing' | 'api-disabled';
    command: string;
    consoleUrl: string;
    serviceAccount?: string;
    project?: string;
}

/** The kind of viewer a file opens in on the page, or null: Download only (PF-D16). */
export type ViewerKind = 'image' | 'video' | 'audio' | 'pdf';

/** The callable error's reason (`gone`, `signing-setup`), or ''. */
export function refusalReason(error: unknown): string {
    const details = (error as { details?: { reason?: unknown } } | null)?.details;
    return typeof details?.reason === 'string' ? details.reason : '';
}

/** The setup problem and its fix, when the error is one. */
export function signingSetupOf(error: unknown): SigningSetupProblem | null {
    if (refusalReason(error) !== 'signing-setup') return null;
    const d = (error as { details: Record<string, unknown> }).details;
    const problem = d['problem'] === 'api-disabled' ? 'api-disabled' : 'token-creator-missing';
    return {
        problem,
        command: typeof d['command'] === 'string' ? d['command'] : '',
        consoleUrl: typeof d['consoleUrl'] === 'string' ? d['consoleUrl'] : '',
        serviceAccount: typeof d['serviceAccount'] === 'string' ? d['serviceAccount'] : undefined,
        project: typeof d['project'] === 'string' ? d['project'] : undefined,
    };
}

export function viewerKind(contentType: string): ViewerKind | null {
    const type = (contentType || '').toLowerCase();
    if (/^image\/(jpeg|png|webp|gif|avif|bmp)$/.test(type)) return 'image';
    if (type.startsWith('video/')) return 'video';
    if (type.startsWith('audio/')) return 'audio';
    if (type === 'application/pdf') return 'pdf';
    return null;
}

/** "2.3 MB", "640 KB", "12 bytes", "1.4 GB". */
export function fileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${Math.round(bytes)} bytes`;
    if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
    if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** The folders from `private` down to `folder`, for the path bar. */
export function crumbs(folder: string): PrivateFolderEntry[] {
    const parts = folder.split('/').filter(Boolean);
    return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}

export const ACTIVITY_PAGE = 50;
export const ACTIVITY_COLLECTION = 'privateFileActivity';

@Injectable({ providedIn: 'root' })
export class PrivateFilesService {
    private functions = inject(Functions);
    private db = inject(Firestore);

    private listFn = arcCallable<{ folder: string; pageToken?: string | null }, PrivateFolderPage>(this.functions, 'listPrivateFiles');
    private openFn = arcCallable<{ path: string; download?: boolean }, OpenedPrivateFile>(this.functions, 'openPrivateFile');
    private deleteFn = arcCallable<{ path: string }, { deleted: true }>(this.functions, 'deletePrivateFile');

    async list(folder: string, pageToken?: string | null): Promise<PrivateFolderPage> {
        return (await this.listFn({ folder, ...(pageToken ? { pageToken } : {}) })).data;
    }

    /** A 15 minute link: to view the file, or with `download` to save it. Recorded by the server first. */
    async open(path: string, download = false): Promise<OpenedPrivateFile> {
        return (await this.openFn({ path, download })).data;
    }

    async remove(path: string): Promise<void> {
        await this.deleteFn({ path });
    }

    /** A page of the record, newest first, after `after` when given. */
    async activity(filter: ActivityFilter, after?: QueryDocumentSnapshot | null): Promise<{ entries: PrivateFileActivity[]; last: QueryDocumentSnapshot | null; more: boolean }> {
        const constraints: QueryConstraint[] = [];
        if (filter.uid) constraints.push(where('uid', '==', filter.uid));
        if (filter.action) constraints.push(where('action', '==', filter.action));
        constraints.push(orderBy('at', 'desc'));
        if (after) constraints.push(startAfter(after));
        constraints.push(limit(ACTIVITY_PAGE));
        const snap = await getDocs(query(collection(this.db, ACTIVITY_COLLECTION), ...constraints));
        const entries = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PrivateFileActivity, 'id'>) }));
        return { entries, last: snap.docs.at(-1) ?? null, more: snap.size === ACTIVITY_PAGE };
    }

    /** The admins, for the Activity tab's filter. */
    async admins(): Promise<AdminOption[]> {
        const snap = await getDocs(query(collection(this.db, 'users'), where('role', '==', 'admin'), limit(200)));
        return snap.docs
            .map((d) => d.data() as { uid?: unknown; name?: unknown; email?: unknown })
            .filter((u): u is { uid: string; name?: unknown; email?: unknown } => typeof u.uid === 'string' && !!u.uid)
            .map((u) => ({ uid: u.uid, label: [u.name, u.email].filter((v) => typeof v === 'string' && v).join(' · ') || u.uid }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }
}
