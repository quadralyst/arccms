import {
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    afterRenderEffect,
    computed,
    inject,
    input,
    output,
    signal,
    untracked,
    viewChildren,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { extractCode } from '../../utils/identifier.util';

/**
 * A row of single-digit boxes for a one-time code or a PIN.
 *
 * Typing moves to the next box, Backspace moves back. Pasting anywhere (or the
 * phone offering the code from an SMS) fills every box, even from a whole
 * message like "Your code is 482913". `completed` fires as soon as the last
 * digit is in, so the page can verify without a button press.
 *
 * The first box takes the cursor as soon as it can (specs/sign-in-strength-spec.md,
 * SS-D12): on open, and again when the boxes turn usable while still empty, since a
 * page often shows them while its request is still running and a disabled box
 * cannot take focus. It never takes the cursor from a field someone is typing in.
 */
@Component({
    selector: 'arc-code-input',
    standalone: true,
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="code-boxes" role="group" [attr.aria-label]="label() || ('common.code_input.label' | transloco)">
            @for (digit of digits(); track $index) {
                <input #box
                    class="code-box"
                    [class.is-invalid]="invalid()"
                    [type]="masked() ? 'password' : 'text'"
                    inputmode="numeric"
                    pattern="[0-9]*"
                    [attr.autocomplete]="$index === 0 && oneTimeCode() ? 'one-time-code' : 'off'"
                    [attr.aria-label]="'common.code_input.digit' | transloco: { label: label() || ('common.code_input.label' | transloco), n: $index + 1, total: length() }"
                    [attr.maxlength]="$index === 0 ? length() : 1"
                    [value]="digit"
                    [disabled]="disabled()"
                    (input)="onInput($index, $event)"
                    (keydown)="onKeydown($index, $event)"
                    (paste)="onPaste($index, $event)"
                    (focus)="select($event)" />
            }
        </div>
    `,
    // The sign-in page's field variables (docs/website/sign-in-page.html). Only the
    // website's stylesheet sets them, so the admin and member area keep these defaults.
    styles: [`
        :host { display: block; }
        .code-boxes { display: flex; gap: 8px; justify-content: center; }
        .code-box {
            /* Narrower than 44px when the row has less room (a 320px phone), never wider. */
            width: 44px; min-width: 0; height: var(--arc-sign-in-field-height, 52px); padding: 0;
            text-align: center; font-size: 1.4rem; font-weight: 600;
            border: var(--arc-sign-in-field-border, 1px solid light-dark(#ced4da, #3d4248));
            border-radius: var(--arc-sign-in-field-radius, 8px);
            background: var(--arc-sign-in-field-background, light-dark(#fff, #1e2124));
            color: var(--arc-sign-in-field-color, light-dark(#212529, #c5c9cd));
            box-shadow: var(--arc-sign-in-field-shadow, 0 1px 2px rgba(0, 0, 0, 0.06));
        }
        .code-box:focus {
            outline: none;
            border-color: var(--arc-sign-in-field-focus-border, #0d6efd);
            box-shadow: var(--arc-sign-in-field-focus-shadow, 0 0 0 3px rgba(13, 110, 253, 0.2));
        }
        .code-box.is-invalid { border-color: #dc3545; }
        .code-box:disabled { background: light-dark(#f1f3f5, #272b2e); }
        @media (max-width: 380px) { .code-boxes { gap: 6px; } .code-box { width: 40px; height: var(--arc-sign-in-field-height, 48px); } }
    `],
})
export class CodeInputComponent {
    readonly length = input(6);
    /** Hide the digits (a PIN). */
    readonly masked = input(false);
    readonly disabled = input(false);
    readonly invalid = input(false);
    /** Let the phone offer a code from an SMS (off for PINs). */
    readonly oneTimeCode = input(true);
    /** What the boxes are for, read out with each box: "Code" in the person's language when left out. */
    readonly label = input('');
    /** Put the cursor in the first box when it can take it. */
    readonly autofocus = input(true);

    /** Every box filled: the full code. */
    readonly completed = output<string>();
    /** Any change: the digits so far. */
    readonly changed = output<string>();

    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly boxes = viewChildren<ElementRef<HTMLInputElement>>('box');
    private readonly entered = signal<string[]>([]);

    readonly digits = computed(() => {
        const values = this.entered();
        return Array.from({ length: this.length() }, (_, i) => values[i] ?? '');
    });
    readonly value = computed(() => this.digits().join(''));

    constructor() {
        // Runs after each render that changed `disabled` or `autofocus`, so the boxes
        // in the page already carry the new `disabled`.
        afterRenderEffect(() => {
            if (this.disabled() || !this.autofocus()) return;
            untracked(() => {
                if (!this.value() && !this.typingElsewhere()) this.focus(0);
            });
        });
    }

    /** Empty every box and put the cursor in the first one. */
    reset(): void {
        this.entered.set([]);
        this.syncBoxes();
        setTimeout(() => this.focus(0));
    }

    /** Put a whole code in the boxes, as if pasted (fires `completed`). */
    fill(code: string): void {
        this.fillFrom(0, code.replace(/\D/g, ''));
    }

    focus(index = 0): void {
        this.boxes()[index]?.nativeElement.focus();
    }

    /** Someone has the cursor in another field on the page. */
    private typingElsewhere(): boolean {
        const active = this.host.nativeElement.ownerDocument.activeElement as HTMLElement | null;
        if (!active || this.host.nativeElement.contains(active)) return false;
        return active.isContentEditable || active.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]), textarea, select');
    }

    select(event: Event): void {
        (event.target as HTMLInputElement).select();
    }

    onInput(index: number, event: Event): void {
        const box = event.target as HTMLInputElement;
        const typed = box.value.replace(/\D/g, '');
        if (typed.length > 1) {
            // The phone filled the whole code into one box.
            this.fillFrom(index, typed);
            return;
        }
        this.setDigit(index, typed);
        box.value = typed;
        if (typed && index < this.length() - 1) this.focus(index + 1);
        this.emit();
    }

    onKeydown(index: number, event: KeyboardEvent): void {
        const box = event.target as HTMLInputElement;
        if (event.key === 'Backspace' && !box.value && index > 0) {
            event.preventDefault();
            this.setDigit(index - 1, '');
            this.syncBoxes();
            this.focus(index - 1);
            this.emit();
        } else if (event.key === 'ArrowLeft' && index > 0) {
            event.preventDefault();
            this.focus(index - 1);
        } else if (event.key === 'ArrowRight' && index < this.length() - 1) {
            event.preventDefault();
            this.focus(index + 1);
        }
    }

    onPaste(index: number, event: ClipboardEvent): void {
        const text = event.clipboardData?.getData('text') ?? '';
        event.preventDefault();
        const code = extractCode(text, this.length());
        if (code) {
            this.fillFrom(0, code);
        } else {
            this.fillFrom(index, text.replace(/\D/g, ''));
        }
    }

    private fillFrom(start: number, digits: string): void {
        const next = [...this.digits()];
        for (let i = 0; i < digits.length && start + i < this.length(); i++) next[start + i] = digits[i];
        this.entered.set(next);
        this.syncBoxes();
        const firstEmpty = next.findIndex((d) => !d);
        this.focus(firstEmpty === -1 ? this.length() - 1 : firstEmpty);
        this.emit();
    }

    private setDigit(index: number, digit: string): void {
        const next = [...this.digits()];
        next[index] = digit;
        this.entered.set(next);
    }

    /** Boxes the user typed into keep their own DOM value; write the model back. */
    private syncBoxes(): void {
        const digits = this.digits();
        this.boxes().forEach((box, i) => (box.nativeElement.value = digits[i]));
    }

    private emit(): void {
        const value = this.value();
        this.changed.emit(value);
        if (value.length === this.length() && /^\d+$/.test(value)) this.completed.emit(value);
    }
}
