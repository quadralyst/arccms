import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { ChangeDetectorRef, Component, computed, signal } from '@angular/core';
import { provideRouter, Router, type Routes } from '@angular/router';
import { translocoTestingModule } from '../../../test/transloco-test-providers';
import { FeedbackService } from '../../../app/core/feedback/feedback.service';
import { clock, FEEDBACK_ROOM_CLASS, FeedbackComponent, routeHidesFeedback } from './feedback.component';
import { FullScreenService } from '../../../app/core/layout/full-screen.service';

// A recorder whose microphone starts when the test says so (the permission prompt).
const recorders = vi.hoisted(() => [] as Array<{ release: () => void; cancel: ReturnType<typeof import('vitest').vi.fn> }>);
vi.mock('../../../app/core/feedback/voice-recorder', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../../app/core/feedback/voice-recorder')>();
    class FakeRecorder {
        onLimit: unknown = null;
        cancel = vi.fn();
        release!: () => void;
        start = () => new Promise<void>((resolve) => { this.release = resolve; });
        elapsed = () => 0;
        constructor() { recorders.push(this as never); }
    }
    return { ...real, canRecordVoice: () => true, VoiceRecorder: FakeRecorder };
});

describe('routeHidesFeedback and clock', () => {
    it('finds feedbackButton: false anywhere on the way to the page', () => {
        const leaf: any = { data: { feedbackButton: false }, firstChild: null };
        expect(routeHidesFeedback({ data: {}, firstChild: { data: {}, firstChild: leaf } } as any)).toBe(true);
        expect(routeHidesFeedback({ data: {}, firstChild: null } as any)).toBe(false);
    });

    it('shows minutes and seconds', () => {
        expect(clock(0)).toBe('0:00');
        expect(clock(75)).toBe('1:15');
    });
});

