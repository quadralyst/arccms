import {
    ChangeDetectionStrategy,
    Component,
    DestroyRef,
    ElementRef,
    afterRenderEffect,
    computed,
    inject,
    input,
    output,
    signal,
    untracked,
    viewChild,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { extractCode } from '../../utils/identifier.util';

/** How long the digit just typed on a phone shows before it becomes a dot, as a phone's own password fields do. */
export const PEEK_MS = 700;

/**
 * A row of boxes for a one-time code or a PIN.
 *
 * The boxes are only drawn: over them lies one clear field that takes the whole code.
 * With a field per digit the cursor moved on every digit, and Safari on an iPhone could
 * scroll the page each time. The field is never a password field either, nor styled as one
 * with -webkit-text-security: an iPhone offers "Use Strong Password?" on both, over the
 * number keys. A PIN is drawn as dots, and the field's own text is always clear.
 *
 * Pasting (or the phone offering the code from an SMS) fills every box, even from a whole
 * message like "Your code is 482913". `completed` fires as soon as the last digit is in,
 * so the page can verify without a button press.
 *
 * The field takes the cursor as soon as it can (specs/sign-in-strength-spec.md, SS-D12):
 * on open, and again when the boxes turn usable while still empty, since a page often
 * shows them while its request is still running and a disabled field cannot take focus.
 * It never takes the cursor from a field someone is typing in.
 */
@Component({
    selector: 'arc-code-input',
    standalone: true,
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="code-boxes">
            @for (digit of digits(); track $index) {
                <span class="code-box" aria-hidden="true"
                    [class.is-active]="active() === $index"
                    [class.is-empty]="!digit"
                    [class.is-invalid]="invalid()"
                    [class.is-disabled]="disabled()"
                    [class.is-dot]="masked() && !!digit && peek() !== $index">{{ masked() && digit && peek() !== $index ? '●' : digit }}</span>
            }
            <input #field type="text" class="code-field"
                inputmode="numeric"
                pattern="[0-9]*"
                autocorrect="off" autocapitalize="off" spellcheck="false"
                [attr.autocomplete]="oneTimeCode() ? 'one-time-code' : 'off'"
                [attr.aria-label]="label() || ('common.code_input.label' | transloco)"
                [attr.aria-invalid]="invalid()"
                [value]="value()"
                [disabled]="disabled()"
                (input)="onInput()"
                (paste)="onPaste($event)"
                (focus)="focused.set(true); toEnd()"
                (blur)="focused.set(false)"
                (click)="toEnd()" />
        </div>
    `,
    // The sign-in page's field variables (docs/website/sign-in-page.html). Only the
    // website's stylesheet sets them, so the admin and member area keep these defaults.
    styles: [`
        :host { display: block; }
        .code-boxes { position: relative; display: flex; gap: 8px; justify-content: center; }
        .code-box {
            /* Narrower than 44px when the row has less room (a 320px phone), never wider. */
            width: 44px; min-width: 0; height: var(--arc-sign-in-field-height, 52px); padding: 0; box-sizing: border-box;
            display: grid; place-items: center;
            font-size: 1.4rem; font-weight: 600; line-height: 1;
            border: var(--arc-sign-in-field-border, 1px solid light-dark(#ced4da, #3d4248));
            border-radius: var(--arc-sign-in-field-radius, 8px);
            background: var(--arc-sign-in-field-background, light-dark(#fff, #1e2124));
            color: var(--arc-sign-in-field-color, light-dark(#212529, #c5c9cd));
            box-shadow: var(--arc-sign-in-field-shadow, 0 1px 2px rgba(0, 0, 0, 0.06));
        }
        .code-box.is-dot { font-size: 1.1rem; }
        .code-box.is-active {
            border-color: var(--arc-sign-in-field-focus-border, #0d6efd);
            box-shadow: var(--arc-sign-in-field-focus-shadow, 0 0 0 3px rgba(13, 110, 253, 0.2));
        }
        .code-box.is-active.is-empty::after { content: ''; width: 2px; height: 1.4rem; background: currentColor; animation: code-caret 1.1s steps(1) infinite; }
        .code-box.is-invalid { border-color: #dc3545; }
        .code-box.is-disabled { background: light-dark(#f1f3f5, #272b2e); }
        /* The real field: over the boxes so a tap, a long press to paste and the phone's code
           offer all reach it, and clear so only the boxes show. 16px, or an iPhone zooms in. */
        .code-field {
            position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; outline: none; appearance: none;
            background: transparent; box-shadow: none; font-size: 16px; text-align: center; cursor: text;
            color: transparent; -webkit-text-fill-color: transparent; caret-color: transparent;
        }
        .code-field::selection { background: transparent; }
        .code-field:-webkit-autofill { transition: background-color 99999s; }
        .code-field:disabled { cursor: default; }
        @keyframes code-caret { 50% { opacity: 0; } }
        @media (prefers-reduced-motion: reduce) { .code-box.is-active.is-empty::after { animation: none; } }
        @media (max-width: 380px) { .code-boxes { gap: 6px; } .code-box { width: 40px; height: var(--arc-sign-in-field-height, 48px); } }
    `],
})
export class CodeInputComponent {
    readonly length = input(6);
    /** Draw the digits as dots (a PIN). */
    readonly masked = input(false);
    readonly disabled = input(false);
    readonly invalid = input(false);
    /** Let the phone offer a code from an SMS (off for PINs). */
    readonly oneTimeCode = input(true);
    /** What the boxes are for, read out by a screen reader: "Code" in the person's language when left out. */
    readonly label = input('');
    /** Take the cursor when the boxes can take it. */
    readonly autofocus = input(true);

    /** Every box filled: the full code. */
    readonly completed = output<string>();
    /** Any change: the digits so far. */
    readonly changed = output<string>();

    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

    readonly value = signal('');
    readonly digits = computed(() => Array.from({ length: this.length() }, (_, i) => this.value()[i] ?? ''));
    readonly focused = signal(false);
    /** The box the next digit goes in, while the field has the cursor. */
    readonly active = computed(() => (this.focused() ? Math.min(this.value().length, this.length() - 1) : -1));
    /** The box whose digit still shows, though the rest are dots. */
    readonly peek = signal(-1);
    private peeking: ReturnType<typeof setTimeout> | undefined;

    constructor() {
        // Runs after each render that changed `disabled` or `autofocus`, so the field
        // in the page already carries the new `disabled`.
        afterRenderEffect(() => {
            if (this.disabled() || !this.autofocus()) return;
            untracked(() => {
                if (!this.value() && !this.typingElsewhere()) this.focus();
            });
        });
        inject(DestroyRef).onDestroy(() => clearTimeout(this.peeking));
    }

    /** Empty every box and take the cursor. */
    reset(): void {
        this.put('');
        setTimeout(() => this.focus());
    }

    /** Put a whole code in the boxes, as if pasted (fires `completed`). */
    fill(code: string): void {
        this.put(code.replace(/\D/g, ''));
        this.focus();
        this.emit();
    }

    /** Take the cursor. The page stays where it is when the boxes are in sight: Safari on an iPhone scrolls on every move of the cursor. */
    focus(): void {
        this.field().nativeElement.focus({ preventScroll: this.inSight() });
    }

    /** All of the boxes show, above the keyboard. Counted on the page, where every browser agrees. */
    private inSight(): boolean {
        const view = this.host.nativeElement.ownerDocument.defaultView;
        const seen = view?.visualViewport;
        if (!view || !seen) return false;
        const { top, bottom } = this.host.nativeElement.getBoundingClientRect();
        return top + view.scrollY >= seen.pageTop && bottom + view.scrollY <= seen.pageTop + seen.height;
    }

    /** Someone has the cursor in another field on the page. */
    private typingElsewhere(): boolean {
        const active = this.host.nativeElement.ownerDocument.activeElement as HTMLElement | null;
        if (!active || this.host.nativeElement.contains(active)) return false;
        return active.isContentEditable || active.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), textarea, select');
    }

    /** The cursor stays after the last digit, where the lit box says the next one goes. */
    toEnd(): void {
        const field = this.field().nativeElement;
        field.setSelectionRange(field.value.length, field.value.length);
    }

    onInput(): void {
        const before = this.value();
        const text = this.field().nativeElement.value;
        // The phone may put a whole message in, not only the digits of the code.
        this.put((/\D/.test(text) && extractCode(text, this.length())) || text.replace(/\D/g, ''));
        const now = this.value();
        // A letter, or one digit too many: nothing changed, so nothing is sent again.
        if (now === before) return;
        if (now.length === before.length + 1) this.peekAt(now.length - 1);
        this.emit();
    }

    onPaste(event: ClipboardEvent): void {
        const text = event.clipboardData?.getData('text') ?? '';
        event.preventDefault();
        this.put(extractCode(text, this.length()) || this.value() + text.replace(/\D/g, ''));
        this.emit();
    }

    /** On a phone the digit just typed shows for a moment, so a slip is seen. Never on a computer's larger screen. */
    private peekAt(index: number): void {
        const view = this.host.nativeElement.ownerDocument.defaultView;
        if (!this.masked() || !view?.matchMedia?.('(pointer: coarse)')?.matches) return;
        clearTimeout(this.peeking);
        this.peek.set(index);
        this.peeking = setTimeout(() => this.peek.set(-1), PEEK_MS);
    }

    /** The digits held, and the field with them: what it holds now may be more than the code. */
    private put(digits: string): void {
        const kept = digits.slice(0, this.length());
        this.peek.set(-1);
        this.value.set(kept);
        const field = this.field().nativeElement;
        if (field.value !== kept) field.value = kept;
    }

    private emit(): void {
        const value = this.value();
        this.changed.emit(value);
        if (value.length === this.length()) this.completed.emit(value);
    }
}
