/**
 * Admin, Private files (docs/features/private-files.html, specs/private-files-spec.md): the
 * only way an admin reaches the private Storage folder, which the rules close to every browser.
 *
 * - `listPrivateFiles`: one folder level, subfolders then files, 100 at a time (PF-D13).
 *   Not recorded: it shows names and sizes only.
 * - `openPrivateFile`: a read link for 15 minutes, to view the file or (with `download`) to
 *   save it under its own name. Recorded as `view` or `download` before the link is returned.
 * - `deletePrivateFile`: deletes one file, recorded as `delete` first (PF-D9).
 * - `listPrivateFileActivity`: the record, 50 entries at a time, newest first, by admin and
 *   action. The browser cannot read the record itself (PF-D8).
 *
 * Each checks the caller is an admin as the account is now in Firebase Auth, not only as the
 * token says (PF-D7), so removing someone's admin role stops their access at once.
 */
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { owner } from '../init.js';
import { isArcAdmin } from '../users/claims.js';
import { refuse } from '../auth/refusal.js';
import {
    PRIVATE_FOLDER, SIGNING_SETUP, privateBucket, privateFile, privateFileLink, privateObjectName, privatePathOf,
    privatePathProblem, privatePrefixProblem, type PrivateFileSetupError,
} from '../app-kit/privateFiles.js';
import {
    readPrivateFileActivity, recordPrivateFileActivity, type PrivateFileAction, type PrivateFileActivityFilter, type PrivateFileActivityPage,
} from './activity.js';

/** Files and folders in one page of a folder. */
export const PRIVATE_PAGE_SIZE = 100;
export const ADMIN_REQUIRED = 'Admin access required.';
export const FILE_GONE = 'This file is no longer there.';
export const SETUP_MISSING = 'The server cannot make links to private files yet.';
export const UPLOAD_FOLDER_UNUSABLE = 'Private files cannot work with this install\'s upload folder (ARC_STORAGE_PREFIX).';

export interface CurrentAdmin {
    uid: string;
    email: string;
}

/**
 * The caller, when their account is an admin now: the `arccms_role` claim on the account in
 * Firebase Auth, not the one in their token, and the account not disabled.
 */
export async function requireCurrentAdmin(request: CallableRequest): Promise<CurrentAdmin> {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Authentication required.');
    const account = await owner.getUser(request.auth.uid).catch(() => null);
    if (!account || account.disabled || !isArcAdmin(account.customClaims)) throw new HttpsError('permission-denied', ADMIN_REQUIRED);
    const tokenEmail = request.auth.token['email'];
    return { uid: account.uid, email: account.email ?? (typeof tokenEmail === 'string' ? tokenEmail : '') };
}

/**
 * `failed-precondition` (reason `upload-folder`) when the upload folder is one the private
 * folder cannot sit under (privatePrefixProblem): the page says so instead of "did not load".
 */
function requireUsableUploadFolder(): void {
    const problem = privatePrefixProblem();
    if (!problem) return;
    logger.error(`Private files: ${problem}.`);
    throw refuse('failed-precondition', 'upload-folder', UPLOAD_FOLDER_UNUSABLE, { problem });
}

/** A path from the request, checked, or `invalid-argument`. */
function requestPath(value: unknown, what = 'path'): string {
    const problem = privatePathProblem(value, what);
    if (problem) throw new HttpsError('invalid-argument', `The ${problem}.`);
    return value as string;
}

const notFound = (error: unknown) => (error as { code?: unknown })?.code === 404;

/** A signing setup problem as the page shows it: the reason, the problem and the fix. */
function setupRefusal(error: unknown): HttpsError | null {
    const e = error as Partial<PrivateFileSetupError> | null;
    if (e?.code !== SIGNING_SETUP || !e.fix) return null;
    return refuse('failed-precondition', 'signing-setup', SETUP_MISSING, {
        problem: e.problem, command: e.fix.command, consoleUrl: e.fix.consoleUrl, serviceAccount: e.fix.serviceAccount, project: e.fix.project,
    });
}

interface FileMetadata { size?: string | number; contentType?: string; updated?: string; timeCreated?: string; metadata?: Record<string, unknown> | null }

/** Firebase's download token: a link with it skips the rules and never ends. */
export const DOWNLOAD_TOKENS = 'firebaseStorageDownloadTokens';

/** The file's details, or `not-found` (reason `gone`) when it is not there. */
async function fileDetails(path: string): Promise<{ size: number; contentType: string; updated: string; downloadToken: boolean }> {
    try {
        const [meta] = await privateFile(path).getMetadata() as unknown as [FileMetadata];
        return {
            size: Number(meta.size ?? 0) || 0, contentType: meta.contentType ?? '', updated: meta.updated ?? meta.timeCreated ?? '',
            downloadToken: !!meta.metadata?.[DOWNLOAD_TOKENS],
        };
    } catch (error) {
        if (notFound(error)) throw refuse('not-found', 'gone', FILE_GONE);
        throw error;
    }
}

export interface PrivateFolderEntry { name: string; path: string }
export interface PrivateFileEntry {
    name: string;
    path: string;
    size: number;
    contentType: string;
    updated: string;
    /** False for a name made outside Arc CMS that no path here can name (`private/a//b`, a control character). */
    openable: boolean;
}
export interface PrivateFolderPage {
    folder: string;
    folders: PrivateFolderEntry[];
    files: PrivateFileEntry[];
    nextPageToken: string | null;
}

