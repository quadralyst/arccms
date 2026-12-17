/**
 * Onboarding Setup Service
 *
 * Handles all Firestore writes during the onboarding wizard.
 * Uses direct setDoc() calls to avoid activating real-time listeners
 * that the admin services use.
 */

import { DEFAULT_LOCATION_LOOKUP } from '../admin/(settings)/site-usage/site-usage.model';
import { inject, Injectable } from '@angular/core';
import { DEFAULT_MISC_SETTINGS } from '../admin/(settings)/misc/misc-settings.model';
import { Firestore, doc, collection, setDoc, getDoc, getDocFromCache, getDocFromServer, getDocsFromServer, query, where, serverTimestamp } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { Auth } from '@angular/fire/auth';
import { Observable, defer, firstValueFrom, map, of, catchError, retry, switchMap, timer } from 'rxjs';
import { DEFAULT_CONTENT_TYPES, DEFAULT_WAITLIST, DEFAULT_SITE_CSS_URLS } from './onboarding-defaults';
import { deviceZone } from '../../core/time/zones';
import { DEFAULT_EMAIL_SETTINGS, IEmailSettings, hasValidProviderConfig } from '../admin/(settings)/email-setting/email-setting.model';
import { AuthService } from '../(auth)/auth.service';
import { arcCallable } from '../../core/config/arc-functions';
import { arcConfig } from '../../core/config/arc-config';
import { isOn } from '../../core/features/features';
import { StandardPagesService } from '../admin/contents/standard-pages/standard-pages.service';

/**
 * Where an install sits relative to the onboarding wizard.
 *
 * `first-run`   — no admin exists yet; the wizard starts at step 1.
 * `in-progress` — an admin exists but the wizard never finished; resume at step 3.
 * `complete`    — the wizard finished, or this is a legacy install that predates it.
 */
export type OnboardingState = 'first-run' | 'in-progress' | 'complete';

/**
 * An `OnboardingState`, or `unknown` when the server could not be reached to
 * confirm an unfinished setup. Nobody is sent into the wizard on `unknown`.
 */
export type OnboardingQuery = OnboardingState | 'unknown';

/** Where the device remembers a finished setup (with the project and database after it). */
export const SETUP_COMPLETE_KEY = 'arc:setup-complete';

/** How many times the server is asked before the answer is `unknown`. */
const SERVER_TRIES = 3;

/**
 * Who may resume an unfinished wizard (`in-progress`).
 *
 * `owner`      — signed in as the person who started it (or, on a flag written
 *                before `startedBy` existed, anyone signed in).
 * `signed-out` — nobody is signed in; they must sign in first.
 * `other`      — signed in as someone else; the wizard is not theirs to finish.
 */
export type OnboardingResumeAccess = 'owner' | 'signed-out' | 'other';

interface OnboardingStatusAnswer {
    state: OnboardingQuery;
    /** uid of the admin who started the wizard, when the flag records it. */
    startedBy?: string;
}

@Injectable({ providedIn: 'root' })
export class OnboardingSetupService {
    private firestore = inject(Firestore);
    /** This install's admin-only sign-in choice (`arc:configure`, CO6.6). */
    adminOnlySignIn = arcConfig.adminOnlySignIn;
    private functions = inject(Functions);
    private authService = inject(AuthService);
    private standardPages = inject(StandardPagesService);
    private auth = inject(Auth, { optional: true });

    /**
     * Make the signed-in user the site's first admin.
     *
     * The wizard's account is created as an ordinary `role: 'user'` document,
     * because the rules let nobody write their own role. The `claimFirstAdmin`
     * callable then grants admin, server side, and only while the site has no
     * admin at all, so a finished install cannot be taken over by revisiting
     * the wizard. It also sets the custom claim before returning, so a forced
     * token refresh straight afterwards sees it. Safe to call again: it is a
     * no-op for the admin it already created.
     */
    async claimFirstAdmin(): Promise<void> {
        await arcCallable(this.functions, 'claimFirstAdmin')();
    }

