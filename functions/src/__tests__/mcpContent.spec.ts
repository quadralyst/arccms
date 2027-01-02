/**
 * Writing the site's content from an AI assistant (docs/features/mcp.html): each tool as the
 * server runs it, over an in-memory database, and Undo on what it changed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: {} };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({ onCall: (handler: unknown) => handler, onRequest: (_: unknown, handler: unknown) => handler, HttpsError: class extends Error { constructor(public code: string, message: string) { super(message); } } }));
const { notifyAdmins } = vi.hoisted(() => ({ notifyAdmins: vi.fn(async () => undefined) }));
vi.mock('../email-core/adminAlerts.js', () => ({ notifyAdmins, siteLink: async (path: string) => `https://www.example.com${path}` }));
vi.mock('../shared/site-settings.js', () => ({
    getSiteConfig: async () => ({ siteName: 'Garden Club', baseUrl: 'https://www.example.com', cssUrls: [] }),
    getAboutConfig: async () => ({ name: 'Garden Club', description: 'For people who grow things' }),
    getLocalizationSettings: async () => ({ timeZone: 'Europe/Zurich', defaultLanguage: 'en', enabledLanguages: [{ code: 'en', label: 'English' }] }),
}));
vi.mock('../shared/discoverability-settings.js', () => ({ getDiscoverabilitySettings: async () => ({ defaultAuthorId: 'maya' }) }));
const features = vi.hoisted(() => ({ on: ['content', 'search', 'seo', 'mcp'] }));
vi.mock('../feature-flags.js', () => ({ isFeatureOn: (id: string) => features.on.includes(id) }));
const { runSearch } = vi.hoisted(() => ({ runSearch: vi.fn() }));
vi.mock('../search/search.js', () => ({ runSearch, parseRequest: (asked: unknown) => asked }));
vi.mock('../search/registry.js', () => ({ refreshSearchSources: async () => undefined }));
vi.mock('../custom/mcp.js', () => ({
    CUSTOM_MCP_INSTRUCTIONS: '',
    CUSTOM_MCP_TOOLS: [
        { name: 'water_bed', title: 'Water a bed', description: 'Waters one bed.', changes: true, run: () => ({ did: 'Watered bed 2', bed: 2 }) },
        { name: 'rest_bed', title: 'Rest a bed', description: 'Rests one bed.', changes: true, run: () => 'ok' },
    ],
}));

import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { undoChange } from '../mcp/content/changes.js';
import { forgetLibrary } from '../mcp/content/library.js';
import { allTools, runTool } from '../mcp/server.js';
import { FakeTimestamp, type MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const START = Date.parse('2027-01-05T10:00:00Z');
const PHOTO = 'https://storage.example.com/rose.jpg';
const at = (ms: number) => new FakeTimestamp(ms);
const access = (uid = 'asha') => ({ uid, userId: `${uid}-doc`, name: uid === 'asha' ? 'Asha' : 'Ravi', connectionId: 'c1', connection: { name: 'Claude', canWrite: true, lastUsedAt: null } }) as any;

/** One call: its answer, or `{ cannot }`. */
async function use(name: string, input: Record<string, unknown> = {}, uid = 'asha'): Promise<any> {
    vi.setSystemTime(Date.now() + 1000);
    const result = await runTool(allTools().find((tool) => tool.name === name)!, input, access(uid));
    const { text } = result.content[0];
    if ('isError' in result) return { cannot: text };
    try { return JSON.parse(text); } catch { return text; }
}
const draft = (id: string, type = 'articles') => mem.read(`arc_${type}_drafts`, id) as Record<string, any>;
const changes = () => mem.all('AssistantChanges').map(({ id, data }) => ({ id, ...(data as Record<string, any>) })) as Array<Record<string, any>>;
const undo = (id: string, uid = 'asha') => undoChange(id, { uid, name: 'Asha' }).then(() => 'undone', (error) => error.message);

