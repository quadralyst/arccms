import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { trimVisitDetails, type SignupMethod } from '../shared/visit-details.js';

/**
 * The visit that led to a new account (specs/visit-details-spec.md, VD-D13 to VD-D15):
 * what the browser sent as `visit`, trimmed, with how the person signed up and the
 * server's time. One document under the record, so the Users list stays light, the
 * owner cannot edit it, and deleting the account (onUserDelete's recursiveDelete)
 * removes it. Admins read it (firestore.rules); no browser writes it.
 */
export const VISIT_DETAILS_COLLECTION = 'visit_details';
export const SIGNUP_VISIT_DOC = 'signup';

/** What is stored: the page's details, then the server's own fields, which the page cannot set. */
export function signupVisitRecord(raw: unknown, method: SignupMethod, now: Timestamp): Record<string, unknown> {
  const details = trimVisitDetails(raw);
  delete details['signupMethod'];
  delete details['at'];
  return { ...details, signupMethod: method, at: now };
}

/**
 * Writes the details of a new account. Called only by the callable that created the
 * record, never on a later sign-in. Never throws: a sign-up never fails over them.
 */
export async function recordSignupVisit(userDocId: string, raw: unknown, method: SignupMethod, now: Timestamp = Timestamp.now()): Promise<void> {
  try {
    await db.collection('users').doc(userDocId).collection(VISIT_DETAILS_COLLECTION).doc(SIGNUP_VISIT_DOC)
      .set(signupVisitRecord(raw, method, now));
  } catch (err) {
    logger.warn(`recordSignupVisit: could not keep the visit details of ${userDocId}.`, err);
  }
}