    /**
     * Save site identity info.
     * Writes Settings/about, Settings/site and the site's time zone (Settings/localization).
     * Optionally writes Settings/integrations if an Unsplash key is provided.
     */
    async saveSiteInfo(siteName: string, siteUrl: string, unsplashKey?: string): Promise<void> {
        await setDoc(doc(this.firestore, 'Settings', 'about'), {
            name: siteName,
            finalUrl: siteUrl,
            address: '',
        }, { merge: true });

        await setDoc(doc(this.firestore, 'Settings', 'site'), {
            siteName,
            baseUrl: siteUrl,
            cssUrls: DEFAULT_SITE_CSS_URLS,
        }, { merge: true });

        // The site's time zone starts as the zone of the person setting it up
        // (specs/clock-and-zones-spec.md, T-D9); Settings, Localization changes it.
        // Going through the wizard again keeps a zone already set.
        const localization = doc(this.firestore, 'Settings', 'localization');
        const current = await getDoc(localization);
        if (!current.exists() || !current.data()?.['timeZone']) {
            await setDoc(localization, { timeZone: deviceZone() }, { merge: true });
        }

        if (unsplashKey) {
            await setDoc(doc(this.firestore, 'Settings', 'integrations'), {
                unsplash: { accessKey: unsplashKey, secretKey: '' },
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            }, { merge: true });
        }
    }

    /**
     * Save default platform settings (user signup + misc).
     */
    async saveDefaultSettings(): Promise<void> {
        await setDoc(doc(this.firestore, 'Settings', 'users'), {
            isSignupEnabled: true,
            defaultRole: 'user',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        }, { merge: true });

        // Media defaults are written out explicitly so a new install is on
        // record as WebP at 1200px, rather than relying on code-side fallbacks.
        await setDoc(doc(this.firestore, 'Settings', 'misc'), {
            showPoweredBy: true,
            mediaMaxFileSize: DEFAULT_MISC_SETTINGS.mediaMaxFileSize,
            mediaMaxSize: DEFAULT_MISC_SETTINGS.mediaMaxSize,
            mediaConvertToWebp: DEFAULT_MISC_SETTINGS.mediaConvertToWebp,
        }, { merge: true });

        // Visit details look up the visitor's place, only with consent (Cookie notice page).
        await setDoc(doc(this.firestore, 'Settings', 'site-usage'), {
            location: { ...DEFAULT_LOCATION_LOOKUP },
        }, { merge: true });
    }

    /**
     * Save email configuration with the chosen provider.
     *
     * E6 invariant: email can only be enabled when a valid provider is
     * configured — the same coercion the Email Settings page applies. Without a
     * valid provider, we persist the config but keep email disabled so the
     * kill-switch (queueEmail/sendMail) never sends against a broken provider.
     */
    async saveEmailConfig(settings: IEmailSettings): Promise<void> {
        const enable = hasValidProviderConfig(settings);
        const dataToSave = {
            ...settings,
            isEnabled: enable,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        };
        delete dataToSave.id;

        await setDoc(doc(this.firestore, 'Settings', 'email'), dataToSave);
        await setDoc(doc(this.firestore, 'Settings', 'email_status'), {
            isEnabled: enable,
            requireSignupVerification: settings.requireSignupVerification ?? false,
            debugMode: settings.activeProvider === 'debug_log',
        });
    }

    /**
     * Save email as disabled (user chose "Skip for now").
     */
    async saveEmailSkipped(senderName = ''): Promise<void> {
        const dataToSave = {
            ...DEFAULT_EMAIL_SETTINGS,
            senderName,
            isEnabled: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        };

        await setDoc(doc(this.firestore, 'Settings', 'email'), dataToSave);
        await setDoc(doc(this.firestore, 'Settings', 'email_status'), {
            isEnabled: false,
            requireSignupVerification: false,
            debugMode: false,
        });
    }

