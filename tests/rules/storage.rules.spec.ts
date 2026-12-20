/**
 * Storage rules: staff-only writes, plus each member's own avatar folder (CO1).
 * Runs against the emulator: `npm run test:rules`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment,
    RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteObject, getBytes, list, listAll, ref, updateMetadata, uploadBytes } from 'firebase/storage';
import { ALLOWED_FILES, MAX_FILE_BYTES } from '../../src/shared/utils/media-files';
import { STAFF_FILE_TYPES } from '../../src/shared/utils/staff-files';

let env: RulesTestEnvironment;

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const asImage = { contentType: 'image/png' };

const alice = () => env.authenticatedContext('alice-uid').storage();
const admin = () => env.authenticatedContext('admin-uid', { arccms_role: 'admin' }).storage();
// A host app's own admin in a shared sign-in pool (CO-D7): not an ArcCMS admin.
const hostAdmin = () => env.authenticatedContext('host-uid', { role: 'admin' }).storage();
const anon = () => env.unauthenticatedContext().storage();
const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).storage();

beforeAll(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-arccms-rules',
        storage: { rules: readFileSync(resolve(__dirname, '../../.arc-build/storage.rules'), 'utf8') },
    });
});

afterAll(async () => {
    await env?.cleanup();
});

beforeEach(async () => {
    await env.clearStorage();
    await env.withSecurityRulesDisabled(async (ctx) => {
        await uploadBytes(ref(ctx.storage(), 'mediaImages/site.png'), png, asImage);
    });
});

describe('storage', () => {
    it('keeps reads public', async () => {
        await assertSucceeds(getBytes(ref(anon(), 'mediaImages/site.png')));
    });

    it('refuses a signed-in non-admin writing to the media library', async () => {
        await assertFails(uploadBytes(ref(alice(), 'mediaImages/evil.png'), png, asImage));
        await assertFails(uploadBytes(ref(alice(), 'mediaImages/site.png'), png, asImage));
        await assertFails(deleteObject(ref(alice(), 'mediaImages/site.png')));
    });

    it('refuses a plain `role` claim, which a host app may set (CO-D7)', async () => {
        await assertFails(uploadBytes(ref(hostAdmin(), 'mediaImages/new.png'), png, asImage));
        await assertFails(deleteObject(ref(hostAdmin(), 'mediaImages/site.png')));
    });

    it('lets an admin write anywhere', async () => {
        await assertSucceeds(uploadBytes(ref(admin(), 'mediaImages/new.png'), png, asImage));
        await assertSucceeds(uploadBytes(ref(admin(), 'imports/data.json'), png, { contentType: 'application/json' }));
    });

    it('lets a member write a photo in their own avatar folder, as the profile page names it', async () => {
        await assertSucceeds(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1731240000000.webp'), png, { contentType: 'image/webp' }));
        await assertSucceeds(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1731240000001.png'), png, asImage));
        await assertSucceeds(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1731240000002.jpg'), png, { contentType: 'image/jpeg' }));
        await assertSucceeds(deleteObject(ref(alice(), 'avatars/alice-uid/avatar-1731240000001.png')));
        await assertSucceeds(getBytes(ref(anon(), 'avatars/alice-uid/avatar-1731240000000.webp')));
    });

    it("refuses another member's folder, SVG and other types, other names and big files", async () => {
        await assertFails(uploadBytes(ref(alice(), 'avatars/bob-uid/avatar-1.png'), png, asImage));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/x.html'), png, { contentType: 'text/html' }));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1.svg'), png, { contentType: 'image/svg+xml' }));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1.png'), png, { contentType: 'image/svg+xml' }));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1.gif'), png, { contentType: 'image/gif' }));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/me.png'), png, asImage));
        await assertFails(uploadBytes(ref(alice(), 'avatars/alice-uid/avatar-1.png'), new Uint8Array(1024 * 1024), asImage));
    });

    it('refuses unauthenticated writes', async () => {
        await assertFails(uploadBytes(ref(anon(), 'avatars/alice-uid/avatar-1.png'), png, asImage));
    });
});

describe('listing the bucket', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'root.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'arccms/mediaImages/site.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'mediaFiles/guide.pdf'), png, { contentType: 'application/pdf' });
            await uploadBytes(ref(ctx.storage(), 'avatars/alice-uid/avatar-1.png'), png, asImage);
        });
    });

    it('lets anyone fetch a file by its path, and nobody but staff list a folder', async () => {
        for (const path of ['root.png', 'mediaImages/site.png', 'arccms/mediaImages/site.png', 'mediaFiles/guide.pdf']) {
            await assertSucceeds(getBytes(ref(anon(), path)));
        }
        for (const storage of [anon(), alice(), hostAdmin()]) {
            for (const folder of ['', 'mediaImages', 'arccms/mediaImages', 'mediaFiles', 'avatars/alice-uid']) {
                await assertFails(list(ref(storage, folder), { maxResults: 10 }));
            }
        }
        for (const folder of ['', 'mediaImages', 'arccms/mediaImages', 'mediaFiles', 'avatars/alice-uid']) {
            await assertSucceeds(list(ref(admin(), folder), { maxResults: 10 }));
        }
        await assertSucceeds(listAll(ref(admin(), 'mediaImages')));
        // An editor lists other folders, never the library's: its files belong to their uploaders.
        await assertSucceeds(list(ref(editor(), 'imports'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'mediaImages'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'mediaFiles'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'users'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'email-logs'), { maxResults: 10 }));
    });

    // Under the upload folder the members' folders are as closed as at the root.
    it("lets an editor list the upload folder but not the members' folders in it", async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'arccms/users/rec-alice/private.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'arccms/email-logs/log1/a.pdf'), png, { contentType: 'application/pdf' });
        });
        for (const folder of ['arccms/users', 'arccms/users/rec-alice', 'arccms/email-logs', 'arccms/ai-files']) {
            await assertFails(list(ref(editor(), folder), { maxResults: 10 }));
            await assertSucceeds(list(ref(admin(), folder), { maxResults: 10 }));
        }
        await assertSucceeds(list(ref(editor(), 'arccms'), { maxResults: 10 }));
        await assertSucceeds(list(ref(editor(), 'arccms/imports'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'arccms/mediaImages'), { maxResults: 10 }));
        await assertFails(list(ref(editor(), 'arccms/mediaFiles'), { maxResults: 10 }));
    });
});

describe('staff uploads', () => {
    it('take images, PDF, video, audio, fonts and plain data', async () => {
        const ok: Array<[string, string]> = [
            ['mediaImages/a.jpg', 'image/jpeg'], ['mediaImages/a.webp', 'image/webp'], ['mediaImages/a.gif', 'image/gif'],
            ['arccms/mediaImages/a.png', 'image/png'], ['site/brochure.pdf', 'application/pdf'], ['site/intro.mp4', 'video/mp4'],
            ['site/theme.mp3', 'audio/mpeg'], ['fonts/brand.woff2', 'font/woff2'], ['notes.txt', 'text/plain'],
        ];
        for (const [path, contentType] of ok) await assertSucceeds(uploadBytes(ref(admin(), path), png, { contentType }));
    });

    // Import Files checks a file against this list before it uploads (src/shared/utils/staff-files.ts).
    it('take every type on the Import Files list, stored as its extension names it', async () => {
        for (const [extension, contentType] of Object.entries(STAFF_FILE_TYPES)) {
            await assertSucceeds(uploadBytes(ref(editor(), `arccms/site/file.${extension}`), png, { contentType }));
        }
    });

    it('refuse pages, SVG, scripts and archives anywhere in the bucket', async () => {
        const bad: Array<[string, string]> = [
            ['page.html', 'text/html'], ['mediaImages/x.html', 'text/html'], ['mediaImages/logo.svg', 'image/svg+xml'],
            ['arccms/mediaImages/x.js', 'application/javascript'], ['site/x.js', 'text/javascript'],
            ['site/all.zip', 'application/zip'], ['site/feed.xml', 'application/xml'], ['site/raw.bin', 'application/octet-stream'],
        ];
        for (const [path, contentType] of bad) await assertFails(uploadBytes(ref(admin(), path), png, { contentType }));
    });

    it("never write into a member's folder or the avatar folders", async () => {
        for (const path of ['users/rec-alice/new.png', 'arccms/users/rec-alice/new.png', 'avatars/alice-uid/avatar-1.png', 'arccms/avatars/x/a.png']) {
            await assertFails(uploadBytes(ref(admin(), path), png, asImage));
            await assertFails(uploadBytes(ref(editor(), path), png, asImage));
        }
    });
});

describe('per-user folders (docs/app/account-contract.html)', () => {
    const owner = () => env.authenticatedContext('alice-uid', { arccms_uid: 'rec-alice' }).storage();
    const other = () => env.authenticatedContext('bob-uid', { arccms_uid: 'rec-bob' }).storage();
    const noClaim = () => env.authenticatedContext('alice-uid').storage();

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'users/rec-alice/private.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'arccms/users/rec-alice/private.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'arccms/mediaImages/site.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'root.png'), png, asImage);
        });
    });

    it('are never public, at the bucket root or under the upload folder', async () => {
        await assertFails(getBytes(ref(anon(), 'users/rec-alice/private.png')));
        await assertFails(getBytes(ref(anon(), 'arccms/users/rec-alice/private.png')));
    });

    it('can be read by their owner (the arccms_uid claim) and admins only', async () => {
        await assertSucceeds(getBytes(ref(owner(), 'users/rec-alice/private.png')));
        await assertSucceeds(getBytes(ref(owner(), 'arccms/users/rec-alice/private.png')));
        await assertSucceeds(getBytes(ref(admin(), 'users/rec-alice/private.png')));
        await assertFails(getBytes(ref(other(), 'users/rec-alice/private.png')));
        await assertFails(getBytes(ref(noClaim(), 'users/rec-alice/private.png')));
    });

    it('cannot be written by their owner without an app rule', async () => {
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/new.png'), png, asImage));
    });

    it('take the owner\'s feedback files (a JPEG screenshot, a voice note), create only', async () => {
        const audio = { contentType: 'audio/mp4' };
        const jpeg = { contentType: 'image/jpeg' };
        await assertSucceeds(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f1/screenshot.jpg'), png, jpeg));
        // Review F: only the two files the button makes, by name and type.
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f2/screenshot.jpg'), png, { contentType: 'image/svg+xml' }));
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f2/photo.png'), png, asImage));
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f2/voice.mp3'), png, { contentType: 'audio/mpeg' }));
        await assertSucceeds(uploadBytes(ref(owner(), 'arccms/users/rec-alice/feedback/f1/voice.mp4'), png, audio));
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f1/notes.txt'), png, { contentType: 'text/plain' }));
        await assertFails(uploadBytes(ref(other(), 'users/rec-alice/feedback/f1/screenshot.jpg'), png, asImage));
        await assertFails(uploadBytes(ref(owner(), 'users/rec-alice/feedback/f1/screenshot.jpg'), png, jpeg)); // no overwrite
    });

    it("let an admin delete a feedback file with its feedback, and nobody else", async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'users/rec-alice/feedback/f9/screenshot.jpg'), png, { contentType: 'image/jpeg' });
            await uploadBytes(ref(ctx.storage(), 'arccms/users/rec-alice/feedback/f9/voice.webm'), png, { contentType: 'audio/webm' });
        });
        await assertFails(deleteObject(ref(owner(), 'users/rec-alice/feedback/f9/screenshot.jpg')));
        await assertFails(deleteObject(ref(editor(), 'users/rec-alice/feedback/f9/screenshot.jpg')));
        await assertSucceeds(deleteObject(ref(admin(), 'users/rec-alice/feedback/f9/screenshot.jpg')));
        await assertSucceeds(deleteObject(ref(admin(), 'arccms/users/rec-alice/feedback/f9/voice.webm')));
    });

    it('leave everything else public, under the upload folder and at the root', async () => {
        await assertSucceeds(getBytes(ref(anon(), 'arccms/mediaImages/site.png')));
        await assertSucceeds(getBytes(ref(anon(), 'root.png')));
    });
});

describe('email log files (specs/app-email-spec.md, AE-D8)', () => {
    const editor = () => env.authenticatedContext('ed-uid', { arccms_role: 'editor' }).storage();
    const csv = { contentType: 'text/csv' };

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'email-logs/log1/1-sales.csv'), png, csv);
            await uploadBytes(ref(ctx.storage(), 'arccms/email-logs/log1/1-sales.csv'), png, csv);
        });
    });

    it('are never public, at the bucket root or under the upload folder', async () => {
        await assertFails(getBytes(ref(anon(), 'email-logs/log1/1-sales.csv')));
        await assertFails(getBytes(ref(anon(), 'arccms/email-logs/log1/1-sales.csv')));
        await assertFails(getBytes(ref(alice(), 'email-logs/log1/1-sales.csv')));
        await assertFails(getBytes(ref(editor(), 'arccms/email-logs/log1/1-sales.csv')));
    });

    it('are read by admins, in Email Logs', async () => {
        await assertSucceeds(getBytes(ref(admin(), 'email-logs/log1/1-sales.csv')));
        await assertSucceeds(getBytes(ref(admin(), 'arccms/email-logs/log1/1-sales.csv')));
    });

    it('are written by the functions only, never from a browser', async () => {
        await assertFails(uploadBytes(ref(admin(), 'email-logs/log1/2-new.csv'), png, csv));
        await assertFails(uploadBytes(ref(admin(), 'arccms/email-logs/log1/1-sales.csv'), png, csv));
        await assertFails(uploadBytes(ref(editor(), 'arccms/email-logs/log2/1-x.csv'), png, csv));
        await assertFails(deleteObject(ref(admin(), 'email-logs/log1/1-sales.csv')));
    });
});

describe('AI record files (docs/app/ai.html)', () => {
    const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).storage();
    const jpeg = { contentType: 'image/jpeg' };

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'ai-calls/c1/1-menu.jpeg'), png, jpeg);
            await uploadBytes(ref(ctx.storage(), 'arccms/ai-calls/c1/1-menu.jpeg'), png, jpeg);
        });
    });

    it('are never public, at the bucket root or under the upload folder', async () => {
        await assertFails(getBytes(ref(anon(), 'ai-calls/c1/1-menu.jpeg')));
        await assertFails(getBytes(ref(anon(), 'arccms/ai-calls/c1/1-menu.jpeg')));
        await assertFails(getBytes(ref(alice(), 'ai-calls/c1/1-menu.jpeg')));
        await assertFails(getBytes(ref(editor(), 'arccms/ai-calls/c1/1-menu.jpeg')));
    });

    it('are read by admins', async () => {
        await assertSucceeds(getBytes(ref(admin(), 'ai-calls/c1/1-menu.jpeg')));
        await assertSucceeds(getBytes(ref(admin(), 'arccms/ai-calls/c1/1-menu.jpeg')));
    });

    it('are written by the functions only, never from a browser', async () => {
        await assertFails(uploadBytes(ref(admin(), 'ai-calls/c1/2-new.jpeg'), png, jpeg));
        await assertFails(uploadBytes(ref(editor(), 'arccms/ai-calls/c2/1-x.jpeg'), png, jpeg));
        await assertFails(deleteObject(ref(admin(), 'ai-calls/c1/1-menu.jpeg')));
    });
});

describe('Files AI made (specs/ai-media-spec.md, AM-D9)', () => {
    const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).storage();
    const pngType = { contentType: 'image/png' };
    const paths = ['ai-files/cover/2026-11/r1-1.png', 'arccms/ai-files/cover/2026-11/r1-1.png', 'ai-files/_test/cover/2026-11/r2-1.png'];

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            for (const p of paths) await uploadBytes(ref(ctx.storage(), p), png, pngType);
        });
    });

    it('are never public, at the bucket root or under the upload folder', async () => {
        for (const p of paths) {
            await assertFails(getBytes(ref(anon(), p)));
            await assertFails(getBytes(ref(alice(), p)));
            await assertFails(getBytes(ref(editor(), p)));
        }
    });

    it('are read by admins', async () => {
        for (const p of paths) await assertSucceeds(getBytes(ref(admin(), p)));
    });

    it('are written by the functions only, never from a browser', async () => {
        await assertFails(uploadBytes(ref(admin(), 'ai-files/cover/2026-11/new.png'), png, pngType));
        await assertFails(uploadBytes(ref(editor(), 'arccms/ai-files/cover/2026-11/new.png'), png, pngType));
        await assertFails(deleteObject(ref(admin(), paths[0])));
    });
});

describe('library files (docs/features/media.html, Files)', () => {
    const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).storage();
    const pdf = { contentType: 'application/pdf' };

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'mediaFiles/report-abc123.pdf'), png, pdf);
        });
    });

    it('take every allowed extension with its own content type, at the root and under the upload folder', async () => {
        for (const file of ALLOWED_FILES) {
            await assertSucceeds(uploadBytes(ref(admin(), `mediaFiles/a-x1y2z3.${file.extension}`), png, { contentType: file.contentType }));
            await assertSucceeds(uploadBytes(ref(editor(), `arccms/mediaFiles/a-x1y2z3.${file.extension}`), png, { contentType: file.contentType }));
        }
        await assertSucceeds(uploadBytes(ref(admin(), 'mediaFiles/a-x1y2z3-thumb.jpg'), png, { contentType: 'image/jpeg' }));
    });

    it('refuse a type the extension does not match, and anything not on the list', async () => {
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/page.pdf'), png, { contentType: 'text/html' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/page.html'), png, { contentType: 'text/html' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/logo.svg'), png, { contentType: 'image/svg+xml' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/all.zip'), png, { contentType: 'application/zip' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/macro.docm'), png, { contentType: 'application/vnd.ms-word.document.macroEnabled.12' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/photo.jpg'), png, { contentType: 'image/jpeg' }));
        await assertFails(uploadBytes(ref(admin(), 'arccms/mediaFiles/page.html'), png, { contentType: 'text/html' }));
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/nested/a.pdf'), png, pdf));
    });

    it('refuse a file over 20 MB', async () => {
        const big = new Uint8Array(MAX_FILE_BYTES + 1);
        await assertFails(uploadBytes(ref(admin(), 'mediaFiles/big.pdf'), big, pdf));
    }, 60_000);

    it('are written and deleted by staff only, and read by anyone', async () => {
        await assertFails(uploadBytes(ref(alice(), 'mediaFiles/a.pdf'), png, pdf));
        await assertFails(uploadBytes(ref(hostAdmin(), 'mediaFiles/a.pdf'), png, pdf));
        await assertFails(deleteObject(ref(alice(), 'mediaFiles/report-abc123.pdf')));
        await assertSucceeds(getBytes(ref(anon(), 'mediaFiles/report-abc123.pdf')));
        await assertSucceeds(updateMetadata(ref(editor(), 'mediaFiles/report-abc123.pdf'), { contentDisposition: 'inline; filename="Report.pdf"' }));
        await assertSucceeds(deleteObject(ref(editor(), 'mediaFiles/report-abc123.pdf')));
    });
});

describe('the private folder (specs/private-files-spec.md, PF-D2, PF-D3)', () => {
    const owner = () => env.authenticatedContext('alice-uid', { arccms_uid: 'rec-alice' }).storage();
    const people = { 'signed out': anon, member: alice, 'member who owns the record': owner, editor, admin };

    // Every core rule's path shape, put under `private/`: the catch-all at either level, and each
    // rule that starts with a folder wildcard. `create` names a new file (a feedback upload must be new).
    const CASES: Array<{ path: string; create: string; contentType: string }> = [
        { path: 'private/a.pdf', create: 'private/b.pdf', contentType: 'application/pdf' },
        { path: 'private/x/y.mp4', create: 'private/x/z.mp4', contentType: 'video/mp4' },
        { path: 'arccms/private/x.mp4', create: 'arccms/private/y.mp4', contentType: 'video/mp4' },
        { path: 'arccms/private/x/y.mp4', create: 'arccms/private/x/z.mp4', contentType: 'video/mp4' },
        // Any folder named private in the second level, not only under the upload folder.
        { path: 'site/private/a.png', create: 'site/private/b.png', contentType: 'image/png' },
        { path: 'private/mediaFiles/a.pdf', create: 'private/mediaFiles/b.pdf', contentType: 'application/pdf' },
        { path: 'private/users/rec-alice/a.jpg', create: 'private/users/rec-alice/b.jpg', contentType: 'image/jpeg' },
        { path: 'private/users/rec-alice/feedback/f1/screenshot.jpg', create: 'private/users/rec-alice/feedback/f2/screenshot.jpg', contentType: 'image/jpeg' },
        { path: 'private/email-logs/l1/a.pdf', create: 'private/email-logs/l1/b.pdf', contentType: 'application/pdf' },
        { path: 'private/ai-calls/r1/a.png', create: 'private/ai-calls/r1/b.png', contentType: 'image/png' },
        { path: 'private/ai-files/p/a.png', create: 'private/ai-files/p/b.png', contentType: 'image/png' },
    ];
    const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            for (const c of CASES) await uploadBytes(ref(ctx.storage(), c.path), png, { contentType: c.contentType });
        });
    });

    for (const [who, storage] of Object.entries(people)) {
        it(`refuses the ${who} every get, list, create, update and delete`, async () => {
            for (const c of CASES) {
                const type = { contentType: c.contentType };
                await assertFails(getBytes(ref(storage(), c.path)));
                await assertFails(list(ref(storage(), folderOf(c.path)), { maxResults: 10 }));
                await assertFails(uploadBytes(ref(storage(), c.create), png, type));
                // Writing over a file's content is a create; changing its details is an update.
                await assertFails(uploadBytes(ref(storage(), c.path), png, type));
                await assertFails(updateMetadata(ref(storage(), c.path), { contentDisposition: 'attachment' }));
                await assertFails(deleteObject(ref(storage(), c.path)));
            }
            for (const folder of ['private', 'arccms/private', 'private/users', 'private/users/rec-alice']) {
                await assertFails(list(ref(storage(), folder), { maxResults: 10 }));
                await assertFails(listAll(ref(storage(), folder)));
            }
        });
    }

    it('leaves the paths next to it as they were', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'mediaFiles/guide.pdf'), png, { contentType: 'application/pdf' });
            await uploadBytes(ref(ctx.storage(), 'users/rec-alice/photo.jpg'), png, { contentType: 'image/jpeg' });
            await uploadBytes(ref(ctx.storage(), 'privates/a.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'my-private/a.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'arccms/privates/a.png'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'private.pdf'), png, { contentType: 'application/pdf' });
        });
        // Public by path, as before.
        for (const path of ['mediaFiles/guide.pdf', 'privates/a.png', 'my-private/a.png', 'arccms/privates/a.png', 'private.pdf']) {
            await assertSucceeds(getBytes(ref(anon(), path)));
        }
        // A member's own folder: the owner and admins read it.
        await assertSucceeds(getBytes(ref(owner(), 'users/rec-alice/photo.jpg')));
        await assertSucceeds(getBytes(ref(admin(), 'users/rec-alice/photo.jpg')));
        await assertFails(getBytes(ref(anon(), 'users/rec-alice/photo.jpg')));
        // Staff list and write there, by type.
        for (const folder of ['privates', 'my-private', 'arccms/privates']) {
            await assertSucceeds(list(ref(editor(), folder), { maxResults: 10 }));
        }
        await assertSucceeds(list(ref(admin(), 'mediaFiles'), { maxResults: 10 }));
        await assertSucceeds(uploadBytes(ref(editor(), 'privates/b.png'), png, asImage));
        await assertSucceeds(uploadBytes(ref(admin(), 'my-private/b.png'), png, asImage));
        await assertSucceeds(uploadBytes(ref(admin(), 'private-notes.txt'), png, { contentType: 'text/plain' }));
        await assertSucceeds(uploadBytes(ref(admin(), 'mediaFiles/new-a1b2c3.pdf'), png, { contentType: 'application/pdf' }));
        await assertSucceeds(deleteObject(ref(editor(), 'privates/a.png')));
        await assertSucceeds(deleteObject(ref(admin(), 'private.pdf')));
        // A file named private at the root is no folder, and stays as it was. In a folder, the rules
        // cannot tell a file named private from a folder, so it is closed like one (the upgrade note).
        await env.withSecurityRulesDisabled(async (ctx) => {
            await uploadBytes(ref(ctx.storage(), 'private'), png, asImage);
            await uploadBytes(ref(ctx.storage(), 'site/private'), png, asImage);
        });
        await assertSucceeds(getBytes(ref(anon(), 'private')));
        await assertFails(getBytes(ref(anon(), 'site/private')));
        await assertFails(getBytes(ref(admin(), 'site/private')));
        // The bucket root still lists for staff (it shows the folder's name, never what is in it).
        await assertSucceeds(list(ref(admin(), ''), { maxResults: 10 }));
    });
});

// specs/private-media-spec.md, PM-D8, PM-D9 (section 2, Storage).
describe('media library owners (PM)', () => {
    const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).storage();
    const other = () => env.authenticatedContext('other-uid', { arccms_role: 'editor' }).storage();
    const pdf = { contentType: 'application/pdf' };
    const owned = (uid: string, ownerOnly: boolean) => ({ arcOwnerUid: uid, ...(ownerOnly ? { arcOwnerOnly: 'true' } : {}) });
    const places = [
        { folder: 'mediaImages', name: 'photo-a1b2c3-m.webp', meta: { contentType: 'image/webp' } },
        { folder: 'arccms/mediaImages', name: 'photo-a1b2c3-m.webp', meta: { contentType: 'image/webp' } },
        { folder: 'mediaFiles', name: 'report-a1b2c3.pdf', meta: pdf },
        { folder: 'arccms/mediaFiles', name: 'report-a1b2c3.pdf', meta: pdf },
    ];

    for (const place of places) {
        describe(place.folder, () => {
            const path = (who: string) => `${place.folder}/${who}-${place.name}`;
            beforeEach(async () => {
                await env.withSecurityRulesDisabled(async (ctx) => {
                    const s = ctx.storage();
                    await uploadBytes(ref(s, path('plain')), png, place.meta);
                    await uploadBytes(ref(s, path('ownedoff')), png, { ...place.meta, customMetadata: owned('other-uid', false) });
                    await uploadBytes(ref(s, path('mine')), png, { ...place.meta, customMetadata: owned('editor-uid', true) });
                    await uploadBytes(ref(s, path('theirs')), png, { ...place.meta, customMetadata: owned('other-uid', true) });
                    await uploadBytes(ref(s, path('nobody')), png, { ...place.meta, customMetadata: { arcOwnerOnly: 'true' } });
                });
            });

            it('leaves files without the mark as before: any editor writes over, changes and deletes them', async () => {
                await assertSucceeds(uploadBytes(ref(editor(), path('plain')), png, place.meta));
                await assertSucceeds(updateMetadata(ref(editor(), path('ownedoff')), { contentDisposition: 'inline' }));
                await assertSucceeds(deleteObject(ref(editor(), path('plain'))));
                await assertSucceeds(deleteObject(ref(editor(), path('ownedoff'))));
            });

            it("keeps a marked file from every editor but its owner", async () => {
                await assertFails(uploadBytes(ref(editor(), path('theirs')), png, place.meta));
                await assertFails(uploadBytes(ref(editor(), path('theirs')), png, { ...place.meta, customMetadata: owned('editor-uid', true) }));
                await assertFails(updateMetadata(ref(editor(), path('theirs')), { contentDisposition: 'inline' }));
                await assertFails(deleteObject(ref(editor(), path('theirs'))));
                await assertSucceeds(updateMetadata(ref(other(), path('theirs')), { contentDisposition: 'inline' }));
                await assertSucceeds(deleteObject(ref(other(), path('theirs'))));
            });

            it('keeps a marked file with no owner for admins', async () => {
                await assertFails(deleteObject(ref(editor(), path('nobody'))));
                await assertFails(updateMetadata(ref(editor(), path('nobody')), { contentDisposition: 'inline' }));
                await assertSucceeds(deleteObject(ref(admin(), path('nobody'))));
            });

            it('lets the owner change their marked file but never its owner or mark', async () => {
                await assertSucceeds(updateMetadata(ref(editor(), path('mine')), { contentDisposition: 'inline' }));
                await assertFails(updateMetadata(ref(editor(), path('mine')), { customMetadata: { arcOwnerOnly: null } }));
                await assertFails(updateMetadata(ref(editor(), path('mine')), { customMetadata: { arcOwnerUid: 'other-uid' } }));
                await assertFails(updateMetadata(ref(editor(), path('ownedoff')), { customMetadata: { arcOwnerOnly: 'true' } }));
                await assertSucceeds(uploadBytes(ref(editor(), path('mine')), png, { ...place.meta, customMetadata: owned('editor-uid', true) }));
                await assertSucceeds(deleteObject(ref(editor(), path('mine'))));
            });

            it('takes a new upload that names its uploader or nobody, never another person', async () => {
                await assertSucceeds(uploadBytes(ref(editor(), path('new1')), png, place.meta));
                await assertSucceeds(uploadBytes(ref(editor(), path('new2')), png, { ...place.meta, customMetadata: owned('editor-uid', true) }));
                await assertFails(uploadBytes(ref(editor(), path('new3')), png, { ...place.meta, customMetadata: owned('other-uid', true) }));
                await assertFails(uploadBytes(ref(editor(), path('new4')), png, { ...place.meta, customMetadata: owned('other-uid', false) }));
            });

            it('lets an admin do anything, marks included', async () => {
                await assertSucceeds(uploadBytes(ref(admin(), path('theirs')), png, { ...place.meta, customMetadata: owned('other-uid', true) }));
                await assertSucceeds(updateMetadata(ref(admin(), path('mine')), { customMetadata: { arcOwnerOnly: null } }));
                await assertSucceeds(deleteObject(ref(admin(), path('theirs'))));
            });

            it('keeps reads public and lists for admins, whatever the mark', async () => {
                await assertSucceeds(getBytes(ref(anon(), path('theirs'))));
                await assertSucceeds(getBytes(ref(anon(), path('nobody'))));
                await assertSucceeds(list(ref(admin(), place.folder), { maxResults: 10 }));
                await assertFails(list(ref(editor(), place.folder), { maxResults: 10 }));
            });

            it('still refuses members, visitors and a host app admin', async () => {
                await assertFails(deleteObject(ref(alice(), path('plain'))));
                await assertFails(deleteObject(ref(hostAdmin(), path('plain'))));
                await assertFails(uploadBytes(ref(alice(), path('new5')), png, { ...place.meta, customMetadata: owned('alice-uid', true) }));
                await assertFails(deleteObject(ref(anon(), path('plain'))));
            });
        });
    }
});
