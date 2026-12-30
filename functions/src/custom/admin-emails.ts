/**
 * The emails admins get about signups, payments and feedback (docs/app/admin-emails.html).
 * Arc CMS ships this empty and never edits it again: until the app answers here, Arc CMS
 * sends its own short email with each admin alert.
 */
import type { AdminEmailHooks } from '../app-kit/index.js';

export const ADMIN_EMAIL_HOOKS: AdminEmailHooks = {};