    /**
     * Create the default content types, once and only once.
     *
     * This has to be safe to call repeatedly, because it is: step 5 has a Retry
     * button, and an install whose `onboarding_status` never reached `completed`
     * drops the admin back at step 3 to walk 3→4→5 again. It used to write with
     * `doc(colRef)` — a fresh auto-ID every call, no existence check — so each
     * pass appended a whole new set. Four passes left four "Articles" types, all
     * sharing `slug: 'articles'`, and `onContentTypeDeleted` cascades on slug:
     * deleting any one of the duplicates wipes `arc_articles`,
     * `arc_articles_drafts` and `Tags_articles` for all of them, taking the real
     * content with it. The duplicate was not a cosmetic mess, it was a trap.
     *
     * Two changes make that impossible. The existence check is a slug *query*,
     * not a `getDoc`, so it also sees the auto-ID types older installs already
     * have. And new documents are keyed by slug, so even a racing double-call
     * writes the same document twice rather than two documents.
     *
     * The check asks the server, never the offline cache: a cache that has not
     * seen an older auto-ID type would answer "none" and seed a second one. When
     * the server cannot answer, the step fails and Retry runs it again.
     *
     * An existing type is never overwritten — by the time this re-runs the admin
     * may have renamed it or added fields, and a seed has no business
     * reverting that.
     */
    async createDefaultContentTypes(): Promise<void> {
        const colRef = collection(this.firestore, 'ContentTypes');
        for (const ct of DEFAULT_CONTENT_TYPES) {
            const existing = await getDocsFromServer(query(colRef, where('slug', '==', ct.slug)));
            if (!existing.empty) {
                continue;
            }
            const docRef = doc(colRef, ct.slug);
            await setDoc(docRef, {
                ...ct,
                id: docRef.id,
                createdBy: 'system',
                createdAt: serverTimestamp(),
                modifiedBy: 'system',
                modifiedAt: serverTimestamp(),
            });
        }
    }

    /**
     * Create the default waitlist.
     * Uses the shared default form id as the document id, the one the bundled
     * landing pages post to, so their forms work immediately.
     *
     * IMPORTANT: Must be called AFTER saveEmailConfig/saveEmailSkipped so the
     * onWaitlistsCreate cloud function reads correct email settings for template creation.
     */
    async createDefaultWaitlist(): Promise<void> {
        await setDoc(doc(this.firestore, 'Waitlists', DEFAULT_WAITLIST.slug), {
            ...DEFAULT_WAITLIST,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });
    }

    /**
     * Complete the setup: create content types, waitlist, and mark onboarding done.
     * Call this after email settings have been saved (step 4).
     *
     * **The waitlist is not allowed to block the completion flag.** `Waitlists`
     * is `allow create: if isAdmin()` in the rules — the `admin` *custom claim*
     * on the ID token, which `onUserRoleChange` sets asynchronously after the
     * admin's user document is written. `checkAdminClaim()` polls for it and
     * then gives up and lets the admin reach step 5 regardless, so the token may
     * genuinely not carry the claim yet when this runs. It used to run between
     * the content types and `markOnboardingComplete()`, so a denied waitlist
     * write threw past the flag: `completed` stayed `false`, every later visit
     * bounced back into the wizard, and every bounce seeded another set of
     * content types. One optional convenience document held the whole install
     * hostage.
     *
     * Now it is best-effort. `waitlistCreated: false` tells step 5 to say so;
     * the admin can create a waitlist from the admin UI whenever they want one.
     */
    async completeSetup(): Promise<{ waitlistCreated: boolean }> {
        // Seed only what this app has (specs/feature-flags-spec.md).
        if (isOn('content')) await this.createDefaultContentTypes();

        // The standard pages (About, Contact, policies) as drafts (SS6). Best-effort,
        // like the waitlist: Add standard pages on Content types does the same later.
        if (isOn('content')) {
            try {
                await this.standardPages.ensure();
            } catch (err) {
                console.warn('Standard pages could not be created (non-fatal):', err);
            }
        }

        let waitlistCreated = true;
        try {
            if (isOn('forms')) await this.createDefaultWaitlist();
        } catch (err) {
            console.warn('Default waitlist could not be created (non-fatal):', err);
            waitlistCreated = false;
        }

        await this.markOnboardingComplete();
        return { waitlistCreated };
    }

