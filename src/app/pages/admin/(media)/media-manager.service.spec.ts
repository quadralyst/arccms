import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Injector, PLATFORM_ID } from '@angular/core';
import { firstValueFrom, of } from 'rxjs';
import { Firestore, onSnapshot } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { MediaManagerService } from './media-manager.service';
import { MediaOwnerService } from '../../../../shared/services/media-owner.service';
import { MediaManagerStore } from './media-manager.store';
import { AuthState } from '../../(auth)/auth.store';

const db = vi.hoisted(() => ({ add: vi.fn(), addBatch: vi.fn(), getDocs: vi.fn(), where: vi.fn((...a: unknown[]) => ({ where: a })) }));

// Mock Firebase Firestore
vi.mock('@angular/fire/firestore', () => ({
    Firestore: class { },
    collection: vi.fn(),
    getFirestore: vi.fn(() => ({})),
    getDocs: (...a: unknown[]) => db.getDocs(...a),
    where: (...a: unknown[]) => db.where(...a),
    onSnapshot: vi.fn((_, callback) => {
        return vi.fn();
    }),
    query: vi.fn(() => ({})),
    orderBy: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    startAfter: vi.fn(() => ({})),
    getCountFromServer: vi.fn(() => Promise.resolve({ data: () => ({ count: 2 }) })),
    collectionChanges: vi.fn(),
}));

// Mock the DbService parent class
vi.mock('../../../../shared/services/db.service', () => ({
    DbService: class MockDbService {
        constructor(collectionName: string) { }
        add(item: unknown) { return db.add(item); }
        addBatch(items: unknown) { return db.addBatch(items); }
    },
}));

// Mock httpsCallable — returns a jest fn we can control per test
const mockSearchUnsplashCallable = vi.fn();

vi.mock('@angular/fire/functions', () => ({
    Functions: class { },
    httpsCallable: vi.fn(() => mockSearchUnsplashCallable),
}));

const mockFirestore = {};
const mockFunctions = {};

