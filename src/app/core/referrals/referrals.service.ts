/**
 * Referrals for a project's own screens (docs/app/referrals.html#client): the person's code and
 * link, how many friends joined, their rewards and the next one, and adding a code late. The
 * server writes everything; this only asks it and reads what it wrote.
 */
import { computed, effect, inject, Injectable, Injector, runInInjectionContext, signal, untracked } from '@angular/core';
import { doc, Firestore, getDoc, onSnapshot } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import type { CanActivateFn } from '@angular/router';
import { Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { AuthState } from '../../pages/(auth)/auth.store';
import { inMemberLanguage, readSignInError, type SignInError } from '../../pages/(auth)/sign-in.service';
import { NotifyService } from '../../../shared/services/notify.service';
import { arcCallable } from '../config/arc-functions';
import { isOn } from '../features/features';
import { cleanReferralCode, forgetReferralCode, rememberedReferralCode, rememberReferralCode } from './referral-code';
import { codeAllowedUntil, NO_REFERRALS, nextReward, toMyReferrals, toReferralSettings, type MyReferrals, type ReferralSettings } from './referral-model';
import { toDate, type FirebaseTime } from './referral-time';

/** Where a link leads when a project has no page of its own for it; `:code` is the code. */
export const DEFAULT_LINK = '/signup?ref=:code';

/** Answers after which sending a remembered code again can change nothing. */
const FINAL = new Set([
    'referral-unknown', 'referral-own-code', 'referral-already', 'referral-not-new', 'referral-too-late', 'referral-newer',
    'referral-no-contact', 'referral-off', 'app-managed',
]);

@Injectable({ providedIn: 'root' })
export class ReferralService {
    private readonly firestore = inject(Firestore);
    private readonly functions = inject(Functions);
    private readonly injector = inject(Injector);
    private readonly transloco = inject(TranslocoService);
    private readonly auth = inject(AuthState);
    private readonly notify = inject(NotifyService);

    /** The admin's switch, settings and rules; null until loadSettings() has them. */
    readonly settings = signal<ReferralSettings | null>(null);
    /** The signed-in person's page, live while watch() runs; null until it is in. */
    readonly mine = signal<MyReferrals | null>(null);
    /** The next reward for a number of friends, with how many are still to go. */
    readonly next = computed(() => nextReward(this.settings()?.rules ?? [], this.mine() ?? NO_REFERRALS));
    /** Until when this person can still add a code; null when they cannot. */
    readonly codeAllowedUntil = computed(() => {
        const [settings, mine, user] = [this.settings(), this.mine(), this.auth.currentUser()];
        return settings && mine && user ? codeAllowedUntil(settings, mine, toDate(user.createdAt as unknown as FirebaseTime)) : null;
    });

    private settingsRead: Promise<ReferralSettings> | null = null;
    private claimed = '';

    /** The settings, read once. Off when the app does not have the feature. Throws when they cannot be read; ask again then. */
    loadSettings(): Promise<ReferralSettings> {
        if (!isOn('referrals')) {
            const off = toReferralSettings(undefined);
            this.settings.set(off);
            return Promise.resolve(off);
        }
        this.settingsRead ??= this.run(() => getDoc(doc(this.firestore, 'Settings', 'referrals'))).then(
            (snap) => {
                const settings = toReferralSettings(snap.data());
                this.settings.set(settings);
                return settings;
            },
            (err) => {
                this.settingsRead = null;
                throw err;
            },
        );
        return this.settingsRead;
    }

    /**
     * Keeps `mine` up to date for whoever is signed in, and reads the settings. Call it from a
     * screen that shows referrals; it stops with the screen, or when the returned function is called.
     */
    watch(injector: Injector = this.injector): () => void {
        void this.loadSettings().catch((err) => console.error('Referral settings:', err));
        const ref = effect((onCleanup) => {
            const id = this.auth.currentUser()?.id;
            untracked(() => this.mine.set(null));
            if (!id || !isOn('referrals')) return;
            onCleanup(this.run(() => onSnapshot(
                doc(this.firestore, 'referral_people', id),
                (snap) => this.mine.set(toMyReferrals(snap.data())),
                (err) => console.error('Referrals:', err),
            )));
        }, { injector });
        return () => ref.destroy();
    }

    /** The person's own code, made the first time. Throws with a message in their language. */
    async myCode(): Promise<string> {
        return (await this.call<{ code: string }>('myReferralCode')).code;
    }

    /** The link to share. `path` is the project's own page for it, such as `/invite/:code`. */
    link(code: string, path = DEFAULT_LINK): string {
        return new URL(path.replace(':code', encodeURIComponent(code)), window.location.origin).href;
    }

    /** Remember the code of a link, until the person has an account. False when it cannot be a code. */
    remember(code: unknown): boolean {
        return isOn('referrals') && rememberReferralCode(code);
    }

    /** The code remembered on this device, or null. */
    remembered(): string | null {
        return isOn('referrals') ? (rememberedReferralCode()?.code ?? null) : null;
    }

    /** Whether a code is someone's. Says nothing about whose. */
    async codeExists(code: string): Promise<boolean> {
        return (await this.call<{ found: boolean }>('checkReferralCode', { code })).found;
    }

    /** Add the code of whoever invited them, within the days the admin allows. Throws with a message in their language. */
    async addCode(code: string): Promise<void> {
        await this.call('useReferralCode', { code: cleanReferralCode(code) ?? code });
        forgetReferralCode();
    }

    /**
     * Send the remembered code for the account that just signed in (AuthState calls it). Once per
     * page load; a code the server takes or refuses for good is forgotten, anything else waits for
     * the next visit. Never throws.
     */
    async claimRemembered(userDocId: string): Promise<void> {
        const kept = isOn('referrals') ? rememberedReferralCode() : null;
        const key = `${userDocId}|${kept?.code}`;
        if (!kept || this.claimed === key) return;
        this.claimed = key;
        try {
            await this.addCode(kept.code);
        } catch (err) {
            const { reason, message } = err as SignInError;
            if (!reason || !FINAL.has(reason)) return;
            forgetReferralCode();
            // Someone who typed a code is waiting to hear; an old link a member opened is nobody's question.
            if (kept.typed) this.notify.raw(message, 'warning');
        }
    }

    /** A code typed in a form before the account exists: sent once it does, and a refusal is said. */
    rememberTyped(code: string): void {
        if (isOn('referrals')) rememberReferralCode(code, true);
    }

    private run<T>(fn: () => T): T {
        return runInInjectionContext(this.injector, fn);
    }

    private async call<T>(name: string, data: Record<string, unknown> = {}): Promise<T> {
        try {
            return (await this.run(() => arcCallable<Record<string, unknown>, T>(this.functions, name)(data))).data;
        } catch (err) {
            inMemberLanguage(err, this.transloco);
            // An Error a page can show as it is: `message` in the person's language, and the `reason`.
            const read = readSignInError(err, () => this.transloco.translate('member.errors.generic'));
            throw Object.assign(new Error(read.message), read);
        }
    }
}

/**
 * For a project's own invitation address, such as `invite/:code`: remembers the code and opens
 * the sign-up page. The code goes along in the address too, so it also works when the server
 * answers the first page.
 *
 *   { path: 'invite/:code', canActivate: [inviteGuard()], children: [] }
 */
export function inviteGuard(to = '/signup'): CanActivateFn {
    return (route) => {
        const code = cleanReferralCode(route.paramMap.get('code'));
        if (code && isOn('referrals') && typeof localStorage !== 'undefined') rememberReferralCode(code);
        const target = inject(Router).parseUrl(to);
        if (code) target.queryParams = { ...target.queryParams, ref: code };
        return target;
    };
}
