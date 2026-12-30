/**
 * What an app changes about the emails admins get, in functions/src/custom/admin-emails.ts
 * (docs/app/admin-emails.html). Read when needed, so nothing that only imports the app kit
 * loads the app's file.
 */
import { logger } from 'firebase-functions/v2';

export interface AdminEmailHooks {
  /**
   * Admin alerts the app emails itself, such as `admin_new_signup`: Arc CMS rings the
   * bell for them and sends no email of its own.
   */
  ownEmails?: readonly string[];
  /**
   * Lines about the person who sent feedback, for the email admins get about it, such as
   * "Plan: yearly". Plain text. `userDocId` is the id of their record in `users`.
   */
  aboutSender?: (userDocId: string) => Promise<readonly string[]>;
}

/** The most lines an app adds to one email, and the most characters of each. */
export const ABOUT_LINES = 5;
const ABOUT_LENGTH = 200;

async function hooks(): Promise<AdminEmailHooks> {
  return (await import('../custom/admin-emails.js')).ADMIN_EMAIL_HOOKS ?? {};
}

/** Whether the app sends the email of this alert itself. */
export async function appEmailsAlert(type: string): Promise<boolean> {
  return (await hooks()).ownEmails?.includes(type) ?? false;
}

/** The app's lines about a sender. None when it has none to give, or fails: the email still goes. */
export async function aboutSender(userDocId: string): Promise<string[]> {
  if (!userDocId) return [];
  try {
    const lines = (await (await hooks()).aboutSender?.(userDocId)) ?? [];
    return lines
      .filter((text) => typeof text === 'string')
      .map((text) => text.trim().replace(/\s+/g, ' ').slice(0, ABOUT_LENGTH))
      .filter(Boolean)
      .slice(0, ABOUT_LINES);
  } catch (err) {
    logger.warn('admin-emails.ts: aboutSender failed', err);
    return [];
  }
}
