/** Arc CMS's own tools (specs/mcp-server-spec.md, section 2), offered when the site has content. */
import { isFeatureOn } from '../feature-flags.js';
import { ARC_TOOLS } from './content/tools.js';
import type { ArcMcpTool } from './types.js';

export { ARC_TOOLS };

export const arcTools = (): readonly ArcMcpTool[] => (isFeatureOn('content') ? ARC_TOOLS : []);
