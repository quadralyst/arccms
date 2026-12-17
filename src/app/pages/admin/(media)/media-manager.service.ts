import { inject, Injectable, PLATFORM_ID, runInInjectionContext } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { Functions } from '@angular/fire/functions';
import { DbService } from '../../../../shared/services/db.service';
import { IMediaManager } from './media-manager.model';
import { collection, doc, Firestore, getCountFromServer, getDoc, getDocs, limit, onSnapshot, orderBy, query, startAfter, updateDoc, where } from '@angular/fire/firestore';
import { DocumentSnapshot } from '@angular/fire/firestore';
import { catchError, from, map, Observable, of, switchMap, take, throwError } from 'rxjs';
import { arcCallable } from '../../../core/config/arc-functions';
import { OmitCommonFields } from '../../../../shared/models/base-model';
import { MediaOwnerService } from '../../../../shared/services/media-owner.service';
import { MEDIA_OWNER_FIELD, newestFirst, OwnListCache, withOwner } from '../../../../shared/utils/media-owner';

/** How many content entries use a media file, and the first few of their titles (mediaUsage function). */
export interface MediaUsage {
    count: number;
    titles: string[];
    /** True when the check stopped counting at its cap (20): there may be more. */
    more?: boolean;
}

@Injectable({
    providedIn: 'root',
})
export class MediaManagerService extends DbService<IMediaManager> {
    private db = inject(Firestore);
    private functions = inject(Functions);
    private platform = inject(PLATFORM_ID);
    private owner = inject(MediaOwnerService);
    /** An editor's own images, kept from the first page for the pages after it (PM-D5). */
    private ownList = new OwnListCache<DocumentSnapshot>();

    private searchUnsplashFn = arcCallable(this.functions, 'searchUnsplash');
    private readMediaImageFn = arcCallable<{ mediaId: string }, { data: string; contentType: string }>(this.functions, 'readMediaImage');
    private mediaUsageFn = arcCallable<{ mediaId: string } | { fileId: string }, MediaUsage>(this.functions, 'mediaUsage');

    constructor() {
        super('media');
    }

    /** Every new image names its uploader (specs/private-media-spec.md, PM-D2). */
    override add(newData: OmitCommonFields<IMediaManager>, collectionSuffix?: string): Observable<string> {
        return super.add(withOwner(newData, this.owner.uid()), collectionSuffix);
    }

    /** Every new image names its uploader (PM-D2): uploads, crops, PDF images, AI pictures, the editor's uploads. */
    override addBatch(items: OmitCommonFields<IMediaManager>[], collectionSuffix?: string): Observable<string[]> {
        const uid = this.owner.uid();
        return super.addBatch((items ?? []).map((item) => withOwner(item, uid)), collectionSuffix);
    }

    /**
     * An editor's own images, newest first, while Private media per user is on (PM-D5):
     * one equality filter and no order, so Firestore needs no composite index; the browser
     * sorts.
     */
    private async ownImages(ownerUid: string): Promise<DocumentSnapshot[]> {
        const snapshot = await runInInjectionContext(this.injector, () =>
            getDocs(query(collection(this.db, 'media'), where(MEDIA_OWNER_FIELD, '==', ownerUid))));
        return newestFirst(snapshot.docs as DocumentSnapshot[], (d) => d.data()?.['uploadTime']);
    }

    /**
     * Search Unsplash via Cloud Function proxy.
     * The API key is stored server-side in Firestore Settings/integrations.
     */
    getImagesFromUnsplash(query: string, page: number): Promise<any> {
        return this.searchUnsplashFn({ query, page })
            .then((result: any) => result.data)
            .catch((err: any) => {
                console.error('Error while retrieving images from Unsplash', err);
                throw err;
            });
    }

    /**
     * The bytes of a media library image, for cropping it in the browser.
     *
     * Read through a Cloud Function rather than from the download URL: a
     * canvas may only export an image its page is allowed to read, and a
     * Storage bucket sends no cross-origin header without a CORS setup.
     */
    async readMediaImage(mediaId: string): Promise<Blob> {
        const result = await this.readMediaImageFn({ mediaId });
        const { data, contentType } = result.data;
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        return new Blob([bytes], { type: contentType });
    }

