import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import {
  DEFAULT_VISIT_SCOPE, readVisitScope, scopeVisitDetails, trimVisitDetails,
  type SignupMethod, type VisitScopeChoice,
} from '../shared/visit-details.js';

/**
 * The visit that led to a new account (specs/visit-details-spec.md, VD-D13 to VD-D15):
 * what the browser sent as `visit`, trimmed and cut to the site's scope, with how the
 * person signed up and the server's time. One document under the record, so the Users
 * list stays light, the owner cannot edit it, and deleting the account (onUserDelete's
 * recursiveDelete) removes it. Admins read it (firestore.rules); no browser writes it.
 */
export const VISIT_DETAILS_COLLECTION = 'visit_details';
export const SIGNUP_VISIT_DOC = 'signup';

/** The fields only the server sets: a page that sends them has them replaced or dropped. */
const SERVER_FIELDS = ['signupMethod', 'at', 'visitScope'];

/**
 * The site's scope now (Settings/site-usage: visitScope, visitGroups, location.precision,
 * docs/features/visit-details.html#scope). Missing is today's behaviour. When the document
 * cannot be read, the support scope with every group: the narrower choice, so a site that
 * chose support never keeps more than it chose.
 */
export async function readVisitScopeSetting(): Promise<VisitScopeChoice> {
  try {
    const snap = await db.collection('Settings').doc('site-usage').get();
    return readVisitScope(snap.exists ? snap.data() : undefined);
  } catch (err) {
    logger.warn('readVisitScopeSetting: could not read Settings/site-usage; keeping support details only.', err);
    return { ...DEFAULT_VISIT_SCOPE, scope: 'support' };
  }
}

/**
 * What a page sent, trimmed and cut to the scope, without the server's own fields; and
 * marked `visitScope: 'support'` in the support scope, so the admin panel can say why
 * the visit is missing. For a signup and for a form join alike.
 */
export function scopedVisitDetails(raw: unknown, choice: VisitScopeChoice): Record<string, unknown> {
  const details: Record<string, unknown> = trimVisitDetails(raw);
  for (const field of SERVER_FIELDS) delete details[field];
  const kept = scopeVisitDetails(details, choice);
  return choice.scope === 'support' ? { ...kept, visitScope: 'support' } : kept;
}

/** What is stored: the page's details in scope, then the server's own fields, which the page cannot set. */
export function signupVisitRecord(
  raw: unknown, method: SignupMethod, now: Timestamp, choice: VisitScopeChoice = DEFAULT_VISIT_SCOPE,
): Record<string, unknown> {
  return { ...scopedVisitDetails(raw, choice), signupMethod: method, at: now };
}

/**
 * Writes the details of a new account. Called only by the callable that created the
 * record, never on a later sign-in. Never throws: a sign-up never fails over them.
 */
export async function recordSignupVisit(userDocId: string, raw: unknown, method: SignupMethod, now: Timestamp = Timestamp.now()): Promise<void> {
  try {
    const choice = await readVisitScopeSetting();
    await db.collection('users').doc(userDocId).collection(VISIT_DETAILS_COLLECTION).doc(SIGNUP_VISIT_DOC)
      .set(signupVisitRecord(raw, method, now, choice));
  } catch (err) {
    logger.warn(`recordSignupVisit: could not keep the visit details of ${userDocId}.`, err);
  }
}
