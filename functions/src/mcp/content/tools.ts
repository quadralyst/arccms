/**
 * Arc CMS's own tools (specs/mcp-server-spec.md, section 2): find entries, write drafts
 * and ask for a review. None of them publishes, schedules, unpublishes or deletes, and none
 * reads settings, people, answers to forms or payments: that is the protection, whatever a
 * text an assistant reads tells it to do.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { z } from 'zod';
import { db } from '../../init.js';
import { notifyAdmins, siteLink } from '../../email-core/adminAlerts.js';
import { isFeatureOn } from '../../feature-flags.js';
import { draftState } from '../../search/sources/content-drafts.js';
import { words } from '../../search/tokenizer.js';
import { CHECKS } from '../../shared/discoverability-checklist.js';
import { getDiscoverabilitySettings } from '../../shared/discoverability-settings.js';
import { getAboutConfig, getLocalizationSettings } from '../../shared/site-settings.js';
import { automaticSummaries, bodyExcerpt } from '../../shared/summary-text.js';
import { clockIn, dayIn, momentIn } from '../../shared/zone-clock.js';
import { arcTool, Changed, McpRefusal, type ArcMcpTool, type McpCaller } from '../types.js';
import { checksOf, isChecked, NEEDED } from './checks.js';
import { choicesOf, contentType, contentTypes, draftRef, draftsOf, publishedOf, type ContentTypeRecord, type Draft } from './types.js';
import { formOf, withFields } from './fields.js';
import { findImages, requireLibraryImages } from './library.js';
import { changeEntryDraft, createEntryDraft, heldBy, requireChangeable, setReview, versionOf } from './save.js';
import { applyEdits, keepTakeaways, lostInMarkdown, markdownToHtml, picturesIn, takeawaysOf, withTakeaways } from './text.js';

/** Rows in one answer of a list. */
const PAGE = 60;
/** The entries looked through for a list, newest change first. */
const LOOKED_AT = 1000;
/** Characters of a body in one answer: what Claude takes in one, with room for the rest. */
const BODY_PART = 60_000;
const TITLES_IN_GUIDE = 150;

const TYPE = z.string().max(100).describe('The content type, from list_content_types');
const ID = z.string().min(1).max(200).describe('The entry\'s id, from find_entries');
const VERSION = z.string().max(40).describe('The version you read or were last given, so nobody\'s change is lost');

const plain = (value: unknown): string => String(value ?? '').trim();
const lower = (value: unknown): string => plain(value).toLowerCase();
const editLink = (type: string, id: string) => siteLink(`/admin/edit/${encodeURIComponent(type)}/${encodeURIComponent(id)}`);

const STATUSES = ['draft', 'to_review', 'sent_back', 'approved', 'published', 'edited'] as const;
type Status = (typeof STATUSES)[number];
const IN_REVIEW: Record<string, Status> = { pending: 'to_review', back: 'sent_back', approved: 'approved', held: 'approved', failed: 'approved' };
const statusOf = (draft: Draft): Status => IN_REVIEW[draft['review']?.state] ?? draftState(draft);

// ── Reading ────────────────────────────────────────────────────────────────

const listContentTypes = arcTool({
    name: 'list_content_types',
    title: 'See the kinds of content',
    description: 'The kinds of content this site has, such as articles: what each is for, its own fields and how many entries it has. Start here.',
    input: {},
    changes: false,
    run: async () => ({
        content_types: await Promise.all((await contentTypes()).map(async (type) => ({
            type: type.slug,
            name: type.name,
            ...(type.description ? { description: type.description } : {}),
            entries: (await draftsOf(type.slug).count().get()).data().count,
            has_public_pages: type.hasPublicUrl !== false,
            fields: type.fields.map((field) => ({ key: field.key, label: field.label, type: field.type, required: !!field.required, ...choicesOf(field) })),
        }))),
    }),
});

