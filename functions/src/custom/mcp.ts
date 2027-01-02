/**
 * The tools this app gives a connected AI assistant, such as Claude, beside Arc CMS's own
 * (docs/app/mcp-tools.html). Arc CMS ships this empty and never edits it again. Used only
 * when the `mcp` feature is on.
 */
import type { ArcMcpTool } from '../app-kit/mcp.js';

/** What the assistant should know about this app before it uses the tools. */
export const CUSTOM_MCP_INSTRUCTIONS = '';

export const CUSTOM_MCP_TOOLS: ArcMcpTool[] = [];
