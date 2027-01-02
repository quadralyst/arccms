/**
 * Whether the links an entry names as its sources open (docs/features/content.html#review).
 * It reads the addresses from the entry itself, so it is no way to have the server open any
 * address, and it opens none but public ones: not this machine, not a private network and not
 * the cloud's own addresses, on the first address and on each one it is sent on to.
 */
import { lookup as dnsLookup } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { consumeRateLimit } from '../../auth/accounts.js';
import { requirePublisher } from './approve.js';
import { draftOf } from './schedule.js';

const TIMEOUT_MS = 10_000;
const MOST_HOPS = 5;
export const MOST_LINKS = 40;
const AT_ONCE = 8;

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(net, bits, 'ipv6');

/** An address on the open internet. */
export function isPublicAddress(address: string): boolean {
    const family = isIP(address);
    return family !== 0 && !PRIVATE.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** `opens`; `gone` (no such page); `unsure` (it answers, but not to a check like this); `silent` (no answer); `not_public`. */
export type LinkState = 'opens' | 'gone' | 'unsure' | 'silent' | 'not_public';

/** Names are looked up by the connection itself, so what was checked is what is connected to. */
const publicLookup: typeof dnsLookup = ((host: string, options: object, done: (error: Error | null, address?: unknown, family?: number) => void) => {
    dnsLookup(host, { ...options, all: true }, (error, addresses) => {
        if (error) return done(error);
        if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return done(Object.assign(new Error('Not a public address'), { code: 'NOT_PUBLIC' }));
        if ((options as { all?: boolean }).all) done(null, addresses);
        else done(null, addresses[0].address, addresses[0].family);
    });
}) as never;

function head(url: URL, signal: AbortSignal): Promise<{ status: number; location?: string }> {
    return new Promise((resolve, reject) => {
        const request = (url.protocol === 'https:' ? https : http).request(url, {
            method: 'GET', lookup: publicLookup, signal,
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkCheck/1.0)', Accept: 'text/html,*/*' },
        }, (response) => {
            resolve({ status: response.statusCode ?? 0, location: response.headers.location });
            response.destroy();
        });
        request.on('error', reject);
        request.end();
    });
}

export async function linkState(address: string, open = head): Promise<LinkState> {
    let url: URL;
    // For the whole way, however often it is sent on.
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
        url = new URL(address);
        for (let hop = 0; hop <= MOST_HOPS; hop++) {
            const host = url.hostname.replace(/^\[|\]$/g, '');
            // A number is connected to without being looked up, so it is checked here.
            if (!/^https?:$/.test(url.protocol) || url.port || url.username || (isIP(host) && !isPublicAddress(host))) return 'not_public';
            const { status, location } = await open(url, signal);
            if (status >= 300 && status < 400 && location) {
                url = new URL(location, url);
                continue;
            }
            return status >= 200 && status < 300 ? 'opens' : status === 404 || status === 410 ? 'gone' : 'unsure';
        }
        return 'unsure';
    } catch (error) {
        return (error as { code?: string }).code === 'NOT_PUBLIC' ? 'not_public' : 'silent';
    }
}

/** The addresses an entry names: its sources, and what an assistant said each claim comes from. */
export function linksOf(draft: Record<string, any>): string[] {
    const named = [...(draft['references'] ?? []).map((one: any) => one?.url), ...(draft['review']?.claims ?? []).map((one: any) => one?.source)];
    return [...new Set(named.filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url.trim())).map((url) => url.trim()))].slice(0, MOST_LINKS);
}

export const checkEntryLinks = onCall({ timeoutSeconds: 120 }, async (request): Promise<{ links: { url: string; state: LinkState }[] }> => {
    const { uid } = await requirePublisher(request);
    const { type, id } = (request.data ?? {}) as { type?: unknown; id?: unknown };
    if (typeof type !== 'string' || typeof id !== 'string' || !type || !id || type.includes('/') || id.includes('/')) throw new HttpsError('invalid-argument', 'No entry was given.');
    await consumeRateLimit(`links_${uid}`, 30, 60 * 60 * 1000, 'You checked links many times just now. Try again in an hour.');
    const draft = (await draftOf(type, id).get()).data();
    if (!draft) throw new HttpsError('not-found', 'The entry is not there any more.');
    const urls = linksOf(draft);
    const links: { url: string; state: LinkState }[] = [];
    for (let from = 0; from < urls.length; from += AT_ONCE) links.push(...await Promise.all(urls.slice(from, from + AT_ONCE).map(async (url) => ({ url, state: await linkState(url) }))));
    return { links };
});
