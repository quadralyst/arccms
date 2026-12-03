/**
 * Global Auth Service
 * 
 * Provides Firebase authentication methods including:
 * - Email/password registration and login
 * - Google Sign-In
 * - Password management
 * - User profile updates
 */

import { Inject, inject, Injectable, InjectionToken, runInInjectionContext } from '@angular/core';
import { doc, serverTimestamp, updateDoc } from '@angular/fire/firestore';
import {
    Auth,
    createUserWithEmailAndPassword,
    EmailAuthProvider,
    reauthenticateWithCredential,
    sendPasswordResetEmail,
    signInWithEmailAndPassword,
    signOut,
    updatePassword,
    updateProfile,
    User,
} from '@angular/fire/auth';
import { firstValueFrom, from, Observable } from 'rxjs';
import { IAuth } from '../../app/pages/(auth)/auth.model';
import { OmitCommonFields } from '../models/base-model';
import { DbService, COLLECTION_NAME } from './db.service';
import { memberLanguageNow } from '../../app/core/i18n/member-language-now';

@Injectable({
    providedIn: 'root',
})
export class GlobalAuthService<T extends IAuth> extends DbService<IAuth> {
    constructor(@Inject(COLLECTION_NAME) collectionName: string) {
        super(collectionName);
    }

    firebaseAuth = inject(Auth);

    register(formData: OmitCommonFields<IAuth>): Observable<User> {
        return new Observable<User>((observer) => {
            createUserWithEmailAndPassword(this.firebaseAuth, formData.email, formData.password as string)
                .then(async (credentials) => {
                    const user = credentials.user;
                    delete formData.password;

                    try {
                        await Promise.all([updateProfile(user, { displayName: formData.name })]);
                        observer.next(user);
                        observer.complete();
                    } catch (error) {
                        observer.error(error);
                    }
                })
                .catch((error) => observer.error(error));
        });
    }

    login(email: string, password: string): Observable<User> {
        return new Observable<User>((observer) => {
            signInWithEmailAndPassword(this.firebaseAuth, email, password)
                .then((credentials) => {
                    const user = credentials.user;
                    observer.next(user);
                    observer.complete();
                })
                .catch((error) => observer.error(error));
        });
    }

    logout(): Observable<void> {
        return from(
            (async () => {
                await signOut(this.firebaseAuth);
            })(),
        );
    }

    async updateUser(docId: string, updatedFields: Partial<OmitCommonFields<IAuth>>): Promise<string> {
        const user = this.firebaseAuth.currentUser;
        if (!user) {
            return 'auth/no-current-user';
        }

        try {
            // Update Firebase Auth profile (displayName and/or photoURL)
            const profileUpdate: { displayName?: string | null; photoURL?: string | null } = {};
            if (updatedFields.name !== undefined) {
                profileUpdate.displayName = updatedFields.name;
            }
            if (updatedFields.photo !== undefined) {
                profileUpdate.photoURL = updatedFields.photo || null;
            }
            if (Object.keys(profileUpdate).length > 0) {
                await updateProfile(user, profileUpdate);
            }

            // Strip password before Firestore write
            const firestoreFields = { ...updatedFields };
            delete firestoreFields.password;

            await firstValueFrom(super.update(docId, firestoreFields));
            return 'Profile updated';
        } catch (error: any) {
            return error.code || 'unknown-error';
        }
    }

    async reAuthenticate(user: any, password: string): Promise<any> {
        const credential = EmailAuthProvider.credential(user.email, password);
        return reauthenticateWithCredential(user, credential);
    }

    /**
     * After Change password: the person's record notes when (`passwordChangedAt`,
     * docs/app/account-contract.html#password-changed). The rules take only the server's
     * time for it. The password has already changed, so a failed note is only logged.
     */
    async notePasswordChanged(docId: string | undefined): Promise<void> {
        if (!docId) return;
        try {
            await runInInjectionContext(this.injector, () => updateDoc(doc(this.getCollectionRef(), docId), { passwordChangedAt: serverTimestamp() }));
        } catch (err) {
            console.warn('The password changed, but its date could not be noted:', err);
        }
    }

    async updatePassword(userData: { currentPassword: string; newPassword: string }): Promise<string> {
        const user = this.firebaseAuth.currentUser;
        if (!user) return 'auth/no-current-user';

        try {
            const resp = await this.reAuthenticate(user, userData.currentPassword);
            if (resp.code === 'auth/wrong-password' || resp.code === 'auth/too-many-requests') {
                return resp.code;
            } else {
                await updatePassword(user, userData.newPassword);
                return 'Password updated';
            }
        } catch (error: any) {
            return error.code;
        }
    }

    getCurrentUserByUid(id: string) {
        return super.getByCustomField('uid', '==', id);
    }

    /** The signed-in person's record, kept up to date: the device's copy first (watchByCustomField). */
    watchCurrentUserByUid(id: string) {
        return super.watchByCustomField('uid', '==', id);
    }

    async forgotPassword(email: string): Promise<any> {
        try {
            // Firebase's own reset email, in the member's language where Firebase has a
            // template for it (docs/app/member-languages.html, L-D13). Unchanged when the
            // app declares no member languages.
            const language = memberLanguageNow();
            if (language) this.firebaseAuth.languageCode = language;
            await sendPasswordResetEmail(this.firebaseAuth, email);
            return {
                message: 'mail sent',
                status: 200,
            };
        } catch (error: any) {
            return error.code;
        }
    }

}
