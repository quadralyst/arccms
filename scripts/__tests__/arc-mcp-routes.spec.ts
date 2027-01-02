// @vitest-environment node
/** The addresses AI assistants connect to, in the Hosting config a website deploy uploads. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { MCP_FUNCTION, MCP_SOURCES, withMcpRoutes } from '../arc-mcp-routes.mjs';
// @ts-expect-error: plain ESM script without type declarations
import { redirectProblems, writeWebsiteConfig } from '../arc-redirects.mjs';
// @ts-expect-error: plain ESM script without type declarations
import { renderFirebaseConfig } from '../arc-configure.mjs';

const root = resolve(__dirname, '../..');
const committed = JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8'));

describe('the addresses AI assistants connect to', () => {
    it('go to the function, ahead of the rule that answers everything with the app\'s page', () => {
        const { rewrites } = withMcpRoutes(committed).hosting;
        expect(rewrites.slice(0, MCP_SOURCES.length)).toEqual(MCP_SOURCES.map((source: string) => ({ source, function: { functionId: 'arccms-mcp' } })));
        expect(rewrites.slice(MCP_SOURCES.length)).toEqual(committed.hosting.rewrites);
        expect(rewrites.at(-1).source).toBe('**');
    });

    it('cover every address the function answers', () => {
        const http = readFileSync(join(root, 'functions/src/mcp/http.ts'), 'utf8');
        for (const name of ['oauth-protected-resource', 'oauth-authorization-server', 'openid-configuration']) {
            expect(http).toContain(name);
            expect(MCP_SOURCES).toEqual(expect.arrayContaining([`/.well-known/${name}`, `/.well-known/${name}/**`]));
        }
        for (const path of ['/mcp', '/mcp-sign-in/']) expect(http).toContain(path);
        expect(http).toContain('export const mcp = onRequest');
        expect(MCP_FUNCTION).toBe('arccms-mcp');
    });

    it('run where the site\'s other functions do', () => {
        const config = renderFirebaseConfig(committed, { databaseId: '(default)', functionsRegion: 'asia-south1' });
        const routes = withMcpRoutes(config).hosting.rewrites.filter((rule: any) => rule.function);
        expect(new Set(routes.map((rule: any) => rule.function.region))).toEqual(new Set(['asia-south1']));
    });

    it('are left out of firebase.json, and out of an install without Hosting', () => {
        expect(JSON.stringify(committed)).not.toContain(MCP_FUNCTION);
        expect(withMcpRoutes({ functions: [] })).toEqual({ functions: [] });
    });

    it('make a config of their own even when the app has no redirects or headers', () => {
        const dir = mkdtempSync(join(tmpdir(), 'arc-mcp-'));
        try {
            const path = writeWebsiteConfig('acme-dev', withMcpRoutes(committed), [], dir, [], true);
            expect(JSON.parse(readFileSync(path, 'utf8')).hosting.rewrites[0].source).toBe('/mcp');
            expect(writeWebsiteConfig('acme-dev', committed, [], dir, [], false)).toBeNull();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('cannot be taken by a redirect of the app\'s', () => {
        for (const source of ['/mcp', '/mcp-sign-in/**', '/.well-known/**', '/assistant-permission']) {
            expect(redirectProblems([{ source, destination: '/x', type: 301 }]).join(), source).toContain('Arc CMS needs for itself');
        }
        expect(redirectProblems([{ source: '/.well-known/change-password', destination: '/profile', type: 302 }])).toEqual([]);
    });
});
