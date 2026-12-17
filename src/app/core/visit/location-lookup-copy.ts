/**
 * The place lookup moved from Settings, Integrations (`Settings/integrations.geo`, admin
 * read only) to the Cookie notice page (`Settings/site-usage.location`), which visitors
 * can read (specs/visit-details-spec.md, VD-D5 and VD-D6). On an install from before,
 * `location` is missing and published pages treat it as off. The admin shell copies the
 * old switch across once, on an admin's first visit after the update: one write, only
 * while `location` is missing, so an admin's later choice is never overwritten.
 */
import { afterNextRender, inject, Injector } from '@angular/core';
import { Firestore, doc, getDoc, setDoc, serverTimestamp } from '@angular/fire/firestore';
import { AuthState } from '../../pages/(auth)/auth.store';
import type { ILocationLookup } from '../../pages/admin/(settings)/site-usage/site-usage.model';
import { syncVisitLockOnce } from './visit-lock-sync';

let doneThisLoad = false;

/** The new setting from the old one: on unless it was turned off, ipinfo kept, never without consent. */
export function lookupFromOldSetting(integrations: Record<string, unknown> | undefined): ILocationLookup {
    const geo = integrations?.['geo'] as { geoEnabled?: unknown; geoApiProvider?: unknown } | undefined;
    return {
        on: geo?.geoEnabled !== false,
        provider: geo?.geoApiProvider === 'ipinfo' ? 'ipinfo' : 'ipapi',
        withoutConsent: false,
    };
}

/**
 * For the admin shell: copy the old switch once the page is drawn, admins only; then
 * write the app's visit details lock (visit-lock-sync.ts), which needs `location` to exist.
 */
export function useLocationLookupCopy(): void {
    const injector = inject(Injector);
    afterNextRender(() => void copyLocationLookupOnce(injector).then(() => syncVisitLockOnce(injector)));
}

/**
 * Copies the old switch when `location` is missing. Never throws and never shows
 * anything: a failure is logged and tried again on the next load. True when it wrote.
 */
export async function copyLocationLookupOnce(injector: Injector): Promise<boolean> {
    if (doneThisLoad) return false;
    doneThisLoad = true;
    try {
        const record = await injector.get(AuthState).recordReady();
        if (record?.role !== 'admin') {
            doneThisLoad = false;
            return false;
        }
        const firestore = injector.get(Firestore);
        const usage = await getDoc(doc(firestore, 'Settings', 'site-usage'));
        if (usage.exists() && usage.data()?.['location'] !== undefined) return false;
        const integrations = await getDoc(doc(firestore, 'Settings', 'integrations'));
        await setDoc(
            doc(firestore, 'Settings', 'site-usage'),
            { location: lookupFromOldSetting(integrations.exists() ? integrations.data() : undefined), updatedAt: serverTimestamp() },
            { merge: true },
        );
        return true;
    } catch (error) {
        doneThisLoad = false;
        console.warn('Copying the visitor location setting to the Cookie notice failed; it is tried again on the next load.', error);
        return false;
    }
}

/** Tests only: forget this load's attempt. */
export function resetLocationLookupCopy(): void {
    doneThisLoad = false;
}
