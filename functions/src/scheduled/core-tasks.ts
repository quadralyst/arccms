/**
 * The scheduled tasks every install has, whatever its features (scheduled/tasks.ts).
 * A feature's own tasks are in feature-tasks/<id>.ts.
 */
import { retryPendingEmails } from '../email-core/retryPendingEmails.js';
import { sendAdminDigest } from '../email-core/sendAdminDigest.js';
import { scheduledPurgeEmailLogs } from '../email-log/scheduledPurgeEmailLogs.js';
import { sendFeedbackSummaries } from '../feedback/feedbackEmail.js';
import { purgePrivateFileActivity } from '../private-files/activity.js';
import { purgeSmsDailyNumbers } from '../sms/smsDailyLimit.js';
import type { ArcTask } from './tasks.js';

export const CORE_TASKS: readonly ArcTask[] = [
    // Emails whose next attempt is due: a failed send, or one held back by the daily quota.
    { name: 'retryPendingEmails', when: { every: 5 }, run: retryPendingEmails },
    // One email for the feedback a person sent past the hourly cap; one query when there is none.
    { name: 'sendFeedbackSummaries', when: { every: 10 }, run: sendFeedbackSummaries },
    // Sends only in the hour the email settings choose, when the digest is on.
    { name: 'sendAdminDigest', when: { hourly: 0 }, run: sendAdminDigest },
    { name: 'scheduledPurgeEmailLogs', when: { daily: '02:00' }, run: scheduledPurgeEmailLogs },
    // The private files record keeps 365 days (specs/private-files-spec.md, PF-D10).
    { name: 'purgePrivateFileActivity', when: { daily: '03:45' }, run: purgePrivateFileActivity },
    // The per-number counts of an app's texts (smsDailyLimit.ts); one query when there are none.
    { name: 'purgeSmsDailyNumbers', when: { daily: '03:50' }, run: purgeSmsDailyNumbers },
];
