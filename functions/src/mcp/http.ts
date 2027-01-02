/**
 * The one address assistants talk to (specs/mcp-server-spec.md, MC-D4): `/mcp`, and the few
 * beside it that let them in. Firebase Hosting sends them here; the routes are added by
 * scripts/arc-mcp-routes.mjs when the app has the `mcp` feature.
 */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { getSiteConfig } from '../shared/site-settings.js';
import { homeFor } from './address.js';
import { enter, fingerprint } from './keys.js';
import { serverFor } from './server.js';
import { aboutResource, aboutSignIn, registerClient, revoke, SCOPE, token, type Answer } from './sign-in.js';

export interface Call {
    method: string;
    path: string;
    headers: Record<string, string | undefined>;
    body?: unknown;
    raw?: Buffer;
}

/** Where a page may call from. Assistants call from their servers, which name no page at all. */
const PAGES = ['https://claude.ai', 'https://claude.com'];
const mayCall = (origin: string) => PAGES.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

const LARGEST = 400 * 1024;
/** Calls a minute for one key, on one instance: a runaway chat stops here and not on the bill. */
const MOST_A_MINUTE = 120;
let minute = 0;
const calls = new Map<string, number>();

function tooMany(key: string): boolean {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
        minute = now;
        calls.clear();
    }
    const made = (calls.get(key) ?? 0) + 1;
    calls.set(key, made);
    return made > MOST_A_MINUTE;
}

const notThis = (allow: string): Answer => ({ status: 405, headers: { Allow: allow }, body: { error: 'method_not_allowed' } });
const notFound: Answer = { status: 404, body: { error: 'not_found' } };

/** What a caller without a good key is told, which is how it learns where to get one. */
const closed = (given: boolean, origin: string): Answer => ({
    status: 401,
    body: { error: given ? 'invalid_token' : 'unauthorized', error_description: 'Connect to this site first.' },
    headers: {
        'WWW-Authenticate': `Bearer ${given ? 'error="invalid_token", ' : ''}resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`,
    },
});

/** The host the request was made to: Hosting passes it on. Believed only when it is one of the site's (address.ts). */
const hostOf = (call: Call): string | undefined => (call.headers['x-forwarded-host'] ?? call.headers['host'])?.split(',')[0]?.trim();

async function talk(call: Call): Promise<Answer> {
    if (call.method !== 'POST') return notThis('POST');
    const { origin } = await homeFor(hostOf(call));
    const secret = /^Bearer (\S+)$/i.exec(call.headers['authorization'] ?? '')?.[1];
    if (!secret) return closed(false, origin);
    if (tooMany(fingerprint(secret))) return { status: 429, headers: { 'Retry-After': '60' }, body: { error: 'too_many_requests' } };
    const access = await enter(secret);
    if (!access) return closed(true, origin);

    const headers = new Headers();
    for (const [name, value] of Object.entries(call.headers)) {
        if (typeof value === 'string' && /^(content-type|accept|mcp-[\w-]+)$/.test(name)) headers.set(name, value);
    }
    const handler = createMcpHandler(() => serverFor(access), {
        // Nothing here is ever announced, so nobody is kept waiting on the line for it.
        maxSubscriptions: 0, keepAliveMs: 0, onerror: (err) => logger.warn('mcp: a message was not understood', err),
    });
    const answered = await handler.fetch(
        new Request(`${origin || 'https://localhost'}/mcp`, { method: 'POST', headers, body: call.raw ? new Uint8Array(call.raw) : undefined }),
        { parsedBody: call.body },
    );
    const type = answered.headers.get('content-type');
    return { status: answered.status, body: await answered.text(), headers: type ? { 'Content-Type': type } : {} };
}

const SIGN_IN: Record<string, (body: unknown) => Answer | Promise<Answer>> = {
    '/mcp-sign-in/register': registerClient, '/mcp-sign-in/token': token, '/mcp-sign-in/revoke': revoke,
};

export async function handle(call: Call): Promise<Answer> {
    const path = call.path.replace(/\/+$/, '');
    const origin = call.headers['origin'];
    if (origin && !mayCall(origin)) return { status: 403, body: { error: 'forbidden' } };
    if (call.method === 'OPTIONS') {
        return {
            status: 204,
            headers: {
                'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '3600',
                'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id',
            },
        };
    }
    if (call.raw && call.raw.length > LARGEST) return { status: 413, body: { error: 'too_large' } };
    if (path === '/mcp') return talk(call);

    const about = /^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/|$)/.exec(path)?.[1];
    if (about) {
        if (call.method !== 'GET') return notThis('GET');
        const home = await homeFor(hostOf(call));
        if (!home.origin) return notFound;
        return about === 'oauth-protected-resource' ? aboutResource(home, (await getSiteConfig()).siteName) : aboutSignIn(home);
    }
    const signIn = Object.hasOwn(SIGN_IN, path) ? SIGN_IN[path] : undefined;
    if (!signIn) return notFound;
    return call.method === 'POST' ? signIn(call.body) : notThis('POST');
}

export const mcp = onRequest({ timeoutSeconds: 60, memory: '512MiB', maxInstances: 10 }, async (request, response) => {
    let answered: Answer;
    try {
        answered = await handle({
            method: request.method, path: request.path, headers: request.headers as Call['headers'], body: request.body, raw: request.rawBody,
        });
    } catch (err) {
        logger.error(`mcp: could not answer ${request.path}`, err);
        answered = { status: 500, body: { error: 'server_error' } };
    }
    const { status, body, headers = {} } = answered;
    // Nobody in between keeps any of it: it holds keys, or the site's drafts.
    response.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    if (request.headers.origin && status !== 403) {
        response.set({ 'Access-Control-Allow-Origin': request.headers.origin, 'Access-Control-Expose-Headers': 'WWW-Authenticate', Vary: 'Origin' });
    }
    response.status(status);
    if (body === undefined) response.end();
    else if (typeof body === 'string') response.send(body);
    else response.json(body);
});
