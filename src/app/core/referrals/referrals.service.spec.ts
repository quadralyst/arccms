import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap, provideRouter, Router } from '@angular/router';

const { answers, calls, snapshots, reads, on } = vi.hoisted(() => ({
    answers: new Map<string, () => unknown>(),
    calls: [] as Array<{ name: string; data: unknown }>,
    snapshots: new Map<string, (snap: { data: () => unknown }) => void>(),
    reads: { settings: {} as unknown, fails: false, count: 0 },
    on: { referrals: true },
}));
vi.mock('@angular/fire/functions', () => ({
    Functions: class {},
    httpsCallable: (_functions: unknown, deployed: string) => async (data: unknown) => {
        const name = deployed.replace(/^arccms-/, '');
        calls.push({ name, data });
        return { data: answers.get(name)?.() };
    },
}));
vi.mock('@angular/fire/firestore', () => ({
    Firestore: class {},
    doc: (_db: unknown, ...path: string[]) => path.join('/'),
    getDoc: async () => {
        reads.count++;
        if (reads.fails) throw new Error('offline');
        return { data: () => reads.settings };
    },
    onSnapshot: (path: string, next: (snap: { data: () => unknown }) => void) => {
        snapshots.set(path, next);
        return () => snapshots.delete(path);
    },
}));
vi.mock('../features/features', async (original) => ({
    ...(await original<typeof import('../features/features')>()), isOn: (id: string) => id === 'referrals' && on.referrals,
}));

import { Firestore } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { AuthState } from '../../pages/(auth)/auth.store';
import { NotifyService } from '../../../shared/services/notify.service';
import { translocoTestingModule } from '../../../test/transloco-test-providers';
import { english } from '../../../test/english';
import { forgetReferralCode, rememberedReferralCode, rememberReferralCode } from './referral-code';
import { inviteGuard, ReferralService } from './referrals.service';

const refusal = (reason: string) => () => {
    throw Object.assign(new Error('Server words.'), { code: 'functions/failed-precondition', details: { reason } });
};

