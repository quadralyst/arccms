/**
 * syncMediaOwnerMarks (specs/private-media-spec.md, PM-D8, PM-D11): the owner-only mark on the
 * library's files follows the setting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const miscGet = vi.fn();
const getFiles = vi.fn();
const bucketFn = vi.fn((_name?: string) => ({ getFiles }));

vi.mock('../init', () => ({
    db: { collection: vi.fn(() => ({ doc: vi.fn(() => ({ get: miscGet })) })) },
    storage: { bucket: (name?: string) => bucketFn(name) },
    owner: {},
}));
vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentWritten: vi.fn((_options: unknown, handler: unknown) => handler),
}));
vi.mock('firebase-functions', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import {
    markChange, privatePerUserOf, settleMarks, shouldRetry, syncMarks, syncMediaOwnerMarks,
    MAX_PASSES, PAGE_SIZE, RETRY_FOR_MS, SETTLE_AFTER_MS, type MarkableFile, type SyncResult,
} from './syncMediaOwnerMarks.js';

type Handler = (event: unknown) => Promise<void>;
const handler = syncMediaOwnerMarks as unknown as Handler;

function file(name: string, custom?: Record<string, string>): MarkableFile & { setMetadata: ReturnType<typeof vi.fn> } {
    return { name, metadata: custom ? { metadata: custom } : {}, setMetadata: vi.fn(async () => undefined) };
}

// Three minutes back, past the late pass's wait, so a spec never sleeps.
function event(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined, time = new Date(Date.now() - 3 * 60_000).toISOString()) {
    return {
        time,
        data: {
            before: { data: () => before },
            after: { data: () => after },
        },
    };
}

describe('syncMediaOwnerMarks', () => {
    beforeEach(() => {
        delete process.env.ARC_STORAGE_PREFIX;
        delete process.env.ARC_STORAGE_BUCKET;
    });
    afterEach(() => vi.clearAllMocks());

    it('listens to Settings/misc, retries, and has time for a large library', () => {
        const options = vi.mocked(onDocumentWritten).mock.calls[0][0] as unknown as Record<string, unknown>;
        expect(options['document']).toBe('Settings/misc');
        expect(options['retry']).toBe(true);
        expect(options['timeoutSeconds']).toBe(540);
    });

    describe('markChange', () => {
        it('marks an unmarked file when on, and leaves a marked one', () => {
            expect(markChange(undefined, true)).toEqual({ arcOwnerOnly: 'true' });
            expect(markChange({ arcOwnerUid: 'u1' }, true)).toEqual({ arcOwnerOnly: 'true' });
            expect(markChange({ arcOwnerOnly: 'false' }, true)).toEqual({ arcOwnerOnly: 'true' });
            expect(markChange({ arcOwnerOnly: 'true' }, true)).toBeNull();
        });

        it('removes any mark when off, and leaves an unmarked file alone (its owner stays)', () => {
            expect(markChange({ arcOwnerOnly: 'true', arcOwnerUid: 'u1' }, false)).toEqual({ arcOwnerOnly: null });
            expect(markChange({ arcOwnerUid: 'u1' }, false)).toBeNull();
            expect(markChange(null, false)).toBeNull();
        });
    });

    it('reads only true as on', () => {
        expect(privatePerUserOf({ mediaPrivatePerUser: true })).toBe(true);
        expect(privatePerUserOf({ mediaPrivatePerUser: 'true' })).toBe(false);
        expect(privatePerUserOf(undefined)).toBe(false);
    });

    describe('syncMarks', () => {
        it('walks both library folders under the upload folder, page by page, changing only what needs it', async () => {
            const a = file('arccms/mediaImages/a.webp', { arcOwnerUid: 'u1' });
            const b = file('arccms/mediaImages/b.webp', { arcOwnerUid: 'u2', arcOwnerOnly: 'true' });
            const c = file('arccms/mediaImages/c.webp');
            const d = file('arccms/mediaFiles/d.pdf');
            getFiles
                .mockResolvedValueOnce([[a, b], { pageToken: 'next' }])
                .mockResolvedValueOnce([[c], null])
                .mockResolvedValueOnce([[d], undefined]);
            const result = await syncMarks({ getFiles }, 'arccms/', true, async () => true);
            expect(getFiles.mock.calls.map((call) => call[0])).toEqual([
                { prefix: 'arccms/mediaImages/', maxResults: PAGE_SIZE, autoPaginate: false },
                { prefix: 'arccms/mediaImages/', maxResults: PAGE_SIZE, autoPaginate: false, pageToken: 'next' },
                { prefix: 'arccms/mediaFiles/', maxResults: PAGE_SIZE, autoPaginate: false },
            ]);
            expect(a.setMetadata).toHaveBeenCalledWith({ metadata: { arcOwnerOnly: 'true' } });
            expect(b.setMetadata).not.toHaveBeenCalled();
            expect(c.setMetadata).toHaveBeenCalledWith({ metadata: { arcOwnerOnly: 'true' } });
            expect(d.setMetadata).toHaveBeenCalled();
            expect(result).toEqual({ checked: 4, changed: 3, stopped: false });
        });

        it('stops before the next page when the setting has moved again', async () => {
            const a = file('mediaImages/a.webp');
            getFiles.mockResolvedValueOnce([[a], { pageToken: 'next' }]);
            const wanted = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
            const result = await syncMarks({ getFiles }, '', false, wanted);
            expect(getFiles).toHaveBeenCalledTimes(1);
            expect(result.stopped).toBe(true);
        });

        it('throws when a file cannot be changed, so the run is tried again', async () => {
            const a = file('mediaImages/a.webp');
            a.setMetadata.mockRejectedValueOnce(new Error('quota'));
            getFiles.mockResolvedValueOnce([[a], null]);
            await expect(syncMarks({ getFiles }, '', true, async () => true)).rejects.toThrow('quota');
        });
    });

    describe('the trigger', () => {
        it('does nothing unless the setting changes (absent and false are both off)', async () => {
            await handler(event(undefined, { mediaPrivatePerUser: false, mediaMaxSize: 1200 }));
            await handler(event({ mediaPrivatePerUser: true }, { mediaPrivatePerUser: true, mediaMaxSize: 800 }));
            await handler(event({ showPoweredBy: true }, { showPoweredBy: false }));
            expect(getFiles).not.toHaveBeenCalled();
            expect(bucketFn).not.toHaveBeenCalled();
        });

        it('marks every library file when the setting goes on, in the bucket and folder the install uses', async () => {
            process.env.ARC_STORAGE_PREFIX = 'arccms';
            process.env.ARC_STORAGE_BUCKET = 'gs://site-bucket';
            const a = file('arccms/mediaImages/a.webp');
            getFiles.mockResolvedValue([[a], null]);
            miscGet.mockResolvedValue({ data: () => ({ mediaPrivatePerUser: true }) });
            await handler(event({ mediaPrivatePerUser: false }, { mediaPrivatePerUser: true }));
            expect(bucketFn).toHaveBeenCalledWith('site-bucket');
            expect(getFiles.mock.calls[0][0].prefix).toBe('arccms/mediaImages/');
            expect(a.setMetadata).toHaveBeenCalledWith({ metadata: { arcOwnerOnly: 'true' } });
        });

        it('unmarks them when it goes off', async () => {
            const a = file('mediaFiles/a.pdf', { arcOwnerOnly: 'true', arcOwnerUid: 'u1' });
            getFiles.mockResolvedValue([[a], null]);
            miscGet.mockResolvedValue({ data: () => ({ mediaPrivatePerUser: false }) });
            await handler(event({ mediaPrivatePerUser: true }, undefined));
            expect(a.setMetadata).toHaveBeenCalledWith({ metadata: { arcOwnerOnly: null } });
        });

        it('fails a recent event so it is tried again, and gives up on an old one with an error in the log', async () => {
            const { logger } = await import('firebase-functions');
            miscGet.mockResolvedValue({ data: () => ({ mediaPrivatePerUser: true }) });
            getFiles.mockRejectedValue(new Error('unavailable'));
            await expect(handler(event({}, { mediaPrivatePerUser: true }))).rejects.toThrow('unavailable');
            const old = new Date(Date.now() - RETRY_FOR_MS - 1000).toISOString();
            await expect(handler(event({}, { mediaPrivatePerUser: true }, old))).resolves.toBeUndefined();
            expect(logger.error).toHaveBeenCalled();
        });
    });

    describe('settleMarks', () => {
        const pass = (seen: boolean[]) => vi.fn(async (on: boolean): Promise<SyncResult> => {
            seen.push(on);
            return { checked: 1, changed: 1, stopped: false };
        });

        it('makes a late pass SETTLE_AFTER_MS after the change, for uploads from pages that held the old setting', async () => {
            const seen: boolean[] = [];
            const sleep = vi.fn(async () => undefined);
            const result = await settleMarks(pass(seen), async () => true, true, 1_000, sleep, () => 31_000);
            expect(seen).toEqual([true, true]);
            expect(sleep).toHaveBeenCalledWith(SETTLE_AFTER_MS - 30_000);
            expect(result).toEqual({ checked: 2, changed: 2, passes: 2, on: true, settled: true });
        });

        it('does not wait when the change is already that old', async () => {
            const sleep = vi.fn(async () => undefined);
            await settleMarks(pass([]), async () => false, false, 0, sleep, () => SETTLE_AFTER_MS + 1);
            expect(sleep).not.toHaveBeenCalled();
        });

        // On, then off a moment later: the off run may pass the files before the on run marks
        // them, so the on run, seeing the setting move, unmarks them itself.
        it('follows the setting when it moves during a pass, so no file is left marked with it off', async () => {
            const seen: boolean[] = [];
            const reads = [false, false, false];
            const result = await settleMarks(pass(seen), async () => reads.shift() ?? false, true, 0, async () => undefined, () => SETTLE_AFTER_MS);
            expect(seen).toEqual([true, false, false]);
            expect(result.on).toBe(false);
            expect(result.settled).toBe(true);
        });

        it('stops after MAX_PASSES while the setting keeps moving, leaving the work to the run for its last change', async () => {
            let flip = false;
            const seen: boolean[] = [];
            const result = await settleMarks(pass(seen), async () => (flip = !flip), true, 0, async () => undefined, () => SETTLE_AFTER_MS);
            expect(result.passes).toBe(MAX_PASSES);
            expect(result.settled).toBe(false);
        });
    });

    it('retries an event with no time it can read', () => {
        expect(shouldRetry(undefined)).toBe(true);
        expect(shouldRetry('garbage')).toBe(true);
        expect(shouldRetry(new Date(Date.now() - 1000).toISOString())).toBe(true);
        expect(shouldRetry(new Date(Date.now() - RETRY_FOR_MS - 1).toISOString())).toBe(false);
    });
});