const ANSWER = 'Prune roses in late winter, just before the buds swell, and cut each stem back by about a third, above a bud that faces outwards.';
const GOOD = {
    type: 'articles', title: 'When to prune roses', body: `${ANSWER}\n\n## When should you prune roses?\n\n- Late winter\n- Above a bud\n\n[Tools](/articles/tools)`,
    meta_description: 'When to prune roses, how far back to cut them, and which bud to cut above, in two minutes.',
    takeaways: ['Late winter', 'By a third'], sources: [{ title: 'Rose Society', url: 'https://roses.example.org/pruning' }], fields: { mood: 'calm' },
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    vi.clearAllMocks();
    mem.store.clear();
    forgetLibrary();
    features.on = ['content', 'search', 'seo', 'mcp'];
    mem.seed('ContentTypes', 't1', {
        slug: 'articles', name: 'Articles', description: 'Long reads', order: 1,
        fields: [
            { key: 'mood', label: 'Mood', type: 'dropdown', options: 'calm, bright', required: true, order: 1 },
            { key: 'questions', label: 'Questions', type: 'faq', order: 2 },
            { key: 'plant', label: 'Plant', type: 'dropdown', useCollectionRef: true, collectionRef: { collectionSlug: 'plants', displayField: 'title', syncFields: ['height'] }, order: 3 },
            { key: 'notes', label: 'Notes', type: 'richtext', order: 4 }, { key: 'size', type: 'number', order: 5 }, { key: 'day', type: 'date', order: 6 },
            { key: 'plan', type: 'file', order: 7 }, { key: 'photo', type: 'image', order: 8 }, { key: 'cards', type: 'infocard', order: 9 },
        ],
    });
    mem.seed('ContentTypes', 't2', { slug: 'plants', name: 'Plants', order: 2, hasPublicUrl: false, fields: [{ key: 'height', type: 'text', order: 0 }] });
    mem.seed('arc_plants', 'rose', { title: 'Rose', customFields: { height: '2 m' } });
    mem.seed('arc_plants_drafts', 'rose', { title: 'Rose', customFields: { height: '2 m' }, modifiedAt: at(START - 5000), publishedStatus: true, lastPublishedAt: at(START) });
    mem.seed('arc_articles_drafts', 'old', {
        title: 'Pruning roses', urlSlug: 'pruning-roses', content: '<p>Old words.</p><div class="youtube-video-wrapper"><iframe src="https://www.youtube.com/embed/x"></iframe></div>',
        summary: 'Old words.', metaDescription: 'Old words.', coverImage: 'https://elsewhere.example.com/a.jpg', references: [], tags: [], customFields: { mood: 'calm' },
        publishedStatus: true, lastPublishedAt: at(START - 1000), publishedOn: at(START - 9000), modifiedAt: at(START - 2000), status: 'published', isFeatured: true,
    });
    mem.seed('Authors', 'maya', { name: 'Maya', jobTitle: 'Gardener' });
    mem.seed('Tags_articles', 'g1', { label: 'Roses', color: '#FFB3BA', contentTypeSlug: 'articles' });
    mem.seed('media', 'm1', { downloadURL: PHOTO, title: 'Red rose', alt: 'A red rose', name: 'IMG_1.jpg', ownerUid: 'ravi', uploadTime: at(1), width: 800, height: 600, variants: { small: { url: `${PHOTO}?s` } } });
    mem.seed('media', 'm2', { downloadURL: 'https://storage.example.com/spade.jpg', name: 'garden-spade.jpg', ownerUid: 'asha', uploadTime: at(2) });
});

