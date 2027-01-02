/**
 * The app kit for an AI assistant's tools (docs/app/mcp-tools.html): what
 * functions/src/custom/mcp.ts imports. Beside index.ts and not in it, so that only the
 * function assistants talk to loads the input checker.
 */
export { z } from 'zod';
export { McpRefusal, mcpTool } from '../mcp/types.js';
export type { ArcMcpTool, McpAdmin } from '../mcp/types.js';