describe('MediaManagerService', () => {
    let service: MediaManagerService;

    beforeEach(() => {
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            providers: [
                MediaManagerService,
                { provide: Firestore, useValue: mockFirestore },
                { provide: Functions, useValue: mockFunctions },
            ]
        });
        service = TestBed.inject(MediaManagerService);
    });

    describe('constructor', () => {
        it('should create service instance', () => {
            expect(service).toBeTruthy();
        });
    });

    describe('getImagesFromUnsplash', () => {
        it('should call the searchUnsplash Cloud Function with query and page', async () => {
            mockSearchUnsplashCallable.mockResolvedValueOnce({
                data: {
                    items: [],
                    pagination: { pageIndex: 1, pageSize: 20, totalItems: 0, totalPages: 0 },
                    status: 200,
                }
            });

            await service.getImagesFromUnsplash('nature', 1);

            expect(mockSearchUnsplashCallable).toHaveBeenCalledWith({ query: 'nature', page: 1 });
        });

        it('should return the data payload from the Cloud Function result', async () => {
            const mockData = {
                items: [{ id: '1', urls: { regular: 'http://example.com/img1.jpg' } }],
                pagination: { pageIndex: 1, pageSize: 20, totalItems: 50, totalPages: 3 },
                status: 200,
            };
            mockSearchUnsplashCallable.mockResolvedValueOnce({ data: mockData });

            const result = await service.getImagesFromUnsplash('mountains', 1);

            expect(result).toEqual(mockData);
            expect(result.items).toHaveLength(1);
            expect(result.pagination.totalPages).toBe(3);
        });

        it('should propagate errors from the Cloud Function', async () => {
            const mockError = new Error('Function call failed');
            mockSearchUnsplashCallable.mockRejectedValueOnce(mockError);

            await expect(service.getImagesFromUnsplash('nature', 1)).rejects.toThrow('Function call failed');
        });

        it('should not contain any Unsplash API key in the service source', () => {
            // Verify no key is embedded at runtime — the key lives only server-side
            const serviceStr = service.constructor.toString();
            expect(serviceStr).not.toContain('hohA25ko');
            expect(serviceStr).not.toContain('Client-ID');
        });
    });

    describe('mediaUsage (RF4, 4.13)', () => {
        it('asks the mediaUsage function, for an image or a document', async () => {
            mockSearchUnsplashCallable.mockResolvedValueOnce({ data: { count: 2, titles: ['Home'] } });
            expect(await service.mediaUsage({ mediaId: 'm1' })).toEqual({ count: 2, titles: ['Home'], more: false });
            expect(mockSearchUnsplashCallable).toHaveBeenCalledWith({ mediaId: 'm1' });
            mockSearchUnsplashCallable.mockResolvedValueOnce({ data: { count: 20, titles: ['A'], more: true } });
            expect(await service.mediaUsage({ fileId: 'f1' })).toEqual({ count: 20, titles: ['A'], more: true });
        });

        it('is null, not zero, when the check fails', async () => {
            mockSearchUnsplashCallable.mockRejectedValueOnce(new Error('not-found'));
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            expect(await service.mediaUsage({ mediaId: 'm1' })).toBeNull();
        });

        it('is null when the check is too slow, so the delete never waits long', async () => {
            mockSearchUnsplashCallable.mockReturnValueOnce(new Promise(() => undefined));
            expect(await service.mediaUsage({ mediaId: 'm1' }, 10)).toBeNull();
        });
    });

    describe('warmupUnsplash', () => {
        it('should call the Cloud Function with warmup: true', () => {
            mockSearchUnsplashCallable.mockResolvedValueOnce({ data: { ok: true } });

            service.warmupUnsplash();

            expect(mockSearchUnsplashCallable).toHaveBeenCalledWith({ warmup: true });
        });

        it('should not throw if warmup call fails', () => {
            mockSearchUnsplashCallable.mockRejectedValueOnce(new Error('cold'));

            expect(() => service.warmupUnsplash()).not.toThrow();
        });
    });

    describe('getMediaListFromFirestore', () => {
        it('should return an Observable', () => {
            const result = service.getMediaListFromFirestore(20);
            expect(result).toBeDefined();
            expect(typeof result.subscribe).toBe('function');
        });

        it('should accept pageSize parameter without throwing', () => {
            expect(() => service.getMediaListFromFirestore(10)).not.toThrow();
        });

        it('should accept optional startAfterDoc parameter without throwing', () => {
            const mockDoc = {} as any;
            expect(() => service.getMediaListFromFirestore(10, mockDoc)).not.toThrow();
        });

        it('should complete after first emission (take(1))', async () => {
            const unsubFn = vi.fn();
            vi.mocked(onSnapshot).mockImplementationOnce(((_q: any, callback: any) => {
                callback({
                    docs: [{
                        id: 'doc1',
                        data: () => ({ downloadURL: 'url1', name: 'img1' }),
                    }],
                });
                return unsubFn;
            }) as any);

            let completed = false;
            await new Promise<void>((resolve, reject) => {
                service.getMediaListFromFirestore(20).subscribe({
                    next: () => { },
                    complete: () => { completed = true; resolve(); },
                    error: reject,
                });
            });

            expect(completed).toBe(true);
        });

        it('should call onSnapshot unsubscribe after first emission', async () => {
            const unsubFn = vi.fn();
            vi.mocked(onSnapshot).mockImplementationOnce(((_q: any, callback: any) => {
                callback({
                    docs: [{
                        id: 'doc1',
                        data: () => ({ downloadURL: 'url1', name: 'img1' }),
                    }],
                });
                return unsubFn;
            }) as any);

            await new Promise<void>((resolve, reject) => {
                service.getMediaListFromFirestore(20).subscribe({
                    complete: resolve,
                    error: reject,
                });
            });

            expect(unsubFn).toHaveBeenCalled();
        });
    });

    describe('getMediaListFromFirestore during SSR', () => {
        function makeServerService(): MediaManagerService {
            TestBed.resetTestingModule();
            TestBed.configureTestingModule({
                providers: [
                    MediaManagerService,
                    { provide: Firestore, useValue: mockFirestore },
                    { provide: Functions, useValue: mockFunctions },
                    { provide: PLATFORM_ID, useValue: 'server' },
                ],
            });
            const service = TestBed.inject(MediaManagerService);
            // The parent DbService is mocked out in this file, so it never sets
            // up the injector its runInInjectionContext calls need.
            (service as any).injector = TestBed.inject(Injector);
            return service;
        }

        beforeEach(() => {
            vi.mocked(onSnapshot).mockClear();
        });

        it('does not register a Firestore listener during SSR', async () => {
            // Reached from the media page's ngOnInit. A listener registered on
            // the server outlives the request injector @angular/fire captured;
            // a later upload then fires its callback against a destroyed
            // injector (NG0205) on a Firestore timer, killing the process.
            const service = makeServerService();

            await firstValueFrom(service.getMediaListFromFirestore(20));

            expect(onSnapshot).not.toHaveBeenCalled();
        });

        it('emits an empty page so the media page can still render on the server', async () => {
            const service = makeServerService();

            const result = await firstValueFrom(service.getMediaListFromFirestore(20));

            expect(result).toEqual({
                items: [],
                pagination: { pageSize: 20, totalItems: 0, lastVisible: undefined },
            });
        });
    });
});

