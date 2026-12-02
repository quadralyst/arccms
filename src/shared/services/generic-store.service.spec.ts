/**
 * Tests for Generic Store Service
 * 
 * Tests verify the generic store factory function and state management.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { Injectable, PendingTasks } from '@angular/core';
import { of, Subject, throwError } from 'rxjs';
import {
    GenericState,
    getDefaultInitialState,
    createGenericStore,
} from './generic-store.service';
import { IBaseModel } from '../models/base-model';
import { DbService } from './db.service';
import { AuthState } from '../../app/pages/(auth)/auth.store';

// Test model extending IBaseModel
interface TestModel extends IBaseModel {
    name: string;
    value: number;
}

describe('Generic Store Service', () => {
    describe('GenericState Interface', () => {
        it('should define all required state properties', () => {
            const state: GenericState<TestModel> = {
                currentItem: {} as TestModel,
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

            expect(state).toHaveProperty('currentItem');
            expect(state).toHaveProperty('items');
            expect(state).toHaveProperty('isLoading');
            expect(state).toHaveProperty('isSuccess');
            expect(state).toHaveProperty('error');
            expect(state).toHaveProperty('missingId');
            expect(state).toHaveProperty('query');
            expect(state).toHaveProperty('sortField');
            expect(state).toHaveProperty('order');
            expect(state).toHaveProperty('totalRecords');
            expect(state).toHaveProperty('totalPages');
            expect(state).toHaveProperty('previousPageNumber');
            expect(state).toHaveProperty('currentPageNumber');
            expect(state).toHaveProperty('limit');
            expect(state).toHaveProperty('firstVisible');
            expect(state).toHaveProperty('lastVisible');
            expect(state).toHaveProperty('whereConditions');
            expect(state).toHaveProperty('orConditions');
        });

        it('should allow order to be asc or desc', () => {
            const ascState: GenericState<TestModel> = {
                ...getDefaultInitialState<TestModel>(),
                order: 'asc',
            };
            const descState: GenericState<TestModel> = {
                ...getDefaultInitialState<TestModel>(),
                order: 'desc',
            };

            expect(ascState.order).toBe('asc');
            expect(descState.order).toBe('desc');
        });
    });

    describe('getDefaultInitialState', () => {
        it('should return default initial state', () => {
            const state = getDefaultInitialState<TestModel>();

            expect(state.currentItem).toEqual({});
            expect(state.items).toEqual([]);
            expect(state.isLoading).toBe(false);
            expect(state.isSuccess).toBe(false);
            expect(state.error).toBe('');
            expect(state.query).toBe('');
            expect(state.sortField).toBe('');
            expect(state.order).toBe('desc');
            expect(state.totalRecords).toBe(0);
            expect(state.totalPages).toBe(0);
            expect(state.previousPageNumber).toBe(-1);
            expect(state.currentPageNumber).toBe(0);
            expect(state.limit).toBe(10);
            expect(state.firstVisible).toBeNull();
            expect(state.lastVisible).toBeNull();
            expect(state.whereConditions).toEqual([]);
            expect(state.orConditions).toEqual([]);
        });

        it('should return empty items array', () => {
            const state = getDefaultInitialState<TestModel>();
            expect(Array.isArray(state.items)).toBe(true);
            expect(state.items).toHaveLength(0);
        });

        it('should set default limit to 10', () => {
            const state = getDefaultInitialState<TestModel>();
            expect(state.limit).toBe(10);
        });

        it('should set default order to desc', () => {
            const state = getDefaultInitialState<TestModel>();
            expect(state.order).toBe('desc');
        });
    });

    describe('createGenericStore', () => {
        it('should be defined', () => {
            expect(createGenericStore).toBeDefined();
        });

        it('should be a function', () => {
            expect(typeof createGenericStore).toBe('function');
        });

        it('should accept ServiceType parameter', () => {
            // The function signature accepts a service type
            expect(createGenericStore.length).toBeGreaterThanOrEqual(1);
        });

        it('should accept optional initialState parameter', () => {
            // The function can be called with partial initial state
            expect(createGenericStore.length).toBeLessThanOrEqual(2);
        });
    });

    describe('State Management Properties', () => {
        describe('Loading State', () => {
            it('should track isLoading', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.isLoading).toBe(false);
            });

            it('should track isSuccess', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.isSuccess).toBe(false);
            });

            it('should track error', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.error).toBe('');
            });
        });

        describe('Pagination State', () => {
            it('should track limit', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.limit).toBe(10);
            });

            it('should track currentPageNumber', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.currentPageNumber).toBe(0);
            });

            it('should track previousPageNumber', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.previousPageNumber).toBe(-1);
            });

            it('should track totalRecords', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.totalRecords).toBe(0);
            });

            it('should track totalPages', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.totalPages).toBe(0);
            });
        });

        describe('Query State', () => {
            it('should track query string', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.query).toBe('');
            });

            it('should track sortField', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.sortField).toBe('');
            });

            it('should track whereConditions array', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(Array.isArray(state.whereConditions)).toBe(true);
            });

            it('should track orConditions array', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(Array.isArray(state.orConditions)).toBe(true);
            });
        });

        describe('refreshCurrentItem()', () => {
            // A page that keeps editing after a save (the content editor) read
            // the stored item as first loaded: a second publish reset
            // publishedOn and the reference sync compared with stale values.

            @Injectable({ providedIn: 'root' })
            class FakeService {
                getById = vi.fn();
                update = vi.fn();
            }

            const TestStore = createGenericStore<TestModel>(FakeService as any);

            let fakeService: FakeService;
            let store: InstanceType<typeof TestStore>;

            beforeEach(() => {
                TestBed.configureTestingModule({
                    providers: [
                        FakeService,
                        { provide: AuthState, useValue: { currentUser: () => ({ id: 'u1' }) } },
                    ],
                });
                fakeService = TestBed.inject(FakeService);
                store = TestBed.inject(TestStore);
                fakeService.getById.mockReturnValue(of({ id: 'id-1', name: 'Loaded', value: 1 }));
                store.getById('id-1');
            });

            it('merges what was written into the loaded item', () => {
                store.refreshCurrentItem('id-1', { name: 'Saved' });
                expect(store.currentItem()).toMatchObject({ id: 'id-1', name: 'Saved', value: 1 });
            });

            it('leaves another item alone', () => {
                store.refreshCurrentItem('id-2', { name: 'Saved' });
                expect(store.currentItem().name).toBe('Loaded');
            });

            it('is not done by update(), so a form filled from currentItem is not refilled', async () => {
                fakeService.update.mockReturnValue(of(undefined));
                const before = store.currentItem();
                await new Promise<void>((resolve) => store.update('id-1', { name: 'Saved' }).subscribe(() => resolve()));
                expect(store.currentItem()).toBe(before);
            });

            it('keeps the id it found no item for, apart from the list\'s error, until another is asked for', () => {
                // A panel opened from a link to someone deleted says so (docs/features/users-and-roles.html#links).
                fakeService.getById.mockReturnValue(of(null));
                store.getById('gone');
                expect(store.missingId()).toBe('gone');
                const pending = new Subject<TestModel | null>();
                fakeService.getById.mockReturnValue(pending);
                store.getById('id-2');
                expect(store.missingId()).toBe('');
                pending.next({ id: 'id-2', name: 'Two', value: 2 } as TestModel);
                expect(store.currentItem().id).toBe('id-2');
                expect(store.missingId()).toBe('');
            });
        });

        describe('getAll() when the total changes after the list opened', () => {
            @Injectable({ providedIn: 'root' })
            class FakeService {
                results = new Subject<any>();
                getAll = vi.fn((_params?: unknown) => this.results);
            }

            const TestStore = createGenericStore<TestModel>(FakeService as any);
            const row = (id: string) => ({ id, name: id, value: 1 });
            const result = (totalCount: number) => ({ collectionData: [row('a')], totalCount, firstVisible: { first: true }, lastVisible: { last: true } });

            let fakeService: FakeService;
            let store: InstanceType<typeof TestStore>;

            beforeEach(() => {
                TestBed.configureTestingModule({
                    providers: [
                        FakeService,
                        { provide: AuthState, useValue: { currentUser: () => ({ id: 'u1' }) } },
                    ],
                });
                fakeService = TestBed.inject(FakeService);
                store = TestBed.inject(TestStore);
            });

            it('updates totalRecords and totalPages from a later count', () => {
                store.getAll({ limitCount: 10, currentPageNumber: 0, previousPageNumber: -1, orderByField: 'name' });
                fakeService.results.next(result(20));
                expect(store.totalRecords()).toBe(20);
                expect(store.totalPages()).toBe(2);

                fakeService.results.next(result(21));
                expect(store.totalRecords()).toBe(21);
                expect(store.totalPages()).toBe(3);
            });

            it('reaches the last page of the list as it now is', () => {
                store.getAll({ limitCount: 10, currentPageNumber: 0, previousPageNumber: -1, orderByField: 'name' });
                fakeService.results.next(result(20));
                fakeService.results.next(result(21));

                store.getAll({ limitCount: 10, currentPageNumber: 2, previousPageNumber: 0, orderByField: 'name' });

                expect(fakeService.getAll.mock.lastCall![0]).toMatchObject({ currentPageNumber: 2, lastCount: 1 });
            });
        });

        describe('getAll() and the app settling', () => {
            @Injectable({ providedIn: 'root' })
            class FakeService {
                reads: Subject<any>[] = [];
                getAll = vi.fn(() => {
                    const read = new Subject<any>();
                    this.reads.push(read);
                    return read;
                });
            }

            const TestStore = createGenericStore<TestModel>(FakeService as any);
            const answer = { collectionData: [{ id: 'a', name: 'a', value: 1 }], totalCount: 1, firstVisible: null, lastVisible: null };
            const params = { limitCount: 10, currentPageNumber: 0, previousPageNumber: -1, orderByField: 'name' };

            let open: number;
            let fakeService: FakeService;
            let store: InstanceType<typeof TestStore>;

            beforeEach(() => {
                open = 0;
                TestBed.configureTestingModule({
                    providers: [
                        FakeService,
                        { provide: AuthState, useValue: { currentUser: () => ({ id: 'u1' }) } },
                        {
                            provide: PendingTasks,
                            useValue: {
                                add: () => {
                                    open++;
                                    return () => { open--; };
                                },
                            },
                        },
                    ],
                });
                fakeService = TestBed.inject(FakeService);
                store = TestBed.inject(TestStore);
            });

            it('holds a task until its read answers', () => {
                store.getAll(params);
                expect(open).toBe(1);

                fakeService.reads[0].next(answer);
                expect(open).toBe(0);
            });

            it('a read replaced before its answer lets go of its task', () => {
                store.getAll(params);
                store.getAll(params);
                expect(open).toBe(1);

                fakeService.reads[1].next(answer);
                expect(open).toBe(0);
            });

            it('a read dropped with the store lets go of its task', () => {
                store.getAll(params);
                store.unsubscribeStore();
                expect(open).toBe(0);
            });

            it('never lets go of one task twice', () => {
                store.getAll(params);
                fakeService.reads[0].next(answer);
                fakeService.reads[0].next(answer);
                store.getAll(params);
                expect(open).toBe(1);
            });
        });

        describe('delete() error propagation', () => {
            // Regression: previously catchError swallowed the error and returned of(undefined),
            // causing callers to see `next` even on Firestore permission failures (e.g., the
            // "user deleted successfully" toast bug on the Manage Users screen).

            @Injectable({ providedIn: 'root' })
            class FakeService {
                delete = vi.fn();
            }

            const TestStore = createGenericStore<TestModel>(FakeService as any);

            let fakeService: FakeService;
            let store: InstanceType<typeof TestStore>;

            beforeEach(() => {
                TestBed.configureTestingModule({
                    providers: [
                        FakeService,
                        { provide: AuthState, useValue: { currentUser: () => ({ id: 'u1' }) } },
                    ],
                });
                fakeService = TestBed.inject(FakeService);
                store = TestBed.inject(TestStore);
            });

            it('emits next on success', async () => {
                fakeService.delete.mockReturnValue(of(undefined));

                const result = await new Promise<{ ok: boolean; err?: any }>((resolve) => {
                    store.delete('id-1').subscribe({
                        next: () => resolve({ ok: true }),
                        error: (err) => resolve({ ok: false, err }),
                    });
                });

                expect(result.ok).toBe(true);
                expect(fakeService.delete).toHaveBeenCalledWith('id-1', undefined);
            });

            it('errors (does NOT emit next) when underlying service fails', async () => {
                fakeService.delete.mockReturnValue(
                    throwError(() => new Error('Missing or insufficient permissions.'))
                );

                const result = await new Promise<{ ok: boolean; err?: any }>((resolve) => {
                    store.delete('id-1').subscribe({
                        next: () => resolve({ ok: true }),
                        error: (err) => resolve({ ok: false, err }),
                    });
                });

                expect(result.ok).toBe(false);
                expect(result.err?.message).toBe('Missing or insufficient permissions.');
                expect(store.error()).toBe('Missing or insufficient permissions.');
                expect(store.isSuccess()).toBe(false);
            });
        });

        describe('Cursor State', () => {
            it('should track firstVisible cursor', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.firstVisible).toBeNull();
            });

            it('should track lastVisible cursor', () => {
                const state = getDefaultInitialState<TestModel>();
                expect(state.lastVisible).toBeNull();
            });
        });
    });
});
