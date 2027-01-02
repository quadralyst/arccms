/**
 * Which assistant is asking to connect (specs/mcp-server-spec.md, MC-D9).
 *
 * An assistant says who it is in one of two ways: it registers and is given an id, or its id
 * is the address of a page about itself. Neither proves anything. Where the answer is sent
 * does, so an assistant is called Claude only when the answer goes to Claude.
 */
import { logger } from 'firebase-functions/v2';

export interface Client {
    id: string;
    name: string;
    redirects: string[];
}

/** Who the permission page says is asking. */
export interface Asker {
    kind: 'claude' | 'other';
    name: string;
    /** Where the answer goes, such as `example.com`; '' for this same computer. */
    place: string;
}

const MAX_REDIRECTS = 5;
const MAX_ADDRESS = 400;
const MAX_NAME = 40;
/** Desktop apps that open by an address of their own. Named one by one: `javascript:` is an address too. */
const APP_SCHEMES = ['cursor:', 'vscode:', 'vscode-insiders:', 'windsurf:'];
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

function addressOf(value: unknown): URL | null {
    if (typeof value !== 'string' || !value || value.length > MAX_ADDRESS) return null;
    try {
        return new URL(value);
    } catch {
        return null;
    }
}

/** Whether an answer may be sent there: a web page over https, this same computer, or a known desktop app. */
export function mayAnswer(value: unknown): value is string {
    const address = addressOf(value);
    if (!address || address.hash || address.username || address.password) return false;
    if (address.protocol === 'https:') return true;
    if (address.protocol === 'http:') return LOOPBACK.includes(address.hostname);
    return APP_SCHEMES.includes(address.protocol);
}

/** One line of ordinary characters: the name is drawn on the site's own page. */
const readName = (name: unknown): string =>
    String(typeof name === 'string' ? name : '').replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim().slice(0, MAX_NAME).trim();

/**
 * The id a registering assistant is given: what it said about itself, written down. Anyone
 * may register anything, so there is nothing to keep secret or to prove. Holding it in the
 * id means there is no list for a stranger to fill up.
 */
const REGISTERED = 'arc1.';

export function register(asked: unknown): Client | null {
    const { redirect_uris: given, client_name } = (asked ?? {}) as { redirect_uris?: unknown; client_name?: unknown };
    if (!Array.isArray(given) || !given.length || given.length > MAX_REDIRECTS || !given.every(mayAnswer)) return null;
    const name = readName(client_name);
    return { id: REGISTERED + Buffer.from(JSON.stringify([name, ...given])).toString('base64url'), name, redirects: given };
}

function readRegistered(id: string): Client | null {
    try {
        const [name, ...redirects] = JSON.parse(Buffer.from(id.slice(REGISTERED.length), 'base64url').toString('utf8'));
        const client = register({ client_name: name, redirect_uris: redirects });
        return client && { ...client, id };
    } catch {
        return null;
    }
}

const PAGE_WAIT_MS = 5000;
const PAGE_BYTES = 20_000;

/** Whether an id is the address of a page on the open web: this server must not be sent anywhere else. */
export function isPageAbout(id: string): boolean {
    const address = addressOf(id);
    return !!address && address.protocol === 'https:' && !address.port && !address.username && !address.password && !address.hash
        && address.pathname.length > 1 && /^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(address.hostname)
        && !/\.(local|internal|localhost|test|invalid|example)$/i.test(address.hostname);
}

async function readPage(id: string): Promise<Client | null> {
    try {
        const answer = await fetch(id, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(PAGE_WAIT_MS) });
        if (!answer.ok || !answer.body) return null;
        const parts: Uint8Array[] = [];
        let size = 0;
        for await (const part of answer.body as unknown as AsyncIterable<Uint8Array>) {
            size += part.length;
            if (size > PAGE_BYTES) return null;
            parts.push(part);
        }
        const about = JSON.parse(Buffer.concat(parts).toString('utf8'));
        // It has to say it is the page for this id, or one site could speak for another.
        if (!about || about.client_id !== id) return null;
        const client = register(about);
        return client && { ...client, id };
    } catch (err) {
        logger.warn(`mcp: no page about the assistant at ${new URL(id).host}`, err);
        return null;
    }
}

export async function findClient(id: unknown): Promise<Client | null> {
    if (typeof id !== 'string' || !id || id.length > 4000) return null;
    if (id.startsWith(REGISTERED)) return readRegistered(id);
    return isPageAbout(id) ? readPage(id) : null;
}

/** Whether an answer may go there for this assistant. On this same computer the port is chosen anew each time. */
export function answersAt(client: Client, redirect: unknown): redirect is string {
    if (!mayAnswer(redirect)) return false;
    if (client.redirects.includes(redirect)) return true;
    const asked = new URL(redirect);
    return asked.protocol === 'http:' && client.redirects.some((one) => {
        const known = new URL(one);
        return known.protocol === 'http:' && known.hostname === asked.hostname && known.pathname === asked.pathname && known.search === asked.search;
    });
}

const CLAUDE = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];
const KNOWN_NAMES = /claude|anthropic|chat\s*gpt|open\s*ai|gemini|copilot|arc\s*cms/i;

/** Who is asking, by where the answer goes. The name it gives itself counts only when it borrows nobody's. */
export function askerOf(name: string, redirect: string, siteName = ''): Asker {
    const address = new URL(redirect);
    if (CLAUDE.includes(redirect)) return { kind: 'claude', name: 'Claude', place: address.hostname };
    // On this same computer nothing can be checked, and only what the admin is running can ask.
    if (address.protocol !== 'https:') return { kind: 'other', name, place: '' };
    const site = siteName.trim().toLowerCase();
    const borrowed = KNOWN_NAMES.test(name) || (site.length > 2 && name.toLowerCase().includes(site));
    return { kind: 'other', name: name && !borrowed ? name : address.hostname, place: address.hostname };
}
