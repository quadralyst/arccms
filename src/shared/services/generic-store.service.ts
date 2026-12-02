/**
 * Generic Store Service
 * 
 * A factory function that creates NgRx Signal stores with common CRUD operations.
 * This provides a reusable pattern for managing any entity that extends IBaseModel.
 */

import { computed, effect, inject, Injectable, PendingTasks, Signal, Type, untracked, WritableSignal } from '@angular/core';
import { WhereFilterOp } from '@angular/fire/firestore';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { catchError, finalize, Observable, of, Subscription, tap, throwError } from 'rxjs';
import { AuthState } from '../../app/pages/(auth)/auth.store';
import { QueryParams } from '../models';
import { IBaseModel, OmitCommonFields } from '../models/base-model';
import { DbService } from './db.service';
import { PageCursors, pageQueryShape, type PageRead } from './page-cursors';

/**
 * Generic state interface for entity stores
 */
export interface GenericState<T extends IBaseModel> {
    currentItem: T;
    items: T[];
    isLoading: boolean;
    isSuccess: boolean;
    error: string;
    /**
     * The id getById last found no item for, until it is asked for another. Kept apart from
     * `error`, which the list's own reads clear: a panel opened from a link to someone
     * deleted says so (docs/features/users-and-roles.html#links).
     */
    missingId: string;
    query: string;
    sortField: string;
    order: 'asc' | 'desc';
    totalRecords: number;
    totalPages: number;
    previousPageNumber: number;
    currentPageNumber: number;
    limit: number;
    firstVisible: any | null; // DocumentSnapshot
    lastVisible: any | null; // DocumentSnapshot
    whereConditions: any[];
    orConditions: any[];
}

/**
 * Get default initial state for a generic store
 */
export function getDefaultInitialState<T extends IBaseModel>(): GenericState<T> {
    return {
        currentItem: {} as T,
        items: [],
        isLoading: false,
        isSuccess: false,
        error: '',
        missingId: '',
        query: '',
        sortField: '',
        order: 'desc',
        totalRecords: 0,
        totalPages: 0,
        previousPageNumber: -1,
        currentPageNumber: 0,
        limit: 10,
        firstVisible: null,
        lastVisible: null,
        whereConditions: [],
        orConditions: [],
    };
}

/**
 * Keeps a page's own page number on the page the store landed on, which is not always the
 * one asked for (page-cursors.ts). Call it in the constructor of a page that lists with
 * a store: `followLandedPage(this.store.currentPageNumber, this.currentPage)`.
 */
export function followLandedPage(landed: Signal<number>, page: WritableSignal<number>): void {
    effect(() => {
        const at = landed();
        untracked(() => page.set(at));
    });
}

/** A page read (page-cursors.ts) as query parameters. */
function cursorParams(read: PageRead): Pick<QueryParams, 'startAfterDoc' | 'endBeforeDoc' | 'lastCount'> {
    if (read.kind === 'after') return { startAfterDoc: read.cursor };
    if (read.kind === 'before') return { endBeforeDoc: read.cursor };
    if (read.kind === 'fromEnd') return { lastCount: read.count };
    return {};
}

/**
 * The total to show for a read. The rows and the count arrive apart (DbService), so:
 * - a count with no answer yet says nothing, so the list keeps the total it had, or counts the rows it has;
 * - an empty page proves the list ends before it, whatever the last count said, and that is what lets the page before be reached.
 */
function shownTotal(counted: number, rows: number, page: number, limit: number, totalBefore: number): number {
    if (rows && !counted) return Math.max(totalBefore, rows);
    if (!rows && page > 0 && limit > 0) return Math.min(counted, page * limit);
    return counted;
}

/**
 * Factory function to create a generic store for any entity
 * 
 * @param ServiceType - The DbService implementation for the entity
 * @param initialState - Optional partial initial state to override defaults
 * @returns A new store class with CRUD operations
 */