describe('ReferralService', () => {
    const currentUser = signal<unknown>(null);
    const notify = { raw: vi.fn(), error: vi.fn() };
    let service: ReferralService;

    beforeEach(() => {
        answers.clear();
        calls.length = 0;
        snapshots.clear();
        Object.assign(reads, { settings: { enabled: true, rules: [{ id: 'five', kind: 'days', when: 'at', at: 5 }] }, fails: false, count: 0 });
        on.referrals = true;
        notify.raw.mockClear();
        currentUser.set(null);
        forgetReferralCode();
        TestBed.configureTestingModule({
            imports: [translocoTestingModule({ lang: 'en' })],
            providers: [
                provideRouter([]),
                { provide: Firestore, useValue: {} },
                { provide: Functions, useValue: {} },
                { provide: AuthState, useValue: { currentUser } },
                { provide: NotifyService, useValue: notify },
            ],
        });
        service = TestBed.inject(ReferralService);
    });

    it('gives a code, and a link to the page the project chose', async () => {
        answers.set('myReferralCode', () => ({ code: 'BCDF34' }));
        expect(await service.myCode()).toBe('BCDF34');
        expect(service.link('BCDF34')).toBe(`${window.location.origin}/signup?ref=BCDF34`);
        expect(service.link('BCDF34', '/invite/:code')).toBe(`${window.location.origin}/invite/BCDF34`);
    });

    it('follows the person signed in, and says the next reward', async () => {
        const stop = service.watch();
        TestBed.tick();
        expect(snapshots.size).toBe(0);
        currentUser.set({ id: 'p1', createdAt: new Date() });
        TestBed.tick();
        snapshots.get('referral_people/p1')!({ data: () => ({ code: 'BCDF34', joined: 4, counted: 3 }) });
        await vi.waitFor(() => expect(service.next()).toMatchObject({ friendsToGo: 2 }));
        expect(service.codeAllowedUntil()).not.toBeNull();
        // Someone else signs in on this device: nothing of the first person stays.
        currentUser.set({ id: 'p2' });
        TestBed.tick();
        expect(service.mine()).toBeNull();
        expect([...snapshots.keys()]).toEqual(['referral_people/p2']);
        stop();
        expect(snapshots.size).toBe(0);
    });

    it('reads the settings once, and again after a read that failed', async () => {
        reads.fails = true;
        await expect(service.loadSettings()).rejects.toThrow('offline');
        reads.fails = false;
        await service.loadSettings();
        await service.loadSettings();
        expect(reads.count).toBe(2);
        expect(service.settings()?.enabled).toBe(true);
    });

    it('asks the server nothing when the app does not have the feature', async () => {
        on.referrals = false;
        rememberReferralCode('BCDF34');
        expect((await service.loadSettings()).enabled).toBe(false);
        expect(service.remembered()).toBeNull();
        await service.claimRemembered('p1');
        expect(reads.count + calls.length).toBe(0);
    });

    it('adds a code late, and says a refusal in the person\'s language', async () => {
        await service.addCode(' bcd f34');
        expect(calls).toEqual([{ name: 'useReferralCode', data: { code: 'BCDF34' } }]);
        answers.set('useReferralCode', refusal('referral-own-code'));
        await expect(service.addCode('BCDF34')).rejects.toMatchObject({
            reason: 'referral-own-code', message: english('member.auth.server_error.referral_own_code'),
        });
    });

    it('sends a remembered code once, and forgets it when taken', async () => {
        rememberReferralCode('BCDF34');
        await Promise.all([service.claimRemembered('p1'), service.claimRemembered('p1')]);
        expect(calls).toHaveLength(1);
        expect(rememberedReferralCode()).toBeNull();
    });

    it('keeps a code the server could not take now, and forgets one refused for good', async () => {
        rememberReferralCode('BCDF34');
        answers.set('useReferralCode', () => { throw Object.assign(new Error('x'), { code: 'functions/unavailable' }); });
        await service.claimRemembered('p1');
        expect(rememberedReferralCode()).not.toBeNull();
        answers.set('useReferralCode', refusal('referral-not-new'));
        await service.claimRemembered('p2');
        expect(rememberedReferralCode()).toBeNull();
        // It came by a link: nobody asked, so nothing is said.
        expect(notify.raw).not.toHaveBeenCalled();
    });

    it('tells someone who typed a code why it was not taken', async () => {
        service.rememberTyped('BCDF34');
        answers.set('useReferralCode', refusal('referral-not-new'));
        await service.claimRemembered('p1');
        expect(notify.raw).toHaveBeenCalledWith(english('member.auth.server_error.referral_not_new'), 'warning');
    });

    it('opens the sign-up page from an invitation address, the code remembered and in the address', () => {
        const go = (code: string, to?: string) => TestBed.runInInjectionContext(() =>
            TestBed.inject(Router).serializeUrl(inviteGuard(to)({ paramMap: convertToParamMap({ code }) } as never, {} as never) as never));
        expect(go('bcdf34')).toBe('/signup?ref=BCDF34');
        expect(rememberedReferralCode()).toEqual({ code: 'BCDF34', typed: false });
        expect(go('BCDF34', '/signup?from=friend')).toBe('/signup?from=friend&ref=BCDF34');
        expect(go('nonsense')).toBe('/signup');
    });
});

describe('every refusal has its words', () => {
    it.each(['en', 'hi'])('in %s', async (lang) => {
        const { readFileSync } = await import('node:fs');
        const words = JSON.parse(readFileSync(`src/assets/i18n/${lang}.json`, 'utf8')).member.auth.server_error as Record<string, string>;
        const source = ['join', 'callables'].map((file) => readFileSync(`functions/src/referrals/${file}.ts`, 'utf8')).join('\n');
        const reasons = new Set([...source.matchAll(/'(referral-[a-z-]+)'/g)].map((match) => match[1]));
        reasons.delete('referral-rule'); // The admin page marks the rule itself.
        expect(reasons.size).toBeGreaterThan(6);
        for (const reason of reasons) expect(words[reason.replace(/-/g, '_')], reason).toBeTruthy();
    });
});
