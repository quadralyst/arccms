/**
 * Private media per user (specs/private-media-spec.md, PM-D8, PM-D11): keeps the owner-only
 * mark on the media library's files in step with the setting.
 *
 * The Storage rules cannot read Firestore without a cross-service rule (an IAM grant on every
 * project), so each library file carries the mark itself: `arcOwnerOnly: 'true'` in its custom
 * metadata while Settings, Misc, "Private media per user" is on. A marked file is its
 * uploader's (`arcOwnerUid`) and the admins'. The browser marks what it uploads while the
 * setting is on; this marks every file when the setting goes on and unmarks them when it goes
 * off, so turning it off gives back exactly the rules of before.
 */
import { logger } from 'firebase-functions';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { arcDocument, arcStorageBucket, arcStoragePrefix } from '../arc-config.js';
import { db, storage } from '../init.js';

/** The library's own folders, under the install's upload folder (as the browser's LIBRARY_FOLDERS). */
export const LIBRARY_FOLDERS = ['mediaImages', 'mediaFiles'] as const;
/** The custom metadata keys (as the browser's STORAGE_OWNER_KEY and STORAGE_OWNER_ONLY_KEY). */
export const OWNER_KEY = 'arcOwnerUid';
export const OWNER_ONLY_KEY = 'arcOwnerOnly';
/** Files per page of the listing; the setting is read again before each page. */
export const PAGE_SIZE = 500;
/** Files changed at once. */
export const PARALLEL = 20;
/**
 * A second pass this long after the change catches files uploaded from a page that still held
 * the old setting (a browser keeps it for 30 seconds, and an upload takes a while).
 */
export const SETTLE_AFTER_MS = 2 * 60 * 1000;
/** Passes one run makes at most, should the setting keep moving while it runs. */
export const MAX_PASSES = 6;
/** A failed run is tried again (retry: true) for this long, then left with an error in the log. */
export const RETRY_FOR_MS = 6 * 60 * 60 * 1000;

/** Whether a Settings/misc document has the setting on. Only `true` is on (PM-D3). */
export function privatePerUserOf(data: Record<string, unknown> | undefined | null): boolean {
    return data?.['mediaPrivatePerUser'] === true;
}

/** The metadata change a file needs for the setting to hold, or null when it already does. */
export function markChange(custom: Record<string, unknown> | undefined | null, on: boolean): Record<string, string | null> | null {
    const marked = custom?.[OWNER_ONLY_KEY];
    if (on) return marked === 'true' ? null : { [OWNER_ONLY_KEY]: 'true' };
    return marked === undefined || marked === null ? null : { [OWNER_ONLY_KEY]: null };
}

/** The few parts of a Cloud Storage file and bucket this uses, so a spec can stand in for them. */
export interface MarkableFile {
    name: string;
    metadata?: { metadata?: Record<string, unknown> | null };
    setMetadata(metadata: { metadata: Record<string, string | null> }): Promise<unknown>;
}
export interface MarkableBucket {
    getFiles(query: { prefix: string; maxResults: number; autoPaginate: false; pageToken?: string }): Promise<[MarkableFile[], { pageToken?: string } | null | undefined, ...unknown[]]>;
}

export interface SyncResult {
    checked: number;
    changed: number;
    /** The setting moved while this ran: the newer run does the rest. */
    stopped: boolean;
}

/**
 * Marks (on) or unmarks (off) every file in the library's folders under `prefix`, touching only
 * files that need it. Before each page it asks `stillWanted`, and stops when the setting is no
 * longer `on`. Safe to run twice: it only ever moves a file toward the setting.
 */
