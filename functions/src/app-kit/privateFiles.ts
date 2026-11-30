/**
 * The private folder, for an app's own functions (docs/app/app-kit.html#private-files,
 * specs/private-files-spec.md).
 *
 * `private/...` (under the install's upload folder, when it has one) is closed to every
 * browser by storage.rules, admins included. The server reaches it here: a short-lived
 * signed link to read a file or to upload one, the file itself for the app's own work,
 * and a folder delete for the app's cleanups. Every path is written from `private/`;
 * the upload folder is added here.
 *
 * Links are Cloud Storage V4 signatures, made by the functions' own service account
 * through the IAM Credentials API: the same setup phone sign-in needs
 * (auth/signInSetup.ts). Without it, a link fails with an error that names the fix.
 */
import { arcStorageBucket, arcStoragePrefix } from '../arc-config.js';
import { storage } from '../init.js';
import { signingFix, signingProblem, type SigningFix, type SigningProblem } from '../auth/signInSetup.js';
import { PRIVATE_FOLDER } from '../private-files/folder.js';

export { PRIVATE_FOLDER };
/** How long a link works when the app does not say: 15 minutes. */
export const DEFAULT_LINK_SECONDS = 15 * 60;
/** The longest a link ever works: 1 hour, whatever the app asks. */
export const MAX_LINK_SECONDS = 60 * 60;
/** Cloud Storage's limit on an object's name, in bytes. */
const MAX_NAME_BYTES = 1024;
/** A Cloud Storage file, as the Admin SDK's bucket hands it out. */
export type PrivateStorageFile = ReturnType<ReturnType<typeof storage.bucket>['file']>;

/** The code on the error a missing signing setup throws. */
export const SIGNING_SETUP = 'private-files/signing-setup';

export interface PrivateFileLinkOptions {
    /** `read` (the default) to view or download the file, `write` to upload it. */
    action?: 'read' | 'write';
    /** How long the link works, in seconds: 15 minutes when left out, never more than 1 hour. */
    expiresInSeconds?: number;
    /** Reading: the name a download saves as. Without it, the link opens the file. */
    downloadName?: string;
    /** Writing, required: the one content type the upload may have, such as `video/mp4`. */
    contentType?: string;
    /** Writing, required: the largest upload, in bytes. */
    maxBytes?: number;
}

export interface PrivateReadLink {
    action: 'read';
    /** The path as given, from `private/`. */
    path: string;
    url: string;
    /** When the link stops working, as an ISO time. */
    expiresAt: string;
}

export interface PrivateUploadLink {
    action: 'write';
    path: string;
    /** Where the browser posts the form. */
    url: string;
    /** The form's fields, posted as they are and before the file, which goes last as `file`. */
    fields: Record<string, string>;
    contentType: string;
    maxBytes: number;
    expiresAt: string;
}

/** The error a link throws when the server cannot sign it yet: which problem, and its fix. */
export interface PrivateFileSetupError extends Error {
    code: typeof SIGNING_SETUP;
    problem: SigningProblem;
    fix: SigningFix;
}

/**
 * What is wrong with a path in the private folder, or null when it is one. Never the folder
 * itself (`private`, `private/`), and never a trailing `/`: a caller naming a folder trims it.
 */
export function privatePathProblem(path: unknown, what = 'path'): string | null {
    if (typeof path !== 'string' || !path) return `${what} must be a path in the private folder, such as private/invoices/a.pdf`;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(path)) return `${what} has a control character in it`;
    if (path === PRIVATE_FOLDER || path === `${PRIVATE_FOLDER}/`) return `${what} must name something inside the private folder, not the folder itself`;
    if (path.startsWith('/') || path.includes('\\')) return `${what} "${path}" must be written from private/, without a leading / or a \\`;
    const parts = path.split('/');
    if (parts[0] !== PRIVATE_FOLDER) return `${what} "${path}" is outside the private folder: it must start with private/`;
    if (parts.slice(1).some((p) => p === '' || p === '.' || p === '..')) return `${what} "${path}" has an empty, . or .. part`;
    if (Buffer.byteLength(arcStoragePrefix() + path) > MAX_NAME_BYTES) return `${what} is longer than Cloud Storage allows (${MAX_NAME_BYTES} bytes)`;
    return null;
}

/** The path, checked, or an error that says what is wrong. */
function checkedPath(path: unknown, fn: string, what = 'path'): string {
    const problem = privatePathProblem(path, what);
    if (problem) throw new Error(`${fn}: ${problem}.`);
    return path as string;
}

/** The install's bucket. */
export function privateBucket() {
    const name = arcStorageBucket();
    return name ? storage.bucket(name) : storage.bucket();
}

