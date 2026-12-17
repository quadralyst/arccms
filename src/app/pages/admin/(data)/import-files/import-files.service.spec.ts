import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Firestore } from '@angular/fire/firestore';
import { ArcStorage } from '../../../../core/config/arc-storage';
import { ImportFilesService, FileWithPath } from './import-files.service';
import { FileUploadService } from '../../../../../shared/services/file-upload.service';
// Paths go through the install's upload folder (arc-install.ts), whatever it is.
import { withStoragePrefix } from '../../../../core/config/arc-config';
import { MediaOwnerService } from '../../../../../shared/services/media-owner.service';

const mockUploadOn = vi.fn();
vi.mock('@angular/fire/storage', () => ({
    Storage: class {},
    ref: vi.fn((_storage: any, path: string) => ({ fullPath: path })),
    uploadBytesResumable: vi.fn().mockReturnValue({
        on: vi.fn((_event: string, _progress: any, _error: any, complete: any) => {
            complete();
        }),
    }),
    getDownloadURL: vi.fn().mockResolvedValue('https://storage.example.com/uploaded-file.jpg'),
}));

const mockSetDoc = vi.fn().mockResolvedValue(undefined);
vi.mock('@angular/fire/firestore', async () => {
    const actual = await vi.importActual('@angular/fire/firestore');
    return {
        ...actual,
        doc: vi.fn((parent: any, ...segments: string[]) => segments.length
            ? { path: segments.join('/'), id: segments[segments.length - 1] }
            : { path: `${parent.path}/auto-id`, id: 'auto-id' }),
        collection: vi.fn((_db: any, name: string) => ({ path: name })),
        setDoc: (...args: any[]) => mockSetDoc(...args),
    };
});