export const listPrivateFiles = onCall(async (request): Promise<PrivateFolderPage> => {
    await requireCurrentAdmin(request);
    requireUsableUploadFolder();
    const raw = request.data?.folder;
    const asked = typeof raw === 'string' && raw.endsWith('/') ? raw.slice(0, -1) : raw;
    const folder = asked === undefined || asked === '' || asked === PRIVATE_FOLDER ? PRIVATE_FOLDER : requestPath(asked, 'folder');
    const pageToken = request.data?.pageToken;
    if (pageToken !== undefined && pageToken !== null && (typeof pageToken !== 'string' || pageToken.length > 1024)) {
        throw new HttpsError('invalid-argument', 'The page token is not one this list gave.');
    }
    const prefix = `${privateObjectName(folder)}/`;
    const [files, next, response] = await privateBucket().getFiles({
        prefix, delimiter: '/', maxResults: PRIVATE_PAGE_SIZE, autoPaginate: false, ...(pageToken ? { pageToken } : {}),
    });
    const prefixes = ((response as { prefixes?: string[] } | undefined)?.prefixes ?? []);
    return {
        folder,
        folders: prefixes
            .map((p) => {
                const path = privatePathOf(p).replace(/\/$/, '');
                return { name: path.split('/').pop() ?? path, path };
            })
            // A name made outside Arc CMS with an empty part (`private/a//b`) is no folder to open.
            .filter((f) => !privatePathProblem(f.path)),
        files: files
            // A folder's own marker (an empty object named like the folder) is not a file in it.
            .filter((f) => f.name !== prefix)
            .map((f) => {
                const meta = f.metadata as FileMetadata;
                const path = privatePathOf(f.name);
                return {
                    name: path.split('/').pop() ?? path, path, size: Number(meta.size ?? 0) || 0, contentType: meta.contentType ?? '',
                    updated: meta.updated ?? meta.timeCreated ?? '', openable: !privatePathProblem(path),
                };
            }),
        nextPageToken: (next as { pageToken?: string } | null)?.pageToken ?? null,
    };
});

export interface OpenedPrivateFile { url: string; expiresAt: string; name: string; contentType: string; size: number }

export const openPrivateFile = onCall(async (request): Promise<OpenedPrivateFile> => {
    const admin = await requireCurrentAdmin(request);
    requireUsableUploadFolder();
    const path = requestPath(request.data?.path);
    const download = request.data?.download === true;
    const details = await fileDetails(path);
    const name = path.split('/').pop() ?? path;
    // A file put here through the Firebase console, or given a token by getDownloadURL(), has a
    // permanent link that skips the rules: opening it here ends that link.
    if (details.downloadToken) {
        await privateFile(path).setMetadata({ metadata: { [DOWNLOAD_TOKENS]: null } });
        logger.warn(`openPrivateFile: removed the Firebase download token of ${path}`);
    }
    let link;
    try {
        link = await privateFileLink(path, download ? { downloadName: name } : {});
    } catch (error) {
        const setup = setupRefusal(error);
        if (setup) throw setup;
        throw error;
    }
    // Recorded before the link leaves the server: when the entry cannot be written, the
    // admin gets no link (PF-D9).
    const action: PrivateFileAction = download ? 'download' : 'view';
    await recordPrivateFileActivity({ uid: admin.uid, email: admin.email, action, path, size: details.size, contentType: details.contentType });
    return { url: link.url, expiresAt: link.expiresAt, name, contentType: details.contentType, size: details.size };
});

export const deletePrivateFile = onCall(async (request): Promise<{ deleted: true }> => {
    const admin = await requireCurrentAdmin(request);
    requireUsableUploadFolder();
    const path = requestPath(request.data?.path);
    const details = await fileDetails(path);
    const entry = await recordPrivateFileActivity({ uid: admin.uid, email: admin.email, action: 'delete', path, size: details.size, contentType: details.contentType });
    try {
        await privateFile(path).delete();
    } catch (error) {
        // Gone in the meantime: deleted all the same.
        if (notFound(error)) return { deleted: true };
        await entry.update({ failed: true }).catch((err: unknown) => logger.error('deletePrivateFile: could not mark the entry failed', err));
        logger.error(`deletePrivateFile: ${path} was not deleted`, error);
        throw new HttpsError('internal', 'The file was not deleted. Try again.');
    }
    return { deleted: true };
});

const ACTIONS: readonly PrivateFileAction[] = ['view', 'download', 'delete'];

export const listPrivateFileActivity = onCall(async (request): Promise<PrivateFileActivityPage> => {
    await requireCurrentAdmin(request);
    const { uid, action, after } = (request.data ?? {}) as Record<string, unknown>;
    const filter: PrivateFileActivityFilter = {};
    if (uid !== undefined && uid !== null && uid !== '') {
        if (typeof uid !== 'string' || uid.length > 128) throw new HttpsError('invalid-argument', 'The admin filter is not a user id.');
        filter.uid = uid;
    }
    if (action !== undefined && action !== null && action !== '') {
        if (!ACTIONS.includes(action as PrivateFileAction)) throw new HttpsError('invalid-argument', 'The action filter must be view, download or delete.');
        filter.action = action as PrivateFileAction;
    }
    if (after !== undefined && after !== null && (typeof after !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(after))) {
        throw new HttpsError('invalid-argument', 'The page to continue after is not one this list gave.');
    }
    try {
        return await readPrivateFileActivity(filter, after || null);
    } catch (error) {
        if ((error as { code?: unknown })?.code === 'gone') throw refuse('not-found', 'gone', 'The record changed since this page. Load it again.');
        throw error;
    }
});