async function authors(): Promise<{ id: string; name: string; jobTitle: string }[]> {
    return (await db.collection('Authors').limit(200).get()).docs
        .map((doc) => ({ id: doc.id, name: plain(doc.data()['name']), jobTitle: plain(doc.data()['jobTitle']) }))
        .filter(({ name }) => name).sort((a, b) => a.name.localeCompare(b.name));
}

interface Tag { label: string; color: string }
/** Each type keeps its own tags, as the editor does (tags.model.ts). */
const tagsIn = (type: string) => db.collection(`Tags_${type}`);
const tagsOf = async (type: string): Promise<Tag[]> =>
    (await tagsIn(type).get()).docs.map((doc) => doc.data() as Tag).filter(({ label }) => plain(label));

const getWritingGuide = arcTool({
    name: 'get_writing_guide',
    title: 'Read how entries are written',
    description: 'Everything needed to write or change an entry of one type: its fields and what each takes, what an entry must have before a review, authors, tags in use, and titles and addresses already published, to link to and not to write again. Read it before create_draft.',
    input: { type: TYPE },
    changes: false,
    run: async ({ type: slug }, caller) => {
        const type = await contentType(slug);
        const [about, languages, people, discoverability, tags, live] = await Promise.all([
            getAboutConfig(), getLocalizationSettings(), authors(), getDiscoverabilitySettings(), tagsOf(slug),
            publishedOf(slug).orderBy('publishedOn', 'desc').limit(TITLES_IN_GUIDE + 1).get(),
        ]);
        const language = languages.enabledLanguages.find(({ code }) => code === languages.defaultLanguage);
        return {
            site: { name: about.name, about: about.description },
            today: dayIn(Date.now(), caller.zone),
            time_zone: caller.zone,
            write_in: language?.label ?? languages.defaultLanguage,
            type: slug, name: type.name, ...(type.description ? { description: type.description } : {}),
            fields: type.fields.map((field) => ({ key: field.key, label: field.label, required: !!field.required, give: formOf(field), ...choicesOf(field) })),
            has_faq_field: type.fields.some((field) => field.type === 'faq'),
            ...(isChecked(type) ? {
                needed_for_review: NEEDED.map((id) => CHECKS[id]),
                also_good: Object.keys(CHECKS).filter((id) => !(NEEDED as readonly string[]).includes(id)).map((id) => CHECKS[id]),
            } : {}),
            authors: people.map(({ id, name, jobTitle }) => ({ name, ...(jobTitle ? { job_title: jobTitle } : {}), ...(id === discoverability.defaultAuthorId ? { default: true } : {}) })),
            tags_in_use: tags.map(({ label }) => label),
            published: live.docs.slice(0, TITLES_IN_GUIDE).map((doc) => ({ title: doc.data()['title'], ...(type.hasPublicUrl === false ? {} : { link: `/${slug}/${doc.data()['urlSlug']}` }) })),
            ...(live.docs.length > TITLES_IN_GUIDE ? { published_more: 'These are the newest. Find others with find_entries.' } : {}),
        };
    },
});

const row = (type: string, id: string, draft: Draft, zone: string) => ({
    id, type, title: plain(draft['title']), status: statusOf(draft), address: plain(draft['urlSlug']),
    ...(draft['modifiedAt']?.toMillis ? { changed: clockIn(draft['modifiedAt'].toMillis(), zone) } : {}),
    ...(draft['authorName'] ? { author: draft['authorName'] } : {}),
});

const LISTED = ['title', 'urlSlug', 'publishedStatus', 'lastPublishedAt', 'modifiedAt', 'updatedAt', 'authorName', 'review'];

