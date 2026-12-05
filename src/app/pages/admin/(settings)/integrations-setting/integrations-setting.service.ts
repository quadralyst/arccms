import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import { Firestore, doc, getDoc, setDoc, serverTimestamp } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../../../core/config/arc-functions';
import { from, map, Observable, of, catchError } from 'rxjs';
import { DEFAULT_INTEGRATIONS_SETTINGS, IIntegrationsSettings } from './integrations-setting.model';
import type { AppKeyChanges, AppKeyStub } from '../../../../core/settings/app-integrations';

const SETTINGS_COLLECTION = 'Settings';
const INTEGRATIONS_DOC = 'integrations';

@Injectable({
    providedIn: 'root',
})
export class IntegrationsSettingService {
    private firestore = inject(Firestore);
    private functions = inject(Functions);
    private injector = inject(Injector);

    /**
     * Fetch integrations settings from Firestore (Settings/integrations)
     */
    getIntegrationsSettings(): Observable<IIntegrationsSettings> {
        const docRef = doc(this.firestore, SETTINGS_COLLECTION, INTEGRATIONS_DOC);
        return from(getDoc(docRef)).pipe(
            map((snapshot) => {
                if (snapshot.exists()) {
                    const data = snapshot.data() as IIntegrationsSettings;
                    return { ...data, id: snapshot.id };
                }
                return { ...DEFAULT_INTEGRATIONS_SETTINGS };
            }),
            catchError((error) => {
                console.error('Error fetching integrations settings:', error);
                return of({ ...DEFAULT_INTEGRATIONS_SETTINGS });
            })
        );
    }

    /**
     * Save integrations settings to Firestore (Settings/integrations)
     */
    async saveIntegrationsSettings(settings: IIntegrationsSettings): Promise<void> {
        const docRef = doc(this.firestore, SETTINGS_COLLECTION, INTEGRATIONS_DOC);
        const dataToSave: any = {
            ...settings,
            updatedAt: serverTimestamp(),
        };

        // Remove id field — it's the document ID, not a Firestore field
        delete dataToSave.id;
        // App keys are saved only by the saveAppKeys callable: a page holding an older
        // copy of their previews must never write it back.
        delete dataToSave.app;

        // Set createdAt only when creating the document for the first time
        const snapshot = await getDoc(docRef);
        if (!snapshot.exists()) {
            dataToSave.createdAt = serverTimestamp();
        }

        await setDoc(docRef, dataToSave, { merge: true });
    }

    /**
     * Saves the changed fields of one app integration through the admin-only callable
     * saveAppKeys (docs/app/app-keys.html): the values go where no browser can read them,
     * and the answer is what the page may show of each changed field, null once cleared.
     */
    async saveAppKeys(integration: string, changes: AppKeyChanges): Promise<Record<string, AppKeyStub | null>> {
        const result = await runInInjectionContext(this.injector, () =>
            arcCallable<{ integration: string; changes: AppKeyChanges }, { stubs: Record<string, AppKeyStub | null> }>(this.functions, 'saveAppKeys')({ integration, changes }));
        return result.data.stubs;
    }
}
