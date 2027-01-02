/**
 * A type's own fields, from what an assistant sent to what the editor stores
 * (specs/mcp-server-spec.md, MC-D18): each value is checked against the field, and every
 * problem is named at once.
 */
import { randomUUID } from 'node:crypto';
import { isHexColor } from '../../shared/color.js';
import { McpRefusal } from '../types.js';
import { picturesIn, lostInMarkdown, markdownToHtml } from './text.js';
import { optionsOf, publishedOf, type Draft, type TypeField } from './types.js';

/** What a row of a repeating field holds: its texts with their longest, and which are needed. Checked against REPEATER_SCHEMAS by a spec. */
export const ROWS: Record<string, { texts: Record<string, number>; needs: string[]; empty: Draft; heading?: true }> = {
    infocard: { texts: { headline: 120, info: 400 }, needs: ['headline'], empty: { image: '', icon: null } },
    gallery: { texts: { caption: 200 }, needs: [], empty: { image: '', video: '' } },
    labelvalue: { texts: { label: 60, value: 80 }, needs: ['label', 'value'], empty: {}, heading: true },
    faq: { texts: { question: 200, answer: 2000 }, needs: ['question', 'answer'], empty: {}, heading: true },
};
/** Shown by get_entry, changed in the editor only. */
export const READ_ONLY = new Set(['file', 'maplocation', 'icon']);

const MOST_ROWS = 60;
const TEXT_MOST = 5000;

