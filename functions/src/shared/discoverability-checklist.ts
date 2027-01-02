/**
 * The Checks of an entry, on the server: what an assistant's draft is measured by
 * (docs/features/mcp.html). The same rules, severities and score as the editor's own panel.
 *
 * Mirror of src/shared/utils/discoverability-checklist.ts, which is the source of truth: the
 * Cloud Functions build cannot import from src/. Its spec checks that the two agree, and that
 * the words here are the panel's (admin.contents.checklist in en.json).
 */
import { loadHtml } from './lazy-cheerio.js';

export interface ChecklistInput {
    title: string;
    bodyHtml: string;
    summary: string;
    metaDescription: string;
    coverImage: string | null;
    authorId: string | null;
    references: { url: string }[];
    tags: string[];
    publishedOn: unknown;
    updatedOn: unknown;
    siteOrigin: string;
    faqCount?: number;
}

export type ChecklistSeverity = 'high' | 'medium' | 'low';

export interface ChecklistResult {
    id: string;
    ok: boolean;
    severity: ChecklistSeverity;
    detail?: string;
}

export interface ChecklistReport {
    score: number;
    passed: number;
    total: number;
    results: ChecklistResult[];
}

const WEIGHT: Record<ChecklistSeverity, number> = { high: 3, medium: 2, low: 1 };
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** Each rule in words, for an assistant. */
export const CHECKS: Record<string, string> = {
    title_length: 'Title under 70 characters',
    meta_description: 'Meta description 50 to 160 characters',
    answer_first: 'Opening paragraph is a direct answer (15 to 70 words)',
    question_heading: 'At least one heading is a question',
    list_or_table: 'Has a list or a table',
    blocks: 'Has an FAQ or a Key takeaways block',
    internal_links: 'Links to at least 3 pages on this site',
    length: 'At least 300 words',
    cover_image: 'Has a cover image',
    author: 'Has an author',
    sources: 'Cites at least one source',
    tags: 'Has at least 2 tags',
    freshness: 'Published or updated within 12 months',
};

const wordCount = (text: string): number => (text || '').trim().split(/\s+/).filter(Boolean).length;

function timeOf(value: unknown): number | null {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
    if (typeof value === 'object') {
        const time = value as { toMillis?: () => number; seconds?: number };
        if (typeof time.toMillis === 'function') return time.toMillis();
        return typeof time.seconds === 'number' ? time.seconds * 1000 : null;
    }
    const ms = new Date(value as string | number).getTime();
    return Number.isNaN(ms) ? null : ms;
}

export function evaluateDiscoverability(input: ChecklistInput): ChecklistReport {
    const $ = loadHtml(`<body>${input.bodyHtml || ''}</body>`, { xmlMode: false });
    const body = $('body');
    const results: ChecklistResult[] = [];
    const rule = (id: string, severity: ChecklistSeverity, ok: boolean, detail?: string) => results.push({ id, ok, severity, detail });

    const titleLength = (input.title || '').trim().length;
    rule('title_length', 'medium', titleLength > 0 && titleLength <= 70, titleLength ? `${titleLength}` : undefined);
    const metaLength = (input.metaDescription || '').trim().length;
    rule('meta_description', 'medium', metaLength >= 50 && metaLength <= 160, metaLength ? `${metaLength}` : undefined);

    const openingWords = wordCount(body.find('p').toArray().map((p) => $(p).text().trim()).find(Boolean) ?? '');
    rule('answer_first', 'high', openingWords >= 15 && openingWords <= 70, openingWords ? `${openingWords}` : undefined);
    const headings = body.find('h2, h3, h4').toArray().map((h) => $(h).text().trim());
    rule('question_heading', 'high', headings.some((h) => /\?\s*$/.test(h)), headings.length ? `${headings.length}` : undefined);
    rule('list_or_table', 'medium', body.find('ul, ol, table').length > 0);
    rule('blocks', 'high', (input.faqCount ?? 0) > 0 || body.find('section[data-arc-block="takeaways"]').length > 0);

    const origin = (input.siteOrigin || '').replace(/\/+$/, '').toLowerCase();
    const internal = body.find('a[href]').toArray().filter((a) => {
        const href = ($(a).attr('href') || '').trim().toLowerCase();
        if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false;
        if (href.startsWith('/')) return !href.startsWith('//');
        return !!origin && href.startsWith(origin);
    }).length;
    rule('internal_links', 'medium', internal >= 3, `${internal}`);
    const words = wordCount(body.text());
    rule('length', 'low', words >= 300, `${words}`);

    rule('cover_image', 'low', !!(input.coverImage || '').trim());
    rule('author', 'medium', !!(input.authorId || '').trim());
    rule('sources', 'medium', (input.references || []).some((r) => /^https?:\/\//i.test((r.url || '').trim())));
    const tags = (input.tags || []).filter(Boolean).length;
    rule('tags', 'low', tags >= 2, `${tags}`);
    const times = [timeOf(input.updatedOn), timeOf(input.publishedOn)].filter((time): time is number => time !== null);
    const latest = times.length ? Math.max(...times) : null;
    rule('freshness', 'low', latest === null || Date.now() - latest < YEAR_MS, latest === null ? undefined : new Date(latest).toISOString().slice(0, 10));

    const total = results.reduce((sum, r) => sum + WEIGHT[r.severity], 0);
    const earned = results.filter((r) => r.ok).reduce((sum, r) => sum + WEIGHT[r.severity], 0);
    return { score: Math.round((earned / total) * 100), passed: results.filter((r) => r.ok).length, total: results.length, results };
}
