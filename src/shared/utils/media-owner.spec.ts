/**
 * Private media per user (specs/private-media-spec.md): the plain logic.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    isLibraryStoragePath, keepMediaOwner, OwnListCache, libraryScope, MEDIA_COLLECTIONS, newestFirst, ownerUploadMetadata, pageAfter, privatePerUserOf, timeOf, withOwner,
} from './media-owner';

describe('libraryScope (PM-D4, PM-D5)', () => {
    it('lists every item while the setting is off, for everyone', () => {
        expect(libraryScope('editor', 'u1', false)).toEqual({ all: true });
        expect(libraryScope('admin', 'a1', false)).toEqual({ all: true });
    });

    it('lists every item for an admin while it is on', () => {
        expect(libraryScope('admin', 'a1', true)).toEqual({ all: true });
    });

    it('lists only their own items for anyone else while it is on, a plain `role` admin included', () => {
        expect(libraryScope('editor', 'u1', true)).toEqual({ all: false, ownerUid: 'u1' });
        expect(libraryScope('', 'u2', true)).toEqual({ all: false, ownerUid: 'u2' });
        expect(libraryScope(undefined, 'u3', true)).toEqual({ all: false, ownerUid: 'u3' });
    });

    it('asks for everything with nobody signed in, which the rules refuse', () => {
        expect(libraryScope('editor', null, true)).toEqual({ all: true });
    });
});

describe('privatePerUserOf (PM-D3)', () => {
    it('is on only for true', () => {
        expect(privatePerUserOf({ mediaPrivatePerUser: true })).toBe(true);
        for (const value of [false, 'true', 1, null, undefined]) expect(privatePerUserOf({ mediaPrivatePerUser: value })).toBe(false);
        expect(privatePerUserOf(undefined)).toBe(false);
        expect(privatePerUserOf({ mediaMaxSize: 1200 })).toBe(false);
    });
});

describe('ownerUploadMetadata (PM-D10)', () => {
    it('always names the uploader, and adds the mark while the setting is on', () => {
        expect(ownerUploadMetadata('u1', false)).toEqual({ arcOwnerUid: 'u1' });
        expect(ownerUploadMetadata('u1', true)).toEqual({ arcOwnerUid: 'u1', arcOwnerOnly: 'true' });
    });

    it('is empty with nobody signed in', () => {
        expect(ownerUploadMetadata(null, true)).toEqual({});
    });
});

describe('withOwner (PM-D2)', () => {
    it('sets the owner, over any owner the item came with', () => {
        expect(withOwner({ name: 'a' }, 'u1')).toEqual({ name: 'a', ownerUid: 'u1' });
        expect(withOwner({ name: 'a', ownerUid: 'x' }, 'u1')).toEqual({ name: 'a', ownerUid: 'u1' });
    });

    it('leaves the item as it is with nobody signed in', () => {
        const item = { name: 'a' };
        expect(withOwner(item, null)).toBe(item);
    });
});

describe('newestFirst and pageAfter (PM-D5)', () => {
    const items = [
        { id: 'b', at: new Date(2022, 0, 1) },
        { id: 'none', at: undefined },
        { id: 'a', at: { toMillis: () => new Date(2024, 0, 1).getTime() } },
        { id: 'c', at: '2020-01-01T00:00:00Z' },
    ];

    it('sorts newest first, whatever form the time takes, items with none last, leaving the input alone', () => {
        const copy = [...items];
        expect(newestFirst(items, (i) => i.at).map((i) => i.id)).toEqual(['a', 'b', 'c', 'none']);
        expect(items).toEqual(copy);
    });

    it('reads a Firestore timestamp, a date, a string and a number, and 0 for anything else', () => {
        expect(timeOf({ toDate: () => new Date(5) })).toBe(5);
        expect(timeOf(7)).toBe(7);
        expect(timeOf('not a date')).toBe(0);
        expect(timeOf({})).toBe(0);
    });

    it('gives the page after an id, the first page without one, and the first page for an id gone from the list', () => {
        const list = ['1', '2', '3', '4', '5'].map((id) => ({ id }));
        expect(pageAfter(list, 2).map((i) => i.id)).toEqual(['1', '2']);
        expect(pageAfter(list, 2, '2').map((i) => i.id)).toEqual(['3', '4']);
        expect(pageAfter(list, 2, '4').map((i) => i.id)).toEqual(['5']);
        expect(pageAfter(list, 2, '5')).toEqual([]);
        expect(pageAfter(list, 2, 'gone').map((i) => i.id)).toEqual(['1', '2']);
    });
});

describe('isLibraryStoragePath (PM-D11)', () => {
    it('is true for files in the library folders under the install\'s upload folder', () => {
        expect(isLibraryStoragePath('mediaImages/a.webp', '')).toBe(true);
        expect(isLibraryStoragePath('mediaFiles/a.pdf', '')).toBe(true);
        expect(isLibraryStoragePath('arccms/mediaImages/a.webp', 'arccms/')).toBe(true);
        expect(isLibraryStoragePath('/arccms/mediaFiles/a.pdf', 'arccms/')).toBe(true);
    });

    it('is false anywhere the sync does not walk', () => {
        expect(isLibraryStoragePath('site/brochure.pdf', '')).toBe(false);
        expect(isLibraryStoragePath('arccms/mediaImages/a.webp', '')).toBe(false);
        expect(isLibraryStoragePath('mediaImages/a.webp', 'arccms/')).toBe(false);
        expect(isLibraryStoragePath('other/mediaImages/a.webp', 'arccms/')).toBe(false);
        expect(isLibraryStoragePath('mediaImages/', '')).toBe(false);
        expect(isLibraryStoragePath('mediaImagesX/a.webp', '')).toBe(false);
    });
});

describe('keepMediaOwner (PM-D17, Import data)', () => {
    it('names both library collections', () => {
        expect(MEDIA_COLLECTIONS).toEqual(['media', 'mediaFiles']);
    });

    it('keeps the owner an item already has on this site, whatever the file says', () => {
        const data: Record<string, unknown> = { title: 't', ownerUid: 'from-file' };
        keepMediaOwner(data, { ownerUid: 'here' }, 'admin');
        expect(data).toEqual({ title: 't', ownerUid: 'here' });
    });

    it('leaves an ownerless item on this site ownerless', () => {
        const data: Record<string, unknown> = { ownerUid: 'admin' };
        keepMediaOwner(data, { title: 'old' }, 'admin');
        expect(data).toEqual({});
    });

    it('keeps a new item\'s owner only when it is the importer', () => {
        const mine: Record<string, unknown> = { ownerUid: 'admin' };
        keepMediaOwner(mine, undefined, 'admin');
        expect(mine).toEqual({ ownerUid: 'admin' });
        const theirs: Record<string, unknown> = { ownerUid: 'someone-else' };
        keepMediaOwner(theirs, undefined, 'admin');
        expect(theirs).toEqual({});
        const signedOut: Record<string, unknown> = { ownerUid: 'admin' };
        keepMediaOwner(signedOut, undefined, null);
        expect(signedOut).toEqual({});
    });
});

describe('OwnListCache (PM-D5)', () => {
    const items = (...ids: string[]) => ids.map((id) => ({ id }));

    it('reads the list for the first page and reuses it for the pages after', async () => {
        const cache = new OwnListCache<{ id: string }>();
        const read = vi.fn(async () => items('a', 'b', 'c', 'd', 'e'));
        expect(await cache.page('e1', 2, null, read)).toEqual({ page: items('a', 'b'), total: 5 });
        expect(await cache.page('e1', 2, 'b', read)).toEqual({ page: items('c', 'd'), total: 5 });
        expect(await cache.page('e1', 2, 'd', read)).toEqual({ page: items('e'), total: 5 });
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('reads again for a first page, another person, or an item it does not hold', async () => {
        const cache = new OwnListCache<{ id: string }>();
        const read = vi.fn(async () => items('a', 'b', 'c'));
        await cache.page('e1', 2, null, read);
        await cache.page('e1', 2, null, read);
        await cache.page('e2', 2, 'b', read);
        await cache.page('e2', 2, 'gone', read);
        expect(read).toHaveBeenCalledTimes(4);
    });
});
