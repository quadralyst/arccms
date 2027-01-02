/**
 * The app's own tools, from functions/src/custom/mcp.ts (docs/app/mcp-tools.html), checked
 * once as the functions load: a mistake stops the deploy, with every reason at once.
 */
import { z } from 'zod';
import { CUSTOM_MCP_INSTRUCTIONS, CUSTOM_MCP_TOOLS } from '../custom/mcp.js';
import { ARC_TOOLS } from './arc-tools.js';
import type { ArcMcpTool } from './types.js';

const NAME = /^[a-z][a-z0-9_]{0,59}$/;
/** The names Arc CMS's own tools have or will have, so an app's tool never meets one later. */
const ARC_NAMES = new Set([
    ...ARC_TOOLS.map((tool) => tool.name),
    'get_writing_guide', 'find_entries', 'get_entry', 'create_draft', 'update_draft', 'find_images', 'submit_for_review',
]);

/** What is wrong with an app's tools, one line each. */
export function toolProblems(tools: unknown): string[] {
    if (!Array.isArray(tools)) return ['CUSTOM_MCP_TOOLS must be a list of tools'];
    const seen = new Set<string>();
    return tools.flatMap((tool: Partial<ArcMcpTool> | undefined, index) => {
        const name = typeof tool?.name === 'string' ? tool.name : '';
        const at = name ? `"${name}"` : `tool ${index + 1}`;
        const problems: string[] = [];
        if (!NAME.test(name)) problems.push(`${at} needs a name of lower case letters, digits and _, starting with a letter`);
        else if (ARC_NAMES.has(name)) problems.push(`${at} is the name of one of Arc CMS's own tools`);
        else if (seen.has(name)) problems.push(`${at} is the name of two tools`);
        seen.add(name);
        for (const key of ['title', 'description'] as const) {
            if (typeof tool?.[key] !== 'string' || !tool[key].trim()) problems.push(`${at} has no ${key}`);
        }
        if (typeof tool?.changes !== 'boolean') problems.push(`${at} does not say whether it changes anything (changes: true or false)`);
        if (typeof tool?.run !== 'function') problems.push(`${at} has no run function`);
        const fields = tool?.input === undefined ? [] : Object.entries(tool.input ?? { input: null });
        for (const [field, type] of fields) {
            if (!(type instanceof z.ZodType)) problems.push(`${at}: the input "${field}" is not a z type`);
        }
        return problems;
    });
}

const problems = toolProblems(CUSTOM_MCP_TOOLS);
if (problems.length) throw new Error(`functions/src/custom/mcp.ts:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);

export const APP_TOOLS: readonly ArcMcpTool[] = CUSTOM_MCP_TOOLS;
export const APP_INSTRUCTIONS = String(CUSTOM_MCP_INSTRUCTIONS ?? '').trim();