/** Entries whose words match, through the search index, or by title while search is off. */
async function entriesWith(query: string, types: readonly string[]): Promise<{ type: string; id: string; draft: Draft }[]> {
    if (isFeatureOn('search')) {
        const { runSearch, parseRequest } = await import('../../search/search.js');
        const { refreshSearchSources } = await import('../../search/registry.js');
        await refreshSearchSources();
        const { results } = await runSearch(parseRequest({ q: query, scope: 'admin', sources: ['content-drafts'], lang: 'all', limit: 20 }));
        const found = results.map((result) => ({ type: String(result.meta?.['contentType'] ?? ''), id: result.docId })).filter(({ type }) => types.includes(type));
        const snaps = await Promise.all(found.map(({ type, id }) => draftRef(type, id).get()));
        return found.map((one, index) => ({ ...one, draft: snaps[index].data() as Draft })).filter(({ draft }) => draft);
    }
    const asked = words(query);
    const all = await Promise.all(types.map(async (type) => (await draftsOf(type).orderBy('modifiedAt', 'desc').limit(LOOKED_AT).select(...LISTED).get()).docs.map((doc) => ({ type, id: doc.id, draft: doc.data() as Draft }))));
    return all.flat().filter(({ draft }) => { const title = words(plain(draft['title'])); return asked.every((word) => title.some((one) => one.startsWith(word))); });
}

const findEntries = arcTool({
    name: 'find_entries',
    title: 'Find entries',
    description: `Entries by words, by type or by status, newest change first, ${PAGE} at a time. Status: draft (never published), to_review, sent_back (a person wants changes), approved, published, edited (published, with changes that are not live).`,
    input: {
        words: z.string().max(120).optional().describe('Words to look for. Leave out to list a type'),
        type: TYPE.optional(),
        status: z.enum(STATUSES).optional(),
        page: z.number().int().min(1).max(50).optional().describe('From 1'),
    },
    changes: false,
    run: async ({ words: query, type, status, page = 1 }, caller) => {
        if (!plain(query) && !type) throw new McpRefusal('Say which type to list, or give words to look for.');
        const types = type ? [(await contentType(type)).slug] : (await contentTypes()).map(({ slug }) => slug);
        let found: { type: string; id: string; draft: Draft }[];
        let cut = false;
        if (plain(query)) found = await entriesWith(plain(query), types);
        else {
            const { docs } = await draftsOf(types[0]).orderBy('modifiedAt', 'desc').limit(LOOKED_AT).select(...LISTED).get();
            cut = docs.length === LOOKED_AT;
            found = docs.map((doc) => ({ type: types[0], id: doc.id, draft: doc.data() as Draft }));
        }
        const wanted = found.filter(({ draft }) => !status || statusOf(draft) === status);
        const shown = wanted.slice((page - 1) * PAGE, page * PAGE);
        return {
            entries: shown.map((one) => row(one.type, one.id, one.draft, caller.zone)),
            ...(wanted.length > page * PAGE ? { more: `Ask for page ${page + 1}.` } : {}),
            ...(cut && !status ? { note: `Only the ${LOOKED_AT} changed last are listed. Use words to find older ones.` } : {}),
            ...(cut && status ? { note: `Looked through the ${LOOKED_AT} changed last.` } : {}),
        };
    },
});

