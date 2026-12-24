import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, DestroyRef, ElementRef, inject, input, linkedSignal, model, output, signal, untracked, viewChild } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { ReferralService } from '../../../app/core/referrals/referrals.service';
import { cleanReferralCode, CODE_LENGTH, neverInACode } from '../../../app/core/referrals/referral-code';

type CodeState = 'empty' | 'typing' | 'format' | 'letters' | 'checking' | 'found' | 'unknown' | 'unchecked';

/** How long typing pauses before the server is asked. */
export const CODE_CHECK_PAUSE_MS = 400;

/**
 * An optional box for a friend's code (docs/app/referrals.html#code-box), on the sign-up page and on
 * any screen of a project. It says at once when a code cannot be right, and asks the server
 * whether it is someone's. The form around it asks `ready()` before it goes on: false only
 * while the box holds a code that is wrong. A check that could not be made never stops anyone.
 *
 * With `asLink` the box waits behind "Have a referral code?", for a form most people fill in
 * without one: an empty box in the way reads as something they must have. A wrong code then has
 * "Continue without it" beside it, which empties the box and fires `skipped`.
 */
@Component({
    selector: 'arc-referral-code-input',
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (!open()) {
        <button type="button" class="code-link" (click)="show()" [disabled]="disabled()">{{ 'member.referral.code_link' | transloco }}</button>
        } @else {
        <label class="form-label" [class.auth-field-label]="inside()" [for]="inputId()">{{ 'member.referral.code_label' | transloco }}</label>
        <div [class]="inside() ? 'auth-field' : 'input-group has-validation'">
            <span [class]="inside() ? 'auth-field-icon' : 'input-group-text'" aria-hidden="true"><i class="fas fa-gift"></i></span>
            <input #box type="text" class="form-control" [id]="inputId()" [value]="value()" [disabled]="disabled()"
                maxlength="20" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false"
                [placeholder]="'member.referral.code_placeholder' | transloco"
                [class.is-invalid]="bad()" [class.is-valid]="state() === 'found'"
                [attr.aria-invalid]="bad()" [attr.aria-describedby]="inputId() + '-status'"
                (input)="typed($any($event.target).value)" (blur)="left()" />
        </div>
        <div class="code-status small mt-1" [id]="inputId() + '-status'" [attr.role]="bad() ? 'alert' : 'status'"
            [class.text-danger]="bad()" [class.auth-field-error]="inside() && bad()" [class.text-success]="state() === 'found'"
            [class.text-body-secondary]="!bad() && state() !== 'found'">
            @switch (state()) {
                @case ('format') { {{ 'member.referral.code_format' | transloco: { length } }} }
                @case ('letters') { {{ 'member.referral.code_letters' | transloco: { letters: strange() } }} }
                @case ('checking') { {{ 'member.referral.code_checking' | transloco }} }
                @case ('found') { {{ 'member.referral.code_found' | transloco }} }
                @case ('unknown') { {{ 'member.referral.code_unknown' | transloco }} }
                @default { {{ 'member.referral.code_hint' | transloco }} }
            }
        </div>
        @if (asLink() && bad()) {
        <button type="button" class="code-link" (click)="skip()" [disabled]="disabled()">{{ 'member.referral.code_skip' | transloco }}</button>
        }
        }
    `,
    styles: [`:host { display: block; } .code-status { min-height: 1.25rem; } input:not(:placeholder-shown) { text-transform: uppercase; }
        .code-link { display: block; margin: 0 auto; padding: 10px 12px; min-height: 44px; border: 0; background: none; font: inherit; color: var(--arc-sign-in-link-color, var(--bs-link-color, #0d6efd)); }
        .code-link:hover { text-decoration: underline; }
        .code-link:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; border-radius: 6px; }`],
})
export class ReferralCodeInputComponent {
    private readonly referrals = inject(ReferralService);
    readonly value = model('');
    readonly disabled = input(false);
    /** On the sign-in page: drawn as its fields are. */
    readonly inside = input(false);
    readonly inputId = input('referral-code');
    /** Wait behind "Have a referral code?" until it is tapped. A box that already holds a code is open. */
    readonly asLink = input(false);
    /** "Continue without it": the box is empty now, and the form may go on. */
    readonly skipped = output<void>();
    readonly length = CODE_LENGTH;

    readonly state = signal<CodeState>('empty');
    readonly bad = computed(() => this.state() === 'format' || this.state() === 'letters' || this.state() === 'unknown');
    /** What is in the box that no code has ("8"), so the message can name it. */
    readonly strange = computed(() => neverInACode(this.value()).join(', '));
    readonly open = linkedSignal(() => !this.asLink() || !!untracked(this.value));
    private readonly box = viewChild<ElementRef<HTMLInputElement>>('box');
    private readonly changes = inject(ChangeDetectorRef);
    private timer: ReturnType<typeof setTimeout> | undefined;
    private asked = 0;

    constructor() {
        inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    }

    show(): void {
        this.open.set(true);
        // Drawn now, not on the next pass: an iPhone opens its keyboard only for a focus made inside the tap.
        this.changes.detectChanges();
        this.box()?.nativeElement.focus();
    }

    skip(): void {
        this.typed('');
        this.open.set(false);
        this.skipped.emit();
    }

    typed(raw: string): void {
        this.value.set(raw);
        clearTimeout(this.timer);
        this.asked++;
        if (!raw.trim()) this.state.set('empty');
        else if (cleanReferralCode(raw)) {
            this.state.set('checking');
            this.timer = setTimeout(() => void this.check(), CODE_CHECK_PAUSE_MS);
        } else {
            // Six characters and still not a code: say why. Fewer are still being typed.
            const full = raw.replace(/[\s-]/g, '').length >= CODE_LENGTH;
            this.state.set(!full ? 'typing' : this.strange() ? 'letters' : 'format');
        }
    }

    /** Leaving the box with too few characters is a mistake; while typing it was not yet. */
    left(): void {
        if (this.state() === 'typing') this.state.set('format');
    }

    /** Whether the form can go on: the box is empty, or its code is not known to be wrong. */
    async ready(): Promise<boolean> {
        clearTimeout(this.timer);
        this.left();
        if (this.state() === 'checking' || this.state() === 'unchecked') await this.check();
        return !this.bad();
    }

    /** The code to send, or null for an empty box. */
    code(): string | null {
        return cleanReferralCode(this.value());
    }

    private async check(): Promise<void> {
        const code = this.code();
        if (!code) return;
        const asked = ++this.asked;
        this.state.set('checking');
        let found: boolean | null = null;
        try {
            found = await this.referrals.codeExists(code);
        } catch { /* offline, or too many tries: the server says when the code is used */ }
        if (asked === this.asked) this.state.set(found === null ? 'unchecked' : found ? 'found' : 'unknown');
    }
}
