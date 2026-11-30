/**
 * The app kit's private files (specs/private-files-spec.md, PF-D4 to PF-D6, PF-D11, PF-D14):
 * paths inside `private/` only, the install's upload folder and bucket, link lifetimes, upload
 * forms that fix the name, type and size, download names, and setup problems with their fix.
 * The bucket is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
    const files = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();
    const fileFor = (name: string) => {
        let f = files.get(name);
        if (!f) {
            f = {
                getSignedUrl: vi.fn(async () => [`https://storage.googleapis.com/signed/${name}`]),
                generateSignedPostPolicyV4: vi.fn(async () => [{ url: 'https://storage.googleapis.com/the-bucket/', fields: { key: name, policy: 'p', 'x-goog-signature': 's' } }]),
            };
            files.set(name, f);
        }
        return { name, ...f };
    };
    const bucket = { name: 'the-bucket', file: vi.fn(fileFor), deleteFiles: vi.fn(async () => undefined) };
    return { files, bucket, bucketNames: [] as Array<string | undefined> };
});

vi.mock('../init.js', () => ({
    db: {},
    owner: {},
    storage: { bucket: (name?: string) => { h.bucketNames.push(name); return h.bucket; } },
}));
// The fix names this project; the metadata server is not asked.
vi.mock('../auth/signInSetup.js', async (importActual) => {
    const actual = await importActual<typeof import('../auth/signInSetup.js')>();
    return { ...actual, signingFix: async (problem: 'token-creator-missing' | 'api-disabled') => actual.fixFor(problem, 'demo-project', 'fn@demo-project.iam.gserviceaccount.com') };
});

import {
    DEFAULT_LINK_SECONDS, MAX_LINK_SECONDS, SIGNING_SETUP, deletePrivateFolder, privateFile, privateFileLink, privatePrefixProblem, safeDownloadName,
} from '../app-kit/privateFiles.js';

const ENV_KEYS = ['ARC_STORAGE_PREFIX', 'ARC_STORAGE_BUCKET', 'FUNCTIONS_EMULATOR', 'FIREBASE_STORAGE_EMULATOR_HOST', 'STORAGE_EMULATOR_HOST'];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    vi.clearAllMocks();
    h.files.clear();
    h.bucketNames.length = 0;
    for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    vi.useRealTimers();
});

const file = (name: string) => h.files.get(name)!;

describe('paths', () => {
    const OUTSIDE = [
        '../private/a.pdf', '/private/x', 'privatex/y', 'private', 'private/', 'private//a.pdf', 'private/./a.pdf',
        'private/a/../../users/rec-1/a.jpg', 'private/a/..', 'users/rec-1/a.jpg', 'mediaImages/a.png', 'Private/a.pdf',
        'private\\a.pdf', 'private/a\u0000.pdf', 'private/a\n.pdf', '', ` private/a.pdf`,
    ];

    it('refuses every path outside private/, before touching the bucket', async () => {
        for (const path of OUTSIDE) {
            await expect(privateFileLink(path), path).rejects.toThrow(/privateFileLink: /);
            await expect(privateFileLink(path, { action: 'write', contentType: 'video/mp4', maxBytes: 10 }), path).rejects.toThrow(/privateFileLink: /);
            expect(() => privateFile(path), path).toThrow(/privateFile: /);
        }
        await expect(privateFileLink(undefined as never)).rejects.toThrow('must be a path in the private folder');
        expect(() => privateFile(42 as never)).toThrow('must be a path in the private folder');
        expect(h.bucket.file).not.toHaveBeenCalled();
    });

    it('says what is wrong', async () => {
        await expect(privateFileLink('privatex/y')).rejects.toThrow('is outside the private folder: it must start with private/');
        await expect(privateFileLink('private/')).rejects.toThrow('not the folder itself');
        await expect(privateFileLink('private/a/../b')).rejects.toThrow('has an empty, . or .. part');
        await expect(privateFileLink('/private/x')).rejects.toThrow('without a leading /');
        await expect(privateFileLink(`private/${'a'.repeat(1100)}`)).rejects.toThrow('longer than Cloud Storage allows');
    });

    it('adds the upload folder, and uses the install\'s bucket', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms';
        process.env['ARC_STORAGE_BUCKET'] = 'gs://other-bucket';
        const link = await privateFileLink('private/clients/c1/a.mp4');
        expect(h.bucket.file).toHaveBeenCalledWith('arccms/private/clients/c1/a.mp4');
        expect(h.bucketNames).toEqual(['other-bucket']);
        // The path comes back as it was given, from private/.
        expect(link.path).toBe('private/clients/c1/a.mp4');
        expect(privateFile('private/x.pdf').name).toBe('arccms/private/x.pdf');
    });

    it('refuses an upload folder the rules could not keep the private folder closed under', async () => {
        // Nested: private/ would be the third level, which the rules do not close.
        // users/, email-logs/, ai-calls/, ai-files/, avatars/: a core rule opens {folder}/{anything}/.
        for (const prefix of ['site/arccms', 'a b', '../x', 'my.app', 'users', 'email-logs', 'ai-calls', 'ai-files', 'avatars']) {
            process.env['ARC_STORAGE_PREFIX'] = prefix;
            expect(privatePrefixProblem(), prefix).not.toBeNull();
            await expect(privateFileLink('private/a.pdf'), prefix).rejects.toThrow(/Private files: the upload folder \(ARC_STORAGE_PREFIX/);
            expect(() => privateFile('private/a.pdf'), prefix).toThrow(/Private files: the upload folder/);
            await expect(deletePrivateFolder('private/x'), prefix).rejects.toThrow(/Private files: the upload folder/);
        }
        expect(h.bucket.file).not.toHaveBeenCalled();
        expect(h.bucket.deleteFiles).not.toHaveBeenCalled();
        for (const prefix of ['', 'arccms', 'arccms/', '/site', 'my-app_files1']) {
            process.env['ARC_STORAGE_PREFIX'] = prefix;
            expect(privatePrefixProblem(), prefix).toBeNull();
        }
        // A prefix passed in is read as the setting would be: with or without its slash.
        expect(privatePrefixProblem('arccms')).toBeNull();
        expect(privatePrefixProblem('avatars')).toMatch(/cannot be avatars/);
    });

    it('uses the project\'s default bucket at the root when nothing is configured', async () => {
        await privateFileLink('private/a.pdf');
        expect(h.bucket.file).toHaveBeenCalledWith('private/a.pdf');
        expect(h.bucketNames).toEqual([undefined]);
    });
});

describe('read links', () => {
    it('are V4 signatures for 15 minutes by default, and never more than an hour', async () => {
        vi.useFakeTimers({ now: new Date('2026-11-28T10:00:00Z') });
        const link = await privateFileLink('private/a.pdf');
        expect(link).toEqual({ action: 'read', path: 'private/a.pdf', url: 'https://storage.googleapis.com/signed/private/a.pdf', expiresAt: '2026-11-28T10:15:00.000Z' });
        expect(file('private/a.pdf').getSignedUrl).toHaveBeenCalledWith({ version: 'v4', action: 'read', expires: Date.parse('2026-11-28T10:15:00Z') });
        expect(DEFAULT_LINK_SECONDS).toBe(900);

        expect((await privateFileLink('private/a.pdf', { expiresInSeconds: 120 })).expiresAt).toBe('2026-11-28T10:02:00.000Z');
        expect((await privateFileLink('private/a.pdf', { expiresInSeconds: 3600 })).expiresAt).toBe('2026-11-28T11:00:00.000Z');
        // Whatever the app asks, an hour at most.
        expect((await privateFileLink('private/a.pdf', { expiresInSeconds: 7 * 86_400 })).expiresAt).toBe('2026-11-28T11:00:00.000Z');
        expect(MAX_LINK_SECONDS).toBe(3600);
    });

    it('refuse an expiry that is not a positive whole number of seconds', async () => {
        for (const bad of [0, -5, 1.5, Number.NaN, '60', null]) {
            await expect(privateFileLink('private/a.pdf', { expiresInSeconds: bad as never }), String(bad)).rejects.toThrow('expiresInSeconds must be a whole number');
        }
    });

    it('save under downloadName, with unsafe characters removed', async () => {
        await privateFileLink('private/inv/42.pdf', { downloadName: 'Invoice 42.pdf' });
        expect(file('private/inv/42.pdf').getSignedUrl).toHaveBeenCalledWith(expect.objectContaining({
            responseDisposition: `attachment; filename="Invoice 42.pdf"; filename*=UTF-8''Invoice%2042.pdf`,
        }));
        h.files.clear();
        await privateFileLink('private/inv/42.pdf', { downloadName: 'a"b/c\\d\r\n;e:.pdf' });
        expect(file('private/inv/42.pdf').getSignedUrl.mock.calls[0][0].responseDisposition).toBe(`attachment; filename="abcde.pdf"; filename*=UTF-8''abcde.pdf`);
        h.files.clear();
        // Nothing usable left: the file's own name.
        await privateFileLink('private/inv/42.pdf', { downloadName: '"/\\' });
        expect(file('private/inv/42.pdf').getSignedUrl.mock.calls[0][0].responseDisposition).toContain('filename="42.pdf"');
        h.files.clear();
        // Any language, encoded for the header, plain where it can be.
        await privateFileLink('private/inv/42.pdf', { downloadName: "Facture d'été.pdf" });
        expect(file('private/inv/42.pdf').getSignedUrl.mock.calls[0][0].responseDisposition)
            .toBe(`attachment; filename="Facture d'_t_.pdf"; filename*=UTF-8''Facture%20d%27%C3%A9t%C3%A9.pdf`);
    });

    it('open the file inline when no downloadName is given', async () => {
        await privateFileLink('private/a.mp4');
        expect(file('private/a.mp4').getSignedUrl.mock.calls[0][0]).not.toHaveProperty('responseDisposition');
    });

    it('refuse the upload options', async () => {
        await expect(privateFileLink('private/a.pdf', { contentType: 'application/pdf' })).rejects.toThrow('are for an upload link');
        await expect(privateFileLink('private/a.pdf', { maxBytes: 10 })).rejects.toThrow('are for an upload link');
        await expect(privateFileLink('private/a.pdf', { action: 'delete' as never })).rejects.toThrow('action must be read or write');
    });

    it('safeDownloadName keeps ordinary names and drops what a header cannot carry', () => {
        expect(safeDownloadName('Client cut v2 (final).mp4')).toBe('Client cut v2 (final).mp4');
        expect(safeDownloadName('..\\..\\etc/passwd')).toBe('etcpasswd');
        expect(safeDownloadName('  a   b  ')).toBe('a b');
        expect(safeDownloadName(7)).toBe('');
        // Direction marks that would show "invoice\u202Efdp.exe" as "invoiceexe.pdf", and a lone surrogate.
        expect(safeDownloadName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
        expect(safeDownloadName('a\uD800b.pdf')).toBe('ab.pdf');
        expect(safeDownloadName('\u{1F600} smile.pdf')).toBe('\u{1F600} smile.pdf');
        expect(safeDownloadName('x'.repeat(300))).toHaveLength(200);
    });
});

describe('upload links', () => {
    it('are a signed form that fixes the name, the type and the largest size', async () => {
        vi.useFakeTimers({ now: new Date('2026-11-28T10:00:00Z') });
        const link = await privateFileLink('private/a.mp4', { action: 'write', contentType: 'Video/MP4', maxBytes: 500_000_000 });
        expect(file('private/a.mp4').generateSignedPostPolicyV4).toHaveBeenCalledWith({
            expires: Date.parse('2026-11-28T10:15:00Z'),
            fields: { 'Content-Type': 'video/mp4' },
            conditions: [['content-length-range', 1, 500_000_000]],
        });
        expect(link).toEqual({
            action: 'write', path: 'private/a.mp4', url: 'https://storage.googleapis.com/the-bucket/',
            fields: { key: 'private/a.mp4', policy: 'p', 'x-goog-signature': 's' },
            contentType: 'video/mp4', maxBytes: 500_000_000, expiresAt: '2026-11-28T10:15:00.000Z',
        });
        // Longest an hour, as for reading.
        await privateFileLink('private/b.mp4', { action: 'write', contentType: 'video/mp4', maxBytes: 1, expiresInSeconds: 86_400 });
        expect(file('private/b.mp4').generateSignedPostPolicyV4.mock.calls[0][0].expires).toBe(Date.parse('2026-11-28T11:00:00Z'));
    });

    it('need contentType and maxBytes, both sensible', async () => {
        const write = (o: object) => privateFileLink('private/a.mp4', { action: 'write', ...o } as never);
        await expect(write({ maxBytes: 10 })).rejects.toThrow('an upload link needs contentType');
        await expect(write({ contentType: '  ', maxBytes: 10 })).rejects.toThrow('an upload link needs contentType');
        await expect(write({ contentType: 'video' , maxBytes: 10 })).rejects.toThrow('is not a content type');
        await expect(write({ contentType: 'video/mp4; charset=x', maxBytes: 10 })).rejects.toThrow('is not a content type');
        await expect(write({ contentType: 'video/mp4' })).rejects.toThrow('an upload link needs maxBytes');
        for (const bad of [0, -1, 2.5, '10', Number.MAX_VALUE]) {
            await expect(write({ contentType: 'video/mp4', maxBytes: bad }), String(bad)).rejects.toThrow('an upload link needs maxBytes');
        }
        await expect(write({ contentType: 'video/mp4', maxBytes: 10, downloadName: 'x.mp4' })).rejects.toThrow('downloadName is for a read link');
        expect(h.files.get('private/a.mp4')?.generateSignedPostPolicyV4 ?? vi.fn()).not.toHaveBeenCalled();
    });
});

describe('setup problems (PF-D11)', () => {
    const NO_ROLE = Object.assign(new Error("Permission 'iam.serviceAccounts.signBlob' denied on resource (or it may not exist)."), { name: 'SigningError' });
    const API_OFF = Object.assign(new Error('IAM Service Account Credentials API has not been used in project 123 before or it is disabled.'), { name: 'SigningError' });

    it('name the missing Token Creator role, with this project\'s command and console page', async () => {
        h.bucket.file('private/a.pdf'); file('private/a.pdf').getSignedUrl.mockRejectedValueOnce(NO_ROLE);
        const error = await privateFileLink('private/a.pdf').catch((e) => e);
        expect(error).toMatchObject({ code: SIGNING_SETUP, problem: 'token-creator-missing' });
        expect(error.fix.command).toBe('gcloud iam service-accounts add-iam-policy-binding fn@demo-project.iam.gserviceaccount.com --member=serviceAccount:fn@demo-project.iam.gserviceaccount.com --role=roles/iam.serviceAccountTokenCreator --project=demo-project');
        expect(error.fix.consoleUrl).toBe('https://console.cloud.google.com/iam-admin/iam?project=demo-project');
        expect(error.message).toContain('Service Account Token Creator role');
        expect(error.message).toContain(error.fix.command);
    });

    it('name the IAM Credentials API when it is off, for an upload link too', async () => {
        h.bucket.file('private/a.mp4'); file('private/a.mp4').generateSignedPostPolicyV4.mockRejectedValueOnce(API_OFF);
        const error = await privateFileLink('private/a.mp4', { action: 'write', contentType: 'video/mp4', maxBytes: 10 }).catch((e) => e);
        expect(error).toMatchObject({ code: SIGNING_SETUP, problem: 'api-disabled' });
        expect(error.fix.command).toBe('gcloud services enable iamcredentials.googleapis.com --project=demo-project');
        expect(error.message).toContain('IAM Service Account Credentials API');
    });

    it('pass any other failure through as it is', async () => {
        const other = new Error('network down');
        h.bucket.file('private/a.pdf'); file('private/a.pdf').getSignedUrl.mockRejectedValueOnce(other);
        await expect(privateFileLink('private/a.pdf')).rejects.toBe(other);
    });
});

describe('deletePrivateFolder', () => {
    it('deletes only under that folder, with or without the trailing /', async () => {
        await deletePrivateFolder('private/clients/c1');
        await deletePrivateFolder('private/clients/c2/');
        expect(h.bucket.deleteFiles.mock.calls).toEqual([[{ prefix: 'private/clients/c1/' }], [{ prefix: 'private/clients/c2/' }]]);
    });

    it('adds the upload folder', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms/';
        await deletePrivateFolder('private/clients/c1');
        expect(h.bucket.deleteFiles).toHaveBeenCalledWith({ prefix: 'arccms/private/clients/c1/' });
    });

    it('refuses the private folder itself and any folder outside it', async () => {
        for (const folder of ['private', 'private/', 'private//', '', 'users', 'privatex', '../private/a', 'private/../users']) {
            await expect(deletePrivateFolder(folder), folder).rejects.toThrow('deletePrivateFolder: folder');
        }
        expect(h.bucket.deleteFiles).not.toHaveBeenCalled();
    });
});

describe('on the local emulator (PF-D14)', () => {
    beforeEach(() => {
        process.env['FUNCTIONS_EMULATOR'] = 'true';
        process.env['FIREBASE_STORAGE_EMULATOR_HOST'] = '127.0.0.1:9199';
    });

    it('gives a plain emulator link to read, without signing', async () => {
        const link = await privateFileLink('private/a b.pdf');
        expect(link.url).toBe('http://127.0.0.1:9199/storage/v1/b/the-bucket/o/private%2Fa%20b.pdf?alt=media');
        const download = await privateFileLink('private/a.pdf', { downloadName: 'A.pdf' });
        expect(download.url).toContain('&response-content-disposition=attachment%3B%20filename%3D%22A.pdf%22');
        expect(h.files.get('private/a.pdf')!.getSignedUrl).not.toHaveBeenCalled();
    });

    it('gives the same upload form, unsigned, to the emulator', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms';
        const link = await privateFileLink('private/a.mp4', { action: 'write', contentType: 'video/mp4', maxBytes: 10 });
        expect(link).toMatchObject({ url: 'http://127.0.0.1:9199/the-bucket', fields: { key: 'arccms/private/a.mp4', 'Content-Type': 'video/mp4' } });
        expect(h.files.get('arccms/private/a.mp4')!.generateSignedPostPolicyV4).not.toHaveBeenCalled();
    });

    it('still checks the path and the options', async () => {
        await expect(privateFileLink('users/a.jpg')).rejects.toThrow('outside the private folder');
        await expect(privateFileLink('private/a.mp4', { action: 'write', contentType: 'video/mp4' })).rejects.toThrow('needs maxBytes');
    });

    it('never takes STORAGE_EMULATOR_HOST alone, which a deployed .env could set', async () => {
        delete process.env['FIREBASE_STORAGE_EMULATOR_HOST'];
        process.env['STORAGE_EMULATOR_HOST'] = 'http://127.0.0.1:9199';
        await privateFileLink('private/a.pdf');
        expect(file('private/a.pdf').getSignedUrl).toHaveBeenCalled();
    });

    it('signs as usual when only one of the two is set, as in a deployed project', async () => {
        delete process.env['FUNCTIONS_EMULATOR'];
        await privateFileLink('private/a.pdf');
        expect(file('private/a.pdf').getSignedUrl).toHaveBeenCalled();
        process.env['FUNCTIONS_EMULATOR'] = 'true';
        delete process.env['FIREBASE_STORAGE_EMULATOR_HOST'];
        h.files.clear();
        await privateFileLink('private/a.pdf');
        expect(file('private/a.pdf').getSignedUrl).toHaveBeenCalled();
    });
});
