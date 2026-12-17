/**
 * Private media per user (specs/private-media-spec.md): who owns a library item, and which
 * items a person's library lists. Plain logic; MediaOwnerService feeds it the claims and the
 * setting, and the rules (firestore.rules, storage.rules) enforce the same thing.
 */

/** The field on `media` and `mediaFiles` documents that names the uploader's Auth uid (PM-D1). */
export const MEDIA_OWNER_FIELD = 'ownerUid';

/** The setting in `Settings/misc` (PM-D3). Absent means off. */
export const MEDIA_PRIVATE_SETTING = 'mediaPrivatePerUser';

/** Custom metadata on a library file in Storage: who uploaded it (PM-D8). */
export const STORAGE_OWNER_KEY = 'arcOwnerUid';

/** Custom metadata on a library file in Storage: `'true'` while the setting is on (PM-D8). */
export const STORAGE_OWNER_ONLY_KEY = 'arcOwnerOnly';

/** Which items a library lists: every one, or one person's own. */
export type LibraryScope = { all: true } | { all: false; ownerUid: string };

/**
 * The library a person sees (PM-D4, PM-D5). Admins (the `arccms_role` claim, as the rules)
 * and everyone while the setting is off see every item. Anyone else signed in sees their
 * own; the rules let only staff in at all. Nobody signed in: every item, and the rules
 * refuse the read.
 */
export function libraryScope(role: unknown, uid: string | null | undefined, privatePerUser: boolean): LibraryScope {
    if (!privatePerUser || role === 'admin' || !uid) return { all: true };
    return { all: false, ownerUid: uid };
}

/** Whether a Settings/misc document has the setting on. Only `true` is on. */
export function privatePerUserOf(misc: Record<string, unknown> | undefined | null): boolean {
    return misc?.[MEDIA_PRIVATE_SETTING] === true;
}

/**
 * The custom metadata a library upload carries (PM-D10): always its uploader, and the
 * owner-only mark while the setting is on. Nothing without a signed-in uploader.
 */
export function ownerUploadMetadata(uid: string | null | undefined, privatePerUser: boolean): Record<string, string> {
    if (!uid) return {};
    return privatePerUser ? { [STORAGE_OWNER_KEY]: uid, [STORAGE_OWNER_ONLY_KEY]: 'true' } : { [STORAGE_OWNER_KEY]: uid };
}

/** A library item with its uploader (PM-D2). Unchanged without a signed-in uploader. */
export function withOwner<T extends object>(item: T, uid: string | null | undefined): T {
    if (!uid) return item;
    return { ...item, [MEDIA_OWNER_FIELD]: uid };
}

/** Milliseconds of an upload time, whatever form it came in (Date, Firestore Timestamp, string). */
export function timeOf(value: unknown): number {
    if (value instanceof Date) return value.getTime();
    const maybe = value as { toMillis?: () => number; toDate?: () => Date } | null | undefined;
    if (typeof maybe?.toMillis === 'function') return maybe.toMillis();
    if (typeof maybe?.toDate === 'function') return maybe.toDate().getTime();
    if (typeof value === 'string' || typeof value === 'number') {
        const time = new Date(value).getTime();
        return Number.isNaN(time) ? 0 : time;
    }
    return 0;
}

/**
 * Newest first by `uploadTime`, as the server-ordered lists are; items with no time last. A
 * copy: the input is left as it is. Equal times keep their order.
 */
export function newestFirst<T>(items: T[], time: (item: T) => unknown): T[] {
    return items
        .map((item, index) => ({ item, index, at: timeOf(time(item)) }))
        .sort((a, b) => b.at - a.at || a.index - b.index)
        .map(({ item }) => item);
}

/**
 * One page of an already sorted list: the `pageSize` items after the one whose id is
 * `afterId`, or the first page without one. An id no longer in the list (it was deleted)
 * gives the first page rather than nothing.
 */
export function pageAfter<T extends { id: string }>(items: T[], pageSize: number, afterId?: string | null): T[] {
    const start = afterId ? items.findIndex((item) => item.id === afterId) + 1 : 0;
    return items.slice(start, start + Math.max(0, pageSize));
}

/** The library's own Storage folders, which the owner-only mark and its sync cover (PM-D11). */
export const LIBRARY_FOLDERS = ['mediaImages', 'mediaFiles'] as const;

/**
 * Whether a Storage path is in one of the library's folders under the install's upload folder
 * (`prefix`, such as `arccms/`, or '' for the bucket root): the folders syncMediaOwnerMarks
 * walks, so a mark put there is also taken away when the setting goes off.
 */
export function isLibraryStoragePath(path: string, prefix: string): boolean {
    const clean = path.replace(/^\/+/, '');
    return LIBRARY_FOLDERS.some((folder) => clean.startsWith(`${prefix}${folder}/`) && clean.length > `${prefix}${folder}/`.length);
}

/** The library's Firestore collections, whose items carry an owner. */
export const MEDIA_COLLECTIONS: readonly string[] = ['media', 'mediaFiles'];

/**
 * An imported library item's owner (PM-D17), set so the rules take the write whatever the
 * file says: an item already on the site keeps the owner it has here (or none), and a new
 * item keeps the file's owner only when that is the person importing; otherwise it has none,
 * which only admins see while Private media per user is on. Changes `data` in place.
 */
export function keepMediaOwner(data: Record<string, unknown>, existing: Record<string, unknown> | undefined, importerUid: string | null | undefined): void {
    if (existing) {
        if (MEDIA_OWNER_FIELD in existing) data[MEDIA_OWNER_FIELD] = existing[MEDIA_OWNER_FIELD];
        else delete data[MEDIA_OWNER_FIELD];
        return;
    }
    if (!importerUid || data[MEDIA_OWNER_FIELD] !== importerUid) delete data[MEDIA_OWNER_FIELD];
}

/**
 * An editor's own list (PM-D5), read for the first page and reused for the pages after it, so
 * paging through it reads each item once. A first page, another person, or a page after an item
 * the list does not hold reads it again.
 */
export class OwnListCache<T extends { id: string }> {
    private kept: { ownerUid: string; items: T[] } | null = null;

    async page(ownerUid: string, pageSize: number, afterId: string | null | undefined, read: () => Promise<T[]>): Promise<{ page: T[]; total: number }> {
        const kept = this.kept;
        if (!afterId || !kept || kept.ownerUid !== ownerUid || !kept.items.some((item) => item.id === afterId)) {
            this.kept = { ownerUid, items: await read() };
        }
        const items = this.kept!.items;
        return { page: pageAfter(items, pageSize, afterId), total: items.length };
    }
}