    /**
     * How many content entries use a library image (`{ mediaId }`) or document
     * (`{ fileId }`), asked before it is deleted. Null when the check fails or
     * takes longer than `waitMs`: the delete must never wait on it for long.
     */
    async mediaUsage(target: { mediaId: string } | { fileId: string }, waitMs = 8000): Promise<MediaUsage | null> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
            const result = await Promise.race([this.mediaUsageFn(target).then((r) => r.data), timeout]);
            return result && typeof result.count === 'number' ? { count: result.count, titles: result.titles ?? [], more: !!result.more } : null;
        } catch (error) {
            console.error('Checking where the file is used failed:', error);
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Check whether the Unsplash access key is configured in Settings/integrations.
     * Returns true if a non-empty accessKey exists.
     */
    async isUnsplashConfigured(): Promise<boolean> {
        try {
            const snapshot = await runInInjectionContext(this.injector, () => {
                const docRef = doc(this.db, 'Settings', 'integrations');
                return getDoc(docRef);
            });
            if (!snapshot.exists()) return false;
            const data = snapshot.data();
            return !!data?.['unsplash']?.['accessKey'];
        } catch {
            return false;
        }
    }

    /**
     * Send a warmup ping to pre-warm the searchUnsplash Cloud Function.
     * Call this when the search panel opens to reduce cold-start latency.
     */
    warmupUnsplash(): void {
        this.searchUnsplashFn({ warmup: true }).catch(() => {
            // Warmup failures are non-critical — silently ignore
        });
    }

    /**
     * Every upload's details, newest first, for the library search box
     * (MF-D23). Firestore has no word search, so the browser filters these.
     */
    async getAllMediaForSearch(): Promise<LibraryImage[]> {
        if (!isPlatformBrowser(this.platform)) return [];
        const scope = await this.owner.scope();
        if (!scope.all) return (await this.ownImages(scope.ownerUid)).map((d) => toLibraryImage(d.id, d.data() ?? {}));
        return runInInjectionContext(this.injector, async () => {
            const snapshot = await getDocs(query(collection(this.db, 'media'), orderBy('uploadTime', 'desc')));
            return snapshot.docs.map((d) => toLibraryImage(d.id, d.data()));
        }).catch((error) => {
            // Refused: the setting may have changed since it was read (PM-D12).
            this.owner.forget();
            throw error;
        });
    }

    /** Saves an upload's title, alt text or notes from the side panel (MF-D21). */
    async saveMediaDetails(id: string, change: { title?: string; alt?: string; notes?: string }): Promise<void> {
        await runInInjectionContext(this.injector, () => updateDoc(doc(this.db, 'media', id), { ...change, modifiedAt: new Date() }));
    }

    /**
     * Live media list, page by page.
     *
     * Skips Firestore entirely during SSR — no auth context available, and the
     * `onSnapshot` listener below would outlive the request injector that
     * @angular/fire captures for its callback. A later upload would then fire
     * that callback against a destroyed injector, and the NG0205 lands on a
     * Firestore timer where nothing catches it, killing the server process.
     * Reached from the media page's ngOnInit, so it would arm on any
     * server-render of /admin/media.
     */
    getMediaListFromFirestore(pageSize: number, startAfterDoc?: DocumentSnapshot): Observable<any> {
        if (!isPlatformBrowser(this.platform)) {
            return of({ items: [], pagination: { pageSize, totalItems: 0, lastVisible: undefined } });
        }
        return from(this.owner.scope()).pipe(
            switchMap((scope) => scope.all
                ? this.everyonesMediaPage(pageSize, startAfterDoc)
                : from(this.ownMediaPage(scope.ownerUid, pageSize, startAfterDoc))),
            // Refused: the setting may have changed since it was read. The next load reads it again (PM-D12).
            catchError((error) => {
                this.owner.forget();
                return throwError(() => error);
            }),
        );
    }

    /** One page of an editor's own images (PM-D5), in the shape the page expects. */
    private async ownMediaPage(ownerUid: string, pageSize: number, startAfterDoc?: DocumentSnapshot) {
        const { page, total } = await this.ownList.page(ownerUid, pageSize, startAfterDoc?.id, () => this.ownImages(ownerUid));
        return {
            items: page.map((d) => toLibraryImage(d.id, d.data() ?? {})),
            pagination: { pageSize, totalItems: total, lastVisible: page[page.length - 1] },
        };
    }

    /** One page of every image, newest first, paged by the server (admins, and everyone while the setting is off). */
    private everyonesMediaPage(pageSize: number, startAfterDoc?: DocumentSnapshot): Observable<any> {
        const db = this.db;
        const mediaCollection = runInInjectionContext(this.injector, () => collection(db, 'media'));

        let q = runInInjectionContext(this.injector, () => query(mediaCollection, orderBy('uploadTime', 'desc'), limit(pageSize)));

        if (startAfterDoc) {
            q = runInInjectionContext(this.injector, () => query(q, startAfter(startAfterDoc)));
        }

        const changesObservable = new Observable<{ mediaList: any[], lastDoc: DocumentSnapshot | undefined }>(observer => {
            const unsubscribe = runInInjectionContext(this.injector, () => onSnapshot(q, snapshot => {
                const mediaList = snapshot.docs.map((d: any) => toLibraryImage(d.id, d.data()));
                const lastDoc = snapshot.docs.length > 0 ? snapshot.docs[snapshot.docs.length - 1] : undefined;
                observer.next({ mediaList, lastDoc });
            }, error => observer.error(error)));

            return { unsubscribe };
        });

        const totalCountObservable = from(runInInjectionContext(this.injector, () => getCountFromServer(mediaCollection))).pipe(
            map(count => count.data().count)
        );

        return changesObservable.pipe(
            take(1),
            switchMap(({ mediaList, lastDoc }) =>
                totalCountObservable.pipe(
                    map(totalCount => ({
                        items: mediaList,
                        pagination: {
                            pageSize: pageSize,
                            totalItems: totalCount,
                            lastVisible: lastDoc
                        }
                    }))
                )
            )
        );
    }
}

/** An upload as the library shows it. */
export interface LibraryImage {
    id: string;
    url: string;
    name?: string;
    title?: string;
    alt?: string;
    notes?: string;
    uploadTime?: Date;
    variants?: IMediaManager['variants'];
    /** Made in Create with AI (AM-D25). */
    ai?: IMediaManager['ai'];
}

/** A `media` document as the library shows it. */
export function toLibraryImage(id: string, data: Record<string, any>): LibraryImage {
    return {
        id,
        url: data['downloadURL'],
        name: data['name'],
        title: data['title'],
        alt: data['alt'],
        notes: data['notes'],
        uploadTime: data['uploadTime']?.toDate?.() ?? data['uploadTime'],
        // Absent on uploads from before sizes existed.
        variants: data['variants'],
        ...(data['ai'] ? { ai: { ...data['ai'], createdAt: data['ai'].createdAt?.toDate?.() ?? data['ai'].createdAt } } : {}),
    };
}
