/**
 * An app with `pinHash: 'light'` in src/custom/sign-in.ts (docs/app/sign-in.html#pin-hash):
 * the real hashing code on an in-memory Firestore. PINs kept the other way still open, and
 * are kept the app's way once used.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const choice = vi.hoisted(() => ({ pinHash: 'light' as 'light' | 'full', costs: [] as Array<number | undefined> }));
vi.mock('../sign-in-choice.js', async (importOriginal) => ({ ...(await importOriginal<object>()), pinHash: () => choice.pinHash }));
vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    const scrypt = (...args: unknown[]) => {
        choice.costs.push(args.length === 5 ? (args[3] as { N?: number }).N : undefined);
        (actual.scrypt as (...a: unknown[]) => void)(...args);
    };
    return { ...actual, default: { ...actual, scrypt }, scrypt };
});
vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { db } from '../init.js';
import { AUTH_PINS, checkPin, hashPin, LIGHT_PIN_HASH_VERSION, PIN_HASH_VERSION, setPin } from '../auth/accounts.js';

const mem = db as unknown as {
    store: Map<string, Map<string, Record<string, unknown>>>;
    read(c: string, id: string): Record<string, unknown> | undefined;
    seed(c: string, id: string, data: Record<string, unknown>): void;
};
const PIN = '604175';

beforeEach(() => {
    mem.store.clear();
    choice.pinHash = 'light';
    choice.costs.length = 0;
});

describe("pinHash: 'light'", () => {
    it('keeps and checks a new PIN with a sixteenth of the work, still salted and with the server secret', async () => {
        await setPin('u1', PIN);
        const record = mem.read(AUTH_PINS, 'u1')!;
        expect(record['version']).toBe(LIGHT_PIN_HASH_VERSION);
        await expect(checkPin('u1', PIN)).resolves.toEqual({ ok: true });
        await expect(checkPin('u1', '246810')).resolves.toEqual({ ok: false, reason: 'wrong', remaining: 4 });
        expect(choice.costs).toEqual([1024, 1024, 1024]);
        expect(await hashPin(PIN, Buffer.from(String(record['salt']), 'hex'), { N: 1024, r: 8, p: 1 })).not.toBe(record['hash']);
    });

    it('opens a PIN kept with the full work, and keeps it light from then on', async () => {
        choice.pinHash = 'full';
        await setPin('u1', PIN);
        expect(mem.read(AUTH_PINS, 'u1')!['version']).toBe(PIN_HASH_VERSION);
        choice.pinHash = 'light';
        await expect(checkPin('u1', PIN)).resolves.toEqual({ ok: true });
        expect(mem.read(AUTH_PINS, 'u1')).toMatchObject({ version: LIGHT_PIN_HASH_VERSION, failedAttempts: 0 });
        await expect(checkPin('u1', PIN)).resolves.toEqual({ ok: true });
    });

    it('goes back to the full work when the app takes the choice away, locking nobody out', async () => {
        await setPin('u1', PIN);
        choice.pinHash = 'full';
        await expect(checkPin('u1', PIN)).resolves.toEqual({ ok: true });
        expect(mem.read(AUTH_PINS, 'u1')!['version']).toBe(PIN_HASH_VERSION);
    });

    it('opens a PIN from before the server secret', async () => {
        const salt = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
        mem.seed(AUTH_PINS, 'u1', { salt: salt.toString('hex'), hash: await hashPin(PIN, salt), failedAttempts: 0 });
        await expect(checkPin('u1', PIN)).resolves.toEqual({ ok: true });
        expect(mem.read(AUTH_PINS, 'u1')!['version']).toBe(LIGHT_PIN_HASH_VERSION);
    });
});
