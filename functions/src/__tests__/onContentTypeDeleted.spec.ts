/**
 * Deleting a content type deletes its entries, but only when no other type uses
 * the same slug: the entries belong to the slug (arc_{slug}, arc_{slug}_drafts,
 * Tags_{slug}), and two types sharing one must not lose each other's entries.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
    // ContentTypes still in the database after the delete, as { id, slug }.
    types: [] as { id: string; slug: string }[],
    // Document ids per collection path; a subcollection's path is `{col}/{id}/{sub}`.
    docs: {} as Record<string, string[]>,
    deleted: [] as string[],
    recursive: [] as string[],
    removeCollectionEntries: vi.fn(async () => undefined),
    deleteContentListIndexes: vi.fn(async () => undefined),
}));

vi.mock('../content-types/contentListIndexes', () => ({ deleteContentListIndexes: m.deleteContentListIndexes }));

function docRef(path: string) {
    return {
        path,
        collection: (sub: string) => ({
            get: async () => ({
                docs: (m.docs[`${path}/${sub}`] ?? []).map((id) => ({ id, ref: docRef(`${path}/${sub}/${id}`) })),
            }),
        }),
    };
}

vi.mock('../init', () => ({
    db: {
        // What is kept under a document goes with it.
        recursiveDelete: async (ref: { path: string }) => { m.recursive.push(ref.path); },
        collection: (name: string) => ({
            doc: (id: string) => ({ path: `${name}/${id}` }),
            where: (_field: string, _op: string, value: string) => ({
                get: async () => ({
                    docs: name === 'ScheduledPublishes'
                        ? (m.docs[`scheduled:${value}`] ?? []).map((id) => ({ id, ref: { delete: async () => void m.deleted.push(`${name}/${id}`) } }))
                        : m.types.filter((t) => t.slug === value).map((t) => ({ id: t.id })),
                }),
            }),
            get: async () => {
                const ids = m.docs[name] ?? [];
                return { empty: ids.length === 0, docs: ids.map((id) => ({ id, ref: docRef(`${name}/${id}`) })) };
            },
        }),
        batch: () => ({
            delete: (ref: { path: string }) => m.deleted.push(ref.path),
            commit: async () => undefined,
        }),
    },
}));
vi.mock('../arc-config.js', () => ({ arcDocument: (path: string) => path }));
vi.mock('../feature-flags.js', () => ({ isFeatureOn: () => true }));
vi.mock('../search/writer.js', () => ({ removeCollectionEntries: m.removeCollectionEntries }));
vi.mock('firebase-functions/v2/firestore', () => ({
    onDocumentDeleted: (_opts: unknown, handler: unknown) => handler,
}));

import { onContentTypeDeleted } from '../content-types/onContentTypeDelete.js';

const handler = onContentTypeDeleted as unknown as (e: unknown) => Promise<void>;
const deleteEvent = (id: string, slug: string) => ({ params: { contentTypeId: id }, data: { data: () => ({ slug }) } });

describe('onContentTypeDeleted', () => {
    beforeEach(() => {
        m.types = [];
        m.deleted = [];
        m.recursive = [];
        m.docs = {
            arc_articles: ['a1'],
            arc_articles_drafts: ['a1', 'a2'],
            Tags_articles: ['t1'],
        };
        m.removeCollectionEntries.mockClear();
    });

    it('deletes the entries, drafts, tags and search entries of the only type with the slug', async () => {
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted.sort()).toEqual([
            'Tags_articles/t1',
            'arc_articles/a1',
            'arc_articles_drafts/a1',
            'arc_articles_drafts/a2',
        ]);
        expect(m.removeCollectionEntries).toHaveBeenCalledWith('arc_articles');
        expect(m.removeCollectionEntries).toHaveBeenCalledWith('arc_articles_drafts');
    });

    it('takes its entries out of the schedule, and no other type\'s', async () => {
        m.docs['scheduled:articles'] = ['articles~a1'];
        m.docs['scheduled:notes'] = ['notes~n1'];
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted.filter((path) => path.startsWith('ScheduledPublishes'))).toEqual(['ScheduledPublishes/articles~a1']);
    });

    it("deletes what editors changed on the type's list page, its draft, its published copy and their history", async () => {
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.recursive).toEqual(['SitePageTextDrafts/list-articles', 'SitePageText/list-articles']);
    });

    it('keeps them when another type still uses the slug, and skips a slug no page id can name', async () => {
        m.types = [{ id: 'ct-2', slug: 'articles' }];
        await handler(deleteEvent('ct-1', 'articles'));
        await handler(deleteEvent('ct-3', 'odd.slug'));
        expect(m.recursive).toEqual([]);
    });

    it("deletes each entry's languages, past versions and deploy logs, which a document delete leaves behind", async () => {
        m.docs['arc_articles/a1/translations'] = ['hi'];
        m.docs['arc_articles/a1/PublishedHistory'] = ['v1', 'v2'];
        m.docs['arc_articles/a1/DeploymentLogs'] = ['l1'];
        m.docs['arc_articles_drafts/a2/translations'] = ['hi', 'fr'];
        // Drafts kept before work changed hands (VE-D84).
        m.docs['arc_articles_drafts/a2/Kept'] = ['k1'];
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted).toEqual(expect.arrayContaining([
            'arc_articles/a1/translations/hi',
            'arc_articles/a1/PublishedHistory/v1',
            'arc_articles/a1/PublishedHistory/v2',
            'arc_articles/a1/DeploymentLogs/l1',
            'arc_articles_drafts/a2/translations/hi',
            'arc_articles_drafts/a2/translations/fr',
        ]));
        expect(m.deleted).toHaveLength(10);
        // A kept draft goes with its own languages under it.
        expect(m.recursive).toContain('arc_articles_drafts/a2/Kept/k1');
    });

    it('keeps everything when another type still uses the slug', async () => {
        m.types = [{ id: 'ct-2', slug: 'articles' }];
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted).toEqual([]);
        expect(m.removeCollectionEntries).not.toHaveBeenCalled();
    });

    it('is not fooled by the deleted type itself still being listed', async () => {
        m.types = [{ id: 'ct-1', slug: 'articles' }];
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted).toHaveLength(4);
    });

    it('deletes when the other type has a different slug', async () => {
        m.types = [{ id: 'ct-2', slug: 'news' }];
        await handler(deleteEvent('ct-1', 'articles'));
        expect(m.deleted).toHaveLength(4);
    });

    it('does nothing for a type without a slug', async () => {
        await handler({ params: { contentTypeId: 'ct-1' }, data: { data: () => ({}) } });
        expect(m.deleted).toEqual([]);
    });
});
