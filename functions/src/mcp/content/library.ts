/** The site's media library, for the pictures an assistant may use (specs/mcp-server-spec.md, MC-D27). */
import { db } from '../../init.js';
import { normalize } from '../../search/tokenizer.js';
import { McpRefusal } from '../types.js';

export interface LibraryImage {
    url: string;
    title: string;
    alt?: string;
    width?: number;
    height?: number;
}
interface Stored extends LibraryImage { owner: string; urls: string[]; words: string }

const KEPT_MS = 60_000;
/** The newest pictures looked through. A library is read whole, as its own search box does. */
const MOST = 3000;
let kept: { at: number; images: Stored[] } | null = null;

async function library(): Promise<Stored[]> {
    if (kept && Date.now() - kept.at < KEPT_MS) return kept.images;
    const { docs } = await db.collection('media').orderBy('uploadTime', 'desc').limit(MOST).get();
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const images = docs.map((doc) => doc.data()).filter((item) => text(item['downloadURL'])).map((item) => ({
        url: text(item['downloadURL']),
        title: text(item['title']) || text(item['name']),
        alt: text(item['alt']),
        width: item['width'] as number | undefined,
        height: item['height'] as number | undefined,
        owner: text(item['ownerUid']),
        urls: [item['downloadURL'], ...Object.values((item['variants'] ?? {}) as Record<string, { url?: unknown }>).map((size) => size?.url)].map(text).filter(Boolean),
        words: normalize([item['title'], item['notes'], item['alt'], item['name']].map(text).join(' ').replace(/[-_.]+/g, ' ')),
    }));
    kept = { at: Date.now(), images };
    return images;
}

/** The pictures this admin may use: with Private media per user on, not the ones somebody else uploaded. */
async function imagesFor(uid: string): Promise<Stored[]> {
    const [images, misc] = await Promise.all([library(), db.collection('Settings').doc('misc').get()]);
    return misc.data()?.['mediaPrivatePerUser'] === true ? images.filter(({ owner }) => !owner || owner === uid) : images;
}

/** Pictures with every word in their title, notes, alt text or file name, newest first. */
export async function findImages(query: string, uid: string): Promise<LibraryImage[]> {
    const words = normalize(query.replace(/[-_.]+/g, ' ')).split(/\s+/).filter(Boolean);
    return (await imagesFor(uid)).filter((image) => words.every((word) => image.words.includes(word)))
        .map(({ url, title, alt, width, height }) => ({ url, title, ...(alt ? { alt } : {}), ...(width && height ? { width, height } : {}) }));
}

/** Refuses a picture that is not in the library. What an entry has already may stay. */
export async function requireLibraryImages(urls: readonly string[], uid: string, stored: readonly string[] = []): Promise<void> {
    const asked = urls.filter((url) => url && !stored.includes(url));
    if (!asked.length) return;
    const known = new Set((await imagesFor(uid)).flatMap(({ urls: sizes }) => sizes));
    const unknown = asked.find((url) => !known.has(url));
    if (unknown) throw new McpRefusal(`The picture ${unknown.slice(0, 120)} is not in the site's media library. Use the url of one from find_images, or leave it out.`);
}

/** For tests. */
export function forgetLibrary(): void {
    kept = null;
}