    /**
     * Mark onboarding as fully complete.
     * Called at the end of step 5 (or when user skips to dashboard).
     */
    async markOnboardingComplete(): Promise<void> {
        // Admin-only sign-in (CO6.6): sign-ups go off now that the first admin
        // exists, not earlier, or the wizard could not have created that account.
        if (this.adminOnlySignIn) {
            await setDoc(doc(this.firestore, 'Settings', 'users'), {
                isSignupEnabled: false,
                updatedAt: serverTimestamp(),
            }, { merge: true });
        }
        await setDoc(doc(this.firestore, 'Settings', 'onboarding_status'), {
            completed: true,
            completedAt: serverTimestamp(),
        }, { merge: true });
        this.rememberComplete();
    }

    /**
     * Where this install sits relative to the wizard. The single gate every
     * caller should use; see `shouldShowOnboarding()` for the common case.
     *
     * **A finished setup is trusted from anywhere; an unfinished one only from
     * the server.** Setup only ever goes from unfinished to finished, so a device
     * that has once seen it finished (`rememberedComplete`), or whose offline
     * cache holds `Settings/onboarding_status` with `completed: true`, answers at
     * once, with no wait on the network. That is nearly every start after the
     * first one on a device.
     *
     * "First run" and "not finished" come only from the server. They used to come
     * from whatever Firestore answered: on a start before the server was reached
     * (a phone waking up, a slow network) the status read failed, the fallback
     * listed `email_lookup` from the device's empty cache, read "no members", and
     * sent a signed-in admin of a finished site into the wizard. A reload, with
     * the server reached, put it right.
     *
     * **`Settings/onboarding_status` is authoritative whenever it exists.** When
     * it does not (a brand-new install, or one predating the flag), the server's
     * answer to `AuthService.isFirstRun()` decides: the rules let a visitor list
     * `email_lookup` only on a fresh install, so a refusal means members exist.
     *
     * When the server cannot be reached the answer is `unknown`, after a few
     * tries. Nobody is sent to the wizard on `unknown`; the next start asks again.
     *
     * `fromServer` skips the device's answers: the wizard page itself asks the
     * server, so a database recreated under the same name (a fresh install for
     * testing) can still be set up from a browser that knew the old one.
     */
    getOnboardingState(options: { fromServer?: boolean } = {}): Observable<OnboardingQuery> {
        return this.readOnboardingStatus(options.fromServer).pipe(map((status) => status.state));
    }

    private readOnboardingStatus(fromServer = false): Observable<OnboardingStatusAnswer> {
        if (fromServer) return this.serverStatus();
        return defer(() => this.quickComplete()).pipe(
            switchMap((complete) => complete ? of<OnboardingStatusAnswer>({ state: 'complete' }) : this.serverStatus()),
        );
    }

    /** The key the device keeps a finished setup under: one per project and database. */
    private completeKey(): string {
        const projectId = (this.firestore as { app?: { options?: { projectId?: string } } }).app?.options?.projectId ?? 'project';
        return `${SETUP_COMPLETE_KEY}:${projectId}:${arcConfig.databaseId}`;
    }

    /** Whether this device has already seen this install's setup finished. */
    rememberedComplete(): boolean {
        try {
            return typeof localStorage !== 'undefined' && localStorage.getItem(this.completeKey()) === '1';
        } catch {
            return false;
        }
    }

    /** Remember on this device that setup is finished. Setup never becomes unfinished again. */
    private rememberComplete(): void {
        try {
            if (typeof localStorage !== 'undefined') localStorage.setItem(this.completeKey(), '1');
        } catch {
            // Storage refused (a private window): the next start asks Firestore again.
        }
    }

    /**
     * Forget a remembered finish the server contradicts. Only a database recreated
     * under the same name does that, and then the remembered answer is about the old one.
     */
    private forgetComplete(): void {
        try {
            if (typeof localStorage !== 'undefined') localStorage.removeItem(this.completeKey());
        } catch {
            // Nothing kept, or storage refused.
        }
    }