describe('ImportFilesService', () => {
    let service: ImportFilesService;
    const uploadDocument = vi.fn();

    beforeEach(async () => {
        vi.clearAllMocks();

        await TestBed.configureTestingModule({
            providers: [
                ImportFilesService,
                { provide: Firestore, useValue: {} },
                { provide: ArcStorage, useValue: { get: async () => ({}) } },
                { provide: FileUploadService, useValue: { uploadDocument } },
            ],
        }).compileComponents();

        service = TestBed.inject(ImportFilesService);
    });

    describe('uploadFile', () => {
        it('should create correct storage reference', async () => {
            const { ref: mockRef } = await import('@angular/fire/storage');
            const file = new File(['test'], 'test.jpg', { type: 'image/jpeg' });

            await service.uploadFile(file, 'mediaImages/test.jpg', vi.fn());

            expect(mockRef).toHaveBeenCalledWith(expect.anything(), withStoragePrefix('mediaImages/test.jpg'));
        });

        it('should report progress via callback', async () => {
            const { uploadBytesResumable: mockUpload } = await import('@angular/fire/storage');

            // Override mock to call progress callback
            (mockUpload as any).mockReturnValueOnce({
                on: vi.fn((_event: string, progressCb: any, _error: any, complete: any) => {
                    progressCb({ bytesTransferred: 50, totalBytes: 100 });
                    complete();
                }),
            });

            const progressSpy = vi.fn();
            const file = new File(['test'], 'test.jpg', { type: 'image/jpeg' });

            await service.uploadFile(file, 'mediaImages/test.jpg', progressSpy);

            expect(progressSpy).toHaveBeenCalledWith(50);
        });

        it('should return downloadURL on success', async () => {
            const file = new File(['test'], 'test.jpg', { type: 'image/jpeg' });
            const result = await service.uploadFile(file, 'mediaImages/test.jpg', vi.fn());

            expect(result.downloadURL).toBe('https://storage.example.com/uploaded-file.jpg');
            expect(result.fullPath).toBe(withStoragePrefix('mediaImages/test.jpg'));
        });
    });

    describe('uploadFiles', () => {
        it('should upload each file sequentially', async () => {
            const { uploadBytesResumable: mockUpload } = await import('@angular/fire/storage');

            const files: FileWithPath[] = [
                { file: new File(['1'], 'file1.jpg'), storagePath: 'mediaImages/file1.jpg' },
                { file: new File(['2'], 'file2.png'), storagePath: 'mediaImages/file2.png' },
            ];

            const results = await service.uploadFiles(files, vi.fn());

            expect(results).toHaveLength(2);
            expect(results[0].success).toBe(true);
            expect(results[1].success).toBe(true);
            expect(mockUpload).toHaveBeenCalledTimes(2);
        });

        it('should handle upload errors gracefully', async () => {
            const { uploadBytesResumable: mockUpload } = await import('@angular/fire/storage');
            (mockUpload as any).mockReturnValueOnce({
                on: vi.fn((_event: string, _progress: any, errorCb: any) => {
                    errorCb(new Error('Upload quota exceeded'));
                }),
            });

            const files: FileWithPath[] = [
                { file: new File(['1'], 'file1.jpg'), storagePath: 'mediaImages/file1.jpg' },
            ];

            const results = await service.uploadFiles(files, vi.fn());

            expect(results[0].success).toBe(false);
            expect(results[0].error).toBe('Upload quota exceeded');
        });

        // storage.rules refuses these; sent anyway, the admin read a bare "unauthorized".
        it('never sends a type the bucket refuses, and marks it so', async () => {
            const { uploadBytesResumable: mockUpload } = await import('@angular/fire/storage');
            const files: FileWithPath[] = [
                { file: new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), storagePath: 'mediaImages/logo.svg' },
                { file: new File(['<p>'], 'page.html', { type: 'text/html' }), storagePath: 'site/page.html' },
                { file: new File(['1'], 'ok.png'), storagePath: 'mediaImages/ok.png' },
            ];

            const results = await service.uploadFiles(files, vi.fn());

            expect(results.map((r) => [r.fileName, r.success, r.refusedType ?? false])).toEqual([
                ['logo.svg', false, true], ['page.html', false, true], ['ok.png', true, false],
            ]);
            expect(mockUpload).toHaveBeenCalledTimes(1);
        });

        // The browser may name no type (fonts) or another one (CSV on Windows); the rules check the type.
        it('stores each file with the type its extension names, not the browser\'s guess', async () => {
            const { uploadBytesResumable: mockUpload } = await import('@angular/fire/storage');
            await service.uploadFiles([
                { file: new File(['1'], 'brand.woff2'), storagePath: 'fonts/brand.woff2' },
                { file: new File(['1'], 'list.csv', { type: 'application/vnd.ms-excel' }), storagePath: 'data/list.csv' },
            ], vi.fn());

            expect((mockUpload as any).mock.calls.map((c: any[]) => c[2])).toEqual([{ contentType: 'font/woff2' }, { contentType: 'text/csv' }]);
        });
    });

    describe('updateMediaMetadata', () => {
        it('should create docs in media collection with setDoc', async () => {
            const uploadResults = [
                { fileName: 'img1.jpg', storagePath: 'mediaImages/img1.jpg', downloadURL: 'https://example.com/img1.jpg', success: true },
                { fileName: 'img2.png', storagePath: 'mediaImages/img2.png', downloadURL: 'https://example.com/img2.png', success: true },
            ];

            await service.updateMediaMetadata(uploadResults);

            expect(mockSetDoc).toHaveBeenCalledTimes(2);
            expect(mockSetDoc).toHaveBeenCalledWith(
                expect.anything(),
                expect.objectContaining({
                    downloadURL: 'https://example.com/img1.jpg',
                    name: 'img1.jpg',
                }),
            );
        });

        it('should skip failed uploads', async () => {
            const uploadResults = [
                { fileName: 'img1.jpg', storagePath: 'mediaImages/img1.jpg', downloadURL: '', success: false, error: 'Failed' },
                { fileName: 'img2.png', storagePath: 'mediaImages/img2.png', downloadURL: 'https://example.com/img2.png', success: true },
            ];

            await service.updateMediaMetadata(uploadResults);

            expect(mockSetDoc).toHaveBeenCalledTimes(1);
        });
    });

    describe('importFromManifest', () => {
        it('should match files to manifest entries by name', async () => {
            const manifest = {
                media1: { name: 'img1.jpg', storagePath: 'mediaImages/img1.jpg' },
                media2: { name: 'img2.png', storagePath: 'mediaImages/img2.png' },
            };

            const files = [
                new File(['1'], 'img1.jpg'),
                new File(['2'], 'img2.png'),
                new File(['3'], 'unmatched.gif'), // Not in manifest
            ];

            const results = await service.importFromManifest(manifest, files, vi.fn());

            // Only 2 files match the manifest
            expect(results).toHaveLength(2);
        });

        it('should upload to original storage paths from manifest', async () => {
            const { ref: mockRef } = await import('@angular/fire/storage');

            const manifest = {
                media1: { name: 'img1.jpg', storagePath: 'custom/path/img1.jpg' },
            };

            const files = [new File(['1'], 'img1.jpg')];

            await service.importFromManifest(manifest, files, vi.fn());

            expect(mockRef).toHaveBeenCalledWith(expect.anything(), withStoragePrefix('custom/path/img1.jpg'));
        });
    });

    describe('documents go to the library\'s Files (docs/features/media.html)', () => {
        const uploaded = (name: string) => ({
            title: name.replace(/\.[^.]+$/, ''), name: `${name}-abc123`, downloadURL: `https://storage.example/${name}`, path: `mediaFiles/${name}`,
            type: 'pdf', contentType: 'application/pdf', bytes: 1, uploadTime: new Date(),
        });

        beforeEach(() => {
            uploadDocument.mockImplementation(async (file: File) => uploaded(file.name));
        });

        it('stores each through the Files upload and writes its mediaFiles record', async () => {
            const results = await service.uploadDocuments([{ file: new File(['%PDF'], 'menu.pdf') }], true, vi.fn());
            expect(uploadDocument).toHaveBeenCalledTimes(1);
            expect(mockSetDoc).toHaveBeenCalledWith(
                expect.objectContaining({ path: 'mediaFiles/auto-id' }),
                expect.objectContaining({ title: 'menu', path: 'mediaFiles/menu.pdf', id: 'auto-id' }),
            );
            expect(results[0]).toMatchObject({ success: true, collection: 'mediaFiles' });
        });

        it('writes no record when the media collection is not to be updated', async () => {
            await service.uploadDocuments([{ file: new File(['%PDF'], 'menu.pdf') }], false, vi.fn());
            expect(mockSetDoc).not.toHaveBeenCalled();
        });

        it('reports a refused document as failed and carries on', async () => {
            uploadDocument.mockRejectedValueOnce(new Error('This file type cannot be uploaded.'));
            const results = await service.uploadDocuments([{ file: new File(['x'], 'a.pdf') }, { file: new File(['%PDF'], 'b.pdf') }], true, vi.fn());
            expect(results.map((r) => r.success)).toEqual([false, true]);
        });

        it('restores a manifest\'s documents to Files with their title and notes, and its images as before', async () => {
            const manifest = {
                f1: { name: 'brochure-abc123.pdf', collection: 'mediaFiles', title: 'Spring brochure', notes: 'For the shop' },
                m1: { name: 'img1.jpg', storagePath: 'mediaImages/img1.jpg', title: 'Shop front', alt: 'The shop' },
            };
            const results = await service.importFromManifest(manifest, [new File(['%PDF'], 'brochure-abc123.pdf'), new File(['1'], 'img1.jpg')], vi.fn());
            expect(mockSetDoc).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ title: 'Spring brochure', notes: 'For the shop' }));
            expect(results.find((r) => r.fileName === 'img1.jpg')).toMatchObject({ details: { title: 'Shop front', alt: 'The shop' } });
        });

        it('keeps documents out of the media collection, and gives images their details', async () => {
            await service.updateMediaMetadata([
                { fileName: 'a.pdf', storagePath: 'mediaFiles/a.pdf', downloadURL: 'u', success: true, collection: 'mediaFiles' },
                { fileName: 'b.jpg', storagePath: 'mediaImages/b.jpg', downloadURL: 'v', success: true, details: { alt: 'B' } },
            ]);
            expect(mockSetDoc).toHaveBeenCalledTimes(1);
            expect(mockSetDoc).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: 'b.jpg', alt: 'B' }));
        });
    });
});

