/**
 * Nothing else in core opens a private file for an admin (specs/private-files-spec.md, section 7):
 * the folder as the rules see it, and Settings, AI's file reader, which serves a file a call's
 * record names, refusing one a purpose saved in the private folder.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ file: vi.fn(), named: true }));

vi.mock('../init.js', () => ({
    owner: {},
    db: { collection: () => ({ where: () => ({ limit: () => ({ get: async () => ({ empty: !h.named }) }) }) }) },
    storage: { bucket: () => ({ file: h.file }) },
}));
vi.mock('../search/auth.js', () => ({ requireAdmin: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (...args: unknown[]) => args[args.length - 1],
    HttpsError: class HttpsError extends Error {
        constructor(public code: string, msg: string) { super(msg); }
    },
}));

import { inPrivateFolder } from '../private-files/folder.js';
import { readAiFile } from '../ai/callables/readAiFile.js';

beforeEach(() => {
    vi.clearAllMocks();
    h.named = true;
    h.file.mockImplementation(() => ({ getMetadata: async () => [{ size: 3, contentType: 'image/png' }], download: async () => [Buffer.from('abc')] }));
});

describe('inPrivateFolder', () => {
    it('is a folder named private in the first or second level, as the rules close it', () => {
        for (const p of ['private/a.png', 'private/x/y.mp4', 'arccms/private/a.png', 'site/private/x/y.pdf']) expect(inPrivateFolder(p), p).toBe(true);
        for (const p of ['private', 'private.pdf', 'privates/a.png', 'my-private/a.png', 'arccms/private', 'a/b/private/c.png', 'mediaImages/a.png']) expect(inPrivateFolder(p), p).toBe(false);
    });
});

describe('readAiFile', () => {
    const read = (path: string) => (readAiFile as unknown as (r: unknown) => Promise<unknown>)({ data: { path }, auth: { uid: 'a', token: { arccms_role: 'admin' } } });

    it('refuses a file a call saved in the private folder, even when its record names it, before reading it', async () => {
        for (const path of ['private/voices/v1.mp3', 'arccms/private/voices/v1.mp3']) {
            await expect(read(path), path).rejects.toMatchObject({ code: 'permission-denied', message: expect.stringContaining('Private files') });
        }
        expect(h.file).not.toHaveBeenCalled();
    });

    it('still reads a file a call saved in the app\'s own folder', async () => {
        await expect(read('app/voices/v1.mp3')).resolves.toBeTruthy();
        expect(h.file).toHaveBeenCalledWith('app/voices/v1.mp3');
    });
});
