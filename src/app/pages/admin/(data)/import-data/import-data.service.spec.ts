import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Firestore } from '@angular/fire/firestore';
import { ImportDataService } from './import-data.service';
import { ExportFormat, ImportOptions, ImportProgress } from '../data-constants';
import { ContentTypesService } from '../../contents/content-types/content-types.service';
import { MediaOwnerService } from '../../../../../shared/services/media-owner.service';

// Track setDoc and writeBatch calls
const mockBatchSet = vi.fn();
const mockBatchCommit = vi.fn().mockResolvedValue(undefined);
// The site's content types, as the server returns them: { id, slug }.
const mockGetDocsFromServer = vi.fn();
// Whether anything is stored under a slug, from ContentTypesService.
const mockHasStoredItems = vi.fn();
const siteTypes = (types: { id: string; slug: string }[]) => ({
    docs: types.map((t) => ({ id: t.id, data: () => ({ slug: t.slug }) })),
});

vi.mock('@angular/fire/firestore', async () => {
    const actual = await vi.importActual('@angular/fire/firestore');
    return {
        ...actual,
        doc: vi.fn((_db: any, ...pathSegments: string[]) => ({
            path: pathSegments.join('/'),
            id: pathSegments[pathSegments.length - 1],
        })),
        collection: vi.fn((_db: any, path: string) => ({ path })),
        getDocsFromServer: (...args: any[]) => mockGetDocsFromServer(...args),
        getDoc: vi.fn().mockResolvedValue({ exists: () => false }),
        setDoc: vi.fn().mockResolvedValue(undefined),
        writeBatch: vi.fn(() => ({
            set: mockBatchSet,
            commit: mockBatchCommit,
        })),
    };
});

vi.mock('../data-serialization', () => ({
    deserializeFirestoreValue: vi.fn((value: any) => value),
}));