// specs/private-media-spec.md, PM-D2, PM-D5.
describe('MediaManagerService: private media per user (PM)', () => {
    let service: MediaManagerService;
    const owner = { uid: vi.fn(() => 'u1'), scope: vi.fn(), forget: vi.fn() };
    const snap = (id: string, uploadTime: Date) => ({ id, data: () => ({ downloadURL: `${id}.webp`, name: id, uploadTime, ownerUid: 'u1' }) });

    beforeEach(() => {
        vi.clearAllMocks();
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                MediaManagerService,
                { provide: Firestore, useValue: mockFirestore },
                { provide: Functions, useValue: mockFunctions },
                { provide: PLATFORM_ID, useValue: 'browser' },
                { provide: MediaOwnerService, useValue: owner },
                { provide: AuthState, useValue: { currentUser: () => ({ id: 'record-1' }) } },
            ],
        });
        service = TestBed.inject(MediaManagerService);
        (service as any).injector = TestBed.inject(Injector);
    });

    it('writes the uploader as the owner of every new image, through add and addBatch', () => {
        service.addBatch([{ name: 'a' } as any, { name: 'b', ownerUid: 'someone-else' } as any]);
        service.add({ name: 'c' } as any);
        expect(db.addBatch).toHaveBeenCalledWith([{ name: 'a', ownerUid: 'u1' }, { name: 'b', ownerUid: 'u1' }]);
        expect(db.add).toHaveBeenCalledWith({ name: 'c', ownerUid: 'u1' });
    });

    it('writes no owner when nobody is signed in, and leaves the rules to refuse', () => {
        owner.uid.mockReturnValueOnce(null as any);
        service.addBatch([{ name: 'a' } as any]);
        expect(db.addBatch).toHaveBeenCalledWith([{ name: 'a' }]);
    });

    it('pages an editor\'s own images newest first, with one equality filter and no listener', async () => {
        owner.scope.mockResolvedValue({ all: false, ownerUid: 'u1' });
        db.getDocs.mockResolvedValue({ docs: [snap('old', new Date(2020, 0, 1)), snap('new', new Date(2024, 0, 1)), snap('mid', new Date(2022, 0, 1))] });
        const first = await firstValueFrom(service.getMediaListFromFirestore(2));
        expect(db.where).toHaveBeenCalledWith('ownerUid', '==', 'u1');
        expect(onSnapshot).not.toHaveBeenCalled();
        expect(first.items.map((i: any) => i.id)).toEqual(['new', 'mid']);
        expect(first.pagination.totalItems).toBe(3);
        const second = await firstValueFrom(service.getMediaListFromFirestore(2, first.pagination.lastVisible));
        expect(second.items.map((i: any) => i.id)).toEqual(['old']);
        // The next page reuses the first page's read: each image is read once.
        expect(db.getDocs).toHaveBeenCalledTimes(1);
        expect((await service.getAllMediaForSearch()).map((i) => i.id)).toEqual(['new', 'mid', 'old']);
    });

    it('keeps the server-paged list for an admin, or anyone while the setting is off', async () => {
        owner.scope.mockResolvedValue({ all: true });
        vi.mocked(onSnapshot).mockImplementationOnce(((_q: any, callback: any) => {
            callback({ docs: [{ id: 'd1', data: () => ({ downloadURL: 'u', name: 'n' }) }] });
            return vi.fn();
        }) as any);
        const page = await firstValueFrom(service.getMediaListFromFirestore(20));
        expect(db.where).not.toHaveBeenCalled();
        expect(page.items.map((i: any) => i.id)).toEqual(['d1']);
    });

    // The store is how the page saves an upload, a cropped copy, an image taken from a PDF and a
    // Create with AI picture, and how the editor saves a dropped or pasted image (PM-D2).
    it('names the uploader on every image saved through MediaManagerStore', async () => {
        db.addBatch.mockReturnValueOnce(of(['new-id']));
        const store = TestBed.inject(MediaManagerStore);
        const ids = await firstValueFrom(store.addBatch([{ name: 'crop', ownerUid: 'someone-else' } as any]));
        expect(ids).toEqual(['new-id']);
        expect(db.addBatch).toHaveBeenCalledWith([{ name: 'crop', ownerUid: 'u1', createdBy: 'record-1', modifiedBy: 'record-1' }]);
    });

    it('reads the setting again after a refused list (PM-D12)', async () => {
        owner.scope.mockResolvedValue({ all: true });
        vi.mocked(onSnapshot).mockImplementationOnce(((_q: any, _cb: any, onError: any) => {
            onError({ code: 'permission-denied' });
            return vi.fn();
        }) as any);
        await expect(firstValueFrom(service.getMediaListFromFirestore(20))).rejects.toBeTruthy();
        db.getDocs.mockRejectedValueOnce({ code: 'permission-denied' });
        await expect(service.getAllMediaForSearch()).rejects.toBeTruthy();
        expect(owner.forget).toHaveBeenCalledTimes(2);
    });
});
