import { RouteMeta } from '@analogjs/router';
import { AssistantPermissionComponent } from './assistant-permission.component';

/** /assistant-permission: an AI assistant asks to connect (the `mcp` feature, docs/features/mcp.html). */
export const routeMeta: RouteMeta = {
    title: 'Connect an assistant',
    data: { titleKey: 'admin.titles.assistant_permission', fullScreen: true },
};

export default AssistantPermissionComponent;