describe('ImportDataService', () => {
    let service: ImportDataService;

    const validExportData: ExportFormat = {
        version: '1.0',
        exportedAt: '2024-01-15T10:00:00.000Z',
        collections: {
            ContentTypes: {
                ct1: { name: 'Blog', slug: 'blog', fields: [] },
                ct2: { name: 'News', slug: 'news', fields: [] },
            },
            Settings: {
                s1: { siteName: 'Test Site', theme: 'dark' },
            },
        },
        metadata: {
            totalDocuments: 3,
            collectionSummary: [
                { name: 'ContentTypes', count: 2 },
                { name: 'Settings', count: 1 },
            ],
        },
    };

    beforeEach(async () => {
        vi.clearAllMocks();
        mockGetDocsFromServer.mockResolvedValue(siteTypes([]));
        mockHasStoredItems.mockResolvedValue(false);

        await TestBed.configureTestingModule({
            providers: [
                ImportDataService,
                { provide: Firestore, useValue: {} },
                { provide: ContentTypesService, useValue: { hasStoredItems: mockHasStoredItems } },
                { provide: MediaOwnerService, useValue: { uid: () => 'admin-uid' } },
            ],
        }).compileComponents();

        service = TestBed.inject(ImportDataService);
    });

    describe('parseExportFile', () => {
        it('should parse valid JSON file', async () => {
            const file = new File(
                [JSON.stringify(validExportData)],
                'export.json',
                { type: 'application/json' },
            );

            const result = await service.parseExportFile(file);
            expect(result.version).toBe('1.0');
            expect(result.collections).toBeDefined();
            expect(Object.keys(result.collections)).toHaveLength(2);
        });

        it('should reject invalid JSON with error', async () => {
            const file = new File(
                ['not valid json {{{'],
                'invalid.json',
                { type: 'application/json' },
            );

            await expect(service.parseExportFile(file)).rejects.toThrow('This is not an export file');
        });

        it('should reject non-JSON content', async () => {
            const file = new File(
                ['<html><body>Hello</body></html>'],
                'page.html',
                { type: 'text/html' },
            );

            await expect(service.parseExportFile(file)).rejects.toThrow('This is not an export file');
        });
    });

    describe('validateExportData', () => {
        it('should accept valid ExportFormat', () => {
            const result = service.validateExportData(validExportData);
            expect(result.isValid).toBe(true);
            expect(result.errors).toHaveLength(0);
        });

        it('should reject missing version field', () => {
            const data = { ...validExportData, version: undefined };
            const result = service.validateExportData(data);
            expect(result.errors.some((e) => e.includes('version'))).toBe(true);
        });

        it('should reject missing collections field', () => {
            const data = { version: '1.0' };
            const result = service.validateExportData(data);
            expect(result.isValid).toBe(false);
            expect(result.errors.some((e) => e.includes('collections'))).toBe(true);
        });

        it('should warn about unknown collection names', () => {
            const data = {
                ...validExportData,
                collections: {
                    ...validExportData.collections,
                    SomeUnknownCollection: { doc1: {} },
                },
            };
            const result = service.validateExportData(data);
            expect(result.warnings.some((w) => w.includes('is not a collection Arc CMS knows'))).toBe(true);
        });

        it('should warn about users collection Auth UID dependency', () => {
            const data = {
                ...validExportData,
                collections: {
                    ...validExportData.collections,
                    users: { user1: { uid: 'firebase-auth-uid', name: 'Admin' } },
                },
            };
            const result = service.validateExportData(data);
            expect(result.warnings.some((w) => w.includes('tied to their sign-in accounts'))).toBe(true);
        });

        it('should return correct collection summary', () => {
            const result = service.validateExportData(validExportData);
            expect(result.collectionSummary).toHaveLength(2);
            expect(result.collectionSummary[0]).toEqual({
                path: 'ContentTypes',
                documentCount: 2,
                isKnown: true,
            });
        });

        it('should recognize dynamic Tags_ collections as known', () => {
            const data = {
                ...validExportData,
                collections: {
                    Tags_blog: { tag1: { label: 'News' } },
                },
            };
            const result = service.validateExportData(data);
            const tagSummary = result.collectionSummary.find((c) => c.path === 'Tags_blog');
            expect(tagSummary?.isKnown).toBe(true);
        });

        it('should recognize arc_* published collections as known', () => {
            const data = {
                ...validExportData,
                collections: {
                    arc_articles: { doc1: { title: 'Article' } },
                },
            };
            const result = service.validateExportData(data);
            const summary = result.collectionSummary.find((c) => c.path === 'arc_articles');
            expect(summary?.isKnown).toBe(true);
            expect(result.warnings.every((w) => !w.includes('arc_articles'))).toBe(true);
        });

        it('should recognize arc_*_drafts collections as known', () => {
            const data = {
                ...validExportData,
                collections: {
                    arc_people_drafts: { doc1: { title: 'Draft' } },
                },
            };
            const result = service.validateExportData(data);
            const summary = result.collectionSummary.find((c) => c.path === 'arc_people_drafts');
            expect(summary?.isKnown).toBe(true);
            expect(result.warnings.every((w) => !w.includes('arc_people_drafts'))).toBe(true);
        });

        it('should still warn about truly unknown collections', () => {
            const data = {
                ...validExportData,
                collections: {
                    RandomStuff: { doc1: {} },
                },
            };
            const result = service.validateExportData(data);
            expect(result.warnings.some((w) => w.includes('RandomStuff'))).toBe(true);
        });
    });

    describe('importCollections', () => {
        const defaultOptions: ImportOptions = {
            overwriteExisting: true,
            skipExisting: false,
        };

        it('should use setDoc (via writeBatch.set) not addDoc', async () => {
            await service.importCollections(
                validExportData,
                ['ContentTypes'],
                defaultOptions,
                vi.fn(),
            );

            expect(mockBatchSet).toHaveBeenCalled();
            expect(mockBatchCommit).toHaveBeenCalled();
        });

        it('leaves behind who was editing a draft, and one refused draft does not stop the rest (VE-D78)', async () => {
            const { setDoc } = await import('@angular/fire/firestore');
            vi.mocked(setDoc).mockClear();
            mockBatchSet.mockClear();
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            mockBatchCommit.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
            vi.mocked(setDoc).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
            const data: ExportFormat = {
                ...validExportData,
                collections: { arc_blog_drafts: {
                    d1: { title: 'Held here', editing: { by: 'someone' }, changedOnPage: 'home' }, d2: { title: 'Free', editing: { by: 'someone' } },
                } },
            } as any;
            const result = await service.importCollections(data, ['arc_blog_drafts'], defaultOptions, vi.fn());
            expect(mockBatchSet.mock.calls.map((call: any[]) => call[1])).toEqual([{ title: 'Held here' }, { title: 'Free' }]);
            expect(vi.mocked(setDoc)).toHaveBeenCalledTimes(2);
            expect(result.totalImported).toBe(1);
        });

        it('should preserve document IDs from JSON keys', async () => {
            const { doc: mockDoc } = await import('@angular/fire/firestore');

            await service.importCollections(
                validExportData,
                ['ContentTypes'],
                defaultOptions,
                vi.fn(),
            );

            // Verify doc was called with the original IDs from the JSON
            expect(mockDoc).toHaveBeenCalledWith(expect.anything(), 'ContentTypes', 'ct1');
            expect(mockDoc).toHaveBeenCalledWith(expect.anything(), 'ContentTypes', 'ct2');
        });

        it('should process in batches of 500', async () => {
            // Create data with 600 documents to force 2 batches
            const largeDocs: Record<string, any> = {};
            for (let i = 0; i < 600; i++) {
                largeDocs[`doc${i}`] = { title: `Doc ${i}` };
            }

            const largeExport: ExportFormat = {
                ...validExportData,
                collections: { TestCollection: largeDocs },
            };

            const { writeBatch: mockWriteBatch } = await import('@angular/fire/firestore');

            await service.importCollections(
                largeExport,
                ['TestCollection'],
                defaultOptions,
                vi.fn(),
            );

            // Should have created 2 batches (500 + 100)
            expect(mockWriteBatch).toHaveBeenCalledTimes(2);
        });

        it('should respect overwriteExisting option', async () => {
            await service.importCollections(
                validExportData,
                ['ContentTypes'],
                { overwriteExisting: true, skipExisting: false },
                vi.fn(),
            );

            // When overwriteExisting is true, batch.set is called without merge option
            expect(mockBatchSet).toHaveBeenCalledWith(
                expect.anything(),
                expect.anything(),
            );
        });

        it('keeps the role, sign-in and block of users already on the site, and adds no new users (RF4)', async () => {
            const { getDoc } = await import('@angular/fire/firestore');
            (getDoc as any).mockImplementation(async (ref: { id: string }) => ref.id === 'here'
                ? { exists: () => true, data: () => ({ uid: 'uid-here', role: 'admin', isActive: true }) }
                : { exists: () => false });
            const data: ExportFormat = {
                ...validExportData,
                collections: {
                    users: {
                        here: { uid: 'uid-file', name: 'Asha', role: 'user', isActive: false, status: 'Disable' },
                        new: { uid: 'uid-new', name: 'Ravi', role: 'admin' },
                    },
                },
            };

            const result = await service.importCollections(data, ['users'], defaultOptions, vi.fn());

            expect(mockBatchSet).toHaveBeenCalledTimes(1);
            expect(mockBatchSet.mock.calls[0][1]).toEqual({ uid: 'uid-here', name: 'Asha', role: 'admin', isActive: true });
            expect(result.totalImported).toBe(1);
            expect(result.totalSkipped).toBe(1);
            expect(result.errors.join(' ')).toContain('Add people in Users');
            (getDoc as any).mockReset().mockResolvedValue({ exists: () => false });
        });

        it('keeps each library item\'s owner on this site, so the rules take the import (PM-D17)', async () => {
            const { getDoc } = await import('@angular/fire/firestore');
            (getDoc as any).mockImplementation(async (ref: { id: string }) => ref.id === 'here'
                ? { exists: () => true, data: () => ({ ownerUid: 'editor-uid' }) }
                : { exists: () => false });
            const data: ExportFormat = {
                ...validExportData,
                collections: {
                    media: {
                        here: { title: 'a', ownerUid: 'other-site-uid' },
                        mine: { title: 'b', ownerUid: 'admin-uid' },
                        theirs: { title: 'c', ownerUid: 'other-site-uid' },
                    },
                    mediaFiles: { old: { title: 'd' } },
                },
            };

            const result = await service.importCollections(data, ['media', 'mediaFiles'], defaultOptions, vi.fn());

            const written = Object.fromEntries(mockBatchSet.mock.calls.map(([ref, value]) => [ref.id, value]));
            expect(written).toEqual({
                here: { title: 'a', ownerUid: 'editor-uid' },
                mine: { title: 'b', ownerUid: 'admin-uid' },
                theirs: { title: 'c' },
                old: { title: 'd' },
            });
            expect(result.totalImported).toBe(4);
            (getDoc as any).mockReset().mockResolvedValue({ exists: () => false });
        });

        it('should respect skipExisting option', async () => {
            const { getDoc } = await import('@angular/fire/firestore');
            (getDoc as any).mockResolvedValue({ exists: () => true });

            const result = await service.importCollections(
                validExportData,
                ['ContentTypes'],
                { overwriteExisting: false, skipExisting: true },
                vi.fn(),
            );

            expect(result.totalSkipped).toBe(2); // Both docs exist
            expect(result.totalImported).toBe(0);

            (getDoc as any).mockResolvedValue({ exists: () => false });
        });

        it('should deserialize __type values correctly', async () => {
            const { deserializeFirestoreValue } = await import('../data-serialization');

            await service.importCollections(
                validExportData,
                ['ContentTypes'],
                defaultOptions,
                vi.fn(),
            );

            expect(deserializeFirestoreValue).toHaveBeenCalled();
        });

        it('should handle subcollection paths correctly', async () => {
            const { doc: mockDoc } = await import('@angular/fire/firestore');

            const dataWithSub: ExportFormat = {
                ...validExportData,
                collections: {
                    'Waitlists/wl1/users': {
                        user1: { email: 'test@test.com' },
                    },
                },
            };

            await service.importCollections(
                dataWithSub,
                ['Waitlists/wl1/users'],
                defaultOptions,
                vi.fn(),
            );

            // Should use full path for subcollection
            expect(mockDoc).toHaveBeenCalledWith(
                expect.anything(),
                'Waitlists', 'wl1', 'users', 'user1',
            );
        });

        it('should report progress per collection', async () => {
            const progressCalls: ImportProgress[] = [];

            await service.importCollections(
                validExportData,
                ['ContentTypes', 'Settings'],
                defaultOptions,
                (p) => progressCalls.push({ ...p }),
            );

            expect(progressCalls.length).toBeGreaterThanOrEqual(3);
            expect(progressCalls[0].currentCollection).toBe('ContentTypes');
            expect(progressCalls[progressCalls.length - 1].currentCollection).toBe('Complete');
        });

        it('should handle write errors gracefully', async () => {
            mockBatchCommit.mockRejectedValueOnce(new Error('Write permission denied'));

            const result = await service.importCollections(
                validExportData,
                ['ContentTypes'],
                defaultOptions,
                vi.fn(),
            );

            expect(result.errors.length).toBeGreaterThan(0);
            expect(result.errors[0]).toMatch(/documents were not saved\.$/);
        });

        it('should return correct import result summary', async () => {
            const result = await service.importCollections(
                validExportData,
                ['ContentTypes', 'Settings'],
                defaultOptions,
                vi.fn(),
            );

            expect(result.totalImported).toBe(3);
            expect(result.collectionResults).toHaveLength(2);
            expect(result.collectionResults[0].name).toBe('ContentTypes');
            expect(result.collectionResults[0].imported).toBe(2);
        });

        describe('content type slugs', () => {
            const importTypes = (types: Record<string, { slug?: string }>, options = defaultOptions) => service.importCollections(
                { ...validExportData, collections: { ContentTypes: types } },
                ['ContentTypes'],
                options,
                vi.fn(),
            );
            const writtenIds = () => mockBatchSet.mock.calls.map((call) => call[0].id);

            it('refuses a type whose slug another type on the site uses', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'articles', slug: 'blog' }]));

                const result = await importTypes({ ct1: { slug: 'blog' }, ct2: { slug: 'news' } });

                expect(writtenIds()).toEqual(['ct2']);
                expect(result.totalImported).toBe(1);
                expect(result.errors).toEqual(['ContentTypes/ct1: not imported, the content type articles already uses the address "blog".']);
            });

            it('imports the same type again, by id, over itself', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));

                const result = await importTypes({ ct1: { slug: 'blog' } });

                expect(writtenIds()).toEqual(['ct1']);
                expect(result.errors).toEqual([]);
            });

            it('refuses the second of two types in the file that share a slug', async () => {
                const result = await importTypes({ ct1: { slug: 'blog' }, ct2: { slug: 'blog' } });

                expect(writtenIds()).toEqual(['ct1']);
                expect(result.errors[0]).toContain('ContentTypes/ct2: not imported');
            });

            it('imports no type when the site types cannot be read from the server', async () => {
                mockGetDocsFromServer.mockRejectedValue(new Error('offline'));

                const result = await importTypes({ ct1: { slug: 'blog' } });

                expect(mockBatchSet).not.toHaveBeenCalled();
                expect(result.totalImported).toBe(0);
                // A plain sentence for the admin; the technical detail is in the console.
                expect(result.errors[0]).toContain('could not be read to check their addresses');
                expect(result.errors[0]).not.toContain('offline');
            });

            it('refuses a type on the site under another slug while items are stored under its slug', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockResolvedValue(true);

                const result = await importTypes({ ct1: { slug: 'posts' }, ct2: { slug: 'news' } });

                expect(mockHasStoredItems).toHaveBeenCalledWith('blog');
                expect(writtenIds()).toEqual(['ct2']);
                expect(result.totalImported).toBe(1);
                expect(result.errors).toEqual([
                    'ContentTypes/ct1: not imported, it would change its address from "blog" to "posts", which would leave the entries, drafts and tags stored under "blog" behind.',
                ]);
            });

            it('imports a type under another slug when nothing is stored under its slug', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));

                const result = await importTypes({ ct1: { slug: 'posts' } });

                expect(mockHasStoredItems).toHaveBeenCalledWith('blog');
                expect(writtenIds()).toEqual(['ct1']);
                expect(result.errors).toEqual([]);
            });

            it('refuses a type under another slug when its stored items cannot be checked', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockRejectedValue(new Error('offline'));

                const result = await importTypes({ ct1: { slug: 'posts' } });

                expect(mockBatchSet).not.toHaveBeenCalled();
                expect(result.errors).toHaveLength(1);
                expect(result.errors[0]).toContain('ContentTypes/ct1: not imported');
                expect(result.errors[0]).toContain('could not be checked for entries stored under "blog"');
                expect(result.errors[0]).not.toContain('offline');
            });

            it('refuses an overwrite that removes the slug of a type with stored items', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockResolvedValue(true);

                const result = await importTypes({ ct1: {} });

                expect(mockBatchSet).not.toHaveBeenCalled();
                expect(result.errors[0]).toContain('remove its address "blog"');
            });

            it('lets a merge without a slug keep the site slug', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockResolvedValue(true);

                const result = await importTypes({ ct1: {} }, { overwriteExisting: false, skipExisting: false });

                expect(mockHasStoredItems).not.toHaveBeenCalled();
                expect(writtenIds()).toEqual(['ct1']);
                expect(result.errors).toEqual([]);
            });

            it('does not check stored items when existing documents are skipped', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockResolvedValue(true);

                const result = await importTypes({ ct1: { slug: 'posts' } }, { overwriteExisting: false, skipExisting: true });

                expect(mockHasStoredItems).not.toHaveBeenCalled();
                expect(result.errors).toEqual([]);
            });

            it('does not check stored items for a type new to the site or under the same slug', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));

                await importTypes({ ct1: { slug: 'blog' }, ct2: { slug: 'news' } });

                expect(mockHasStoredItems).not.toHaveBeenCalled();
                expect(writtenIds()).toEqual(['ct1', 'ct2']);
            });

            it('lets a later type in the file take the slug a refused rename asked for', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));
                mockHasStoredItems.mockResolvedValue(true);

                const result = await importTypes({ ct1: { slug: 'posts' }, ct2: { slug: 'posts' } });

                expect(writtenIds()).toEqual(['ct2']);
                expect(result.errors).toHaveLength(1);
            });

            it('lets a later type in the file take the slug an allowed rename gave up', async () => {
                mockGetDocsFromServer.mockResolvedValue(siteTypes([{ id: 'ct1', slug: 'blog' }]));

                const result = await importTypes({ ct1: { slug: 'posts' }, ct2: { slug: 'blog' } });

                expect(writtenIds()).toEqual(['ct1', 'ct2']);
                expect(result.errors).toEqual([]);
            });

            it('checks no slugs for other collections', async () => {
                await service.importCollections(validExportData, ['Settings'], defaultOptions, vi.fn());
                expect(mockGetDocsFromServer).not.toHaveBeenCalled();
            });
        });
    });
});
