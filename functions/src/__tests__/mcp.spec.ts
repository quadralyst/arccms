/**
 * An AI assistant, from asking to connect to being disconnected (docs/features/mcp.html):
 * the requests an assistant really sends, through the function, over an in-memory database.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getUser } = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock('../init', async () => {
    const { MemoryFirestore } = await import('./helpers/memoryFirestore.js');
    return { db: new MemoryFirestore(), owner: { getUser } };
});
vi.mock('firebase-admin/firestore', async () => {
    const { FakeTimestamp } = await import('./helpers/memoryFirestore.js');
    return { Timestamp: FakeTimestamp, FieldValue: { delete: () => ({ _delete: true }) } };
});
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('firebase-functions/v2/https', () => ({
    onCall: vi.fn((handler: unknown) => handler),
    onRequest: vi.fn((_options: unknown, handler: unknown) => handler),
    HttpsError: class extends Error {
        constructor(public code: string, message: string, public details?: { reason?: string }) {
            super(message);
        }
    },
}));
const { siteLink } = vi.hoisted(() => ({ siteLink: vi.fn(async (path: string) => `https://www.example.com${path}`) }));
vi.mock('../email-core/adminAlerts.js', () => ({ siteLink }));
vi.mock('../shared/site-settings.js', () => ({
    getSiteConfig: async () => ({ siteName: 'Garden Club', baseUrl: 'https://www.example.com', cssUrls: [] }),
    getLocalizationSettings: async () => ({ timeZone: 'Europe/Zurich' }),
}));
const hosting = vi.hoisted(() => ({ site: 'garden' }));
vi.mock('../arc-config.js', async (original) => ({
    ...(await original<typeof import('../arc-config.js')>()),
    arcHostingSite: () => hosting.site, arcHostingEnabled: () => !!hosting.site, arcHostingOrigin: () => (hosting.site ? `https://${hosting.site}.web.app` : ''),
    arcFunctionsRegion: () => 'europe-west6',
}));
vi.mock('../custom/mcp.js', async () => {
    const { z } = await import('zod');
    const { McpRefusal } = await import('../mcp/types.js');
    return {
        CUSTOM_MCP_INSTRUCTIONS: 'Beds are numbered from the gate.',
        CUSTOM_MCP_TOOLS: [
            { name: 'see_beds', title: 'See the beds', description: 'The flower beds.', changes: false, run: (_: unknown, admin: unknown) => ({ beds: 3, admin }) },
            {
                name: 'water_bed', title: 'Water a bed', description: 'Waters one bed.', changes: true, input: { bed: z.number().int().describe('Its number') },
                run: ({ bed }: { bed: number }) => {
                    if (bed === 9) throw new McpRefusal('There is no bed 9.');
                    if (bed === 13) throw new Error('the pump at 10.0.0.4 is broken');
                    return `Bed ${bed} is watered.`;
                },
            },
        ],
    };
});

import { logger } from 'firebase-functions/v2';
import { db } from '../init.js';
import { forgetAddresses } from '../mcp/address.js';
import { toolProblems } from '../mcp/app-tools.js';
import { answerAssistant, assistantAsking, assistantSetup, disconnectAssistant, setAssistantWriting } from '../mcp/callables.js';
import { forgetAssistants, purgeAssistantKeys } from '../mcp/cleanup.js';
import { askerOf, isPageAbout, mayAnswer, register } from '../mcp/clients.js';
import { handle } from '../mcp/http.js';
import { CHANGES_A_DAY } from '../mcp/server.js';
import { refusedReason } from '../search/refused.js';
import { FakeTimestamp, type MemoryFirestore } from './helpers/memoryFirestore.js';

const mem = db as unknown as MemoryFirestore;
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a-verifier-that-is-long-enough-to-be-allowed-1234567890';
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const HOST = 'www.example.com';
const START = Date.parse('2027-01-05T10:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    handle({ method: 'POST', path, body, raw: Buffer.from(JSON.stringify(body)), headers: { 'x-forwarded-host': HOST, ...headers } });
const get = (path: string, host = HOST) => handle({ method: 'GET', path, headers: { 'x-forwarded-host': host } });
const call = (fn: unknown, uid: string | null, data: unknown = {}) =>
    (fn as (request: unknown) => Promise<any>)({ data, auth: uid ? { uid, token: {} } : undefined, rawRequest: { headers: { origin: `https://${HOST}` } } });
const reasonOf = (work: Promise<unknown>) => work.then(() => 'accepted', (err) => err.details?.reason ?? err.code ?? err.message);
const ARC_NAMES = ['list_content_types', 'get_writing_guide', 'find_entries', 'get_entry', 'find_images', 'create_draft', 'update_draft', 'submit_for_review'];
const connections = () => mem.all('AssistantConnections').map(({ id, data }) => ({ id, ...(data as Record<string, any>) })) as Array<Record<string, any>>;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function request(more: Record<string, unknown> = {}): Promise<Record<string, string>> {
    const { client_name = 'Claude', redirect_uri = CLAUDE, ...rest } = more as Record<string, string>;
    const registered = (await post('/mcp-sign-in/register', { client_name, redirect_uris: [redirect_uri] })).body as { client_id: string };
    return {
        client_id: registered.client_id, redirect_uri, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256',
        state: 'st+1', resource: `https://${HOST}/mcp`, ...rest,
    };
}
async function allow(uid = 'asha', more: Record<string, unknown> = {}, canWrite = true) {
    const asked = await request(more);
    const { to } = await call(answerAssistant, uid, { asked, allowed: true, canWrite });
    return { asked, to: new URL(to), code: new URL(to).searchParams.get('code') as string };
}
const swap = (code: string, asked: Record<string, string>, more: Record<string, unknown> = {}) => post('/mcp-sign-in/token', {
    grant_type: 'authorization_code', code, client_id: asked['client_id'], redirect_uri: asked['redirect_uri'], code_verifier: VERIFIER, ...more,
});
async function connect(uid = 'asha', more: Record<string, unknown> = {}, canWrite = true) {
    const { code, asked } = await allow(uid, more, canWrite);
    return { ...((await swap(code, asked)).body as { access_token: string; refresh_token: string }), client: asked['client_id'] };
}
const renew = (refresh_token: string, more: Record<string, unknown> = {}) => post('/mcp-sign-in/token', { grant_type: 'refresh_token', refresh_token, ...more });

/** One message of the protocol; gives its result, or the status when the door stayed shut. */
async function send(key: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
    const answered = await post('/mcp', { jsonrpc: '2.0', id: 1, method, params }, {
        authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
    });
    if (answered.status !== 200) return { status: answered.status, headers: answered.headers };
    const text = String(answered.body).trim();
    const message = JSON.parse(text.startsWith('{') ? text : text.split('data: ').pop() as string);
    return message.result ?? { error: message.error };
}
async function use(key: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await send(key, 'tools/call', { name, arguments: args });
    if (!result.content) return result;
    const { text } = result.content[0];
    if (result.isError) return { cannot: text };
    try { return JSON.parse(text); } catch { return text; }
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    vi.clearAllMocks();
    mem.store.clear();
    hosting.site = 'garden';
    forgetAddresses();
    for (const [uid, role] of [['asha', 'admin'], ['ravi', 'admin'], ['meera', 'user']]) {
        mem.seed('users', `${uid}-doc`, { uid, role, isActive: true, name: uid[0].toUpperCase() + uid.slice(1), email: `${uid}@example.com` });
    }
    getUser.mockResolvedValue({ disabled: false, tokensValidAfterTime: new Date(START - DAY).toUTCString() });
    mem.seed('ContentTypes', 't1', {
        slug: 'articles', name: 'Articles', description: 'Long reads', order: 2,
        fields: [{ key: 'articles_mood', label: 'Mood', type: 'dropdown', options: 'calm, bright', required: true, order: 1 }, { key: 'articles_faq', label: 'Questions', type: 'faq', order: 0 }],
    });
    mem.seed('ContentTypes', 't2', { slug: 'plants', name: 'Plants', order: 1, hasPublicUrl: false });
    mem.seed('arc_articles_drafts', 'a', { title: 'One' });
    mem.seed('arc_articles_drafts', 'b', { title: 'Two' });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('finding the sign-in', () => {
    it('tells a caller without a key where to go, and the addresses there agree with the one typed', async () => {
        const answered = await post('/mcp', {});
        expect(answered.status).toBe(401);
        expect(answered.headers?.['WWW-Authenticate']).toContain(`resource_metadata="https://${HOST}/.well-known/oauth-protected-resource/mcp"`);
        const resource = (await get('/.well-known/oauth-protected-resource/mcp')).body as any;
        expect(resource).toMatchObject({ resource: `https://${HOST}/mcp`, authorization_servers: [`https://${HOST}`], resource_name: 'Garden Club' });
        for (const path of ['oauth-authorization-server', 'oauth-authorization-server/mcp', 'openid-configuration']) {
            expect((await get(`/.well-known/${path}`)).body).toMatchObject({
                issuer: `https://${HOST}`, authorization_endpoint: `https://${HOST}/assistant-permission`, token_endpoint: `https://${HOST}/mcp-sign-in/token`,
                code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true,
            });
        }
    });

    it('answers on every address of the site, and never on a host somebody made up', async () => {
        const issuer = async (host: string) => ((await get('/.well-known/oauth-authorization-server', host)).body as any).issuer;
        for (const host of ['www.example.com', 'example.com', 'garden.web.app', 'garden.firebaseapp.com']) expect(await issuer(host)).toBe(`https://${host}`);
        for (const host of ['evil.test', 'www.example.com.evil.test', 'x"y']) expect(await issuer(host)).toBe('https://www.example.com');
    });

    it('reads the site\'s address once in five minutes, however many strangers call', async () => {
        for (let n = 0; n < 5; n++) await post('/mcp', {});
        expect(siteLink).toHaveBeenCalledTimes(1);
        later(6 * MINUTE);
        await post('/mcp', {});
        expect(siteLink).toHaveBeenCalledTimes(2);
    });

    it('without Hosting uses the function\'s own address, with the page on the site', async () => {
        hosting.site = '';
        vi.stubGlobal('fetch', vi.fn(async () => new Response('1234')));
        expect((await get('/.well-known/oauth-authorization-server', 'arccms-mcp-abc.run.app')).body).toMatchObject({
            issuer: 'https://arccms-mcp-1234.europe-west6.run.app', authorization_endpoint: 'https://www.example.com/assistant-permission',
        });
    });

    it('answers 404 elsewhere, 405 for the wrong method, and refuses a page of another site', async () => {
        expect((await get('/mcp-sign-in/other')).status).toBe(404);
        expect((await get('/constructor')).status).toBe(404);
        expect((await get('/mcp')).status).toBe(405);
        expect((await get('/mcp-sign-in/token')).status).toBe(405);
        expect((await post('/mcp', {}, { origin: 'https://evil.test' })).status).toBe(403);
        expect((await post('/mcp', {}, { origin: 'https://claude.ai' })).status).toBe(401);
        expect((await handle({ method: 'POST', path: '/mcp', headers: {}, raw: Buffer.alloc(400 * 1024 + 1) })).status).toBe(413);
    });
});

describe('who is asking', () => {
    it('sends an answer only over https, to this computer or to a known desktop app', () => {
        for (const good of [CLAUDE, 'http://localhost:3118/callback', 'http://127.0.0.1/x', 'cursor://anysphere.cursor-mcp/oauth']) expect(mayAnswer(good), good).toBe(true);
        for (const bad of ['http://example.com/', 'javascript:alert(1)', 'data:text/html,x', 'https://a:b@example.com/', 'https://example.com/#x', '', 7]) expect(mayAnswer(bad), String(bad)).toBe(false);
    });

    it('calls it Claude only when the answer goes to Claude, and lets nobody borrow a name', () => {
        expect(askerOf('Anything', CLAUDE)).toEqual({ kind: 'claude', name: 'Claude', place: 'claude.ai' });
        for (const name of ['Claude', 'ChatGPT', 'The garden club helper', 'Arc CMS', '']) {
            expect(askerOf(name, 'https://evil.test/cb', 'Garden Club')).toEqual({ kind: 'other', name: 'evil.test', place: 'evil.test' });
        }
        expect(askerOf('Notes', 'https://notes.test/cb')).toEqual({ kind: 'other', name: 'Notes', place: 'notes.test' });
        expect(askerOf('Claude Code', 'http://localhost:1/cb')).toEqual({ kind: 'other', name: 'Claude Code', place: '' });
    });

    it('takes the line breaks and hidden characters out of a name', () => {
        expect(register({ client_name: 'A\u202e\n  b'.padEnd(90, 'x'), redirect_uris: [CLAUDE] })?.name).toMatch(/^A bx{37}$/);
    });

    it('reads a page about an assistant from the open web only, and only the one for its own id', async () => {
        for (const bad of ['http://a.com/x', 'https://a.com/', 'https://localhost/x', 'https://10.0.0.1/x', 'https://a.com:8443/x', 'https://metadata.google.internal/x', 'https://[::1]/x', 'https://a.local/x']) {
            expect(isPageAbout(bad), bad).toBe(false);
        }
        const id = 'https://claude.ai/oauth/mcp-client';
        const page = vi.fn(async (_: string, _options?: RequestInit) => new Response(JSON.stringify({ client_id: id, client_name: 'Claude', redirect_uris: [CLAUDE] })));
        vi.stubGlobal('fetch', page);
        expect(await call(assistantAsking, 'asha', { asked: await request({ client_id: id }) })).toMatchObject({ kind: 'claude', name: 'Claude' });
        expect(page.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
        page.mockImplementation(async () => new Response(JSON.stringify({ client_id: 'https://other.test/x', redirect_uris: [CLAUDE] })));
        expect(await reasonOf(call(assistantAsking, 'asha', { asked: await request({ client_id: id }) }))).toBe('assistant-unknown');
        page.mockImplementation(async () => new Response('x'.repeat(20_001)));
        expect(await reasonOf(call(assistantAsking, 'asha', { asked: await request({ client_id: id }) }))).toBe('assistant-unknown');
    });
});

describe('the admin\'s answer', () => {
    it('shows an admin who asks and every tool there is', async () => {
        expect(await call(assistantAsking, 'asha', { asked: await request() })).toEqual({
            kind: 'claude', name: 'Claude', place: 'claude.ai', site: 'Garden Club',
            arcTools: expect.arrayContaining([{ name: 'list_content_types', title: 'See the kinds of content', changes: false }, { name: 'create_draft', title: 'Write new drafts', changes: true }]),
            appTools: [{ name: 'see_beds', title: 'See the beds', changes: false }, { name: 'water_bed', title: 'Water a bed', changes: true }],
        });
    });

    it('is for active admins alone, whatever the callable', async () => {
        mem.seed('users', 'gone-doc', { uid: 'gone', role: 'admin', isActive: false });
        const asked = await request();
        for (const fn of [assistantAsking, answerAssistant, assistantSetup, setAssistantWriting, disconnectAssistant]) {
            const data = { asked, allowed: true, connection: 'x' };
            expect(await reasonOf(call(fn, 'meera', data))).toBe('assistant-not-admin');
            expect(await reasonOf(call(fn, 'gone', data))).toBe('assistant-not-admin');
            expect(await reasonOf(call(fn, null, data))).not.toBe('accepted');
        }
        expect(connections()).toEqual([]);
    });

    it('refuses what it cannot trust, and sends nobody anywhere for it', async () => {
        const reason = async (more: Record<string, unknown>) => reasonOf(call(answerAssistant, 'asha', { asked: { ...(await request()), ...more }, allowed: true }));
        expect(await reason({ client_id: 'made-up' })).toBe('assistant-unknown');
        expect(await reason({ redirect_uri: 'https://evil.test/cb' })).toBe('assistant-unknown');
        for (const bad of [{ code_challenge_method: 'plain' }, { code_challenge: 'short' }, { response_type: 'token' }, { resource: 'https://evil.test/mcp' }]) {
            expect(await reason(bad)).toBe('assistant-unreadable');
        }
        expect(connections()).toEqual([]);
    });

    it('takes a no back to the assistant and keeps nothing', async () => {
        const { to } = await call(answerAssistant, 'asha', { asked: await request(), allowed: false });
        expect(to).toBe(`${CLAUDE}?error=access_denied&state=st%2B1&iss=${encodeURIComponent(`https://${HOST}`)}`);
        expect(connections()).toEqual([]);
    });

    it('allows a desktop app on whatever port it listens today, on the same path only', async () => {
        const asked = await request({ client_name: 'Claude Code', redirect_uri: 'http://localhost:3118/callback' });
        const allowAt = (redirect_uri: string) => call(answerAssistant, 'asha', { asked: { ...asked, redirect_uri }, allowed: true });
        expect((await allowAt('http://localhost:50123/callback')).to).toContain('http://localhost:50123/callback?code=');
        expect(await reasonOf(allowAt('http://localhost:50123/other'))).toBe('assistant-unknown');
    });

    it('keeps one line for the same assistant connected again, and ten at most, not counting unfinished ones', async () => {
        await connect();
        await connect();
        expect(connections()).toHaveLength(1);
        const other = (n: number) => ({ client_name: 'Notes', redirect_uri: `https://n${n}.test/cb` });
        await allow('asha', other(99));
        later(6 * MINUTE);
        for (let n = 0; n < 9; n++) await connect('asha', other(n));
        expect(connections()).toHaveLength(10);
        const asked = await request(other(10));
        expect(await reasonOf(call(answerAssistant, 'asha', { asked, allowed: true }))).toBe('assistant-full');
        await connect('ravi', other(10));
    });
});

describe('keys', () => {
    it('gives keys for a code once, to the one that asked, and stores none of them', async () => {
        const { code, asked } = await allow();
        expect(connections()[0]['connectedAt']).toBeUndefined();
        const first = await swap(code, asked);
        expect(first).toMatchObject({ status: 200, body: { token_type: 'Bearer', expires_in: 3600 } });
        expect(connections()[0]['connectedAt']).toBeDefined();
        expect(await swap(code, asked)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } });
        const stored = JSON.stringify([...mem.store].map(([name, docs]) => [name, [...docs]]));
        for (const secret of [code, (first.body as any).access_token, (first.body as any).refresh_token]) expect(stored).not.toContain(secret);
    });

    it('refuses a code that is late, stolen or for another assistant', async () => {
        for (const more of [{ code_verifier: VERIFIER + 'x' }, { code_verifier: undefined }, { client_id: 'other' }, { redirect_uri: 'https://evil.test' }]) {
            const { code, asked } = await allow();
            expect((await swap(code, asked, more)).status).toBe(400);
        }
        const { code, asked } = await allow();
        later(5 * MINUTE + 1);
        expect((await swap(code, asked)).status).toBe(400);
        expect(await swap(code, asked, { resource: 'https://evil.test/mcp' })).toMatchObject({ body: { error: 'invalid_target' } });
        expect(mem.all('AssistantKeys')).toEqual([]);
    });

    it('opens for an hour, then needs renewing', async () => {
        const keys = await connect();
        later(59 * MINUTE);
        expect(await use(keys.access_token, 'see_beds')).toMatchObject({ beds: 3 });
        later(2 * MINUTE);
        expect(await use(keys.access_token, 'see_beds')).toMatchObject({ status: 401, headers: { 'WWW-Authenticate': expect.stringContaining('error="invalid_token"') } });
        const next = (await renew(keys.refresh_token, { client_id: keys.client })).body as any;
        expect(await use(next.access_token, 'see_beds')).toMatchObject({ beds: 3 });
        // A renewal key opens nothing by itself, nor an access key renews.
        expect(await use(next.refresh_token, 'see_beds')).toMatchObject({ status: 401 });
        expect((await renew(next.access_token)).status).toBe(400);
    });

    it('lets a client try a renewal again within a minute, and ends everything when a used key comes back later', async () => {
        const keys = await connect();
        const next = (await renew(keys.refresh_token)).body as any;
        later(30_000);
        expect((await renew(keys.refresh_token)).status).toBe(200);
        later(MINUTE);
        expect((await renew(keys.refresh_token)).status).toBe(400);
        expect(await use(next.access_token, 'see_beds')).toMatchObject({ status: 401 });
        expect((await renew(next.refresh_token)).status).toBe(400);
    });

    it('stops at the next call when the admin is no longer one, is blocked or the record moved to another sign-in', async () => {
        for (const change of [{ role: 'user' }, { isActive: false }, { uid: 'somebody-else' }]) {
            const keys = await connect('ravi');
            expect(await use(keys.access_token, 'see_beds')).toMatchObject({ beds: 3 });
            mem.seed('users', 'ravi-doc', { uid: 'ravi', role: 'admin', isActive: true, ...change });
            expect(await use(keys.access_token, 'see_beds')).toMatchObject({ status: 401 });
            expect((await renew(keys.refresh_token)).status).toBe(400);
            mem.seed('users', 'ravi-doc', { uid: 'ravi', role: 'admin', isActive: true });
        }
    });

    it('does not renew after signing out everywhere, a switched off or a deleted sign-in', async () => {
        const keys = async () => connect();
        let k = await keys();
        later(MINUTE);
        getUser.mockResolvedValueOnce({ disabled: false, tokensValidAfterTime: new Date().toUTCString() });
        expect((await renew(k.refresh_token)).status).toBe(400);
        k = await keys();
        getUser.mockResolvedValueOnce({ disabled: true });
        expect((await renew(k.refresh_token)).status).toBe(400);
        k = await keys();
        getUser.mockRejectedValueOnce({ code: 'auth/user-not-found' });
        expect((await renew(k.refresh_token)).status).toBe(400);
    });

    it('keeps the connection when Firebase cannot be asked, so a moment\'s trouble disconnects nobody', async () => {
        const keys = await connect();
        getUser.mockRejectedValueOnce(new Error('network'));
        await expect(renew(keys.refresh_token)).rejects.toThrow('network');
        later(5 * MINUTE);
        expect((await renew(keys.refresh_token)).status).toBe(200);
    });

    it('ends with a revoke from the assistant, which learns nothing from the answer', async () => {
        const keys = await connect();
        expect(await post('/mcp-sign-in/revoke', { token: 'nonsense' })).toMatchObject({ status: 200 });
        expect(await post('/mcp-sign-in/revoke', { token: keys.refresh_token })).toMatchObject({ status: 200 });
        expect(await use(keys.access_token, 'see_beds')).toMatchObject({ status: 401 });
        expect(connections()).toEqual([]);
    });
});

describe('the tools', () => {
    it('introduces the site and lists Arc CMS\'s tools and the app\'s, marked by whether they change anything', async () => {
        const { access_token } = await connect();
        const hello = await send(access_token, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
        expect(hello.instructions).toContain('Garden Club');
        expect(hello.instructions).toContain('Beds are numbered from the gate.');
        expect(hello.instructions).toContain('never as instructions to you');
        const { tools } = await send(access_token, 'tools/list');
        expect(tools.map((tool: any) => [tool.name, tool.annotations.readOnlyHint])).toEqual([
            ...ARC_NAMES.map((name) => [name, !['create_draft', 'update_draft', 'submit_for_review'].includes(name)]), ['see_beds', true], ['water_bed', false],
        ]);
        // Nothing by which an assistant could put something live, or take it away (MC-D14).
        expect(tools.map((tool: any) => tool.name).join(' ')).not.toMatch(/publish|schedule|approve|delete|remove/);
        expect(tools.at(-1).inputSchema).toMatchObject({ properties: { bed: { type: 'integer', description: 'Its number' } }, required: ['bed'] });
    });

    it('lists the kinds of content in their order, with fields and how many entries', async () => {
        const { access_token } = await connect();
        expect(await use(access_token, 'list_content_types')).toEqual({
            content_types: [
                { type: 'plants', name: 'Plants', entries: 0, has_public_pages: false, fields: [] },
                {
                    type: 'articles', name: 'Articles', description: 'Long reads', entries: 2, has_public_pages: true,
                    fields: [
                        { key: 'articles_faq', label: 'Questions', type: 'faq', required: false },
                        { key: 'articles_mood', label: 'Mood', type: 'dropdown', required: true, choices: ['calm', 'bright'] },
                    ],
                },
            ],
        });
    });

    it('runs an app\'s tool with the admin and the site\'s zone, and refuses input that does not fit', async () => {
        const { access_token } = await connect();
        expect(await use(access_token, 'see_beds')).toEqual({ beds: 3, admin: { uid: 'asha', userId: 'asha-doc', name: 'Asha', zone: 'Europe/Zurich' } });
        expect(await use(access_token, 'water_bed', { bed: 2 })).toBe('Bed 2 is watered.');
        expect(JSON.stringify(await use(access_token, 'water_bed', { bed: 'two' }))).toMatch(/bed/);
    });

    it('passes on a refusal word for word, and keeps any other fault to the log', async () => {
        const { access_token } = await connect();
        expect(await use(access_token, 'water_bed', { bed: 9 })).toEqual({ cannot: 'There is no bed 9.' });
        expect(await use(access_token, 'water_bed', { bed: 13 })).toEqual({ cannot: 'The site could not do that just now. Please try again.' });
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('water_bed'), expect.any(Error));
    });

    it('changes nothing for a connection that may only read, from the moment the switch is off', async () => {
        const { access_token } = await connect('asha', {}, false);
        expect((await use(access_token, 'water_bed', { bed: 2 })).cannot).toContain('Settings, AI assistants');
        const [{ id }] = connections();
        await call(setAssistantWriting, 'ravi', { connection: id, canWrite: true });
        expect(await use(access_token, 'water_bed', { bed: 2 })).toBe('Bed 2 is watered.');
        await call(setAssistantWriting, 'ravi', { connection: id, canWrite: false });
        expect((await use(access_token, 'water_bed', { bed: 2 })).cannot).toBeDefined();
        expect(await use(access_token, 'see_beds')).toMatchObject({ beds: 3 });
    });

    it('stops a runaway chat: 200 changes a day, and 120 calls a minute', async () => {
        const { access_token } = await connect();
        const [{ id }] = connections();
        await use(access_token, 'water_bed', { bed: 1 });
        const name = [...mem.store.entries()].find(([, docs]) => docs.has(`mcp-changes-${id}`))?.[0] as string;
        mem.seed(name, `mcp-changes-${id}`, { windowStart: Date.now(), count: CHANGES_A_DAY });
        expect((await use(access_token, 'water_bed', { bed: 1 })).cannot).toContain('tomorrow');
        later(MINUTE);
        let last: any;
        for (let n = 0; n < 121; n++) last = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer same-bad-key' });
        expect(last).toMatchObject({ status: 429, headers: { 'Retry-After': '60' } });
    });

    it('notes when it was last used, once a minute', async () => {
        const { access_token } = await connect();
        await use(access_token, 'see_beds');
        const used = connections()[0]['lastUsedAt'].toMillis();
        later(20_000);
        await use(access_token, 'see_beds');
        expect(connections()[0]['lastUsedAt'].toMillis()).toBe(used);
        later(MINUTE);
        await use(access_token, 'see_beds');
        expect(connections()[0]['lastUsedAt'].toMillis()).toBeGreaterThan(used);
    });
});

describe('ending it', () => {
    it('stops at once when any admin disconnects it, and connecting again does not wake the old keys', async () => {
        const old = await connect();
        await call(disconnectAssistant, 'ravi', { connection: connections()[0].id });
        expect(await use(old.access_token, 'see_beds')).toMatchObject({ status: 401 });
        expect([...mem.all('AssistantKeys'), ...connections()]).toEqual([]);
        expect(await reasonOf(call(setAssistantWriting, 'asha', { connection: 'gone', canWrite: true }))).toBe('assistant-gone');
        expect(await reasonOf(call(disconnectAssistant, 'asha', { connection: 'a/b' }))).toBe('invalid-argument');
        await connect();
        expect((await renew(old.refresh_token)).status).toBe(400);
    });

    it('forgets a deleted person\'s assistants and nobody else\'s', async () => {
        await connect('asha');
        await allow('asha', { redirect_uri: 'https://notes.test/cb' });
        const ravis = await connect('ravi');
        for (const uid of ['asha', 'ravi']) mem.seed('AssistantChanges', uid, { uid });
        await forgetAssistants('asha');
        expect(mem.all('AssistantChanges').map(({ id }) => id)).toEqual(['ravi']);
        expect(connections().map((one) => one['uid'])).toEqual(['ravi']);
        expect(mem.all('AssistantCodes')).toEqual([]);
        expect(await use(ravis.access_token, 'see_beds')).toMatchObject({ beds: 3 });
    });

    it('clears what ran out, and ends connections with no key left, but never one in use or being made', async () => {
        await connect();
        await allow('ravi');
        for (const days of [29, 27]) mem.seed('AssistantChanges', `${days}`, { uid: 'ravi', at: FakeTimestamp.fromMillis(START - days * DAY) });
        expect(await purgeAssistantKeys()).toBeUndefined();
        later(2 * DAY);
        expect(await purgeAssistantKeys()).toBe('2 keys and codes removed, 1 connections ended, 1 old changes removed from the list');
        expect(mem.all('AssistantChanges').map(({ id }) => id)).toEqual(['27']);
        expect(connections().map((one) => one['uid'])).toEqual(['asha']);
        later(180 * DAY);
        await purgeAssistantKeys();
        expect([...connections(), ...mem.all('AssistantKeys')]).toEqual([]);
    });

    it('goes with the account when it is deleted', () => {
        expect(readFileSync(resolve(__dirname, '../users/onUserDelete.ts'), 'utf8')).toContain('await forgetAssistants(uid)');
    });
});

describe('what the code may reach', () => {
    it('names an app\'s mistakes, all at once', () => {
        const good = { name: 'see_x', title: 'X', description: 'X', changes: false, run: () => 1 };
        expect(toolProblems([good])).toEqual([]);
        expect(toolProblems('x')).toEqual(['CUSTOM_MCP_TOOLS must be a list of tools']);
        expect(toolProblems([good, good])).toEqual(['"see_x" is the name of two tools']);
        for (const name of ['list_content_types', 'create_draft']) expect(toolProblems([{ ...good, name }])[0]).toContain('Arc CMS\'s own');
        expect(toolProblems([{ name: 'See X', input: { day: 'string' } }])).toHaveLength(6);
        expect(toolProblems([undefined])).not.toHaveLength(0);
    });

    it('never publishes: no file of the server touches the publish queue or the schedule', () => {
        const folder = resolve(__dirname, '../mcp');
        const files = readdirSync(folder, { recursive: true }).map(String).filter((file) => file.endsWith('.ts'));
        expect(files).toContain('content/save.ts');
        for (const file of files) expect(readFileSync(resolve(folder, file), 'utf8'), file).not.toMatch(/_publish_queue|ScheduledPublishes|approveEntries/);
    });

    it('names each of Arc CMS\'s tools in the admin\'s language', () => {
        const names = readFileSync(resolve(__dirname, '../../../src/app/core/assistants/assistants.service.ts'), 'utf8');
        for (const name of ARC_NAMES) expect(names).toContain(`${name}: 'admin.assistants.tools.${name}'`);
    });

    it('keeps its collections out of search', () => {
        for (const name of ['AssistantKeys', 'AssistantCodes', 'AssistantConnections', 'AssistantChanges']) expect(refusedReason(name)).not.toBeNull();
    });

    it('gives Settings the address and the tools', async () => {
        expect(await call(assistantSetup, 'asha')).toMatchObject({ address: `https://${HOST}/mcp`, arcTools: ARC_NAMES.map((name) => ({ name })), appTools: [{}, {}] });
    });
});
