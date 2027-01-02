/** Content types as an assistant's tools read them, and their refusals when one is not there. */
import { db } from '../../init.js';
import { getDraftCollectionName, getPublishedCollectionName } from '../../draftContent/collectionHelpers.js';
import { McpRefusal } from '../types.js';

export interface TypeField {
    key: string;
    label?: string;
    type: string;
    required?: boolean;
    order?: number;
    options?: string;
    useCollectionRef?: boolean;
    collectionRef?: { collectionSlug?: string; collectionName?: string; displayField?: string; syncFields?: string[] };
}

export interface ContentTypeRecord {
    slug: string;
    name: string;
    description?: string;
    order?: number;
    fields: TypeField[];
    hasPublicUrl?: boolean;
}

/** An entry's draft, as stored. */
export type Draft = Record<string, any>;

export async function contentTypes(): Promise<ContentTypeRecord[]> {
    return (await db.collection('ContentTypes').get()).docs.map((doc) => doc.data())
        .filter((type) => typeof type['slug'] === 'string' && type['slug'])
        .map((type) => ({
            ...(type as ContentTypeRecord),
            fields: ((Array.isArray(type['fields']) ? type['fields'] : []) as TypeField[]).filter((field) => field?.key)
                .slice().sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0)),
        }))
        .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
}

export async function contentType(slug: string): Promise<ContentTypeRecord> {
    const types = await contentTypes();
    const found = types.find((type) => type.slug === slug);
    if (found) return found;
    throw new McpRefusal(`There is no content type "${slug.slice(0, 60)}". This site has: ${types.map((type) => type.slug).join(', ') || 'none yet'}.`);
}

export const draftsOf = (type: string) => db.collection(getDraftCollectionName(type));
export const publishedOf = (type: string) => db.collection(getPublishedCollectionName(type));

/** An id as Firestore allows it, so a made-up one is refused and not thrown. */
export function draftRef(type: string, id: string) {
    if (!id || id.includes('/') || id === '.' || id === '..') throw new McpRefusal('That is not an entry id. Take it from find_entries.');
    return draftsOf(type).doc(id);
}

/** What may be chosen, for a field that offers a list: its options, or the type they come from. */
export function choicesOf(field: TypeField): { choices?: string[]; choices_from?: string } {
    if (field.useCollectionRef) return field.collectionRef?.collectionSlug ? { choices_from: field.collectionRef.collectionSlug } : {};
    const options = optionsOf(field);
    return options.length ? { choices: options } : {};
}

export const optionsOf = (field: TypeField): string[] => String(field.options ?? '').split(',').map((option) => option.trim()).filter(Boolean);
