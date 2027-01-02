/** What an entry says, apart from where it stands: what publishing copies, and what it compares. */

/**
 * What belongs to the draft alone, and is never copied to what visitors, History or
 * the published search read: the address choice of one publish, who holds the draft
 * (a person's name and account, VE-D78), the page a card was changed on (VE-D72),
 * and where it stands in review (docs/features/mcp.html).
 */
export function publishableDraft(draft: Record<string, any>): { redirectOldAddress: unknown; data: Record<string, any> } {
    const { redirectOldAddress, editing: _editing, changedOnPage: _changedOnPage, review: _review, ...data } = draft;
    return { redirectOldAddress, data };
}

/**
 * The fields of a draft that are not its words: where it stands, who saved it, and
 * what the CMS keeps beside them. The links of a series are words: they show on the page.
 */
const NOT_WORDS = new Set([
    'modifiedAt', 'updatedAt', 'modifiedBy', 'createdAt', 'createdBy', 'id', 'status', 'publishedStatus', 'publishedOn', 'lastPublishedAt',
    'editing', 'changedOnPage', 'addedOnPage', 'redirectOldAddress', 'sortOrder', 'isFeatured', 'review',
]);

/**
 * What a draft or a translation says, as one text to compare: key order, empty values
 * and how a time is stored make no difference, nor do the copies of other entries the
 * CMS keeps in step (`_ref_*`).
 */
export function stableWords(data: Record<string, any>): string {
    const norm = (value: any): unknown => {
        if (value === null || value === undefined || value === '') return undefined;
        if (typeof value !== 'object') return value;
        if (typeof value.toMillis === 'function') return { time: value.toMillis() };
        if (value instanceof Date) return { time: value.getTime() };
        if (Array.isArray(value)) return value.length ? value.map((item) => norm(item) ?? null) : undefined;
        const entries = Object.keys(value).filter((key) => !key.startsWith('_ref_')).sort()
            .map((key) => [key, norm(value[key])] as const).filter(([, item]) => item !== undefined);
        return entries.length ? Object.fromEntries(entries) : undefined;
    };
    return JSON.stringify(norm(Object.fromEntries(Object.entries(data).filter(([key]) => !NOT_WORDS.has(key)))) ?? {});
}