const getEntry = arcTool({
    name: 'get_entry',
    title: 'Read an entry',
    description: 'One entry as it is stored: its body as HTML, its fields, its version (which update_draft needs), what the checks say, and the reviewer\'s note when it was sent back.',
    input: { type: TYPE, id: ID, body_from: z.number().int().min(0).optional().describe('For a long body: where to go on reading, from body_more_from') },
    changes: false,
    run: async ({ type: slug, id, body_from = 0 }, caller) => {
        const type = await contentType(slug);
        const ref = draftRef(slug, id);
        const draft = (await ref.get()).data() as Draft | undefined;
        if (!draft) throw new McpRefusal(`There is no ${slug} entry with that id. Look with find_entries.`);
        const body = plain(draft['content']);
        const [translations, checks, edit] = await Promise.all([ref.collection('translations').get(), checksOf(draft, type), editLink(slug, id)]);
        const holder = heldBy(draft, caller.uid);
        return {
            ...row(slug, id, draft, caller.zone),
            version: versionOf(draft),
            edit,
            body: body.slice(body_from, body_from + BODY_PART),
            ...(body.length > body_from + BODY_PART ? { body_more_from: body_from + BODY_PART } : {}),
            summary: plain(draft['summary']), meta_description: plain(draft['metaDescription']), seo_title: plain(draft['seoTitle']),
            cover: draft['coverImage'] || null, tags: draft['tags'] ?? [], sources: draft['references'] ?? [],
            fields: Object.fromEntries(Object.entries((draft['customFields'] ?? {}) as Draft).filter(([key]) => !key.startsWith('_'))),
            checks,
            ...(draft['review'] ? { review: { state: statusOf(draft), ...(draft['review'].note ? { note_to_reviewer: draft['review'].note } : {}), ...(draft['review'].answer ? { from_reviewer: draft['review'].answer } : {}) } } : {}),
            ...(holder ? { being_edited_by: `${holder} has unpublished changes, so it cannot be changed now.` } : {}),
            ...(translations.docs.length ? { also_in: translations.docs.map((doc) => doc.id), languages_note: 'You change the main language only. Tell the admin that the others may need the same change.' } : {}),
        };
    },
});

const findPictures = arcTool({
    name: 'find_images',
    title: 'Find pictures in the media library',
    description: `Pictures the site already has, by words in their title, alt text or file name, newest first, ${PAGE} at a time. Use the url of one as a cover or in a body. Only these can be used.`,
    input: { words: z.string().max(120).optional().describe('Leave out for the newest'), page: z.number().int().min(1).max(50).optional() },
    changes: false,
    run: async ({ words: query = '', page = 1 }, caller) => {
        const found = await findImages(query, caller.uid);
        return { images: found.slice((page - 1) * PAGE, page * PAGE), ...(found.length > page * PAGE ? { more: `Ask for page ${page + 1}.` } : {}) };
    },
});

// ── Writing ────────────────────────────────────────────────────────────────

const WRITTEN = {
    summary: z.string().max(500).optional().describe('One or two sentences for cards and lists. Made from the body when left out'),
    meta_description: z.string().max(320).optional().describe('For search results, 50 to 160 characters. The summary when left out'),
    seo_title: z.string().max(200).optional().describe('Only when search results should show another title'),
    address: z.string().max(200).optional().describe('The end of the web address, such as how-to-prune-roses. Made from the title when left out'),
    author: z.string().max(200).optional().describe('A name from get_writing_guide. The site\'s default when left out'),
    tags: z.array(z.string().max(60)).max(10).optional().describe('Prefer the ones in use'),
    sources: z.array(z.object({ title: z.string().max(300), url: z.string().max(2000) })).max(40).optional().describe('Pages you opened in this conversation. Visitors see them listed'),
    takeaways: z.array(z.string().max(400)).max(8).optional().describe('3 to 5 key points, shown in a box after the opening paragraph'),
    takeaways_heading: z.string().max(100).optional().describe('The box\'s heading, when the site is not in English'),
    faq: z.array(z.object({ id: z.string().max(60).optional(), question: z.string().max(200), answer: z.string().max(2000) })).max(40).optional()
        .describe('Questions and answers, for a type with an FAQ field. Replaces the ones there; keep a row\'s id'),
    cover: z.string().max(2000).optional().describe('The url of a picture from find_images'),
    fields: z.record(z.string(), z.unknown()).optional().describe('The type\'s own fields by key. null empties one'),
};
type Written = { [Key in keyof typeof WRITTEN]?: z.output<(typeof WRITTEN)[Key]> };

const addressOf = (text: string): string => text.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');

