/**
 * The addresses an AI assistant connects to (docs/features/mcp.html), sent by
 * Firebase Hosting to the `mcp` function.
 *
 * They are not in firebase.json: a route to a function that was never deployed stops a
 * website deploy, and the function exists only when the app turns the `mcp` feature on. The
 * website deploy (scripts/arc-deploy.mjs) adds them to the config it uploads, ahead of the
 * rule that answers everything else with the app's page.
 */
import { enabledFeatures } from './arc-features.mjs';

/** The function's deployed name. */
export const MCP_FUNCTION = 'arccms-mcp';

const DISCOVERY = ['oauth-protected-resource', 'oauth-authorization-server', 'openid-configuration'];

/** What the function answers (functions/src/mcp/http.ts). An assistant may ask with a path after a discovery address. */
export const MCP_SOURCES = [
    '/mcp', '/mcp-sign-in/**',
    ...DISCOVERY.flatMap((name) => [`/.well-known/${name}`, `/.well-known/${name}/**`]),
];

/** Whether this app has the feature on. */
export async function mcpOn() {
    return [...(await enabledFeatures())].includes('mcp');
}

/**
 * A copy of a Firebase CLI config with the routes first in each Hosting block. They run in
 * the region the config's other functions do (renderFirebaseConfig in arc-configure.mjs).
 */
export function withMcpRoutes(config) {
    if (!config?.hosting) return config;
    const add = (hosting) => {
        const rewrites = hosting.rewrites ?? [];
        const region = rewrites.find((rewrite) => rewrite.function?.region)?.function.region;
        const target = { functionId: MCP_FUNCTION, ...(region ? { region } : {}) };
        return { ...hosting, rewrites: [...MCP_SOURCES.map((source) => ({ source, function: { ...target } })), ...structuredClone(rewrites)] };
    };
    const out = structuredClone(config);
    out.hosting = Array.isArray(out.hosting) ? out.hosting.map(add) : add(out.hosting);
    return out;
}