// specs/private-media-spec.md, PM-D10, PM-D15: the importer owns what they import.
describe('ImportFilesService: owners (PM)', () => {
    let service: ImportFilesService;
    const uploadMetadata = vi.fn();
    const uploadDocument = vi.fn();

    beforeEach(async () => {
        vi.clearAllMocks();
        await TestBed.configureTestingModule({
            providers: [
                ImportFilesService,
                { provide: Firestore, useValue: {} },
                { provide: ArcStorage, useValue: { get: async () => ({}) } },
                { provide: FileUploadService, useValue: { uploadDocument } },
                { provide: MediaOwnerService, useValue: { uploadMetadata, uid: () => 'importer-uid' } },
            ],
        }).compileComponents();
        service = TestBed.inject(ImportFilesService);
        uploadMetadata.mockImplementation(async () => ({ arcOwnerUid: 'importer-uid', arcOwnerOnly: 'true' }));
    });

    it('marks a file put in the library\'s folder, and only names the owner of one put anywhere else', async () => {
        const { uploadBytesResumable: upload } = await import('@angular/fire/storage');
        await service.uploadFile(new File(['x'], 'a.jpg', { type: 'image/jpeg' }), 'mediaImages/a.jpg', vi.fn());
        await service.uploadFile(new File(['x'], 'b.pdf', { type: 'application/pdf' }), 'site/b.pdf', vi.fn());
        expect((upload as any).mock.calls[0][2].customMetadata).toEqual({ arcOwnerUid: 'importer-uid', arcOwnerOnly: 'true' });
        expect((upload as any).mock.calls[1][2].customMetadata).toEqual({ arcOwnerUid: 'importer-uid' });
    });

    it('writes the importer as the owner of each new library record, never one from the manifest', async () => {
        await service.updateMediaMetadata([{ fileName: 'a.jpg', storagePath: 'mediaImages/a.jpg', downloadURL: 'u', success: true, details: { title: 'A' } } as any]);
        expect(mockSetDoc.mock.calls[0][1]).toMatchObject({ name: 'a.jpg', title: 'A', ownerUid: 'importer-uid' });

        uploadDocument.mockResolvedValue({ title: 'Doc', name: 'doc.pdf', downloadURL: 'u', path: 'mediaFiles/doc.pdf', type: 'pdf', contentType: 'application/pdf', bytes: 1, uploadTime: new Date() });
        await service.importFromManifest(
            { d1: { name: 'doc.pdf', collection: 'mediaFiles', title: 'Doc', ownerUid: 'someone-from-another-project' } },
            [new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' })],
            vi.fn(),
        );
        expect(mockSetDoc.mock.calls[1][1]).toMatchObject({ title: 'Doc', ownerUid: 'importer-uid' });
    });
});

