/**
 * A user's visit details: users/{docId}/visit_details/signup, written once by the server
 * when the account was created (functions/src/auth/visit-details.ts). Admins read it; no
 * browser writes it (firestore.rules).
 */
import { Injector, runInInjectionContext } from '@angular/core';
import { Firestore, doc, getDoc } from '@angular/fire/firestore';
import type { VisitDetails } from '../../../shared/utils/visit-details';

export const VISIT_DETAILS_COLLECTION = 'visit_details';
export const SIGNUP_VISIT_DOC = 'signup';

/** The details, or null when there are none (an account from before, or made by an admin or an app). */
export async function readSignupVisit(injector: Injector, userDocId: string): Promise<VisitDetails | null> {
    const firestore = injector.get(Firestore, null);
    if (!firestore || !userDocId) return null;
    try {
        const snap = await runInInjectionContext(injector, () =>
            getDoc(doc(firestore, 'users', userDocId, VISIT_DETAILS_COLLECTION, SIGNUP_VISIT_DOC)));
        if (!snap.exists()) return null;
        const { at: _at, ...details } = snap.data() as VisitDetails & { at?: unknown };
        return details;
    } catch (error) {
        console.warn('Could not read the visit details of this account.', error);
        return null;
    }
}