describe('reading', () => {
    it('says everything an entry of a type needs, and what each field takes', async () => {
        mem.seed('arc_articles', 'p', { title: 'Tools', urlSlug: 'tools', publishedOn: at(START - 1) });
        const guide = await use('get_writing_guide', { type: 'articles' });
        expect(guide).toMatchObject({
            site: { name: 'Garden Club' }, today: '2027-01-05', time_zone: 'Europe/Zurich', write_in: 'English', has_faq_field: true,
            authors: [{ name: 'Maya', job_title: 'Gardener', default: true }], tags_in_use: ['Roses'], published: [{ title: 'Tools', link: '/articles/tools' }],
        });
        expect(guide.needed_for_review).toHaveLength(6);
        expect(guide.fields[0]).toEqual({ key: 'mood', label: 'Mood', required: true, give: 'one of choices', choices: ['calm', 'bright'] });
        expect(guide.fields[2]).toMatchObject({ choices_from: 'plants' });
        expect(guide.fields[6].give).toContain('in the editor');
        expect((await use('get_writing_guide', { type: 'x' })).cannot).toContain('articles, plants');
    });

    it('has no needs for a type with no pages, or with the checks switched off', async () => {
        expect(await use('get_writing_guide', { type: 'plants' })).not.toHaveProperty('needed_for_review');
        features.on = ['content'];
        expect(await use('get_writing_guide', { type: 'articles' })).not.toHaveProperty('needed_for_review');
    });

    it('lists a type by status, a page at a time, newest change first', async () => {
        for (let n = 0; n < 65; n++) mem.seed('arc_articles_drafts', `n${n}`, { title: `N ${n}`, urlSlug: `n-${n}`, modifiedAt: at(START + n) });
        mem.seed('arc_articles_drafts', 'r', { title: 'R', modifiedAt: at(START), review: { state: 'pending' } });
        const first = await use('find_entries', { type: 'articles', status: 'draft' });
        expect(first.entries).toHaveLength(60);
        expect(first.entries[0]).toEqual({ id: 'n64', type: 'articles', title: 'N 64', status: 'draft', address: 'n-64', changed: '2027-01-05T11:00' });
        expect(first.more).toContain('page 2');
        expect((await use('find_entries', { type: 'articles', status: 'draft', page: 2 })).entries).toHaveLength(5);
        expect((await use('find_entries', { type: 'articles', status: 'to_review' })).entries.map((one: any) => one.id)).toEqual(['r']);
        expect((await use('find_entries', { type: 'articles', status: 'published' })).entries.map((one: any) => one.id)).toEqual(['old']);
        expect((await use('find_entries')).cannot).toContain('which type');
    });

    it('finds by words through the search index, and by title without it', async () => {
        runSearch.mockResolvedValue({ results: [{ docId: 'old', meta: { contentType: 'articles' } }, { docId: 'gone', meta: { contentType: 'articles' } }] });
        expect((await use('find_entries', { words: 'roses' })).entries.map((one: any) => one.id)).toEqual(['old']);
        expect(runSearch).toHaveBeenCalledWith(expect.objectContaining({ q: 'roses', scope: 'admin', sources: ['content-drafts'] }));
        features.on = ['content'];
        expect((await use('find_entries', { words: 'prun' })).entries.map((one: any) => one.id)).toEqual(['old']);
        expect(runSearch).toHaveBeenCalledOnce();
    });

    it('reads one entry with its version, a long body in parts, and who is editing it', async () => {
        mem.seed('arc_articles_drafts', 'long', { title: 'Long', content: 'x'.repeat(70_000), modifiedAt: at(START), editing: { by: 'ravi', name: 'Ravi' }, customFields: { mood: 'calm', _ref_plant: {} }, review: { state: 'back', answer: 'Shorter please' } });
        mem.seed('arc_articles_drafts/long/translations', 'de', { title: 'Lang' });
        const first = await use('get_entry', { type: 'articles', id: 'long' });
        expect(first).toMatchObject({ version: String(START), status: 'sent_back', fields: { mood: 'calm' }, review: { from_reviewer: 'Shorter please' }, also_in: ['de'], edit: 'https://www.example.com/admin/edit/articles/long' });
        expect(first.fields).not.toHaveProperty('_ref_plant');
        expect(first.being_edited_by).toContain('Ravi');
        expect(first.body).toHaveLength(60_000);
        expect((await use('get_entry', { type: 'articles', id: 'long', body_from: first.body_more_from })).body).toHaveLength(10_000);
        expect((await use('get_entry', { type: 'articles', id: 'nope' })).cannot).toContain('find_entries');
        expect((await use('get_entry', { type: 'articles', id: 'a/b' })).cannot).toContain('find_entries');
    });

    it('finds pictures by any of their words, and only one\'s own where media is private', async () => {
        expect((await use('find_images')).images.map((one: any) => one.title)).toEqual(['garden-spade.jpg', 'Red rose']);
        expect((await use('find_images', { words: 'rose red' })).images).toEqual([{ url: PHOTO, title: 'Red rose', alt: 'A red rose', width: 800, height: 600 }]);
        mem.seed('Settings', 'misc', { mediaPrivatePerUser: true });
        expect((await use('find_images', { words: 'rose' })).images).toEqual([]);
        expect((await use('create_draft', { ...GOOD, cover: PHOTO })).cannot).toContain('media library');
    });
});

