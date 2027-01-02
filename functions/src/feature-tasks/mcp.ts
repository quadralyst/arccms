/**
 * The mcp feature's scheduled task (scheduled/tasks.ts). Run only when the app has the
 * feature: functions/src/feature-tasks.gen.ts lists this file.
 */
import { purgeAssistantKeys } from '../mcp/cleanup.js';
import type { ArcTask } from '../scheduled/tasks.js';

export const TASKS: readonly ArcTask[] = [
    { name: 'purgeAssistantKeys', when: { daily: '03:55' }, run: () => purgeAssistantKeys() },
];