export function createGenericStore<T extends IBaseModel>(
    ServiceType: Type<DbService<T>>,
    initialState: Partial<GenericState<T>> = {},
) {
    const defaultState = getDefaultInitialState<T>();
    const mergedState = { ...defaultState, ...initialState };
    @Injectable({ providedIn: 'root' })
    class GenericStore extends signalStore(
        withState<GenericState<T>>(mergedState),
        withComputed((state) => ({
            totalItems: computed(() => state.items().length),
        })),
        withMethods((store, service = inject(ServiceType), authStore = inject(AuthState), pendingTasks = inject(PendingTasks)) => {
            let activeSubscription: any = null;
            const cursors = new PageCursors();
            /** The latest read: a correction meant for an older one is dropped. */
            let latestRead = 0;
            /** The list on screen, whose total a read of the same list can keep. */
            let shownShape = '';
            /**
             * Lets go of the pending task of the read under way. A read replaced before its
             * answer never gets one, and its task left open would keep the app from ever
             * settling (dev mode's "did not stabilize" note, and server rendering's wait).
             */
            let releaseReadTask: () => void = () => undefined;

            const getAll = async (queryParams?: QueryParams, collectionSuffix?: string): Promise<void> => {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });

                // Tell Angular SSR to wait for data before rendering HTML.
                // taskCleanup() is called once data arrives (or on error).
                const taskCleanup = pendingTasks.add();
                let taskCleaned = false;
                const cleanupOnce = () => {
                    if (!taskCleaned) {
                        taskCleaned = true;
                        taskCleanup();
                    }
                };
                // After the new task opens, so the app does not settle for a moment between them.
                releaseReadTask();
                releaseReadTask = cleanupOnce;

                const defaultQueryParams: QueryParams = {
                    limitCount: store.limit(),
                    orderByField: store.sortField(),
                    orderByDirection: store.order(),
                    whereConditions: store.whereConditions(),
                    orConditions: store.orConditions(),
                    previousPageNumber: store.previousPageNumber(),
                    currentPageNumber: store.currentPageNumber(),
                };

                const merged: QueryParams = { ...defaultQueryParams, ...queryParams };

                // Where this page is read from (page-cursors.ts). The page asked for is not
                // always the page reached, so a page shows what landed: currentPageNumber.
                // Each waitlist or content type can have a collection of its own, with no suffix.
                const collectionPath = service.getCollectionRef?.(collectionSuffix)?.path ?? collectionSuffix;
                const shape = pageQueryShape(merged, collectionPath);
                const read = ++latestRead;
                const plan = cursors.plan({
                    target: merged.currentPageNumber,
                    shape,
                    current: store.currentPageNumber(),
                    firstVisible: store.firstVisible(),
                    lastVisible: store.lastVisible(),
                    total: store.totalRecords(),
                    limit: merged.limitCount,
                    ordered: !!merged.orderByField,
                });
                const readParams: QueryParams = { ...cursorParams(plan.read), ...merged, currentPageNumber: plan.page };

                if (activeSubscription) {
                    activeSubscription.unsubscribe();
                }

                activeSubscription = service.getAll(readParams, collectionSuffix).subscribe({
                    next: (result) => {
                        const correction = cursors.landed(shape, plan, result.collectionData.length, result.totalCount, readParams.limitCount);
                        const total = shownTotal(result.totalCount, result.collectionData.length, plan.page, readParams.limitCount, shape === shownShape ? store.totalRecords() : 0);
                        shownShape = shape;
                        patchState(store, {
                            items: result.collectionData,
                            // limitCount 0 means "no limit", so everything is
                            // one page — dividing by it would give Infinity.
                            totalPages: readParams.limitCount
                                ? Math.ceil(total / readParams.limitCount)
                                : 1,
                            totalRecords: total,
                            isLoading: false,
                            isSuccess: true,
                            error: '',
                            firstVisible: result.firstVisible,
                            lastVisible: result.lastVisible,
                            whereConditions: readParams.whereConditions,
                            limit: readParams.limitCount,
                            sortField: readParams.orderByField,
                            order: readParams.orderByDirection,
                            previousPageNumber: readParams.previousPageNumber,
                            currentPageNumber: readParams.currentPageNumber,
                        });
                        cleanupOnce();
                        // The list changed under this page, such as its last record going: read the page that is right now.
                        if (correction !== null) {
                            queueMicrotask(() => {
                                if (read === latestRead) void getAll({ ...merged, currentPageNumber: correction }, collectionSuffix);
                            });
                        }
                    },
                    error: (error) => {
                        console.error('Error', error);
                        patchState(store, {
                            error: error.message,
                            isLoading: false,
                            isSuccess: false,
                        });
                        cleanupOnce();
                    },
                });
            };

            return {
            /**
             * Clear current item
             */
            clearCurrent() {
                patchState(store, { currentItem: {} as T, isLoading: false, isSuccess: true, error: '' });
            },

            /**
             * Clear all items and reset state
             */
            clearList() {
                cursors.forget();
                latestRead++;
                patchState(store, mergedState);
            },

            /**
             * Get item by ID from local store
             */
            get(itemId: string): T | null {
                return store.items().find((item) => item.id === itemId) || null;
            },

            /**
             * Find item by field value in local store
             */
            find<K extends keyof T>(field: K, value: T[K]): T | null {
                return store.items().find((item) => item[field] === value) || null;
            },

            /**
             * Get all items from Firestore
             */
            getAll,

            /**
             * Get item by ID from Firestore
             * Note: Does NOT set isLoading to avoid causing list UI flicker
             */
            getById(itemId: string, collectionSuffix?: string) {
                // Tell Angular SSR to wait for this item before rendering HTML.
                const taskCleanup = pendingTasks.add();
                if (store.missingId()) patchState(store, { missingId: '' });

                service
                    .getById(itemId, collectionSuffix)
                    .pipe(
                        tap((item: T | null) => {
                            if (item) {
                                patchState(store, { currentItem: item, isSuccess: true, error: '' });
                            } else {
                                patchState(store, { isSuccess: true, error: 'Item not found', missingId: itemId });
                            }
                        }),
                        catchError((error) => {
                            console.error('Error', error);
                            patchState(store, { isSuccess: false, error: error.message });
                            return of(null);
                        }),
                        finalize(() => taskCleanup()),
                    )
                    .subscribe();
            },

            /**
             * Get item by custom field from Firestore
             */
            getByCustomField(field: string, operator: WhereFilterOp, value: any, collectionSuffix?: string) {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });

                service
                    .getByCustomField(field, operator, value, collectionSuffix)
                    .pipe(
                        tap((item: T | null) => {
                            if (item) {
                                patchState(store, { currentItem: item, isLoading: false, isSuccess: true, error: '' });
                            } else {
                                patchState(store, { isLoading: false, isSuccess: true, error: 'Item not found' });
                            }
                        }),
                        catchError((error) => {
                            patchState(store, { isLoading: false, isSuccess: false, error: error.message });
                            return of(null);
                        }),
                        finalize(() => {
                            patchState(store, { isLoading: store.isLoading(), isSuccess: store.isSuccess(), error: store.error() });
                        }),
                    )
                    .subscribe();
            },


            /**
             * Add new item to Firestore
             */
            add(newItem: OmitCommonFields<T>, collectionSuffix?: string): Observable<string> {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });
                newItem = {
                    ...newItem,
                    createdBy: authStore.currentUser()?.id || '',
                    modifiedBy: authStore.currentUser()?.id || '',
                };
                return service.add(newItem, collectionSuffix).pipe(
                    tap((id) => {
                        patchState(store, {
                            currentItem: { ...newItem, id } as T,
                            isSuccess: true,
                            isLoading: false,
                            error: '',
                        });
                    }),
                    catchError((error) => {
                        patchState(store, { isLoading: false, isSuccess: false, error: error.message || 'An error occurred' });
                        return of('');
                    }),
                    finalize(() => {
                        patchState(store, { isLoading: store.isLoading(), isSuccess: store.isSuccess(), error: store.error() });
                    }),
                );
            },

            /**
             * Add multiple items in batch
             */
            addBatch(items: OmitCommonFields<T>[], collectionSuffix?: string): Observable<string[]> {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });
                const userId = authStore.currentUser()?.id || '';

                const itemsWithAudit = items.map(item => ({
                    ...item,
                    createdBy: userId,
                    modifiedBy: userId,
                }));

                return service.addBatch(itemsWithAudit, collectionSuffix).pipe(
                    tap(() => {
                        patchState(store, { 
                            isSuccess: true, 
                            isLoading: false, 
                            error: ''
                        });
                    }),
                    catchError((error) => {
                        patchState(store, { 
                            isLoading: false, 
                            isSuccess: false, 
                            error: error.message || 'Failed to batch add items' 
                        });
                        return throwError(() => error);
                    })
                );
            },

            /**
             * Update existing item in Firestore
             */
            update(id: string, itemPartial: Partial<OmitCommonFields<T>>, collectionSuffix?: string): Observable<void> {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });

                itemPartial = { ...itemPartial, modifiedBy: authStore.currentUser()?.id };
                return service.update(id, itemPartial, collectionSuffix).pipe(
                    tap(() => {
                        patchState(store, {
                            items: store.items().map((item) => (item.id === id ? { ...item, ...itemPartial } : item)),
                            isLoading: false,
                            isSuccess: true,
                            error: '',
                        });
                    }),
                    catchError((error) => {
                        patchState(store, { isLoading: false, isSuccess: false, error: error.message || 'An error occurred' });
                        return of(undefined);
                    }),
                    finalize(() => {
                        patchState(store, { isLoading: store.isLoading(), isSuccess: store.isSuccess(), error: store.error() });
                    }),
                );
            },

            /**
             * Merges values just written into currentItem when it is that
             * item, so a page that keeps editing after a save reads the stored
             * copy as it now is. update() leaves currentItem alone, because
             * pages that fill a form from it would refill on every save.
             */
            refreshCurrentItem(id: string, saved: Partial<T>) {
                const current = store.currentItem();
                if (!id || current?.id !== id) return;
                patchState(store, { currentItem: { ...current, ...saved } as T });
            },

            /**
             * Delete item from Firestore
             */
            delete(id: string, collectionSuffix?: string): Observable<void> {
                patchState(store, { isLoading: true, isSuccess: false, error: '' });

                return service.delete(id, collectionSuffix).pipe(
                    tap(() => {
                        patchState(store, {
                            items: store.items().filter((item) => item.id !== id),
                            isLoading: false,
                            isSuccess: true,
                            error: '',
                        });
                    }),
                    catchError((error) => {
                        patchState(store, { isLoading: false, isSuccess: false, error: error.message || 'An error occurred' });
                        return throwError(() => error);
                    }),
                    finalize(() => {
                        patchState(store, { isLoading: store.isLoading(), isSuccess: store.isSuccess(), error: store.error() });
                    }),
                );
            },

            /**
             * Get total count of items matching query
             */
            getCount(queryParams?: QueryParams, collectionSuffix?: string): Observable<number> {
                const defaultQueryParams: QueryParams = {
                    whereConditions: store.whereConditions(),
                    limitCount: 0,
                    currentPageNumber: 0,
                    previousPageNumber: 0,
                };

                queryParams = { ...defaultQueryParams, ...queryParams };

                return new Observable<number>((observer) => {
                    service.getCollectionTotalCount(queryParams, collectionSuffix).subscribe({
                        next: (totalCount) => {
                            observer.next(totalCount);
                            observer.complete();
                        },
                        error: (error) => {
                            observer.error(error.message || 'An error occurred');
                        },
                    });
                });
            },

            /**
             * Unsubscribe from active subscriptions and reset state
             */
            unsubscribeStore(): void {
                if (activeSubscription && typeof activeSubscription.unsubscribe === 'function') {
                    if (!activeSubscription.closed) {
                        activeSubscription.unsubscribe();
                    }
                    activeSubscription = null;
                }
                releaseReadTask();

                cursors.forget();
                latestRead++;
                patchState(store, mergedState);
            },
        } }),
    ) { }

    return GenericStore;
}