describe('a new draft', () => {
    it('is stored as the editor would: a draft, held by nobody, with its summary, tags, author and search entry', async () => {
        const made = await use('create_draft', { ...GOOD, tags: ['roses', 'Winter'], cover: PHOTO });
        expect(made).toMatchObject({ status: 'draft', address: 'when-to-prune-roses' });
        expect(made).not.toHaveProperty('similar_entries');
        const stored = draft(made.id);
        expect(stored).toMatchObject({
            id: made.id, type: 'articles', status: 'draft', publishedStatus: false, publishedOn: null, title: GOOD.title, summary: ANSWER, metaDescription: GOOD.meta_description,
            authorId: 'maya', authorName: 'Maya', coverImage: PHOTO, tags: ['Roses', 'Winter'], createdBy: 'asha', customFields: { mood: 'calm' }, references: GOOD.sources,
        });
        expect(stored).not.toHaveProperty('editing');
        expect(stored['content']).toMatch(/^<p>Prune[^]*<\/p><section data-arc-block="takeaways" class="arc-block"><h3>Key takeaways<\/h3>/);
        expect(made.version).toBe(String(stored['modifiedAt'].toMillis()));
        expect(mem.all('Tags_articles').map(({ data }) => data['label'])).toEqual(['Roses', 'Winter']);
        expect(mem.read('_search_queue', `arc_articles_drafts~${made.id}`)).toMatchObject({ docId: made.id });
        expect(mem.store.get('arc_articles')?.size ?? 0).toBe(0);
        expect(changes()).toEqual([expect.objectContaining({ tool: 'create_draft', type: 'articles', docId: made.id, title: GOOD.title, uid: 'asha', assistant: 'Claude', connection: 'c1', version: made.version })]);
    });

    it('moves on to a free address made from the title, and refuses one that was asked for', async () => {
        mem.seed('arc_articles', 'x', { urlSlug: 'when-to-prune-roses' });
        expect((await use('create_draft', GOOD)).address).toBe('when-to-prune-roses-2');
        expect((await use('create_draft', { ...GOOD, address: 'Pruning Roses' })).cannot).toContain('"pruning-roses" is used');
        expect((await use('create_draft', { ...GOOD, title: 'गुलाब' })).cannot).toContain('Give address');
    });

    it('names entries with much the same title', async () => {
        const made = await use('create_draft', { ...GOOD, title: 'Pruning roses well' });
        expect(made.similar_entries).toEqual([{ id: 'old', title: 'Pruning roses', status: 'published' }]);
    });

    it('takes an author it does not know as the site\'s own, and says so', async () => {
        const made = await use('create_draft', { ...GOOD, author: 'Nobody' });
        expect(made.notes[0]).toContain('by Maya');
        expect(draft(made.id)['authorId']).toBe('maya');
    });

    it('checks each field, names every problem at once, and saves nothing', async () => {
        const { cannot } = await use('create_draft', { ...GOOD, fields: { mood: 'sad', size: 'big', day: '31-01-2027', plan: 'x', colour: 1, plant: 'Tulip' } });
        for (const part of ['mood takes one of: calm, bright', 'size takes a number', 'day takes a day', 'plan is set in the editor', 'no field "colour"', 'plant has no published plants entry "Tulip"']) expect(cannot).toContain(part);
        expect(mem.all('arc_articles_drafts')).toHaveLength(1);
        expect(changes()).toEqual([]);
    });

    it('stores a chosen entry with the copy the editor keeps, by name or by id', async () => {
        const made = await use('create_draft', { ...GOOD, fields: { mood: 'Calm', plant: 'Rose', size: 4, notes: 'Some *words*', photo: PHOTO } });
        expect(draft(made.id)['customFields']).toEqual({ mood: 'calm', plant: 'rose', _ref_plant: { id: 'rose', title: 'Rose', height: '2 m' }, size: '4', notes: '<p>Some <em>words</em></p>', photo: PHOTO });
    });

    it('lets in no script, whatever way it is written', async () => {
        const made = await use('create_draft', { ...GOOD, body: `${ANSWER}\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\ntext <b onclick="x">b</b>` });
        const content = draft(made.id)['content'];
        expect(content).not.toMatch(/<script|<img|<b /);
        expect(content).toContain('&lt;script&gt;');
        expect((await use('create_draft', { ...GOOD, body: '[x](javascript:alert(1))' })).cannot).toContain('javascript');
        expect((await use('create_draft', { ...GOOD, body: '![x](https://elsewhere.example.com/x.jpg)' })).cannot).toContain('media library');
    });
});

