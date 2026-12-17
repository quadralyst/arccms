/**
 * Writes the app's lock (src/custom/visit-details.ts) to Settings/site-usage, where the
 * sign-up functions and published pages read the scope (docs/features/visit-details.html#scope).
 * Run by the admin shell on an admin's visit, after the one-time copy of the old place
 * switch: one merge write, only when the stored values differ from the lock. Never throws
 * and never shows anything: a failure is logged and tried again on the next load.
 */
import { Injector } from '@angular/core';
import { Firestore, doc, getDoc, setDoc, serverTimestamp } from '@angular/fire/firestore';
import { AuthState } from '../../pages/(auth)/auth.store';
import { CUSTOM_VISIT_DETAILS } from '../../../custom/visit-details';
import { hasVisitLock, lockWrite, resolveVisitDetailsLock, type CustomVisitDetails } from './visit-scope';

let doneThisLoad = false;

/** True when it wrote. */
export async function syncVisitLockOnce(injector: Injector, lock: CustomVisitDetails = resolveVisitDetailsLock(CUSTOM_VISIT_DETAILS)): Promise<boolean> {
    if (doneThisLoad || !hasVisitLock(lock)) return false;
    doneThisLoad = true;
    try {
        const record = await injector.get(AuthState).recordReady();
        if (record?.role !== 'admin') {
            doneThisLoad = false;
            return false;
        }
        const firestore = injector.get(Firestore);
        const ref = doc(firestore, 'Settings', 'site-usage');
        const snap = await getDoc(ref);
        const write = lockWrite(snap.exists() ? snap.data() : undefined, lock);
        if (!write) return false;
        await setDoc(ref, { ...write, updatedAt: serverTimestamp() }, { merge: true });
        return true;
    } catch (error) {
        doneThisLoad = false;
        console.warn("Writing the app's visit details scope to the Cookie notice settings failed; it is tried again on the next load.", error);
        return false;
    }
}

/** Tests only: forget this load's attempt. */
export function resetVisitLockSync(): void {
    doneThisLoad = false;
}
