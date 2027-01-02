/** What an assistant's entry is measured by before it may ask for a review (specs/mcp-server-spec.md, MC-D21). */
import { isFeatureOn } from '../../feature-flags.js';
import { CHECKS, evaluateDiscoverability } from '../../shared/discoverability-checklist.js';
import { getSiteConfig } from '../../shared/site-settings.js';
import { missingFields } from './fields.js';
import type { ContentTypeRecord, Draft } from './types.js';

/** The Checks that have to pass, or be explained, before a review. */
export const NEEDED = ['answer_first', 'question_heading', 'blocks', 'meta_description', 'author', 'sources'] as const;

/** How to put a failed check right, said for somebody without the editor's buttons. */
const FIXES: Record<string, string> = {
    title_length: 'Shorten the title to 70 characters.',
    meta_description: 'Give meta_description one or two sentences, 50 to 160 characters, that say what the page answers.',
    answer_first: 'Open with one paragraph of 15 to 70 words that answers the question.',
    question_heading: 'Word a heading as the question people ask, ending in a question mark.',
    list_or_table: 'Turn a run of facts into a list or a table.',
    blocks: 'Give takeaways, or faq if the type has an FAQ field.',
    internal_links: 'Link to at least 3 of this site\'s own pages, from get_writing_guide or find_entries.',
    length: 'Say the whole thing: at least 300 words.',
    cover_image: 'Give cover, the url of a picture from find_images.',
    author: 'Give author, one of the names in get_writing_guide.',
    sources: 'Give sources: pages you opened that support what the entry says.',
    tags: 'Give at least 2 tags.',
    freshness: 'Bring the facts up to date. A person marks the entry as updated.',
};

/** Whether this type's entries have to pass the Checks: they get a page of their own, and the site has the Checks. */
export const isChecked = (type: ContentTypeRecord): boolean => isFeatureOn('seo') && type.hasPublicUrl !== false;

export interface EntryChecks {
    score?: number;
    to_improve?: { check: string; wanted: string; how: string; needed_for_review: boolean }[];
    required_fields_missing?: string[];
}

export async function checksOf(draft: Draft, type: ContentTypeRecord): Promise<EntryChecks> {
    const missing = missingFields(type.fields, draft['customFields']);
    const required = missing.length ? { required_fields_missing: missing } : {};
    if (!isChecked(type)) return required;
    const faqCount = type.fields.filter((field) => field.type === 'faq')
        .reduce((sum, field) => sum + (Array.isArray(draft['customFields']?.[field.key]) ? draft['customFields'][field.key].length : 0), 0);
    const report = evaluateDiscoverability({
        title: draft['title'] ?? '', bodyHtml: draft['content'] ?? '', summary: draft['summary'] ?? '', metaDescription: draft['metaDescription'] ?? '',
        coverImage: draft['coverImage'] ?? null, authorId: draft['authorId'] ?? null, references: draft['references'] ?? [], tags: draft['tags'] ?? [],
        publishedOn: draft['publishedOn'], updatedOn: draft['updatedOn'], siteOrigin: (await getSiteConfig()).baseUrl, faqCount,
    });
    return {
        score: report.score,
        to_improve: report.results.filter(({ ok }) => !ok).map(({ id, detail }) => ({
            check: id, wanted: `${CHECKS[id]}${detail ? ` (now ${detail})` : ''}`, how: FIXES[id], needed_for_review: (NEEDED as readonly string[]).includes(id),
        })),
        ...required,
    };
}