describe('changing a draft', () => {
    const read = async (id = 'old') => (await use('get_entry', { type: 'articles', id })).version;

    it('changes only what is sent, keeps the one before, and leaves the site alone', async () => {
        const version = await read();
        const answer = await use('update_draft', { type: 'articles', id: 'old', version, edits: [{ find: 'Old words.', replace: 'New <strong>words</strong>.' }] });
        expect(answer).toMatchObject({ id: 'old', status: 'edited' });
        const now = draft('old');
        expect(now['content']).toBe('<p>New <strong>words</strong>.</p><div class="youtube-video-wrapper"><iframe src="https://www.youtube.com/embed/x"></iframe></div>');
        // The summary and the meta description followed the text, as in the editor.
        expect(now).toMatchObject({ summary: 'New words.', metaDescription: 'New words.', title: 'Pruning roses', coverImage: 'https://elsewhere.example.com/a.jpg', isFeatured: true });
        const [{ data: kept }] = mem.all('arc_articles_drafts/old/Kept');
        expect(kept).toMatchObject({ why: 'assistant', keptBy: 'asha', data: { summary: 'Old words.' } });
    });

    it('refuses a change to what was not read, an entry somebody else holds, and one that is approved', async () => {
        const version = await read();
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), modifiedAt: at(START + 999_999) });
        expect((await use('update_draft', { type: 'articles', id: 'old', version, title: 'X' })).cannot).toContain('changed since you read it');
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), editing: { by: 'ravi', name: 'Ravi' } });
        expect((await use('update_draft', { type: 'articles', id: 'old', version: await read(), title: 'X' })).cannot).toContain('Ravi is editing');
        expect(await use('update_draft', { type: 'articles', id: 'old', version: await read(), title: 'Y' }, 'ravi')).toMatchObject({ id: 'old' });
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), editing: null, review: { state: 'approved' } });
        expect((await use('update_draft', { type: 'articles', id: 'old', version: await read(), title: 'X' })).cannot).toContain('approved');
    });

    it('refuses a whole new body that would lose something, and an edit that adds what may not be there', async () => {
        const version = await read();
        expect((await use('update_draft', { type: 'articles', id: 'old', version, body: 'New' })).cannot).toContain('a video');
        expect((await use('update_draft', { type: 'articles', id: 'old', version, edits: [{ find: 'Old', replace: '<iframe src="https://evil.test"></iframe>' }] })).cannot).toContain('<iframe>');
        expect((await use('update_draft', { type: 'articles', id: 'old', version, edits: [{ find: 'nowhere', replace: '' }] })).cannot).toContain('not in the body');
        expect((await use('update_draft', { type: 'articles', id: 'old', version })).cannot).toContain('nothing to change');
    });

    it('refuses an edit that leaves something open, which the rest of the page would fall into', async () => {
        const version = await read();
        for (const replace of ['<!-- ', '<img title="', '<p>a <strong>b</p>', 'x</section>', 'x</div></div>', '<a href="/a', '<p', 'x</body>\n<body onload="x()">', '<html onclick="x()">']) {
            expect((await use('update_draft', { type: 'articles', id: 'old', version, edits: [{ find: 'Old words.', replace }] })).cannot, replace).toMatch(/Nothing was saved|may not hold/);
        }
        expect(mem.store.has('arc_articles_drafts/old/Kept')).toBe(false);
        expect(await use('update_draft', { type: 'articles', id: 'old', version, edits: [{ find: '<p>Old words.</p>', replace: '<p>a</p><section data-arc-block="takeaways" class="arc-block"><ul><li><p>b &amp; c</p></li></ul></section>' }] })).toMatchObject({ id: 'old' });
    });

    it('keeps a question\'s id, which its translations hang on, when the words of the answer change', async () => {
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), customFields: { mood: 'calm', questions: [{ id: 'q1', question: 'When?', answer: 'Now', position: 1 }, { id: 'q2', question: 'How?', answer: 'So', position: 2 }] } });
        await use('update_draft', { type: 'articles', id: 'old', version: await read(), faq: [{ question: 'How?', answer: 'Like this' }, { question: 'Why?', answer: 'It grows' }] });
        const rows = draft('old')['customFields'].questions;
        expect(rows[0]).toEqual({ id: 'q2', question: 'How?', answer: 'Like this', position: 1 });
        expect(rows[1]).toMatchObject({ question: 'Why?', position: 2 });
        expect(['q1', 'q2']).not.toContain(rows[1].id);
    });

    it('takes an entry out of review, so nobody approves words they did not read', async () => {
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), review: { state: 'pending' } });
        const answer = await use('update_draft', { type: 'articles', id: 'old', version: await read(), title: 'Other' });
        expect(answer.status).toBe('edited');
        expect(draft('old')).not.toHaveProperty('review');
    });

    it('refreshes the copies other entries keep of it', async () => {
        mem.seed('arc_articles_drafts', 'next', { title: 'Next', previousContent: { id: 'old', title: 'Pruning roses', summary: 'Old words.', slug: 'pruning-roses' }, modifiedAt: at(1) });
        mem.seed('arc_articles', 'uses', { title: 'U', customFields: { plant: 'rose', _ref_plant: { id: 'rose', title: 'Rose' } } });
        await use('update_draft', { type: 'articles', id: 'old', version: await read(), title: 'Cutting roses' });
        expect(draft('next')['previousContent']).toEqual({ id: 'old', title: 'Cutting roses', summary: 'Old words.', slug: 'pruning-roses' });
        const { version } = await use('get_entry', { type: 'plants', id: 'rose' });
        await use('update_draft', { type: 'plants', id: 'rose', version, title: 'Shrub rose' });
        expect(mem.read('arc_articles', 'uses')).toMatchObject({ customFields: { plant: 'rose', _ref_plant: { id: 'rose', title: 'Shrub rose', height: '2 m' } } });
        expect(logger.error).not.toHaveBeenCalled();
    });
});