function sourcesOf(sources: readonly { title: string; url: string }[]): { title: string; url: string }[] {
    return sources.map(({ title, url }) => {
        if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url.trim())) throw new McpRefusal(`"${url.slice(0, 120)}" is not a web address. A source needs one that starts with https://.`);
        return { title: title.trim() || new URL(url.trim()).hostname, url: url.trim() };
    });
}

/** The colours the editor gives new tags (constants, tagsColorOptions). */
const TAG_COLOURS = ['#6b7280', '#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899'];

/** Tags as the editor stores them on an entry. New ones are made once the entry is saved. */
async function tagged(type: string, asked: readonly string[]): Promise<{ fields: Draft; makeNew: () => Promise<void> }> {
    const known = await tagsOf(type);
    const fresh: Tag[] = [];
    const chosen = new Map<string, Tag>();
    for (const label of asked.map((one) => one.trim()).filter(Boolean)) {
        let tag = known.find((one) => lower(one.label) === lower(label)) ?? chosen.get(lower(label));
        if (!tag) fresh.push((tag = { label, color: TAG_COLOURS[(known.length + fresh.length) % TAG_COLOURS.length] }));
        chosen.set(lower(label), tag);
    }
    const tags = [...chosen.values()];
    return {
        fields: { tags: tags.map(({ label }) => label), tagsWithColors: tags.map(({ label, color }) => ({ name: label, color })) },
        makeNew: async () => {
            const now = Timestamp.now();
            await Promise.all(fresh.map(({ label, color }) => {
                const ref = tagsIn(type).doc();
                return ref.set({ id: ref.id, label, color, contentTypeSlug: type, usageCount: 1, createdAt: now, modifiedAt: now });
            }));
        },
    };
}

/** What create_draft and update_draft have in common, as the editor stores it. `body` is the new body, or null for the one it has. */
async function entryFields(type: ContentTypeRecord, given: Written, stored: Draft | null, body: string | null, caller: McpCaller): Promise<{ fields: Draft; notes: string[]; makeTags: () => Promise<void> }> {
    const notes: string[] = [];
    const fields: Draft = {};
    const was = stored ?? {};
    let content = body ?? plain(was['content']);
    if (given.takeaways) content = withTakeaways(content, given.takeaways.filter((point) => point.trim()), given.takeaways_heading);
    if (body !== null || given.takeaways || !stored) fields['content'] = content;

    // The summary follows the body, and the meta description the summary, until either is written by hand, as in the editor.
    const summaryWas = plain(was['summary']);
    const follows = !summaryWas || automaticSummaries(plain(was['content'])).includes(summaryWas);
    const summary = given.summary?.trim() ?? (fields['content'] !== undefined && follows ? bodyExcerpt(content) : undefined);
    if (summary !== undefined) fields['summary'] = summary;
    const metaWas = plain(was['metaDescription']);
    if (given.meta_description !== undefined) fields['metaDescription'] = given.meta_description.trim();
    else if (summary !== undefined && (!metaWas || metaWas === summaryWas)) fields['metaDescription'] = summary;
    if (given.seo_title !== undefined) fields['seoTitle'] = given.seo_title.trim();

    if (given.address !== undefined) {
        fields['urlSlug'] = addressOf(given.address);
        if (!fields['urlSlug']) throw new McpRefusal('The address needs letters a to z or digits, such as pruning-roses.');
    }
    if (given.sources) fields['references'] = sourcesOf(given.sources);

    const pictures: string[] = [];
    if (given.cover !== undefined) {
        fields['coverImage'] = given.cover.trim() || null;
        if (fields['coverImage']) pictures.push(fields['coverImage']);
    }
    if (body !== null) pictures.push(...picturesIn(body));

    if (given.author !== undefined || !stored) {
        const [people, { defaultAuthorId }] = await Promise.all([authors(), getDiscoverabilitySettings()]);
        const named = given.author ? people.find(({ id, name }) => id === given.author || lower(name) === lower(given.author)) : undefined;
        const fallback = people.find(({ id }) => id === defaultAuthorId);
        const author = named ?? (stored ? undefined : fallback);
        if (given.author && !named) {
            if (stored) throw new McpRefusal(`There is no author "${given.author}". Nothing was saved. The authors are: ${people.map(({ name }) => name).join(', ') || 'none yet'}.`);
            notes.push(`There is no author "${given.author}"${fallback ? `, so it is by ${fallback.name}` : ''}. An admin adds authors, not you.`);
        }
        Object.assign(fields, { authorId: author?.id ?? null, authorName: author?.name ?? '' });
    }

    const own: Record<string, unknown> = { ...given.fields };
    if (given.faq) {
        const field = type.fields.find((one) => one.type === 'faq');
        if (!field) throw new McpRefusal(`${type.name} has no FAQ field, so nothing was saved. Put the questions in the body as headings, or give takeaways.`);
        own[field.key] = given.faq;
    }
    if (Object.keys(own).length || !stored) {
        const custom = await withFields(type.fields, was['customFields'] ?? {}, own);
        fields['customFields'] = custom.customFields;
        pictures.push(...custom.pictures);
    }
    await requireLibraryImages(pictures, caller.uid, [plain(was['coverImage']), ...picturesIn(plain(was['content'])), ...picturesInFields(was['customFields'])]);

    const tags = given.tags ? await tagged(type.slug, given.tags) : null;
    if (tags) Object.assign(fields, tags.fields);
    return { fields, notes, makeTags: tags?.makeNew ?? (async () => undefined) };
}