/**
 * Folders a core rule opens one level down (`users/{userDocId}/...` and the like to admins,
 * `avatars/{uid}/...` to the account with that uid): as the upload folder, they would open
 * `{folder}/private/...` there. scripts/arc-configure.mjs refuses the same names.
 */
export const RESERVED_UPLOAD_FOLDERS = ['users', 'email-logs', 'ai-calls', 'ai-files', 'avatars'];

/**
 * What is wrong with the upload folder (`ARC_STORAGE_PREFIX`) for the private folder, or null.
 * The rules close `private/` in the first two levels only, so the upload folder must be one
 * plain folder name (letters, digits, `_` and `-`, as arc-configure takes it), and not one a
 * core rule opens one level down.
 */
export function privatePrefixProblem(prefix = arcStoragePrefix()): string | null {
    const folder = arcStoragePrefix({ ARC_STORAGE_PREFIX: prefix });
    if (!folder) return null;
    const name = folder.slice(0, -1);
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
        return `the upload folder (ARC_STORAGE_PREFIX "${folder}") must be one plain folder name, such as arccms: the rules close the private folder only in the first two levels`;
    }
    if (RESERVED_UPLOAD_FOLDERS.includes(name)) {
        return `the upload folder (ARC_STORAGE_PREFIX "${folder}") cannot be ${name}: a core rule opens ${name}/{folder}/ one level down, which would open ${name}/private/`;
    }
    return null;
}

/** The upload folder, or an error when the private folder could not be kept closed under it. */
function checkedPrefix(): string {
    const prefix = arcStoragePrefix();
    const problem = privatePrefixProblem(prefix);
    if (problem) throw new Error(`Private files: ${problem}.`);
    return prefix;
}

/** The object's name in the bucket: the upload folder, then the path. */
export function privateObjectName(path: string): string {
    return `${checkedPrefix()}${path}`;
}

/** A path from `private/`, from an object's name in the bucket (the reverse of privateObjectName). */
export function privatePathOf(objectName: string): string {
    const prefix = checkedPrefix();
    return objectName.startsWith(prefix) ? objectName.slice(prefix.length) : objectName;
}

/** A name for a download, safe in a header: no quotes, slashes, control or other unsafe characters. */
export function safeDownloadName(name: unknown): string {
    if (typeof name !== 'string') return '';
    return name
        // A lone half of a surrogate pair cannot be encoded for the header.
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
        // Direction marks could make "exe.pdf" read as "fdp.exe".
        .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f"\\/:*?<>|;%]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+/, '')
        .slice(0, 200)
        .trim();
}

/** `attachment` with the name, plain where it can be and encoded for any other character (RFC 6266). */
function attachment(name: string): string {
    const ascii = name.replace(/[^\x20-\x7e]/g, '_');
    const encoded = encodeURIComponent(name).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Seconds for a link: the default when left out, cut to the most, refused when not a positive whole number. */
function linkSeconds(value: unknown): number {
    if (value === undefined) return DEFAULT_LINK_SECONDS;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new Error('privateFileLink: expiresInSeconds must be a whole number of seconds, 1 or more.');
    }
    return Math.min(value, MAX_LINK_SECONDS);
}

const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/**
 * The emulator's address, when the functions run on the local Functions emulator with the
 * Storage emulator beside them, else ''. A deployed function never has both
 * (docs/app/app-kit.html#private-files-locally).
 */
export function storageEmulatorOrigin(env: Record<string, string | undefined> = process.env): string {
    if (env['FUNCTIONS_EMULATOR'] !== 'true') return '';
    // Only the Firebase variable: a deployed function cannot set a FIREBASE_ one in its .env.
    const host = env['FIREBASE_STORAGE_EMULATOR_HOST']?.trim() || '';
    if (!host) return '';
    return /^https?:\/\//.test(host) ? host.replace(/\/+$/, '') : `http://${host}`;
}

/** A signing failure as the setup error, with this project's fix; any other error as it is. */
async function signingError(error: unknown): Promise<unknown> {
    const problem = signingProblem(error);
    if (!problem) return error;
    const fix = await signingFix(problem);
    const what = problem === 'api-disabled'
        ? `turn on the IAM Service Account Credentials API for ${fix.project}`
        : `give the functions' service account (${fix.serviceAccount}) the Service Account Token Creator role`;
    const setup = new Error(`privateFileLink: the server cannot sign links yet: ${what}. Run: ${fix.command} (or ${fix.consoleUrl}).`) as PrivateFileSetupError;
    setup.code = SIGNING_SETUP;
    setup.problem = problem;
    setup.fix = fix;
    return setup;
}