describe('undo', () => {
    it('puts a changed entry back as it was, and its place on the site as it is', async () => {
        const before = { ...draft('old') };
        const { version } = await use('get_entry', { type: 'articles', id: 'old' });
        await use('update_draft', { type: 'articles', id: 'old', version, title: 'X', address: 'x' });
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), sortOrder: 7 });
        const [{ id }] = changes();
        expect(await undo(id)).toBe('undone');
        expect(draft('old')).toEqual({ ...before, sortOrder: 7 });
        expect(await undo(id)).toBe('undone');
        expect(changes()[0]['undoneAt']).toBeDefined();
    });

    it('takes out a new entry nobody touched, and leaves one that was changed or published', async () => {
        const first = await use('create_draft', GOOD);
        expect(await undo(changes()[0].id)).toBe('undone');
        expect(draft(first.id)).toBeUndefined();
        const second = await use('create_draft', GOOD);
        const change = changes().find((one) => one['docId'] === second.id)!;
        mem.seed('arc_articles', second.id, {});
        expect(await undo(change.id)).toBe('undo-published');
        mem.seed('arc_articles_drafts', second.id, { ...draft(second.id), modifiedAt: at(START * 2) });
        expect(await undo(change.id)).toBe('undo-changed');
        expect(await undo('none')).toBe('undo-gone');
    });

    it('does not undo over somebody else\'s work, or to an address that is taken', async () => {
        const { version } = await use('get_entry', { type: 'articles', id: 'old' });
        await use('update_draft', { type: 'articles', id: 'old', version, address: 'y' });
        const [{ id, keptId }] = changes();
        mem.seed('arc_articles_drafts', 'new', { urlSlug: 'pruning-roses' });
        expect(await undo(id)).toBe('undo-address');
        mem.store.get('arc_articles_drafts')!.delete('new');
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), editing: { by: 'ravi', name: 'Ravi' } });
        expect(await undo(id)).toBe('undo-held');
        mem.seed('arc_articles_drafts', 'old', { ...draft('old'), editing: null });
        mem.store.get('arc_articles_drafts/old/Kept')!.delete(keptId);
        expect(await undo(id)).toBe('undo-too-old');
    });
});

