import { ChangeDetectionStrategy, Component, computed, DestroyRef, DOCUMENT, effect, ElementRef, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRouteSnapshot, NavigationEnd, Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { filter } from 'rxjs';
import { FeedbackService, MAX_MESSAGE_LENGTH } from '../../../app/core/feedback/feedback.service';
import { isAdminUrl } from '../../../app/core/i18n/member-languages';
import { FullScreenService } from '../../../app/core/layout/full-screen.service';
import { APP_VERSION } from '../../../app/core/version/app-version';
import { canRecordVoice, MAX_VOICE_SECONDS, VoiceRecorder, type VoiceNote } from '../../../app/core/feedback/voice-recorder';
import { placeButton, type Placement } from './button-placement';

type Stage = 'compose' | 'sending' | 'sent';

/** Whether any route on the way to this page says `data: { feedbackButton: false }`. */
export function routeHidesFeedback(snapshot: ActivatedRouteSnapshot | null): boolean {
    for (let node = snapshot; node; node = node.firstChild) {
        if (node.data?.['feedbackButton'] === false) return true;
    }
    return false;
}

/** What the open page means for the button. */
interface Here {
    /** Its route says `feedbackButton: false`. */
    hides: boolean;
    /** An admin page: /admin or anything below it. */
    admin: boolean;
    /** Any address that starts with /admin, where the button needs the admin pages switch. */
    needsAdminSwitch: boolean;
}

/** On <html> while the button shows on an admin page: the admin shell keeps room for it under the page (admin.page.ts). */
export const FEEDBACK_ROOM_CLASS = 'arc-feedback-room';
/** How often the button looks at what is under it on an admin page, in milliseconds. */
const LOOK_EVERY = 250;
const IN_PLACE: Placement = { covered: false, lift: 0 };

/** m:ss */
export function clock(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * The feedback button and its panel (docs/features/feedback.html), placed once in the app
 * root. The button shows to signed-in people when an admin turned it on, except
 * on pages that hide it (`data: { feedbackButton: false }`) and full-screen pages
 * (`data: { fullScreen: true }`), and on admin pages only with their own switch
 * (Settings/feedback, `adminPages`). There the host has the class `fb-on-admin`, for an
 * app's styles, and the button keeps clear of panels and bars (button-placement.ts).
 * The panel opens from the button, or from an app's own button through
 * FeedbackService.openPanel().
 */
@Component({
    selector: 'arc-feedback',
    standalone: true,
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { 'data-feedback-ignore': '', '[class.fb-on-admin]': 'onAdmin()' },
    template: `
        @if (showButton()) {
            <button #button type="button" class="fb-button" [class.fb-covered]="placement().covered"
                [style.--fb-lift.px]="placement().lift || null" (click)="feedback.openPanel()"
                [attr.aria-label]="'common.feedback.title' | transloco">
                <i class="fa-solid fa-comment-dots" aria-hidden="true"></i>
                <span class="fb-button-label">{{ 'common.feedback.button' | transloco }}</span>
            </button>
        }

        @if (feedback.panelOpen()) {
            <div class="fb-backdrop" (click)="close()"></div>
            <section class="fb-panel" role="dialog" aria-modal="true" [attr.aria-label]="'common.feedback.title' | transloco">
                <header class="fb-head">
                    <h2>{{ 'common.feedback.title' | transloco }}</h2>
                    <button type="button" class="btn-close" [attr.aria-label]="'common.actions.close' | transloco" (click)="close()"></button>
                </header>

                @if (stage() === 'sent') {
                    <p class="fb-thanks"><i class="fa-solid fa-circle-check"></i> {{ 'common.feedback.thanks' | transloco }}</p>
                } @else {
                    <textarea class="form-control" rows="4" [maxLength]="maxLength"
                        [placeholder]="'common.feedback.placeholder' | transloco"
                        [value]="message()" (input)="message.set($any($event.target).value)"
                        [disabled]="stage() === 'sending'"></textarea>

                    @if (voiceSupported) {
                        <div class="fb-voice">
                            @if (voice(); as note) {
                                <audio controls [src]="voiceUrl()"></audio>
                                <button type="button" class="btn btn-link btn-sm text-danger" (click)="deleteVoice()"
                                    [disabled]="stage() === 'sending'" [attr.aria-label]="'common.feedback.delete_voice' | transloco">
                                    <i class="fa-solid fa-trash-can"></i>
                                </button>
                            } @else if (recording()) {
                                <span class="fb-rec-dot" aria-hidden="true"></span>
                                <span class="fb-rec-time">{{ clock(elapsed()) }} / {{ clock(maxVoice) }}</span>
                                <button type="button" class="btn btn-outline-danger btn-sm" (click)="stopRecording()">
                                    <i class="fa-solid fa-stop"></i> {{ 'common.feedback.stop' | transloco }}
                                </button>
                            } @else {
                                <button type="button" class="btn btn-outline-secondary btn-sm" (click)="startRecording()"
                                    [disabled]="stage() === 'sending' || startingMic()">
                                    <i class="fa-solid fa-microphone"></i> {{ 'common.feedback.record' | transloco }}
                                </button>
                            }
                        </div>
                        @if (micBlocked()) {
                            <p class="fb-note text-danger">{{ 'common.feedback.mic_blocked' | transloco }}</p>
                        }
                    }

                    @if (feedback.capturing()) {
                        <div class="fb-shot">
                            <span class="fb-shot-wait"><span class="spinner-border spinner-border-sm" aria-hidden="true"></span></span>
                            <div>
                                <span>{{ 'common.feedback.taking_screenshot' | transloco }}</span>
                                <button type="button" class="btn btn-link btn-sm p-0" (click)="removeScreenshot()">
                                    {{ 'common.feedback.remove_screenshot' | transloco }}</button>
                            </div>
                        </div>
                    } @else if (screenshotUrl(); as url) {
                        <div class="fb-shot">
                            <img [src]="url" [alt]="'common.feedback.screenshot' | transloco" />
                            <div>
                                <span>{{ 'common.feedback.screenshot' | transloco }}</span>
                                <button type="button" class="btn btn-link btn-sm p-0" (click)="removeScreenshot()"
                                    [disabled]="stage() === 'sending'">{{ 'common.feedback.remove_screenshot' | transloco }}</button>
                            </div>
                        </div>
                    }

                    @if (error()) {
                        <p class="fb-note text-danger">{{ error() | transloco }}</p>
                    }

                    <footer class="fb-actions">
                        <button type="button" class="btn btn-link" (click)="close()">{{ 'common.actions.cancel' | transloco }}</button>
                        <button type="button" class="btn btn-primary" (click)="send()" [disabled]="!canSend()">
                            {{ (stage() === 'sending' ? 'common.feedback.sending' : 'common.feedback.send') | transloco }}
                        </button>
                    </footer>
                }
                @if (versionText) {
                    <!-- The build they are on, sent with the feedback too (docs/app/version.html). -->
                    <p class="fb-version">{{ 'common.feedback.version' | transloco: { version: versionText } }}</p>
                }
            </section>
        }
    `,
    styles: [`
        .fb-button {
            position: fixed;
            right: 1rem;
            bottom: calc(max(1rem, env(safe-area-inset-bottom)) + var(--fb-lift, 0px));
            z-index: 1070;
            display: inline-flex;
            align-items: center;
            gap: 0.5rem;
            padding: 0.5rem 0.875rem;
            border: 0;
            border-radius: 999px;
            background: #1f2937;
            color: #fff;
            font-size: 0.875rem;
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2);
            cursor: pointer;
            transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
        }
        /* A little lighter and lifted on hover; the theme's focus ring for the keyboard, light and dark. */
        .fb-button:hover:not(:disabled) {
            background: #374151;
            box-shadow: 0 8px 22px rgba(0, 0, 0, 0.28);
            transform: translateY(-1px);
        }
        .fb-button:focus-visible {
            outline: 2px solid var(--bs-primary);
            outline-offset: 2px;
            box-shadow: 0 6px 18px rgba(0, 0, 0, 0.2), 0 0 0 0.3rem var(--bs-focus-ring-color);
        }
        .fb-button:disabled { opacity: 0.8; cursor: default; }
        @media (prefers-reduced-motion: reduce) {
            .fb-button { transition: none; }
            .fb-button:hover:not(:disabled) { transform: none; }
        }
        @media (max-width: 575px) {
            .fb-button { padding: 0.625rem 0.75rem; }
            .fb-button-label { display: none; }
        }
        /* On an admin page, under the dialog layer (1000) and gone while a side panel is open.
           The edge keeps it apart from the dark look's cards. */
        :host(.fb-on-admin) .fb-button { z-index: 900; border: 1px solid light-dark(transparent, #6b7280); }
        .fb-button.fb-covered { visibility: hidden; }
        .fb-backdrop {
            position: fixed;
            inset: 0;
            z-index: 1090;
            background: rgba(0, 0, 0, 0.35);
        }
        .fb-panel {
            position: fixed;
            z-index: 1091;
            right: 1rem;
            bottom: 1rem;
            width: min(420px, calc(100vw - 2rem));
            max-height: calc(100vh - 2rem);
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 0.75rem;
            padding: 1rem 1.25rem;
            border-radius: 14px;
            background: var(--bs-body-bg, light-dark(#fff, #1e2124));
            color: var(--bs-body-color, light-dark(#212529, #c5c9cd));
            box-shadow: 0 16px 40px rgba(0, 0, 0, 0.25);
        }
        @media (max-width: 575px) {
            .fb-panel {
                left: 0;
                right: 0;
                bottom: 0;
                width: 100%;
                border-radius: 16px 16px 0 0;
                padding-bottom: max(1rem, env(safe-area-inset-bottom));
            }
        }
        .fb-head { display: flex; align-items: center; justify-content: space-between; }
        .fb-head h2 { font-size: 1.05rem; font-weight: 600; margin: 0; }
        .fb-voice { display: flex; align-items: center; gap: 0.5rem; min-height: 2.25rem; }
        .fb-voice audio { flex: 1 1 auto; min-width: 0; height: 2.25rem; }
        .fb-rec-dot { width: 0.625rem; height: 0.625rem; border-radius: 50%; background: #dc3545; animation: fb-pulse 1s infinite; }
        .fb-rec-time { font-variant-numeric: tabular-nums; font-size: 0.875rem; }
        @keyframes fb-pulse { 50% { opacity: 0.3; } }
        .fb-shot { display: flex; gap: 0.75rem; align-items: center; font-size: 0.85rem; }
        .fb-shot-wait { width: 88px; height: 64px; display: grid; place-items: center; border: 1px dashed var(--bs-border-color, light-dark(#dee2e6, #33383c)); border-radius: 6px; }
        .fb-shot img { width: 88px; max-height: 120px; object-fit: cover; object-position: top; border: 1px solid var(--bs-border-color, light-dark(#dee2e6, #33383c)); border-radius: 6px; }
        .fb-shot div { display: flex; flex-direction: column; align-items: flex-start; gap: 0.125rem; color: var(--bs-secondary-color, light-dark(#6c757d, #838c95)); }
        .fb-note { font-size: 0.85rem; margin: 0; }
        .fb-thanks { margin: 0.5rem 0 0.75rem; font-size: 0.95rem; }
        .fb-thanks i { color: #198754; margin-right: 0.375rem; }
        /* Its own look, whatever a site stylesheet does to footer elements. */
        .fb-actions { display: flex; justify-content: flex-end; gap: 0.5rem; background: none; color: inherit; padding: 0; text-align: right; }
        .fb-version { margin: 0; font-size: 0.75rem; color: var(--bs-secondary-color, light-dark(#6c757d, #838c95)); user-select: all; }
    `],
})
export class FeedbackComponent {
    readonly feedback = inject(FeedbackService);
    private router = inject(Router);
    private fullScreen = inject(FullScreenService);
    private document = inject(DOCUMENT);
    private host: HTMLElement = inject(ElementRef).nativeElement;
    private button = viewChild<ElementRef<HTMLElement>>('button');

    readonly maxLength = MAX_MESSAGE_LENGTH;
    readonly maxVoice = MAX_VOICE_SECONDS;
    /** The build's version, "v1.2.0.25 android", or '' for none (docs/app/version.html). */
    versionText = APP_VERSION.text;
    readonly voiceSupported = canRecordVoice();
    readonly clock = clock;

    /**
     * Hidden until the first page is known: before the first navigation ends no
     * route has been read, so a full-screen or admin page would show the button for
     * a moment. This component loads when the page is idle, which can be after that
     * navigation, so it then reads the page it opened on at once.
     */
    private readonly here = signal<Here | null>(this.router.navigated ? this.readPage() : null);
    /** The open page is an admin page, whether or not the button shows there. */
    readonly onAdmin = computed(() => this.here()?.admin === true);
    readonly showButton = computed(() => {
        const here = this.here();
        return this.feedback.available() && !!here && !here.hides && !this.fullScreen.active()
            && (!here.needsAdminSwitch || this.feedback.adminPages());
    });
    /** Where the button goes on an admin page, so it is never over a panel or a bar. */
    readonly placement = signal<Placement>(IN_PLACE);

    readonly stage = signal<Stage>('compose');
    readonly message = signal('');
    readonly voice = signal<VoiceNote | null>(null);
    readonly recording = signal(false);
    /** Waiting for the microphone (the permission prompt): the Record button waits too. */
    readonly startingMic = signal(false);
    readonly elapsed = signal(0);
    readonly micBlocked = signal(false);
    readonly error = signal('');

    readonly screenshotUrl = signal<string | null>(null);
    readonly voiceUrl = signal<string | null>(null);
    readonly canSend = computed(() =>
        this.stage() === 'compose' && !this.recording() && (this.message().trim().length > 0 || !!this.voice()));

    private recorder: VoiceRecorder | null = null;
    /** The recorder whose microphone is still starting; cleared when the panel closes. */
    private starting: VoiceRecorder | null = null;
    private ticker: ReturnType<typeof setInterval> | null = null;
    private closeTimer: ReturnType<typeof setTimeout> | null = null;

    constructor() {
        this.feedback.start();
        this.router.events.pipe(filter((e) => e instanceof NavigationEnd), takeUntilDestroyed()).subscribe(() => {
            this.here.set(this.readPage());
        });
        // A preview of the screenshot, freed when it changes.
        effect((onCleanup) => {
            const shot = this.feedback.screenshot();
            const url = shot ? URL.createObjectURL(shot) : null;
            this.screenshotUrl.set(url);
            onCleanup(() => url && URL.revokeObjectURL(url));
        });
        effect((onCleanup) => {
            const note = this.voice();
            const url = note ? URL.createObjectURL(note.blob) : null;
            this.voiceUrl.set(url);
            onCleanup(() => url && URL.revokeObjectURL(url));
        });
        // On an admin page the button watches what is under it. It looks on a timer, since a
        // panel can open from anything, and one drawn in Shadow DOM tells the page nothing.
        effect((onCleanup) => {
            if (!this.button() || !this.onAdmin()) return;
            const look = () => untracked(() => this.look());
            look();
            const timer = setInterval(look, LOOK_EVERY);
            onCleanup(() => {
                clearInterval(timer);
                this.placement.set(IN_PLACE);
                this.keepRoom(false);
            });
        });
        inject(DestroyRef).onDestroy(() => this.reset());
    }

    /**
     * Start a voice note. The microphone can take a while (the permission
     * prompt), so a second press waits, and if the panel closed in the meantime
     * the microphone is released as soon as it starts (review F): it used to
     * record, unseen, for up to the time limit.
     */
    async startRecording(): Promise<void> {
        if (this.recorder || this.starting) return;
        this.micBlocked.set(false);
        const recorder = new VoiceRecorder();
        recorder.onLimit = (note) => this.recorded(note);
        this.starting = recorder;
        this.startingMic.set(true);
        try {
            await recorder.start();
        } catch {
            if (this.starting === recorder) {
                this.starting = null;
                this.startingMic.set(false);
                this.micBlocked.set(true);
            }
            return;
        }
        if (this.starting !== recorder) {
            recorder.cancel();
            return;
        }
        this.starting = null;
        this.startingMic.set(false);
        this.recorder = recorder;
        this.recording.set(true);
        this.elapsed.set(0);
        this.ticker = setInterval(() => this.elapsed.set(recorder.elapsed()), 250);
    }

    async stopRecording(): Promise<void> {
        this.recorded(await this.recorder?.stop() ?? null);
    }

    deleteVoice(): void {
        this.voice.set(null);
    }

    removeScreenshot(): void {
        this.feedback.removeScreenshot();
    }

    async send(): Promise<void> {
        if (!this.canSend()) return;
        this.stage.set('sending');
        this.error.set('');
        try {
            await this.feedback.screenshotReady(); // a second or two at most
            await this.feedback.send({ message: this.message(), screenshot: this.feedback.screenshot(), voice: this.voice() });
            this.stage.set('sent');
            this.closeTimer = setTimeout(() => this.close(), 2500);
        } catch (err) {
            console.error('Feedback: could not send.', err);
            this.error.set('common.feedback.send_failed');
            this.stage.set('compose');
        }
    }

    close(): void {
        if (this.stage() === 'sending') return;
        this.reset();
        this.feedback.closePanel();
    }

    private readPage(): Here {
        const url = this.router.url;
        // The Visual Editor's frame is a preview of the page being edited, not a screen of its own.
        const inEditor = window.self !== window.top && /^\/admin\/preview(-page)?\//.test(url);
        return {
            hides: inEditor || routeHidesFeedback(this.router.routerState.snapshot.root),
            admin: isAdminUrl(url),
            needsAdminSwitch: url.startsWith('/admin'),
        };
    }

    /** Moves or hides the button for what is under it now, and keeps room for it under the page. */
    private look(): void {
        const button = this.button()?.nativeElement;
        const box = button?.getBoundingClientRect();
        // An app's stylesheet can hide the button here: then there is nothing to place or keep room for.
        const drawn = !!box && box.width > 0;
        this.keepRoom(drawn);
        if (!drawn) return;
        const now = this.placement();
        const usual = { left: box.left, right: box.right, top: box.top + now.lift, bottom: box.bottom + now.lift };
        const next = placeButton(this.document, usual, window.innerHeight,
            (el) => this.host.contains(el) || !!el.closest('.cdk-overlay-container'));
        if (next.covered !== now.covered || next.lift !== now.lift) this.placement.set(next);
    }

    private keepRoom(on: boolean): void {
        this.document.documentElement.classList.toggle(FEEDBACK_ROOM_CLASS, on);
    }

    private recorded(note: VoiceNote | null): void {
        if (this.ticker) clearInterval(this.ticker);
        this.ticker = null;
        this.recorder = null;
        this.recording.set(false);
        if (note) this.voice.set(note);
    }

    private reset(): void {
        this.recorder?.cancel();
        this.recorder = null;
        this.starting = null;
        this.startingMic.set(false);
        if (this.ticker) clearInterval(this.ticker);
        if (this.closeTimer) clearTimeout(this.closeTimer);
        this.ticker = null;
        this.closeTimer = null;
        this.recording.set(false);
        this.stage.set('compose');
        this.message.set('');
        this.voice.set(null);
        this.micBlocked.set(false);
        this.error.set('');
    }
}