    /**
     * Finished, from what the device already holds: the remembered answer, or the
     * offline cache's copy of the flag. Never a network wait. False means only
     * "cannot say from here", never "unfinished".
     */
    private async quickComplete(): Promise<boolean> {
        if (this.rememberedComplete()) return true;
        try {
            const cached = await getDocFromCache(doc(this.firestore, 'Settings', 'onboarding_status'));
            if (cached.exists() && cached.data()?.['completed'] === true) {
                this.rememberComplete();
                return true;
            }
        } catch {
            // Not in the cache, or no cache on this device.
        }
        return false;
    }

    /** The server's answer, tried a few times; `unknown` when it cannot be reached. */
    private serverStatus(): Observable<OnboardingStatusAnswer> {
        return defer(() => this.serverStatusOnce()).pipe(
            retry({ count: SERVER_TRIES - 1, delay: () => timer(this.retryDelayMs) }),
            catchError(() => of<OnboardingStatusAnswer>({ state: 'unknown' })),
        );
    }

    /** Pause between server tries; a field so tests can make it 0. */
    retryDelayMs = 2000;

    private async serverStatusOnce(): Promise<OnboardingStatusAnswer> {
        const snapshot = await getDocFromServer(doc(this.firestore, 'Settings', 'onboarding_status'));
        if (snapshot.exists()) {
            const data = snapshot.data();
            if (data?.['completed'] === true) {
                this.rememberComplete();
                return { state: 'complete' };
            }
            const startedBy = typeof data?.['startedBy'] === 'string' ? data['startedBy'] : undefined;
            this.forgetComplete();
            return { state: 'in-progress', startedBy };
        }
        // No flag: a fresh install, or one from before the flag. `isFirstRun()` asks
        // the server and fails when it cannot be reached, which the retry above sees.
        const firstRun = await firstValueFrom(defer(() => this.authService.isFirstRun()));
        if (firstRun) {
            this.forgetComplete();
            return { state: 'first-run' };
        }
        this.rememberComplete();
        return { state: 'complete' };
    }

    /**
     * The signed-in user's uid, once Firebase has restored any saved session,
     * or null. `currentUser` alone reads null for a moment on every page load
     * even for someone who is signed in.
     */
    private currentUid(): Observable<string | null> {
        return defer(async () => {
            if (!this.auth) return null;
            await this.auth.authStateReady?.();
            return this.auth.currentUser?.uid ?? null;
        }).pipe(catchError(() => of(null)));
    }

    /** Whether the current visitor may resume an unfinished wizard. */
    resumeAccess(): Observable<OnboardingResumeAccess> {
        return this.readOnboardingStatus().pipe(
            switchMap((status) => this.currentUid().pipe(map((uid): OnboardingResumeAccess => {
                if (!uid) return 'signed-out';
                return !status.startedBy || status.startedBy === uid ? 'owner' : 'other';
            }))),
        );
    }

    /**
     * Should this visitor be redirected into the wizard?
     *
     * Always on a `first-run`: nobody can use a site with no admin, and the
     * wizard is how the first admin is made. For `in-progress` only the person
     * finishing setup is sent back. Sending everyone used to turn an unfinished
     * wizard into a lock on the whole site: visitors got the wizard instead of
     * the site, and so did `/signup`, where the admin signs in, while the wizard
     * itself has no sign-in form (found testing a fresh install, 2026-09-23).
     *
     * Never on `unknown`: when the server cannot say, the site loads as usual.
     */
    shouldShowOnboarding(): Observable<boolean> {
        return this.readOnboardingStatus().pipe(
            switchMap((status) => {
                if (status.state === 'first-run') return of(true);
                if (status.state !== 'in-progress') return of(false);
                return this.currentUid().pipe(
                    map((uid) => !!uid && (!status.startedBy || status.startedBy === uid)),
                );
            }),
        );
    }
}