/**
 * A short-lived link to a file in the private folder: to read it (view, or download under
 * `downloadName`), or to upload it with a form that fixes its name, its content type and its
 * largest size. 15 minutes by default, 1 hour at most.
 */
export async function privateFileLink(path: string, options?: PrivateFileLinkOptions & { action?: 'read' }): Promise<PrivateReadLink>;
export async function privateFileLink(path: string, options: PrivateFileLinkOptions & { action: 'write' }): Promise<PrivateUploadLink>;
export async function privateFileLink(path: string, options: PrivateFileLinkOptions = {}): Promise<PrivateReadLink | PrivateUploadLink> {
    checkedPath(path, 'privateFileLink');
    const action = options.action ?? 'read';
    if (action !== 'read' && action !== 'write') throw new Error('privateFileLink: action must be read or write.');
    const seconds = linkSeconds(options.expiresInSeconds);
    const expires = Date.now() + seconds * 1000;
    const expiresAt = new Date(expires).toISOString();
    const bucket = privateBucket();
    const name = privateObjectName(path);
    const file = bucket.file(name);
    const emulator = storageEmulatorOrigin();

    if (action === 'write') {
        const contentType = typeof options.contentType === 'string' ? options.contentType.trim().toLowerCase() : '';
        if (!contentType) throw new Error('privateFileLink: an upload link needs contentType, the one type the file may have.');
        if (!CONTENT_TYPE.test(contentType)) throw new Error(`privateFileLink: contentType "${options.contentType}" is not a content type such as video/mp4.`);
        const maxBytes = options.maxBytes;
        if (typeof maxBytes !== 'number' || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
            throw new Error('privateFileLink: an upload link needs maxBytes, the largest file in bytes (a whole number, 1 or more).');
        }
        if (options.downloadName !== undefined) throw new Error('privateFileLink: downloadName is for a read link.');
        if (emulator) {
            // The emulator cannot sign, and takes the same form unsigned: name and type as
            // here, but it checks neither them nor the size.
            return { action, path, url: `${emulator}/${bucket.name}`, fields: { key: name, 'Content-Type': contentType }, contentType, maxBytes, expiresAt };
        }
        try {
            const [policy] = await file.generateSignedPostPolicyV4({
                expires,
                // `key` (the name) and `bucket` are fixed by the library; the type must match
                // exactly, and the size must be in range, or Storage refuses the upload.
                fields: { 'Content-Type': contentType },
                conditions: [['content-length-range', 1, maxBytes]],
            });
            return { action, path, url: policy.url, fields: policy.fields as Record<string, string>, contentType, maxBytes, expiresAt };
        } catch (error) {
            throw await signingError(error);
        }
    }

    if (options.contentType !== undefined || options.maxBytes !== undefined) {
        throw new Error('privateFileLink: contentType and maxBytes are for an upload link (action: write).');
    }
    let disposition = '';
    if (options.downloadName !== undefined) {
        const saved = safeDownloadName(options.downloadName) || safeDownloadName(path.split('/').pop());
        disposition = attachment(saved);
    }
    if (emulator) {
        // Cloud Storage's own address on the emulator, which no rules guard (its Firebase
        // address checks storage.rules, which refuse private/ to everyone).
        const url = `${emulator}/storage/v1/b/${bucket.name}/o/${encodeURIComponent(name)}?alt=media`
            + (disposition ? `&response-content-disposition=${encodeURIComponent(disposition)}` : '');
        return { action, path, url, expiresAt };
    }
    try {
        const [url] = await file.getSignedUrl({
            version: 'v4',
            action: 'read',
            expires,
            ...(disposition ? { responseDisposition: disposition } : {}),
        });
        return { action, path, url, expiresAt };
    } catch (error) {
        throw await signingError(error);
    }
}

/**
 * The file itself, a Cloud Storage `File`, for the app's own functions: save, copy, read,
 * move or delete it on the server. Nothing is checked about the file; only the path is. Never
 * give it a Firebase download token (`getDownloadURL()` from firebase-admin/storage): such a
 * link skips the rules and never ends.
 */
export function privateFile(path: string): PrivateStorageFile {
    checkedPath(path, 'privateFile');
    return privateBucket().file(privateObjectName(path));
}

/**
 * Delete everything under one folder of the private folder, such as an app's cleanup of one
 * customer's files. Only that folder: `private/a` never touches `private/ab/`. Never the
 * private folder itself.
 */
export async function deletePrivateFolder(folder: string): Promise<void> {
    const trimmed = typeof folder === 'string' && folder.endsWith('/') ? folder.slice(0, -1) : folder;
    checkedPath(trimmed, 'deletePrivateFolder', 'folder');
    await privateBucket().deleteFiles({ prefix: `${privateObjectName(trimmed)}/` });
}
