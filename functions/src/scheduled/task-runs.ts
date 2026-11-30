/**
 * Each scheduled task's next run, stored (specs/usernames-terms-dark-spec.md, S-D1, S-D3).
 *
 * One document, `_system/task_runs`, holds `{ [task]: { next, when } }`: the start of the
 * minute the task is next due, and its timetable as a string, so a timetable changed in a
 * deploy is noticed. Every minute the scheduled function claims the tasks whose next run
 * has come, in a transaction that moves their next run on, then runs them:
 *
 * - a minute the scheduler missed is caught up once, by the next run (never once per missed slot);
 * - two runs of the same minute (a retried scheduler call) never start a task twice;
 * - a new task, or one whose timetable changed, first runs at its first slot from now,
 *   which may be this minute;
 * - a task no longer in the list loses its entry.
 *
 * If the document cannot be read or written, the tasks due by the clock alone run, as
 * before this file existed, and the failure is logged.
 */
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { getLocalizationSettings } from '../shared/site-settings.js';
import { siteTimeZone } from '../shared/time-zone.js';
import { dueTasks, nextRun, runTasks, type ArcTask, type ArcTimetable, type TaskOutcome } from './tasks.js';

export const TASK_RUNS_DOC = { collection: '_system', doc: 'task_runs' } as const;

/** One task's stored entry. */
export interface TaskRun {
    next: Timestamp;
    when: string;
}

/** A timetable as stored: its JSON, with the zone it reads when that is the site's. */
export function timetableKey(when: ArcTimetable, siteZone: string): string {
    const zone = (when as { zone?: string }).zone === 'site' ? `@${siteZone}` : '';
    return `${JSON.stringify(when)}${zone}`;
}

/**
 * Which tasks are due at `at`, and the entries to store, from the stored ones. Pure: the
 * transaction and the tests both use it.
 */
export function claimDue(
    tasks: readonly ArcTask[],
    stored: Record<string, Partial<TaskRun> | undefined>,
    at: Date,
    siteZone: string,
): { due: ArcTask[]; entries: Record<string, TaskRun>; changed: boolean } {
    const due: ArcTask[] = [];
    const entries: Record<string, TaskRun> = {};
    let changed = Object.keys(stored).some((name) => !tasks.some((t) => t.name === name));
    for (const task of tasks) {
        const key = timetableKey(task.when, siteZone);
        const entry = stored[task.name];
        const nextMs = entry?.next && typeof entry.next.toMillis === 'function' ? entry.next.toMillis() : NaN;
        let next = entry?.when === key && Number.isFinite(nextMs) ? nextMs : nextRun(task.when, at, { siteZone }).getTime();
        if (next <= at.getTime()) {
            due.push(task);
            next = nextRun(task.when, at, { after: true, siteZone }).getTime();
        }
        if (entry?.when !== key || nextMs !== next) changed = true;
        entries[task.name] = { next: Timestamp.fromMillis(next), when: key };
    }
    return { due, entries, changed };
}

/** The site's time zone, when a task reads it; UTC otherwise or when it cannot be read. */
async function readSiteZone(tasks: readonly ArcTask[]): Promise<string> {
    if (!tasks.some((t) => (t.when as { zone?: string }).zone === 'site')) return 'UTC';
    try {
        return siteTimeZone(await getLocalizationSettings());
    } catch {
        return 'UTC';
    }
}

/** Claim the tasks due at `at` from the stored next runs and run them. Never throws. */
export async function runScheduled(tasks: readonly ArcTask[], at: Date): Promise<TaskOutcome[]> {
    const siteZone = await readSiteZone(tasks);
    let due: ArcTask[];
    try {
        const ref = db.collection(TASK_RUNS_DOC.collection).doc(TASK_RUNS_DOC.doc);
        due = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const claimed = claimDue(tasks, (snap.data() ?? {}) as Record<string, Partial<TaskRun>>, at, siteZone);
            if (claimed.changed) tx.set(ref, claimed.entries);
            return claimed.due;
        });
    } catch (err) {
        logger.error('Scheduled tasks: the stored next runs could not be read or written; running the tasks due by the clock.', err);
        due = dueTasks(tasks, at, siteZone);
    }
    return runTasks(due);
}
