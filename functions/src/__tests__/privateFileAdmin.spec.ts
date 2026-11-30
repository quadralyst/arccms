/**
 * Admin, Private files (specs/private-files-spec.md, PF-D7 to PF-D10, PF-D13): the admin role as
 * the account is now, one record per view, download and delete written before the answer, paths
 * inside private/ only, listing one folder level 100 at a time, and the 365 day cleanup.
 * Storage and Firestore are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The shared setup's Timestamp has no fromMillis or toMillis; the cleanup needs both.
vi.mock('firebase-admin/firestore', () => {
    class Timestamp {
        constructor(private readonly ms: number) {}
        static now() { return new Timestamp(Date.now()); }
        static fromMillis(ms: number) { return new Timestamp(ms); }
        toMillis() { return this.ms; }
    }
    return { Timestamp };
});
import { Timestamp } from 'firebase-admin/firestore';

const h = vi.hoisted(() => {
    const events: string[] = [];
    const accounts: Record<string, { uid: string; email?: string; disabled?: boolean; customClaims?: Record<string, unknown> }> = {};
    const entries = new Map<string, Record<string, unknown>>();
    let nextId = 1;
    const state = { recordFails: false, deleteError: null as unknown, signError: null as unknown, metadata: { size: '2048', contentType: 'application/pdf', updated: '2026-11-20T10:00:00Z' } as Record<string, unknown> | null };
    const entryRef = (id: string) => ({
        id,
        set: vi.fn(async (data: Record<string, unknown>) => {
            if (state.recordFails) throw new Error('firestore down');
            events.push(`record:${data['action']}`);
            entries.set(id, data);
        }),
        update: vi.fn(async (data: Record<string, unknown>) => { entries.set(id, { ...entries.get(id), ...data }); }),
        delete: vi.fn(),
    });
    // A query over the entries: where (== on a field, < on `at`), orderBy `at` desc, startAfter, limit.
    const queryOver = (filters: Array<[string, string, unknown]>, order: boolean, after: string | null, max: number) => ({
        where: (field: string, op: string, value: unknown) => queryOver([...filters, [field, op, value]], order, after, max),
        orderBy: (field: string, dir: string) => { if (field !== 'at' || dir !== 'desc') throw new Error('unexpected order'); return queryOver(filters, true, after, max); },
        startAfter: (snap: { id: string }) => queryOver(filters, order, snap.id, max),
        limit: (n: number) => queryOver(filters, order, after, n),
        get: async () => {
            let rows = [...entries.entries()].filter(([, d]) => filters.every(([field, op, value]) => op === '=='
                ? d[field] === value
                : (d['at'] as { toMillis(): number }).toMillis() < (value as { toMillis(): number }).toMillis()));
            if (order) rows.sort((a, b) => (b[1]['at'] as { toMillis(): number }).toMillis() - (a[1]['at'] as { toMillis(): number }).toMillis());
            if (after) rows = rows.slice(rows.findIndex(([id]) => id === after) + 1);
            const docs = rows.slice(0, max).map(([id, d]) => ({ id, ref: { id }, data: () => d }));
            queries.push({ filters, after });
            return { empty: docs.length === 0, size: docs.length, docs };
        },
    });
    const queries: Array<{ filters: Array<[string, string, unknown]>; after: string | null }> = [];
    const collection = vi.fn(() => ({
        ...queryOver([], false, null, Infinity),
        doc: (id?: string) => id ? { id, get: async () => ({ id, exists: entries.has(id) }) } : entryRef(`e${nextId++}`),
    }));
    const db = {
        collection,
        batch: () => {
            const gone: string[] = [];
            return { delete: (ref: { id: string }) => gone.push(ref.id), commit: async () => { gone.forEach((id) => entries.delete(id)); } };
        },
    };
    const owner = { getUser: vi.fn(async (uid: string) => { const a = accounts[uid]; if (!a) throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' }); return a; }) };
    const fileFor = (name: string) => ({
        name,
        setMetadata: vi.fn(async (m: Record<string, unknown>) => { events.push(`setMetadata:${JSON.stringify(m)}`); }),
        getMetadata: vi.fn(async () => { if (!state.metadata) throw Object.assign(new Error('No such object'), { code: 404 }); return [state.metadata]; }),
        getSignedUrl: vi.fn(async (cfg: Record<string, unknown>) => {
            if (state.signError) throw state.signError;
            events.push('sign');
            return [`https://signed.example/${name}${cfg['responseDisposition'] ? '?download' : ''}`];
        }),
        delete: vi.fn(async () => { if (state.deleteError) throw state.deleteError; events.push('delete'); }),
    });
    const listing = { files: [] as Array<{ name: string; metadata: Record<string, unknown> }>, prefixes: [] as string[], next: null as null | { pageToken: string } };
    const bucket = {
        name: 'the-bucket',
        file: vi.fn(fileFor),
        getFiles: vi.fn(async () => [listing.files, listing.next, { prefixes: listing.prefixes }]),
    };
    return { events, accounts, entries, queries, state, db, owner, bucket, listing, reset: () => { nextId = 1; } };
});

vi.mock('../init.js', () => ({ db: h.db, owner: h.owner, storage: { bucket: () => h.bucket } }));
vi.mock('../auth/signInSetup.js', async (importActual) => {
    const actual = await importActual<typeof import('../auth/signInSetup.js')>();
    return { ...actual, signingFix: async (problem: 'token-creator-missing' | 'api-disabled') => actual.fixFor(problem, 'demo-project', 'fn@demo-project.iam.gserviceaccount.com') };
});
vi.mock('firebase-functions/v2/https', () => ({
    onCall: (...args: unknown[]) => args[args.length - 1],
    HttpsError: class HttpsError extends Error {
        constructor(public code: string, msg: string, public details?: unknown) { super(msg); }
    },
}));

import { deletePrivateFile, listPrivateFileActivity, listPrivateFiles, openPrivateFile, ADMIN_REQUIRED, FILE_GONE, PRIVATE_PAGE_SIZE } from '../private-files/callables.js';
import { purgePrivateFileActivity, PRIVATE_FILE_ACTIVITY } from '../private-files/activity.js';

type Handler = (request: unknown) => Promise<any>;
const call = (fn: unknown, data: Record<string, unknown>, uid: string | null = 'admin-uid', token: Record<string, unknown> = { arccms_role: 'admin', email: 'token@x.com' }) =>
    (fn as Handler)({ data, auth: uid ? { uid, token } : undefined });

beforeEach(() => {
    vi.clearAllMocks();
    h.events.length = 0;
    h.entries.clear();
    h.queries.length = 0;
    h.reset();
    h.state.recordFails = false;
    h.state.deleteError = null;
    h.state.signError = null;
    h.state.metadata = { size: '2048', contentType: 'application/pdf', updated: '2026-11-20T10:00:00Z' };
    h.listing.files = [];
    h.listing.prefixes = [];
    h.listing.next = null;
    for (const k of Object.keys(h.accounts)) delete h.accounts[k];
    h.accounts['admin-uid'] = { uid: 'admin-uid', email: 'ada@x.com', customClaims: { arccms_role: 'admin' } };
    h.accounts['member-uid'] = { uid: 'member-uid', email: 'm@x.com', customClaims: { arccms_role: 'user' } };
    h.accounts['editor-uid'] = { uid: 'editor-uid', email: 'e@x.com', customClaims: { arccms_role: 'editor' } };
    // Was an admin when the token was made; the role is gone from the account since.
    h.accounts['ex-admin-uid'] = { uid: 'ex-admin-uid', email: 'x@x.com', customClaims: { arccms_role: 'user' } };
    h.accounts['blocked-uid'] = { uid: 'blocked-uid', email: 'b@x.com', disabled: true, customClaims: { arccms_role: 'admin' } };
    delete process.env['ARC_STORAGE_PREFIX'];
    delete process.env['FUNCTIONS_EMULATOR'];
});

const CALLS: Array<[string, unknown, Record<string, unknown>]> = [
    ['listPrivateFiles', listPrivateFiles, { folder: 'private' }],
    ['openPrivateFile', openPrivateFile, { path: 'private/a.pdf' }],
    ['deletePrivateFile', deletePrivateFile, { path: 'private/a.pdf' }],
    ['listPrivateFileActivity', listPrivateFileActivity, {}],
];

describe('who may call them (PF-D7)', () => {
    for (const [name, fn, data] of CALLS) {
        it(`${name} refuses a signed-out caller, a member, an editor, a disabled admin and an unknown account`, async () => {
            await expect(call(fn, data, null)).rejects.toMatchObject({ code: 'unauthenticated' });
            await expect(call(fn, data, 'member-uid', { arccms_role: 'user' })).rejects.toMatchObject({ code: 'permission-denied', message: ADMIN_REQUIRED });
            await expect(call(fn, data, 'editor-uid', { arccms_role: 'editor' })).rejects.toMatchObject({ code: 'permission-denied' });
            await expect(call(fn, data, 'blocked-uid')).rejects.toMatchObject({ code: 'permission-denied' });
            await expect(call(fn, data, 'nobody-uid')).rejects.toMatchObject({ code: 'permission-denied' });
            expect(h.bucket.file).not.toHaveBeenCalled();
            expect(h.bucket.getFiles).not.toHaveBeenCalled();
            expect(h.entries.size).toBe(0);
            expect(h.queries).toEqual([]);
        });

        it(`${name} refuses someone whose token still says admin but whose role was removed`, async () => {
            await expect(call(fn, data, 'ex-admin-uid', { arccms_role: 'admin' })).rejects.toMatchObject({ code: 'permission-denied' });
            expect(h.owner.getUser).toHaveBeenCalledWith('ex-admin-uid');
            expect(h.entries.size).toBe(0);
        });
    }

    it('lets in an admin made one since the token was issued: the account decides', async () => {
        await expect(call(openPrivateFile, { path: 'private/a.pdf' }, 'admin-uid', { arccms_role: 'user' })).resolves.toMatchObject({ name: 'a.pdf' });
    });
});

describe('paths (PF-D6)', () => {
    it('refuses any path outside private/, before reading anything', async () => {
        for (const path of ['users/rec-1/a.jpg', '../private/a.pdf', '/private/a.pdf', 'privatex/a.pdf', 'private', 'private/', 'private/a/../../users/x', '', 42, undefined]) {
            await expect(call(openPrivateFile, { path }), String(path)).rejects.toMatchObject({ code: 'invalid-argument' });
            await expect(call(deletePrivateFile, { path }), String(path)).rejects.toMatchObject({ code: 'invalid-argument' });
        }
        for (const folder of ['users', 'privatex', '../private', 'private/a/../..', 'private//a', 42]) {
            await expect(call(listPrivateFiles, { folder }), String(folder)).rejects.toMatchObject({ code: 'invalid-argument' });
        }
        expect(h.bucket.file).not.toHaveBeenCalled();
        expect(h.bucket.getFiles).not.toHaveBeenCalled();
        expect(h.entries.size).toBe(0);
    });
});

describe('openPrivateFile', () => {
    it('records one view, then returns a 15 minute link that opens the file', async () => {
        const opened = await call(openPrivateFile, { path: 'private/clients/c1/brief.pdf' });
        expect(opened).toMatchObject({ url: 'https://signed.example/private/clients/c1/brief.pdf', name: 'brief.pdf', contentType: 'application/pdf', size: 2048 });
        expect(Date.parse(opened.expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);
        expect(Date.parse(opened.expiresAt) - Date.now()).toBeLessThanOrEqual(15 * 60_000);
        expect([...h.entries.values()]).toEqual([expect.objectContaining({
            uid: 'admin-uid', email: 'ada@x.com', action: 'view', path: 'private/clients/c1/brief.pdf', size: 2048, contentType: 'application/pdf', at: expect.any(Timestamp),
        })]);
        expect(h.db.collection).toHaveBeenCalledWith(PRIVATE_FILE_ACTIVITY);
        expect(h.events).toEqual(['sign', 'record:view']);
    });

    it('records one download, and the link saves the file under its own name', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms';
        const opened = await call(openPrivateFile, { path: 'private/clients/c1/brief.pdf', download: true });
        expect(opened.url).toBe('https://signed.example/arccms/private/clients/c1/brief.pdf?download');
        const signed = h.bucket.file.mock.results.at(-1)!.value.getSignedUrl.mock.calls[0][0];
        expect(signed.responseDisposition).toContain('attachment; filename="brief.pdf"');
        // The record names the path from private/, as the admin saw it.
        expect([...h.entries.values()]).toEqual([expect.objectContaining({ action: 'download', path: 'private/clients/c1/brief.pdf' })]);
    });

    it('returns no link when the record cannot be written', async () => {
        h.state.recordFails = true;
        await expect(call(openPrivateFile, { path: 'private/a.pdf' })).rejects.toThrow('firestore down');
        expect(h.entries.size).toBe(0);
    });

    it('says a file that is gone is gone, recording nothing', async () => {
        h.state.metadata = null;
        await expect(call(openPrivateFile, { path: 'private/a.pdf' })).rejects.toMatchObject({ code: 'not-found', message: FILE_GONE, details: { reason: 'gone' } });
        expect(h.entries.size).toBe(0);
    });

    it('gives the signing setup problem with its fix, recording nothing', async () => {
        h.state.signError = Object.assign(new Error("Permission 'iam.serviceAccounts.signBlob' denied"), { name: 'SigningError' });
        await expect(call(openPrivateFile, { path: 'private/a.pdf' })).rejects.toMatchObject({
            code: 'failed-precondition',
            details: {
                reason: 'signing-setup', problem: 'token-creator-missing',
                command: expect.stringContaining('--role=roles/iam.serviceAccountTokenCreator --project=demo-project'),
                consoleUrl: 'https://console.cloud.google.com/iam-admin/iam?project=demo-project',
            },
        });
        h.state.signError = new Error('IAM Service Account Credentials API has not been used in project 1 before or it is disabled');
        await expect(call(openPrivateFile, { path: 'private/a.pdf' })).rejects.toMatchObject({ details: { problem: 'api-disabled', command: 'gcloud services enable iamcredentials.googleapis.com --project=demo-project' } });
        expect(h.entries.size).toBe(0);
    });

    it('ends a Firebase download token the file carries, before linking it', async () => {
        h.state.metadata = { size: '1', contentType: 'image/png', metadata: { firebaseStorageDownloadTokens: 'abc-123' } };
        await call(openPrivateFile, { path: 'private/a.png' });
        expect(h.events).toEqual(['setMetadata:{"metadata":{"firebaseStorageDownloadTokens":null}}', 'sign', 'record:view']);
        h.events.length = 0;
        h.state.metadata = { size: '1', contentType: 'image/png' };
        await call(openPrivateFile, { path: 'private/a.png' });
        expect(h.events).toEqual(['sign', 'record:view']);
    });

    it('uses the account\'s email, else the token\'s', async () => {
        delete h.accounts['admin-uid'].email;
        await call(openPrivateFile, { path: 'private/a.pdf' });
        expect([...h.entries.values()][0]['email']).toBe('token@x.com');
    });
});

describe('deletePrivateFile', () => {
    it('records one delete before deleting the file', async () => {
        await expect(call(deletePrivateFile, { path: 'private/a.pdf' })).resolves.toEqual({ deleted: true });
        expect(h.events).toEqual(['record:delete', 'delete']);
        expect([...h.entries.values()]).toEqual([expect.objectContaining({ uid: 'admin-uid', action: 'delete', path: 'private/a.pdf', size: 2048 })]);
    });

    it('deletes nothing when the record cannot be written', async () => {
        h.state.recordFails = true;
        await expect(call(deletePrivateFile, { path: 'private/a.pdf' })).rejects.toThrow('firestore down');
        expect(h.events).not.toContain('delete');
    });

    it('marks the record failed when the delete does not go through', async () => {
        h.state.deleteError = new Error('storage down');
        await expect(call(deletePrivateFile, { path: 'private/a.pdf' })).rejects.toMatchObject({ code: 'internal' });
        expect([...h.entries.values()]).toEqual([expect.objectContaining({ action: 'delete', failed: true })]);
    });

    it('says a file already gone is gone, and counts one gone in the meantime as deleted', async () => {
        h.state.metadata = null;
        await expect(call(deletePrivateFile, { path: 'private/a.pdf' })).rejects.toMatchObject({ code: 'not-found', details: { reason: 'gone' } });
        expect(h.entries.size).toBe(0);
        h.state.metadata = { size: 1 };
        h.state.deleteError = Object.assign(new Error('No such object'), { code: 404 });
        await expect(call(deletePrivateFile, { path: 'private/a.pdf' })).resolves.toEqual({ deleted: true });
        expect([...h.entries.values()][0]).not.toHaveProperty('failed');
    });
});

describe('listPrivateFiles (PF-D13)', () => {
    it('lists one folder level, subfolders then files, 100 at a time, paths from private/', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms';
        h.listing.prefixes = ['arccms/private/clients/c1/', 'arccms/private/clients/c2/', 'arccms/private/clients//'];
        h.listing.files = [
            // The folder's own marker is not a file in it.
            { name: 'arccms/private/clients/', metadata: { size: '0' } },
            { name: 'arccms/private/clients/readme.txt', metadata: { size: '12', contentType: 'text/plain', updated: '2026-11-01T00:00:00Z' } },
            { name: 'arccms/private/clients/cut.mp4', metadata: { size: 5_000_000, contentType: 'video/mp4', timeCreated: '2026-11-02T00:00:00Z' } },
        ];
        h.listing.next = { pageToken: 'page-2' };
        const page = await call(listPrivateFiles, { folder: 'private/clients/' });
        expect(h.bucket.getFiles).toHaveBeenCalledWith({ prefix: 'arccms/private/clients/', delimiter: '/', maxResults: PRIVATE_PAGE_SIZE, autoPaginate: false });
        expect(PRIVATE_PAGE_SIZE).toBe(100);
        expect(page).toEqual({
            folder: 'private/clients',
            folders: [{ name: 'c1', path: 'private/clients/c1' }, { name: 'c2', path: 'private/clients/c2' }],
            files: [
                { name: 'readme.txt', path: 'private/clients/readme.txt', size: 12, contentType: 'text/plain', updated: '2026-11-01T00:00:00Z', openable: true },
                { name: 'cut.mp4', path: 'private/clients/cut.mp4', size: 5_000_000, contentType: 'video/mp4', updated: '2026-11-02T00:00:00Z', openable: true },
            ],
            nextPageToken: 'page-2',
        });
    });

    it('starts at the private folder, passes the page token on, and records nothing', async () => {
        await expect(call(listPrivateFiles, {})).resolves.toMatchObject({ folder: 'private', folders: [], files: [], nextPageToken: null });
        expect(h.bucket.getFiles).toHaveBeenLastCalledWith(expect.objectContaining({ prefix: 'private/' }));
        await call(listPrivateFiles, { folder: 'private/a', pageToken: 'page-2' });
        expect(h.bucket.getFiles).toHaveBeenLastCalledWith(expect.objectContaining({ prefix: 'private/a/', pageToken: 'page-2' }));
        expect(h.entries.size).toBe(0);
    });

    it('marks a file named outside Arc CMS, which no path here can name, as one it cannot open', async () => {
        h.listing.files = [
            { name: 'private/a\u0007.pdf', metadata: { size: '1' } },
            { name: 'private/ok.pdf', metadata: { size: '1' } },
        ];
        const page = await call(listPrivateFiles, {});
        expect(page.files.map((f: { name: string; openable: boolean }) => [f.name, f.openable])).toEqual([['a\u0007.pdf', false], ['ok.pdf', true]]);
    });

    it('says the upload folder is the problem, for every file callable, before touching the bucket', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'users';
        for (const [fn, data] of [[listPrivateFiles, {}], [openPrivateFile, { path: 'private/a.pdf' }], [deletePrivateFile, { path: 'private/a.pdf' }]] as const) {
            await expect(call(fn, data)).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'upload-folder', problem: expect.stringMatching(/cannot be users/) } });
        }
        expect(h.bucket.getFiles).not.toHaveBeenCalled();
        expect(h.entries.size).toBe(0);
        // The record stays readable: it does not live in Storage.
        await expect(call(listPrivateFileActivity, {})).resolves.toMatchObject({ entries: [] });
    });

    it('refuses a page token that is not one', async () => {
        await expect(call(listPrivateFiles, { pageToken: 42 })).rejects.toMatchObject({ code: 'invalid-argument' });
        await expect(call(listPrivateFiles, { pageToken: 'x'.repeat(2000) })).rejects.toMatchObject({ code: 'invalid-argument' });
    });
});

describe('listPrivateFileActivity (PF-D8)', () => {
    const at = (iso: string) => Timestamp.fromMillis(Date.parse(iso)) as unknown as { toDate(): Date };
    const entry = (uid: string, action: string, iso: string) => {
        const t = at(iso);
        Object.assign(t, { toDate: () => new Date(iso) });
        return { uid, email: `${uid}@x.com`, action, path: 'private/a.pdf', size: 1, contentType: 'application/pdf', at: t };
    };

    it('reads the record newest first, by admin and action, with the time as ISO', async () => {
        h.entries.set('a', entry('u1', 'view', '2026-11-01T10:00:00Z'));
        h.entries.set('b', entry('u2', 'delete', '2026-11-03T10:00:00Z'));
        h.entries.set('c', entry('u1', 'download', '2026-11-02T10:00:00Z'));
        const all = await call(listPrivateFileActivity, {});
        expect(all.entries.map((e: { id: string }) => e.id)).toEqual(['b', 'c', 'a']);
        expect(all.entries[0]).toMatchObject({ id: 'b', uid: 'u2', action: 'delete', at: '2026-11-03T10:00:00.000Z' });
        expect(all.next).toBeNull();
        expect((await call(listPrivateFileActivity, { uid: 'u1' })).entries.map((e: { id: string }) => e.id)).toEqual(['c', 'a']);
        expect((await call(listPrivateFileActivity, { uid: 'u1', action: 'view' })).entries.map((e: { id: string }) => e.id)).toEqual(['a']);
        expect(h.db.collection).toHaveBeenCalledWith(PRIVATE_FILE_ACTIVITY);
    });

    it('pages 50 at a time, and continues after the last entry', async () => {
        for (let i = 0; i < 60; i++) h.entries.set(`e${String(i).padStart(2, '0')}`, entry('u1', 'view', new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()));
        const first = await call(listPrivateFileActivity, {});
        expect(first.entries).toHaveLength(50);
        expect(first.next).toBe('e10');
        const second = await call(listPrivateFileActivity, { after: first.next });
        expect(second.entries.map((e: { id: string }) => e.id)).toEqual(['e09', 'e08', 'e07', 'e06', 'e05', 'e04', 'e03', 'e02', 'e01', 'e00']);
        expect(second.next).toBeNull();
    });

    it('gives no next page when exactly a page is left, so Load more never comes back empty', async () => {
        for (let i = 0; i < 50; i++) h.entries.set(`e${String(i).padStart(2, '0')}`, entry('u1', 'view', new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString()));
        const only = await call(listPrivateFileActivity, {});
        expect(only.entries).toHaveLength(50);
        expect(only.next).toBeNull();
    });

    it('refuses a filter or a page that is not one, and says when the page to continue after is gone', async () => {
        await expect(call(listPrivateFileActivity, { action: 'rename' })).rejects.toMatchObject({ code: 'invalid-argument' });
        await expect(call(listPrivateFileActivity, { uid: 42 })).rejects.toMatchObject({ code: 'invalid-argument' });
        await expect(call(listPrivateFileActivity, { after: '../x' })).rejects.toMatchObject({ code: 'invalid-argument' });
        await expect(call(listPrivateFileActivity, { after: 'gone1' })).rejects.toMatchObject({ code: 'not-found', details: { reason: 'gone' } });
    });
});

describe('purgePrivateFileActivity (PF-D10)', () => {
    it('deletes entries older than 365 days and keeps the rest', async () => {
        const now = new Date('2026-11-28T03:45:00Z');
        const daysAgo = (d: number) => Timestamp.fromMillis(now.getTime() - d * 86_400_000);
        h.entries.set('old', { action: 'view', at: daysAgo(366) });
        h.entries.set('older', { action: 'delete', at: daysAgo(900) });
        h.entries.set('kept', { action: 'download', at: daysAgo(364) });
        expect(await purgePrivateFileActivity(now)).toBe('2 private file activity entries older than 365 days deleted');
        expect([...h.entries.keys()]).toEqual(['kept']);
    });
});