/** How to give a field its value, for the writing guide. */
export function formOf(field: TypeField): string {
    if (READ_ONLY.has(field.type)) return 'set in the editor, not from here';
    if (field.useCollectionRef) return field.type === 'checkbox' ? 'a list of ids of published entries of choices_from' : 'the id of a published entry of choices_from';
    switch (field.type) {
        case 'richtext': return 'Markdown';
        case 'number': return 'a number';
        case 'boolean': return 'true or false';
        case 'date': return 'yyyy-mm-dd';
        case 'datetime': return 'yyyy-mm-ddThh:mm';
        case 'color': return 'a colour like #1a73e8';
        case 'image': return 'the url of a picture from find_images';
        case 'checkbox': return 'a list of choices';
        case 'dropdown': case 'radio': return 'one of choices';
        case 'infocard': return 'a list of {headline, info, image?}';
        case 'gallery': return 'a list of {image, caption?}';
        case 'labelvalue': return 'a list of {label, value}';
        case 'faq': return 'a list of {question, answer}, or use the faq input';
        default: return 'text';
    }
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');
const words = (value: unknown): string => textOf(value).toLowerCase().replace(/\s+/g, ' ');

/** Rows as stored: a row that was there keeps its id, which its translations hang on, and what it holds beside the words. */
function rowsOf(field: TypeField, value: unknown, stored: unknown, pictures: string[]): Draft[] {
    const shape = ROWS[field.type];
    if (!Array.isArray(value)) throw new Error('needs a list of rows');
    if (value.length > MOST_ROWS) throw new Error(`takes at most ${MOST_ROWS} rows`);
    const before = (Array.isArray(stored) ? stored : []).filter((row): row is Draft => !!row && typeof row === 'object');
    const first = Object.keys(shape.texts)[0];
    const taken = new Set<unknown>();
    return value.map((given, index) => {
        if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error(`row ${index + 1} is not {${Object.keys(shape.texts).join(', ')}}`);
        const row = given as Draft;
        const was = before.find((old) => old['id'] && !taken.has(old['id']) && (row['id'] ? old['id'] === row['id'] : words(old[first]) === words(row[first]) && !!words(row[first])));
        if (was) taken.add(was['id']);
        const next: Draft = { ...shape.empty, ...(was ?? {}), id: was?.['id'] ?? `r_${randomUUID().slice(0, 8)}`, position: index + 1 };
        for (const [key, most] of Object.entries(shape.texts)) {
            const text = row[key] === undefined ? textOf(was?.[key]) : textOf(row[key]);
            if (text.length > most) throw new Error(`row ${index + 1}: ${key} is over ${most} characters`);
            if (!text && shape.needs.includes(key)) throw new Error(`row ${index + 1} has no ${key}`);
            next[key] = text;
        }
        if ('image' in shape.empty && row['image'] !== undefined) {
            next['image'] = textOf(row['image']);
            if (next['image']) {
                pictures.push(next['image']);
                // A row shows one of them.
                for (const other of ['icon', 'video']) if (other in shape.empty) next[other] = shape.empty[other];
            }
        }
        if (field.type === 'gallery' && !next['image'] && !next['video']) throw new Error(`row ${index + 1} has no image`);
        return next;
    });
}

const partOf = (entry: Draft, key: string): unknown => entry[key] ?? entry['customFields']?.[key];

/** A chosen entry of another type, by its id or its exact name, and the copy the editor keeps of it (`_ref_`). */
async function chosenEntry(field: TypeField, value: unknown): Promise<{ id: string; copy: Draft }> {
    const { collectionSlug = '', displayField = 'title', syncFields = [] } = field.collectionRef ?? {};
    const asked = textOf(value);
    const entries = publishedOf(collectionSlug);
    const byId = asked && !asked.includes('/') ? await entries.doc(asked).get() : null;
    const named = byId?.exists ? [] : (await entries.where(displayField, '==', asked).limit(2).get()).docs;
    const found = byId?.exists ? byId : named.length === 1 ? named[0] : null;
    if (!found) throw new Error(`has no published ${collectionSlug} entry "${asked.slice(0, 60)}"`);
    const entry = found.data() as Draft;
    const copy: Draft = { id: found.id };
    for (const key of [displayField, ...syncFields]) {
        const part = partOf(entry, key);
        if (key !== 'id' && part !== undefined) copy[key] = part;
    }
    return { id: found.id, copy };
}

function oneOption(field: TypeField, value: unknown): string {
    const options = optionsOf(field);
    const found = options.find((option) => words(option) === words(value));
    if (!found) throw new Error(`takes one of: ${options.join(', ')}`);
    return found;
}

/** One value, as the editor stores it. Throws a reason. */
async function valueOf(field: TypeField, value: unknown, stored: unknown, pictures: string[]): Promise<{ value: unknown; copy?: unknown }> {
    if (READ_ONLY.has(field.type)) throw new Error('is set in the editor, not from here');
    if (ROWS[field.type]) return { value: rowsOf(field, value, stored, pictures) };
    if (field.type === 'checkbox') {
        if (!Array.isArray(value)) throw new Error('needs a list');
        if (!field.useCollectionRef) return { value: [...new Set(value.map((one) => oneOption(field, one)))] };
        const chosen = await Promise.all(value.slice(0, MOST_ROWS).map((one) => chosenEntry(field, one)));
        return { value: chosen.map(({ id }) => id), copy: chosen.map(({ copy }) => copy) };
    }
    if (field.type === 'dropdown' || field.type === 'radio') {
        if (!field.useCollectionRef) return { value: oneOption(field, value) };
        const { id, copy } = await chosenEntry(field, value);
        return { value: id, copy };
    }
    if (field.type === 'boolean') {
        if (typeof value !== 'boolean') throw new Error('takes true or false');
        return { value };
    }
    const text = textOf(value);
    if (!text) throw new Error('needs a value; send null to empty it');
    switch (field.type) {
        case 'number':
            if (!Number.isFinite(Number(text))) throw new Error('takes a number');
            // The editor's number box stores what was typed.
            return { value: text };
        case 'date':
            if (!/^\d{4}-\d\d-\d\d$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error('takes a day like 2027-01-31');
            return { value: text };
        case 'datetime':
            if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error('takes a time like 2027-01-31T09:30');
            return { value: text };
        case 'color':
            if (!isHexColor(text)) throw new Error('takes a colour like #1a73e8');
            return { value: text };
        case 'image':
            pictures.push(text);
            return { value: text };
        case 'richtext': {
            const lost = lostInMarkdown(textOf(stored));
            if (lost.length) throw new Error(`holds ${lost.join(', ')}, which writing it again would lose: change it in the editor`);
            const html = markdownToHtml(text);
            pictures.push(...picturesIn(html));
            return { value: html };
        }
        default:
            if (text.length > TEXT_MOST) throw new Error(`is over ${TEXT_MOST} characters`);
            return { value: text };
    }
}

/**
 * The stored custom fields with an assistant's values in them. `null` empties a field.
 * `pictures` are the ones it chose, for the media library to confirm.
 */
export async function withFields(fields: readonly TypeField[], stored: Draft, given: Record<string, unknown>): Promise<{ customFields: Draft; pictures: string[] }> {
    const customFields: Draft = { ...stored };
    const pictures: string[] = [];
    const problems: string[] = [];
    const headings = new Map(fields.filter((field) => ROWS[field.type]?.heading).map((field) => [`${field.key}_heading`, field]));
    for (const [key, value] of Object.entries(given)) {
        const field = fields.find((one) => one.key === key);
        if (!field && !headings.has(key)) { problems.push(`there is no field "${key.slice(0, 60)}"`); continue; }
        if (field && READ_ONLY.has(field.type)) { problems.push(`${key} is set in the editor, not from here`); continue; }
        if (value === null || (field?.type !== 'boolean' && value === '')) {
            delete customFields[key];
            delete customFields[`_ref_${key}`];
            continue;
        }
        if (!field) { customFields[key] = textOf(value).slice(0, 200); continue; }
        try {
            const next = await valueOf(field, value, stored[key], pictures);
            customFields[key] = next.value;
            if (next.copy !== undefined) customFields[`_ref_${key}`] = next.copy;
        } catch (error) {
            if (error instanceof McpRefusal) throw error;
            if (!(error instanceof Error) || 'code' in error) throw error;
            problems.push(`${key} ${error.message}`);
        }
    }
    if (problems.length) throw new McpRefusal(`Nothing was saved: ${problems.join('; ')}. get_writing_guide says what each field takes.`);
    return { customFields, pictures };
}

/** As the editor's Publish sees it (isEmptyFieldValue). */
const empty = (value: unknown): boolean => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);

/** The names of the required fields an entry has nothing in. A switch counts as set either way, as in the editor. */
export const missingFields = (fields: readonly TypeField[], customFields: Draft | undefined): string[] =>
    fields.filter((field) => field.required && empty(customFields?.[field.key])).map((field) => field.key);