describe('asking for a review', () => {
    const made = async (more: Record<string, unknown> = {}) => use('create_draft', { ...GOOD, ...more });
    const submit = (entry: any, more: Record<string, unknown> = {}) => use('submit_for_review', { type: 'articles', id: entry.id, version: entry.version, claims: [{ claim: 'Late winter', source: GOOD.sources[0].url }], ...more });

    it('stores who, what and why, tells every admin, and publishes nothing', async () => {
        const entry = await made();
        expect(await submit(entry, { note: 'Ready', suggested_time: '2027-02-01T09:00', sensitive: true })).toMatchObject({ submitted: true, status: 'to_review' });
        const stored = draft(entry.id);
        expect(stored['review']).toMatchObject({ state: 'pending', by: 'asha', byName: 'Asha', assistant: 'Claude', note: 'Ready', sensitive: true, claims: [{ claim: 'Late winter' }] });
        expect(stored['review'].suggestedAt.toMillis()).toBe(Date.parse('2027-02-01T08:00:00Z'));
        expect(String(stored['modifiedAt'].toMillis())).toBe(entry.version);
        expect(stored).toMatchObject({ status: 'draft', publishedStatus: false });
        expect(notifyAdmins).toHaveBeenCalledWith('admin_content_review', expect.objectContaining({ title: '"When to prune roses" is ready for review', link: `/admin/edit/articles/${entry.id}` }));
        expect(mem.store.has('_publish_queue')).toBe(false);
        expect((await submit(entry)).cannot).toContain('already');
        expect(notifyAdmins).toHaveBeenCalledOnce();
    });

    it('is refused until the needed checks pass and required fields are filled, or there is a reason', async () => {
        const entry = await made({ body: 'Short.', takeaways: undefined, sources: [], fields: {}, meta_description: 'x' });
        const { cannot } = await submit(entry, { claims: [] });
        for (const part of ['answer_first', 'question_heading', 'blocks', 'meta_description', 'sources', 'mood: this field is required']) expect(cannot).toContain(part);
        const known_gaps = ['answer_first', 'question_heading', 'blocks', 'meta_description', 'sources', 'mood'].map((check) => ({ check, why: 'A poem' }));
        expect(await submit(entry, { claims: [], known_gaps })).toMatchObject({ submitted: true });
    });

    it('is refused with text still to fill in, a source nobody can see, or a time that is none', async () => {
        expect((await submit(await made({ title: '[Replace: a title]' }))).cannot).toContain('[Replace: ...]');
        const entry = await made();
        expect((await submit(entry, { claims: [{ claim: 'x', source: 'https://other.example.org' }] })).cannot).toContain('https://other.example.org');
        expect(await submit(entry, { claims: [{ claim: 'x', source: 'the admin said so' }], suggested_time: 'soon' })).toMatchObject({ cannot: expect.stringContaining('2027-01-31T09:00') });
        expect(notifyAdmins).not.toHaveBeenCalled();
    });
});

describe('what is listed', () => {
    it('lists an app\'s own changes by what its tool says, or by its title', async () => {
        await use('water_bed');
        await use('rest_bed');
        expect(changes().map(({ tool, did }) => [tool, did])).toEqual([['water_bed', 'Watered bed 2'], ['rest_bed', 'Rest a bed']]);
        expect(await undo(changes()[0].id)).toBe('undo-gone');
    });
});
