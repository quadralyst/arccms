/** Who may ask the media callables about an item: the same people as firestore.rules (mayReachMedia). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getUser = vi.hoisted(() => vi.fn());
vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: { getUser } };
});

import { db } from '../init.js';
import { requireMediaItem, requireMediaStaff } from '../integrations/mediaAccess.js';
import type { MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const as = (role: string | null, uid = 'me') => ({ auth: { uid, token: role ? { arccms_role: role } : {} } }) as never;
const denied = { code: 'permission-denied' };

beforeEach(() => {
    mem.store.clear();
    getUser.mockReset().mockResolvedValue({ customClaims: {} });
});

describe('media callables', () => {
    it('take admins and editors, and nobody else', async () => {
        expect(await requireMediaStaff(as('admin'))).toBe('admin');
        expect(await requireMediaStaff(as('editor'))).toBe('editor');
        for (const role of ['user', null]) await expect(requireMediaStaff(as(role))).rejects.toMatchObject(denied);
        await expect(requireMediaStaff({ auth: undefined } as never)).rejects.toMatchObject({ code: 'unauthenticated' });
        // A token from before the role was given.
        getUser.mockResolvedValue({ customClaims: { arccms_role: 'editor' } });
        expect(await requireMediaStaff(as(null))).toBe('editor');
    });

    it('let an editor at every item, and at only their own while media is private per user', async () => {
        const [mine, theirs, nobodys] = [{ ownerUid: 'me' }, { ownerUid: 'other' }, {}];
        for (const item of [mine, theirs, nobodys]) await requireMediaItem(as('editor'), item);
        mem.seed('Settings', 'misc', { mediaPrivatePerUser: true });
        await requireMediaItem(as('editor'), mine);
        for (const item of [theirs, nobodys]) {
            await expect(requireMediaItem(as('editor'), item)).rejects.toMatchObject(denied);
            await requireMediaItem(as('admin'), item);
        }
    });
});