/** Every web address in the stored custom fields: a picture among them may stay. */
function picturesInFields(value: unknown): string[] {
    if (typeof value === 'string') return /^https?:\/\//.test(value) ? [value] : picturesIn(value);
    return value && typeof value === 'object' && !('toMillis' in value) ? Object.values(value).flatMap(picturesInFields) : [];
}

/** Entries of the type with much the same title. */
async function similarTo(type: string, title: string, own: string): Promise<{ id: string; title: string; status: Status }[]> {
    const asked = new Set(words(title));
    if (!asked.size) return [];
    const { docs } = await draftsOf(type).orderBy('modifiedAt', 'desc').limit(LOOKED_AT).select(...LISTED).get();
    return docs.filter((doc) => doc.id !== own).map((doc) => {
        const other = new Set(words(plain(doc.data()['title'])));
        const shared = [...asked].filter((word) => other.has(word)).length;
        return { doc, likeness: shared / (asked.size + other.size - shared || 1) };
    }).filter(({ likeness }) => likeness >= 0.5).sort((a, b) => b.likeness - a.likeness).slice(0, 5)
        .map(({ doc }) => ({ id: doc.id, title: plain(doc.data()['title']), status: statusOf(doc.data()) }));
}

/** What every save answers with. */
async function saved(type: ContentTypeRecord, id: string, draft: Draft, notes: string[]) {
    return {
        id, version: versionOf(draft), status: statusOf(draft), address: draft['urlSlug'], edit: await editLink(type.slug, id),
        checks: await checksOf(draft, type), ...(notes.length ? { notes } : {}),
    };
}