export async function syncMarks(bucket: MarkableBucket, prefix: string, on: boolean, stillWanted: () => Promise<boolean>): Promise<SyncResult> {
    const result: SyncResult = { checked: 0, changed: 0, stopped: false };
    for (const folder of LIBRARY_FOLDERS) {
        let pageToken: string | undefined;
        do {
            if (!(await stillWanted())) return { ...result, stopped: true };
            const [files, next] = await bucket.getFiles({ prefix: `${prefix}${folder}/`, maxResults: PAGE_SIZE, autoPaginate: false, ...(pageToken ? { pageToken } : {}) });
            for (let i = 0; i < files.length; i += PARALLEL) {
                await Promise.all(files.slice(i, i + PARALLEL).map(async (file) => {
                    result.checked++;
                    const change = markChange(file.metadata?.metadata, on);
                    if (!change) return;
                    await file.setMetadata({ metadata: change });
                    result.changed++;
                }));
            }
            pageToken = next?.pageToken || undefined;
        } while (pageToken);
    }
    return result;
}

export interface SettleResult {
    checked: number;
    changed: number;
    passes: number;
    /** The setting as the last pass left the files. */
    on: boolean;
    /** False when MAX_PASSES ran out with the setting still moving. */
    settled: boolean;
}

/**
 * Brings the files to the setting and keeps them there (PM-D11). After each pass it reads the
 * setting again: when it moved, the next pass follows it, so a run stopped by a newer change
 * never leaves its last files the wrong way (the newer run may have passed them already). When
 * it holds, one more pass SETTLE_AFTER_MS after the change catches late uploads.
 */
export async function settleMarks(
    pass: (on: boolean, stillWanted: () => Promise<boolean>) => Promise<SyncResult>,
    readSetting: () => Promise<boolean>,
    first: boolean,
    changedAtMs: number,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
    now: () => number = Date.now,
): Promise<SettleResult> {
    const result: SettleResult = { checked: 0, changed: 0, passes: 0, on: first, settled: false };
    let latePassDone = false;
    while (result.passes < MAX_PASSES) {
        const want = result.on;
        const done = await pass(want, async () => (await readSetting()) === want);
        result.passes++;
        result.checked += done.checked;
        result.changed += done.changed;
        const current = await readSetting();
        if (current !== want) {
            result.on = current;
            continue;
        }
        if (latePassDone) return { ...result, settled: true };
        const wait = changedAtMs + SETTLE_AFTER_MS - now();
        if (wait > 0) await sleep(wait);
        latePassDone = true;
    }
    return result;
}

/** Whether a failed run of an event that happened at `eventTime` should be tried again. */
export function shouldRetry(eventTime: string | undefined, now = Date.now()): boolean {
    const at = eventTime ? Date.parse(eventTime) : NaN;
    return Number.isNaN(at) || now - at < RETRY_FOR_MS;
}

export const syncMediaOwnerMarks = onDocumentWritten(
    { ...arcDocument('Settings/misc'), retry: true, timeoutSeconds: 540, memory: '512MiB' },
    async (event) => {
        const before = privatePerUserOf(event.data?.before?.data());
        const after = privatePerUserOf(event.data?.after?.data());
        if (before === after) return;

        const bucketName = arcStorageBucket();
        const bucket = (bucketName ? storage.bucket(bucketName) : storage.bucket()) as unknown as MarkableBucket;
        const readSetting = async () => privatePerUserOf((await db.collection('Settings').doc('misc').get()).data());
        const changedAt = event.time ? Date.parse(event.time) : NaN;
        try {
            const result = await settleMarks(
                (on, stillWanted) => syncMarks(bucket, arcStoragePrefix(), on, stillWanted),
                readSetting,
                after,
                Number.isNaN(changedAt) ? Date.now() : changedAt,
            );
            const summary = `Private media per user ${result.on ? 'on' : 'off'}: ${result.changed} changes to ${result.checked} library files in ${result.passes} passes.`;
            if (result.settled) logger.info(summary);
            else logger.warn(`${summary} The setting kept changing; the run for its last change finishes the work.`);
        } catch (error) {
            if (!shouldRetry(event.time)) {
                logger.error(`Private media per user ${after ? 'on' : 'off'}: the library files could not all be ${after ? 'marked' : 'unmarked'}, and the retries have run out. To try again, turn the setting off and save, then on and save.`, error);
                return;
            }
            throw error;
        }
    },
);