describe('FeedbackComponent', () => {
    const available = signal(true);
    const adminPages = signal(false);
    const panelOpen = signal(false);
    const service = {
        start: vi.fn(),
        available: computed(() => available()),
        adminPages,
        panelOpen,
        capturing: signal(false),
        screenshot: signal<Blob | null>(null),
        openPanel: vi.fn(() => panelOpen.set(true)),
        closePanel: vi.fn(() => panelOpen.set(false)),
        removeScreenshot: vi.fn(() => service.screenshot.set(null)),
        screenshotReady: vi.fn(async () => undefined),
        send: vi.fn(async () => undefined),
    };

    @Component({ standalone: true, template: '' })
    class BlankPage {}

    /**
     * The button as the app root makes it: it loads when the page is idle, by default
     * after the first navigation ended (`navigateTo`), or before it (null).
     */
    async function render(options: { routes?: Routes; navigateTo?: string | null } = {}) {
        TestBed.configureTestingModule({
            imports: [FeedbackComponent, translocoTestingModule()],
            providers: [provideRouter(options.routes ?? [{ path: '**', component: BlankPage }]), { provide: FeedbackService, useValue: service }],
        });
        const navigateTo = options.navigateTo === undefined ? '/' : options.navigateTo;
        if (navigateTo !== null) await TestBed.inject(Router).navigateByUrl(navigateTo);
        const fixture = TestBed.createComponent(FeedbackComponent);
        fixture.detectChanges();
        await fixture.whenStable();
        return fixture;
    }
    const buttonNamed = (el: HTMLElement, text: string) =>
        [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;

    beforeEach(() => {
        TestBed.resetTestingModule();
        vi.clearAllMocks();
        available.set(true);
        adminPages.set(false);
        panelOpen.set(false);
        service.screenshot.set(null);
    });

    it('shows the button only when feedback is available', async () => {
        const fixture = await render();
        expect(fixture.nativeElement.querySelector('.fb-button')).not.toBeNull();
        available.set(false);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull();
    });

    it('hides the button on a full-screen page, but an app can still open the panel there', async () => {
        const fixture = await render();
        const fullScreen = TestBed.inject(FullScreenService);
        fullScreen.active.set(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull();
        service.openPanel();
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-panel')).not.toBeNull();
        fullScreen.active.set(false);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-button')).not.toBeNull();
    });

    it('keeps the button hidden until the first page is known, so a full-screen page never shows it', async () => {
        let letIn!: (ok: boolean) => void;
        const routes: Routes = [
            { path: 'play', component: BlankPage, data: { fullScreen: true }, canActivate: [() => new Promise<boolean>((r) => { letIn = r; })] },
            { path: '**', component: BlankPage },
        ];
        const fixture = await render({ routes, navigateTo: null });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.fb-button')).toBeNull(); // no navigation yet

        const router = TestBed.inject(Router);
        const opening = router.navigateByUrl('/play');
        await vi.waitFor(() => expect(letIn).toBeTypeOf('function'));
        fixture.detectChanges();
        expect(el.querySelector('.fb-button')).toBeNull(); // the route's guard is still running

        letIn(true);
        await opening;
        fixture.detectChanges();
        expect(el.querySelector('.fb-button')).toBeNull(); // a full-screen page

        await router.navigateByUrl('/home');
        fixture.detectChanges();
        expect(el.querySelector('.fb-button')).not.toBeNull(); // an ordinary page
    });

    it('shows the button once the first ordinary page opens', async () => {
        const fixture = await render({ navigateTo: null });
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.fb-button')).toBeNull();
        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();
        expect(el.querySelector('.fb-button')).not.toBeNull();
    });

    it('reads the page at once when it loads after the first navigation ended', async () => {
        const fixture = await render({ navigateTo: '/admin/dashboard' });
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull(); // an admin page
        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-button')).not.toBeNull();
    });

    it('shows the button on an admin page once its switch is on, and marks the host there either way', async () => {
        const fixture = await render({ navigateTo: '/admin/contacts' });
        const host = fixture.nativeElement as HTMLElement;
        expect(host.classList.contains('fb-on-admin')).toBe(true);
        expect(host.querySelector('.fb-button')).toBeNull();
        adminPages.set(true);
        fixture.detectChanges();
        expect(host.querySelector('.fb-button')).not.toBeNull();

        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();
        expect(host.classList.contains('fb-on-admin')).toBe(false);
        expect(host.querySelector('.fb-button')).not.toBeNull();
    });

    it('still hides the button on an admin page that says so, and on a full-screen one', async () => {
        adminPages.set(true);
        const routes: Routes = [
            { path: 'admin/quiet', component: BlankPage, data: { feedbackButton: false } },
            { path: 'admin/edit', component: BlankPage, data: { fullScreen: true } },
            { path: '**', component: BlankPage },
        ];
        const fixture = await render({ routes, navigateTo: '/admin/quiet' });
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull();
        await TestBed.inject(Router).navigateByUrl('/admin/edit');
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull();
    });

    it('takes an address that only begins like /admin for an ordinary page, with the button as before', async () => {
        const fixture = await render({ navigateTo: '/administration' });
        expect(fixture.nativeElement.classList.contains('fb-on-admin')).toBe(false);
        expect(fixture.nativeElement.querySelector('.fb-button')).toBeNull();
    });

    it('keeps room under an admin page while the button is drawn, and gives it back', async () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 1, right: 101, top: 700, bottom: 740, width: 100, height: 40 } as DOMRect);
        document.elementsFromPoint = () => [];
        adminPages.set(true);
        const room = () => document.documentElement.classList.contains(FEEDBACK_ROOM_CLASS);
        const fixture = await render({ navigateTo: '/admin/contacts' });
        expect(room()).toBe(true);
        adminPages.set(false);
        fixture.detectChanges();
        expect(room()).toBe(false);
        adminPages.set(true);
        fixture.detectChanges();
        expect(room()).toBe(true);
        await TestBed.inject(Router).navigateByUrl('/home');
        fixture.detectChanges();
        expect(room()).toBe(false);
        fixture.destroy();
        vi.restoreAllMocks();
    });

    it('opens the panel, sends the message, and thanks', async () => {
        const fixture = await render();
        const el = fixture.nativeElement as HTMLElement;
        (el.querySelector('.fb-button') as HTMLButtonElement).click();
        await fixture.whenStable();
        fixture.detectChanges();

        const send = buttonNamed(el, 'Send');
        expect(send.disabled).toBe(true); // nothing to send yet

        const text = el.querySelector('textarea')!;
        text.value = 'The lesson froze';
        text.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(send.disabled).toBe(false);

        send.click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(service.send).toHaveBeenCalledWith({ message: 'The lesson froze', screenshot: null, voice: null });
        expect(el.textContent).toContain('Thank you!');
    });

    it('shows the build\'s version at the foot, and nothing for a build with none (specs/app-version-spec.md AV-D10)', async () => {
        panelOpen.set(true);
        const fixture = await render();
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.fb-version')).toBeNull();
        fixture.componentInstance.versionText = 'v1.2.0.25 android';
        // The panel is OnPush: a plain field changed by hand needs a mark to be drawn again.
        fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
        fixture.detectChanges();
        expect(el.querySelector('.fb-version')!.textContent!.trim()).toBe('Version v1.2.0.25 android');
    });

    it('shows the screenshot and lets it be removed', async () => {
        service.screenshot.set(new Blob(['jpg'], { type: 'image/jpeg' }));
        panelOpen.set(true);
        const fixture = await render();
        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.fb-shot img')).not.toBeNull();
        buttonNamed(el, 'Remove').click();
        fixture.detectChanges();
        expect(service.screenshot()).toBeNull();
        expect(el.querySelector('.fb-shot img')).toBeNull();
    });

    it('says so when sending fails, and keeps the message', async () => {
        service.send.mockRejectedValueOnce(new Error('offline'));
        panelOpen.set(true);
        const fixture = await render();
        const el = fixture.nativeElement as HTMLElement;
        const text = el.querySelector('textarea')!;
        text.value = 'Hello';
        text.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        buttonNamed(el, 'Send').click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(el.textContent).toContain('Could not send');
        expect(el.querySelector('textarea')!.value).toBe('Hello');
    });

    it('releases the microphone when the panel closed while it was starting, and waits on a second press (review F)', async () => {
        recorders.length = 0;
        const fixture = await render();
        const c = fixture.componentInstance;
        const first = c.startRecording();
        void c.startRecording(); // a double click
        expect(recorders).toHaveLength(1);
        expect(c.startingMic()).toBe(true);

        c.close();
        recorders[0].release();
        await first;
        expect(recorders[0].cancel).toHaveBeenCalled();
        expect(c.recording()).toBe(false);
        expect(c.startingMic()).toBe(false);
    });
});
