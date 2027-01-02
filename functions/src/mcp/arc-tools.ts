/** Arc CMS's own tools (specs/mcp-server-spec.md, section 2). Offered when the site has content. */
import { getDraftCollectionName } from '../draftContent/collectionHelpers.js';
import { isFeatureOn } from '../feature-flags.js';
import { db } from '../init.js';
import { mcpTool, type ArcMcpTool } from './types.js';

interface StoredField {
    key?: string;
    label?: string;
    type?: string;
    required?: boolean;
    order?: number;
    options?: string;
    useCollectionRef?: boolean;
    collectionRef?: { collectionName?: string };
}

/** What may be chosen, for a field that offers a list: its options, or the type they come from. */
function choices(field: StoredField): { choices?: string[]; choices_from?: string } {
    if (field.useCollectionRef) return field.collectionRef?.collectionName ? { choices_from: field.collectionRef.collectionName } : {};
    const options = String(field.options ?? '').split(',').map((option) => option.trim()).filter(Boolean);
    return options.length ? { choices: options } : {};
}

const listContentTypes = mcpTool({
    name: 'list_content_types',
    title: 'See the kinds of content',
    description: 'The kinds of content this site has, such as articles: what each is for, its own fields and how many entries it has. Start here.',
    input: {},
    changes: false,
    run: async () => {
        const types = (await db.collection('ContentTypes').get()).docs.map((doc) => doc.data())
            .filter((type) => typeof type['slug'] === 'string' && type['slug'])
            .sort((a, b) => Number(a['order'] ?? 0) - Number(b['order'] ?? 0));
        return {
            content_types: await Promise.all(types.map(async (type) => ({
                type: type['slug'],
                name: type['name'],
                ...(type['description'] ? { description: type['description'] } : {}),
                entries: (await db.collection(getDraftCollectionName(type['slug'])).count().get()).data().count,
                has_public_pages: type['hasPublicUrl'] !== false,
                fields: ((type['fields'] ?? []) as StoredField[])
                    .slice().sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
                    .map((field) => ({ key: field.key, label: field.label, type: field.type, required: !!field.required, ...choices(field) })),
            }))),
        };
    },
});

export const ARC_TOOLS: readonly ArcMcpTool[] = [listContentTypes];

/** The tools Arc CMS offers on this site. */
export const arcTools = (): readonly ArcMcpTool[] => (isFeatureOn('content') ? ARC_TOOLS : []);

