/**
 * Saving an entry's draft from the server (specs/mcp-server-spec.md, MC-D18, MC-D19). The
 * security rules do not hold a function, so what they and the editor make sure of is made
 * sure of here, in one transaction: nobody else holds the entry, it is still what was read,
 * its address is free, the draft as it was is kept for Undo, and search is told.
 *
 * Drafts only. Nothing here, nor anywhere under functions/src/mcp, publishes.
 */
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { db } from '../../init.js';
import { KEPT, getDraftCollectionName } from '../../draftContent/collectionHelpers.js';
import { isFeatureOn } from '../../feature-flags.js';
import { SEARCH_QUEUE_COLLECTION } from '../../search/searchQueue.js';
import { stableWords } from '../../draftContent/entry-words.js';
import { McpRefusal } from '../types.js';
import { contentTypes, draftRef, draftsOf, publishedOf, type Draft } from './types.js';

type Tx = FirebaseFirestore.Transaction;

const millis = (value: unknown): number | null => {
    const time = value as { toMillis?: () => number; getTime?: () => number } | null | undefined;
    return time?.toMillis?.() ?? time?.getTime?.() ?? null;
};

/** What a later change is compared with: when the draft was last saved. */
export const versionOf = (draft: Draft): string => String(millis(draft['modifiedAt']) ?? 'first');

/** Who holds the entry, when that is somebody other than `uid` (docs/features/content.html#one-editor). */
export function heldBy(draft: Draft, uid: string): string | null {
    const { by, name } = (draft['editing'] ?? {}) as { by?: unknown; name?: unknown };
    return typeof by === 'string' && by && by !== uid ? String(name || 'Somebody else') : null;
}

function tellSearch(tx: Tx, type: string, id: string): void {
    if (!isFeatureOn('search')) return;
    const collection = getDraftCollectionName(type);
    tx.set(db.collection(SEARCH_QUEUE_COLLECTION).doc(`${collection}~${id}`), { collection, docId: id, at: Timestamp.now() });
}

/** Whether another entry of the type uses an address, as a draft or still on the site. */
async function addressTaken(tx: Tx, type: string, address: string, own?: string): Promise<boolean> {
    const found = await Promise.all([draftsOf(type), publishedOf(type)].map((entries) => tx.get(entries.where('urlSlug', '==', address).limit(2))));
    return found.some(({ docs }) => docs.some((doc) => doc.id !== own));
}

const nextAddress = (address: string): string => {
    const match = /^(.*?)-(\d+)$/.exec(address);
    return match ? `${match[1]}-${Number(match[2]) + 1}` : `${address}-2`;
};

/**
 * A new entry, held by nobody, so any admin can review it. An address made from the title
 * moves on to the next free one (`guide-2`); one that was asked for is refused when taken.
 */
export async function createEntryDraft(type: string, fields: Draft, { ownAddress }: { ownAddress: boolean }): Promise<{ id: string; draft: Draft }> {
    const ref = draftsOf(type).doc();
    return db.runTransaction(async (tx) => {
        let address = String(fields['urlSlug'] ?? '');
        for (let tries = 0; address && (await addressTaken(tx, type, address)); tries++) {
            if (ownAddress || tries > 20) throw new McpRefusal(`The address "${address}" is used by another entry. Give a different one.`);
            address = nextAddress(address);
        }
        const now = Timestamp.now();
        const draft: Draft = { ...fields, urlSlug: address, id: ref.id, type, status: 'draft', publishedStatus: false, publishedOn: null, createdAt: now, modifiedAt: now, updatedAt: now };
        tx.create(ref, draft);
        tellSearch(tx, type, ref.id);
        return { id: ref.id, draft };
    });
}

export interface Writer {
    uid: string;
    name: string;
}

/**
 * Changes a stored draft. `version` is the one the assistant read: with anything saved since,
 * nothing is written. Returns the draft as it was and as it is, and where the old one is kept.
 */
