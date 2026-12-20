/**
 * The referrals feature's scheduled task (scheduled/tasks.ts). Run only when the app has the
 * feature: functions/src/feature-tasks.gen.ts lists this file.
 */
import { settleReferralRewards } from '../referrals/task.js';
import type { ArcTask } from '../scheduled/tasks.js';

export const TASKS: readonly ArcTask[] = [
    { name: 'settleReferralRewards', when: { every: 15 }, run: () => settleReferralRewards() },
];
