/**
 * The address assistants are given (specs/mcp-server-spec.md, MC-D6, MC-D7).
 *
 * A site answers on its own domain and on its Hosting address, and what the sign-in answers
 * say must match the one the admin typed. So the host a request came in on is used when it is
 * one of the site's, and never otherwise: anyone can send any host name.
 */
import { logger } from 'firebase-functions/v2';
import { ARC_FUNCTION_GROUP } from '../function-names.js';
import { arcFunctionsRegion, arcHostingEnabled, arcHostingOrigin, arcHostingSite } from '../arc-config.js';
import { siteLink } from '../email-core/adminAlerts.js';
import { getSiteConfig } from '../shared/site-settings.js';

const originOf = (address: string): string => {
    try {
        const url = new URL(address);
        return url.protocol === 'https:' ? url.origin : '';
    } catch {
        return '';
    }
};

/** With and without `www.`: both usually open the same site. */
function bothWays(origin: string): string[] {
    const { hostname } = new URL(origin);
    return [origin, `https://${hostname.startsWith('www.') ? hostname.slice(4) : `www.${hostname}`}`];
}

const KEPT_MS = 5 * 60 * 1000;
let kept: { origins: string[]; until: number } | null = null;

/** Kept for five minutes, as the site's settings are: every call asks, a stranger's too. */
async function siteOrigins(): Promise<string[]> {
    if (!kept || kept.until < Date.now()) kept = { origins: await readOrigins(), until: Date.now() + KEPT_MS };
    return kept.origins;
}

/** The site's own pages, the address in Settings first. Empty when none is known. */
async function readOrigins(): Promise<string[]> {
    const [emailAddress, { baseUrl }] = await Promise.all([siteLink('/'), getSiteConfig()]);
    const site = arcHostingSite();
    return [...new Set([
        ...[originOf(emailAddress), originOf(baseUrl)].filter(Boolean).flatMap(bothWays),
        ...(site ? [arcHostingOrigin(), `https://${site}.firebaseapp.com`] : []),
    ])];
}

let functionOrigin: Promise<string> | null = null;

/** The function's own address, for an install that publishes no website: its root can answer every path. */
function ownAddress(): Promise<string> {
    functionOrigin ??= fetch('http://metadata.google.internal/computeMetadata/v1/project/numeric-project-id', {
        headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(3000),
    }).then(async (answer) => {
        if (!answer.ok) throw new Error(`metadata answered ${answer.status}`);
        return `https://${ARC_FUNCTION_GROUP}-mcp-${(await answer.text()).trim()}.${arcFunctionsRegion()}.run.app`;
    }).catch((err) => {
        logger.error('mcp: the function\'s own address is not known', err);
        functionOrigin = null;
        return '';
    });
    return functionOrigin;
}

export interface Home {
    /** What the sign-in says it is, and where `/mcp` is. No slash at the end. */
    origin: string;
    /** Where Arc CMS's own pages are, for the one that asks the admin. */
    pages: string;
}

/** Where this install's assistants connect, for a request or a page on `asked` (an origin or a host name). */
export async function homeFor(asked: string | undefined): Promise<Home> {
    const sites = await siteOrigins();
    const wanted = asked ? originOf(asked.includes('://') ? asked : `https://${asked}`) : '';
    if (arcHostingEnabled()) {
        const origin = wanted && sites.includes(wanted) ? wanted : sites[0] ?? '';
        return { origin, pages: origin };
    }
    return { origin: await ownAddress(), pages: wanted && sites.includes(wanted) ? wanted : sites[0] ?? '' };
}

/** For tests. */
export function forgetAddresses(): void {
    functionOrigin = null;
    kept = null;
}
