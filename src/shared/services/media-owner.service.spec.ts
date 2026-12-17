/**
 * MediaOwnerService (specs/private-media-spec.md, PM-D4, PM-D5, PM-D10, PM-D12).
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';

const getDoc = vi.fn();
vi.mock('@angular/fire/firestore', () => ({
    Firestore: class {},
    doc: vi.fn((_db: unknown, ...path: string[]) => ({ path: path.join('/') })),
    getDoc: (...a: unknown[]) => getDoc(...a),
}));
vi.mock('@angular/fire/auth', () => ({ Auth: class {} }));

import { MediaOwnerService, SETTING_KEEP_MS, UPLOAD_SETTING_KEEP_MS } from './media-owner.service';

const misc = (data: Record<string, unknown> | null) => ({ exists: () => data !== null, data: () => data ?? undefined });
const user = (uid: string, role?: string) => ({ uid, getIdTokenResult: vi.fn(async () => ({ claims: role ? { arccms_role: role } : {} })) });

function setup(providers: { auth?: unknown; firestore?: boolean } = {}) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
        providers: [
            ...(providers.auth !== undefined ? [{ provide: Auth, useValue: providers.auth }] : []),
            ...(providers.firestore === false ? [] : [{ provide: Firestore, useValue: {} }]),
        ],
    });
    return TestBed.inject(MediaOwnerService);
}

describe('MediaOwnerService', () => {
    beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
    afterEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    it('lists only an editor\'s own items while the setting is on, reading the role from the token, as the rules do', async () => {
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        const service = setup({ auth: { currentUser: user('e1', 'editor') } });
        expect(await service.scope()).toEqual({ all: false, ownerUid: 'e1' });
        expect(getDoc).toHaveBeenCalledWith({ path: 'Settings/misc' });
    });

    it('lists everything for an admin, and for everyone while the setting is off or absent', async () => {
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        expect(await setup({ auth: { currentUser: user('a1', 'admin') } }).scope()).toEqual({ all: true });
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: false }));
        expect(await setup({ auth: { currentUser: user('e1', 'editor') } }).scope()).toEqual({ all: true });
        getDoc.mockResolvedValue(misc(null));
        expect(await setup({ auth: { currentUser: user('e1', 'editor') } }).scope()).toEqual({ all: true });
    });

    it('needs neither Auth nor Firestore where a page has none: every item, nothing read', async () => {
        const service = setup({ firestore: false });
        expect(await service.scope()).toEqual({ all: true });
        expect(service.uid()).toBeNull();
        expect(await service.uploadMetadata()).toEqual({});
        expect(getDoc).not.toHaveBeenCalled();
    });

    it('treats a token it cannot read as no admin: the editor\'s own list, which the rules always allow', async () => {
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        const broken = { uid: 'x1', getIdTokenResult: vi.fn(async () => { throw new Error('offline'); }) };
        expect(await setup({ auth: { currentUser: broken } }).scope()).toEqual({ all: false, ownerUid: 'x1' });
    });

    it('keeps the setting for 30 seconds, then reads it again; forget() reads it at once', async () => {
        vi.useFakeTimers();
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: false }));
        const service = setup({ auth: { currentUser: user('e1', 'editor') } });
        await service.scope();
        await service.scope();
        expect(getDoc).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(SETTING_KEEP_MS + 1);
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        expect(await service.scope()).toEqual({ all: false, ownerUid: 'e1' });
        expect(getDoc).toHaveBeenCalledTimes(2);
        service.forget();
        await service.scope();
        expect(getDoc).toHaveBeenCalledTimes(3);
    });

    it('lets an upload trust the setting for only 5 seconds, so a file uploaded just after it goes on is marked', async () => {
        vi.useFakeTimers();
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: false }));
        const service = setup({ auth: { currentUser: user('e1', 'editor') } });
        expect(await service.uploadMetadata()).toEqual({ arcOwnerUid: 'e1' });
        await service.uploadMetadata();
        expect(getDoc).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(UPLOAD_SETTING_KEEP_MS + 1);
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        expect(await service.uploadMetadata()).toEqual({ arcOwnerUid: 'e1', arcOwnerOnly: 'true' });
        expect(getDoc).toHaveBeenCalledTimes(2);
    });

    describe('a setting that cannot be read', () => {
        it('gives an editor their own list, and reads again next time', async () => {
            getDoc.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(misc({ mediaPrivatePerUser: false }));
            const service = setup({ auth: { currentUser: user('e1', 'editor') } });
            expect(await service.scope()).toEqual({ all: false, ownerUid: 'e1' });
            expect(await service.scope()).toEqual({ all: true });
            expect(getDoc).toHaveBeenCalledTimes(2);
        });

        it('leaves the owner-only mark off an upload, so a site with the setting off never gets a stray mark', async () => {
            getDoc.mockRejectedValue(new Error('offline'));
            const service = setup({ auth: { currentUser: user('e1', 'editor') } });
            expect(await service.uploadMetadata()).toEqual({ arcOwnerUid: 'e1' });
        });
    });

    it('names the uploader in an upload\'s metadata, with the mark while the setting is on', async () => {
        getDoc.mockResolvedValue(misc({ mediaPrivatePerUser: true }));
        expect(await setup({ auth: { currentUser: user('e1', 'editor') } }).uploadMetadata()).toEqual({ arcOwnerUid: 'e1', arcOwnerOnly: 'true' });
        getDoc.mockResolvedValue(misc({}));
        expect(await setup({ auth: { currentUser: user('a1', 'admin') } }).uploadMetadata()).toEqual({ arcOwnerUid: 'a1' });
    });
});