export async function changeEntryDraft(type: string, id: string, version: string, fields: Draft, writer: Writer): Promise<{ before: Draft; after: Draft; keptId: string }> {
    const ref = draftRef(type, id);
    const { before, after, keptId } = await db.runTransaction(async (tx) => {
        const draft = (await tx.get(ref)).data() as Draft | undefined;
        requireChangeable(draft, version, writer.uid);
        const address = fields['urlSlug'];
        if (address !== undefined && address !== draft!['urlSlug'] && (await addressTaken(tx, type, address, id))) {
            throw new McpRefusal(`The address "${address}" is used by another entry. Give a different one.`);
        }
        const translations = (await tx.get(ref.collection('translations'))).docs;
        // Kept under who wrote it, and never told as a take over (draftContent/onDraftKept.ts).
        const kept = ref.collection(KEPT).doc();
        tx.set(kept, {
            by: draft!['editing']?.by ?? writer.uid, name: draft!['editing']?.name ?? writer.name, why: 'assistant',
            keptBy: writer.uid, keptByName: writer.name.slice(0, 200), keptAt: Timestamp.now(), data: draft,
        });
        for (const doc of translations) tx.set(kept.collection('translations').doc(doc.id), doc.data());
        const now = Timestamp.now();
        const written: Draft = { ...fields, status: 'draft', modifiedAt: now, updatedAt: now, modifiedBy: writer.uid };
        // What was asked to be looked at is not what it says now.
        const inReview = draft!['review']?.state === 'pending';
        tx.update(ref, { ...written, ...(inReview ? { review: FieldValue.delete() } : {}) });
        tellSearch(tx, type, id);
        const next: Draft = { ...draft, ...written };
        if (inReview) delete next['review'];
        return { before: draft!, after: next, keptId: kept.id };
    });
    await refreshCopies(type, id, before, after);
    return { before, after, keptId };
}

/** Why a draft cannot be changed now, in a sentence that says what to do. */
export function requireChangeable(draft: Draft | undefined, version: string, uid: string): void {
    if (!draft) throw new McpRefusal('That entry is not there any more. Look with find_entries.');
    const holder = heldBy(draft, uid);
    if (holder) throw new McpRefusal(`${holder} is editing this entry and has changes that are not published. Nothing was saved. Ask them, or wait until it is published.`);
    if (versionOf(draft) !== version) throw new McpRefusal('The entry was changed since you read it. Nothing was saved. Read it again with get_entry and make your change to what it says now.');
    if (draft['review']?.state === 'approved') throw new McpRefusal('A person approved this entry and it is waiting to go live. Ask them to send it back first, in the entry\'s review panel.');
}

/** Where an entry stands, which Undo leaves as it is now, as the editors' Restore does. */
const STAYS = ['publishedOn', 'lastPublishedAt', 'publishedStatus', 'sortOrder', 'isFeatured', 'nextContent', 'previousContent', 'createdAt', 'createdBy', 'id', 'editing', 'changedOnPage'];

/** Puts a draft back to what was kept. Refuses when anything was saved since `version`. */
export async function restoreEntryDraft(type: string, id: string, version: string, keptId: string, writer: Writer): Promise<void> {
    const ref = draftRef(type, id);
    const keptRef = ref.collection(KEPT).doc(keptId);
    const { before, after } = await db.runTransaction(async (tx) => {
        const [draft, kept] = [(await tx.get(ref)).data() as Draft | undefined, (await tx.get(keptRef)).data()];
        requireUndoable(draft, version, writer.uid);
        if (!kept) throw new McpRefusal('undo-too-old');
        const then = kept['data'] as Draft;
        if (then['urlSlug'] && then['urlSlug'] !== draft!['urlSlug'] && (await addressTaken(tx, type, then['urlSlug'], id))) throw new McpRefusal('undo-address');
        const [now, was] = [await tx.get(ref.collection('translations')), await tx.get(keptRef.collection('translations'))];
        const values: Draft = { ...then };
        for (const key of STAYS) {
            if (draft![key] === undefined) delete values[key];
            else values[key] = draft![key];
        }
        // Published meanwhile: what comes back is not what is live, and has to say so.
        if (millis(draft!['lastPublishedAt']) !== millis(then['lastPublishedAt'])) Object.assign(values, { status: 'draft', modifiedAt: Timestamp.now() });
        tx.set(ref, values);
        for (const doc of now.docs) if (!was.docs.some(({ id: lang }) => lang === doc.id)) tx.delete(doc.ref);
        for (const doc of was.docs) tx.set(ref.collection('translations').doc(doc.id), doc.data());
        tellSearch(tx, type, id);
        return { before: draft!, after: values };
    });
    await refreshCopies(type, id, before, after);
}