const createDraft = arcTool({
    name: 'create_draft',
    title: 'Write new drafts',
    description: 'Saves a new entry as a draft, which only people who work on the site can see. Read get_writing_guide first. The answer has the entry\'s id and version, what the checks say, and entries with much the same title. Improve it with update_draft, then submit_for_review.',
    input: {
        type: TYPE,
        title: z.string().min(1).max(300).describe('Under 70 characters is best'),
        body: z.string().max(100_000).describe('Markdown, without the title. Open with a paragraph that answers the question. Raw HTML is shown as text'),
        ...WRITTEN,
    },
    changes: true,
    run: async ({ type: slug, title, body, ...given }, caller) => {
        const type = await contentType(slug);
        const { fields, notes, makeTags } = await entryFields(type, given, null, markdownToHtml(body), caller);
        const ownAddress = fields['urlSlug'] !== undefined;
        const address = fields['urlSlug'] ?? addressOf(title);
        if (!address && type.hasPublicUrl !== false) throw new McpRefusal('No address can be made from this title. Give address, in letters a to z, such as pruning-roses.');
        const { id, draft } = await createEntryDraft(slug, {
            tags: [], tagsWithColors: [], categoryIdArr: [], categoryNameArr: [], seoTitle: '', canonicalUrl: '', references: [], coverImage: null, layout: '',
            updatedOn: null, nextContent: null, previousContent: null, isFeatured: false, createdBy: caller.uid, modifiedBy: caller.uid,
            title: title.trim(), ...fields, urlSlug: address,
        }, { ownAddress });
        const [similar] = await Promise.all([similarTo(slug, title, id), makeTags()]);
        return new Changed({ ...(await saved(type, id, draft, notes)), ...(similar.length ? { similar_entries: similar } : {}) }, { type: slug, docId: id, title: title.trim(), version: versionOf(draft) });
    },
});

const updateDraft = arcTool({
    name: 'update_draft',
    title: 'Change drafts',
    description: 'Changes an entry\'s draft. What is on the site stays as it is until a person approves. To change part of the body send edits; anything you leave out stays. Needs the version from get_entry or your last save.',
    input: {
        type: TYPE, id: ID, version: VERSION,
        title: z.string().min(1).max(300).optional(),
        edits: z.array(z.object({
            find: z.string().min(1).max(20_000).describe('Text of the stored body, exactly as get_entry gives it, tags included, found once'),
            replace: z.string().max(60_000).describe('What takes its place, as HTML'),
        })).max(40).optional().describe('Changes to the body, made in order'),
        body: z.string().max(100_000).optional().describe('A whole new body as Markdown, instead of edits. Refused when the stored one holds what Markdown cannot say'),
        ...WRITTEN,
    },
    changes: true,
    run: async ({ type: slug, id, version, title, edits, body, ...given }, caller) => {
        const type = await contentType(slug);
        const stored = (await draftRef(slug, id).get()).data() as Draft | undefined;
        requireChangeable(stored, version, caller.uid);
        const now = plain(stored!['content']);
        if (body !== undefined && edits?.length) throw new McpRefusal('Send edits or a whole body, not both.');
        let text: string | null = null;
        if (edits?.length) text = applyEdits(now, edits);
        if (body !== undefined) {
            const lost = lostInMarkdown(now);
            if (lost.length) throw new McpRefusal(`The body holds ${lost.join(', ')}, which a new body would lose. Nothing was saved. Use edits to change parts of it.`);
            text = keepTakeaways(markdownToHtml(body), takeawaysOf(now));
        }
        const { fields, notes, makeTags } = await entryFields(type, given, stored!, text, caller);
        if (title !== undefined) fields['title'] = title.trim();
        if (!Object.keys(fields).length) throw new McpRefusal('There is nothing to change in what you sent.');
        const { after, keptId } = await changeEntryDraft(slug, id, version, fields, { uid: caller.uid, name: caller.name });
        await makeTags();
        return new Changed(await saved(type, id, after, notes), { type: slug, docId: id, title: plain(after['title']), version: versionOf(after), keptId });
    },
});