/** Takes out a new entry that nobody changed and that was never on the site. */
export async function removeNewDraft(type: string, id: string, version: string, uid: string): Promise<void> {
    const ref = draftRef(type, id);
    await db.runTransaction(async (tx) => {
        const draft = (await tx.get(ref)).data() as Draft | undefined;
        requireUndoable(draft, version, uid);
        if (draft!['publishedStatus'] || draft!['lastPublishedAt'] || (await tx.get(publishedOf(type).doc(id))).exists) throw new McpRefusal('undo-published');
        tx.delete(ref);
        tellSearch(tx, type, id);
    });
    await db.recursiveDelete(ref);
}

/** Reasons for the admin's own page, which has the words for them (admin.assistants.undo_why). */
function requireUndoable(draft: Draft | undefined, version: string, uid: string): void {
    if (!draft) throw new McpRefusal('undo-gone');
    if (heldBy(draft, uid)) throw new McpRefusal('undo-held');
    if (versionOf(draft) !== version || draft['review']?.state === 'approved') throw new McpRefusal('undo-changed');
}

const partOf = (entry: Draft, key: string): unknown => entry[key] ?? entry['customFields']?.[key];
const same = (a: unknown, b: unknown): boolean => stableWords({ v: a }) === stableWords({ v: b });
const BATCH = 400;

/** One write for each document found, in batches. */
async function updateAll(docs: readonly FirebaseFirestore.QueryDocumentSnapshot[], change: (data: Draft) => Draft | null): Promise<void> {
    for (let from = 0; from < docs.length; from += BATCH) {
        const batch = db.batch();
        for (const doc of docs.slice(from, from + BATCH)) {
            const fields = change(doc.data());
            if (fields) batch.update(doc.ref, { ...fields, modifiedAt: Timestamp.now() });
        }
        await batch.commit();
    }
}

/**
 * The copies other entries keep of this one: its title, meta description and address in a
 * series (draft-content-store/series-links.ts), and what a field that chooses it shows
 * (content-store/collection-ref-sync.service.ts). The editor does this after its own saves.
 * A copy that could not be refreshed is logged: the save itself stands.
 */
export async function refreshCopies(type: string, id: string, before: Draft, after: Draft): Promise<void> {
    try {
        const series = { id, title: after['title'] || '', summary: after['metaDescription'] || '', slug: after['urlSlug'] || '' };
        if (['title', 'metaDescription', 'urlSlug'].some((key) => !same(before[key], after[key]))) {
            for (const field of ['nextContent', 'previousContent']) {
                const { docs } = await draftsOf(type).where(`${field}.id`, '==', id).get();
                await updateAll(docs, (data) => (same(data[field], series) ? null : { [field]: series }));
            }
        }
        for (const other of await contentTypes()) {
            for (const field of other.fields) {
                if (!field.useCollectionRef || field.collectionRef?.collectionSlug !== type) continue;
                const { displayField = 'title', syncFields = [] } = field.collectionRef;
                if ([displayField, ...syncFields, 'title', 'urlSlug', 'coverImage'].every((key) => same(partOf(before, key), partOf(after, key)))) continue;
                const shown = partOf(after, displayField) || after['title'] || id;
                const copy: Draft = { id, [displayField]: shown };
                for (const key of syncFields) if (partOf(after, key) !== undefined) copy[key] = partOf(after, key);
                Object.assign(copy, { _refCollection: type, _refId: id, _refDisplayValue: copy[displayField] });
                for (const entries of [draftsOf(other.slug), publishedOf(other.slug)]) {
                    const { docs } = await entries.where(`customFields.${field.key}`, field.type === 'checkbox' ? 'array-contains' : '==', id).get();
                    const at = `customFields._ref_${field.key}`;
                    await updateAll(docs, (data) => {
                        const stored = data['customFields']?.[`_ref_${field.key}`];
                        return { [at]: field.type === 'checkbox' ? (Array.isArray(stored) ? stored : []).map((one: Draft) => (one?.['id'] === id ? copy : one)) : copy };
                    });
                }
            }
        }
    } catch (error) {
        logger.error(`mcp: the copies other entries keep of ${type}/${id} could not all be refreshed`, error);
    }
}

/** For the review state, which is not part of an entry's words: the draft's own time stays. */
export async function setReview(type: string, id: string, version: string, review: Draft | null, uid: string): Promise<Draft> {
    const ref = draftRef(type, id);
    return db.runTransaction(async (tx) => {
        const draft = (await tx.get(ref)).data() as Draft | undefined;
        requireChangeable(draft, version, uid);
        tx.update(ref, { review: review ?? FieldValue.delete() });
        return draft!;
    });
}