const submitForReview = arcTool({
    name: 'submit_for_review',
    title: 'Ask for a review',
    description: 'Tells the site\'s admins that a draft is ready. A person reads it and decides whether and when it goes live: you cannot. Refused, with what to put right, until the needed checks pass or known_gaps explains why one cannot.',
    input: {
        type: TYPE, id: ID, version: VERSION,
        claims: z.array(z.object({
            claim: z.string().min(1).max(500),
            source: z.string().min(1).max(2000).describe('The web address of one of the entry\'s sources, or where else it comes from, such as "the admin said so"'),
        })).max(80).describe('Every number, date and named fact in the entry, with where it comes from. Only the reviewer sees them. An empty list when there are none'),
        note: z.string().max(1000).optional().describe('Anything the reviewer should know'),
        known_gaps: z.array(z.object({ check: z.string().max(60).describe('The check\'s id, or a required field\'s key'), why: z.string().min(1).max(500) })).max(20).optional(),
        suggested_time: z.string().max(20).optional().describe('When it would best go live, yyyy-mm-ddThh:mm in the site\'s time zone. A suggestion only'),
        sensitive: z.boolean().optional().describe('true for health, legal or money topics, so a person looks at it by itself'),
    },
    changes: true,
    run: async ({ type: slug, id, version, claims, note, known_gaps = [], suggested_time, sensitive }, caller) => {
        const type = await contentType(slug);
        const draft = (await draftRef(slug, id).get()).data() as Draft | undefined;
        requireChangeable(draft, version, caller.uid);
        if (draft!['review']?.state === 'pending') throw new McpRefusal('It is waiting for a review already. The admins were told.');
        if (JSON.stringify([draft!['title'], draft!['summary'], draft!['content'], draft!['customFields'] ?? {}]).includes('[Replace:')) {
            throw new McpRefusal('The entry still has text to fill in, marked [Replace: ...]. Fill it in or take it out first.');
        }
        const checks = await checksOf(draft!, type);
        const explained = new Set(known_gaps.map(({ check }) => check));
        const open = [
            ...(checks.to_improve ?? []).filter(({ check, needed_for_review }) => needed_for_review && !explained.has(check)).map(({ check, how }) => `${check}: ${how}`),
            ...(checks.required_fields_missing ?? []).filter((key) => !explained.has(key)).map((key) => `${key}: this field is required.`),
        ];
        if (open.length) throw new McpRefusal(`Not ready for a review yet. ${open.join(' ')} When one cannot be met, say why in known_gaps.`);
        const cited = new Set(((draft!['references'] ?? []) as { url?: string }[]).map(({ url }) => plain(url)));
        const uncited = [...new Set(claims.map(({ source }) => source.trim()).filter((source) => /^https?:\/\//i.test(source) && !cited.has(source)))];
        if (uncited.length) throw new McpRefusal(`These sources of claims are not among the entry's sources: ${uncited.slice(0, 5).join(', ')}. Add them with update_draft, then ask again.`);
        const [day, time] = plain(suggested_time).split('T');
        const at = suggested_time ? momentIn(caller.zone, day, time ?? '') : null;
        if (suggested_time && at === null) throw new McpRefusal('suggested_time is a day and time like 2027-01-31T09:00.');
        const title = plain(draft!['title']);
        await setReview(slug, id, version, {
            state: 'pending', by: caller.uid, byName: caller.name, assistant: caller.assistant, at: Timestamp.now(), note: plain(note),
            claims, knownGaps: known_gaps, suggestedAt: at === null ? null : Timestamp.fromMillis(at), sensitive: sensitive === true,
            similar: (await similarTo(slug, title, id)).map((one) => ({ id: one.id, title: one.title })),
            checks: { score: checks.score ?? null, failed: (checks.to_improve ?? []).map(({ check }) => check) },
        }, caller.uid);
        await notifyAdmins('admin_content_review', { title: `"${title.slice(0, 120)}" is ready for review`, body: `${caller.assistant || 'An AI assistant'}, connected by ${caller.name}, wrote it.`, link: `/admin/edit/${encodeURIComponent(slug)}/${encodeURIComponent(id)}` });
        return new Changed({ submitted: true, status: 'to_review', edit: await editLink(slug, id), next: 'A person decides now. If they send it back, get_entry has their note.' }, { type: slug, docId: id, title });
    },
});

export const ARC_TOOLS: readonly ArcMcpTool[] = [listContentTypes, getWritingGuide, findEntries, getEntry, findPictures, createDraft, updateDraft, submitForReview];
