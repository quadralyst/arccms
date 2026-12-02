import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, model, signal } from '@angular/core';
import { TranslocoModule } from '@jsverse/transloco';
import { SignInService } from '../../../app/pages/(auth)/sign-in.service';
import { cleanUsername, usernameKey, usernameProblem, USERNAME_MAX, type UsernameProblem } from '../../utils/username-rule';

/** Where the live check of a username stands. */
export type UsernameState = 'empty' | 'format' | 'checking' | 'available' | 'taken' | 'failed';

/** How long typing pauses before the server is asked. */
export const USERNAME_CHECK_PAUSE_MS = 400;

/**
 * A username box that checks the name as it is typed (specs/usernames-terms-dark-spec.md):
 * its form at once ("Use 3 to 20 letters, numbers or underscores."), then, after a pause,
 * whether it is free ("Checking…", "That username is taken. Try …", "… is available").
 * Used on the sign-up step, the Choose a username step, the profile and Users, Edit.
 * `inside` draws it as the sign-in page's fields: its label and the @ inside the border.
 *
 * `current` is the name the record already has: typing it again is fine. `optional`
 * lets the box stay empty. The form around it asks `ready()` before saving: true once the
 * name is free (or empty and optional), waiting for an answer still on its way.
 */
@Component({
    selector: 'arc-username-input',
    imports: [TranslocoModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <label class="form-label" [class.auth-field-label]="inside()" [class.visually-hidden]="hideLabel()" [for]="inputId()">{{ 'member.auth.username_label' | transloco }}</label>
        <!-- inside: the sign-in page's field, the @ inside its border (src/sign-in-fields.css) -->
        <div [class]="inside() ? 'auth-field' : 'input-group has-validation'">
            <span [class]="inside() ? 'auth-field-icon' : 'input-group-text'" aria-hidden="true">&#64;</span>
            <input type="text" class="form-control" [id]="inputId()" [value]="value()" [disabled]="disabled()"
                [attr.maxlength]="max" autocomplete="username" autocapitalize="off" spellcheck="false"
                [placeholder]="'member.auth.username_placeholder' | transloco"
                [class.is-invalid]="bad()" [class.is-valid]="state() === 'available' && !!value()"
                [attr.aria-invalid]="bad()" [attr.aria-describedby]="inputId() + '-status'"
                (input)="typed($any($event.target).value)" />
        </div>
        <div class="username-status small mt-1" [id]="inputId() + '-status'" [attr.role]="bad() ? 'alert' : 'status'"
            [class.text-danger]="bad()" [class.auth-field-error]="inside() && bad()" [class.text-success]="state() === 'available' && !!value()" [class.text-body-secondary]="!bad() && state() !== 'available'">
            @switch (state()) {
                @case ('format') { {{ ('member.auth.username_error.' + problem()) | transloco }} }
                @case ('checking') { {{ 'member.auth.username_checking' | transloco }} }
                @case ('taken') {
                    @if (suggestion()) { {{ 'member.auth.username_taken_try' | transloco: { suggestion: suggestion() } }} }
                    @else { {{ 'member.auth.username_taken' | transloco }} }
                }
                @case ('available') { {{ value() ? ('member.auth.username_available' | transloco: { name: value() }) : '' }} }
                @case ('failed') { {{ 'member.auth.username_check_failed' | transloco }} }
                @default { {{ hint() }} }
            }
        </div>
    `,
    styles: [`:host { display: block; } .username-status { min-height: 1.25rem; }`],
})
export class UsernameInputComponent {
    private signIn = inject(SignInService);
    readonly value = model('');
    /** The name the record has now, which is fine to keep. */
    readonly current = input('');
    readonly optional = input(false);
    readonly disabled = input(false);
    readonly hint = input('');
    readonly hideLabel = input(false);
    /** On the sign-in page: drawn as its fields are, from the --arc-sign-in-* values. */
    readonly inside = input(false);
    readonly inputId = input('username');
    readonly max = USERNAME_MAX;

    readonly state = signal<UsernameState>('empty');
    readonly problem = signal<UsernameProblem | null>(null);
    readonly suggestion = signal('');
    /** Tried to save: a missing name is said then, not on the way to another field. */
    readonly touched = signal(false);
    readonly bad = computed(() => {
        const state = this.state();
        if (state === 'format' || state === 'taken') return true;
        return state === 'empty' && !this.optional() && this.touched();
    });

    private timer: ReturnType<typeof setTimeout> | undefined;
    private asked = 0;
    private answer: Promise<boolean> | null = null;

    constructor() {
        inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    }

    /** A name from the box: its form at once, and the server after a pause. */
    typed(raw: string): void {
        this.value.set(raw);
        clearTimeout(this.timer);
        const asked = ++this.asked;
        this.suggestion.set('');
        const name = cleanUsername(raw);
        if (!name) {
            this.problem.set(null);
            this.state.set(this.optional() ? 'available' : 'empty');
            this.answer = null;
            return;
        }
        const problem = usernameProblem(name);
        if (problem) {
            this.problem.set(problem);
            this.state.set('format');
            this.answer = null;
            return;
        }
        this.problem.set(null);
        if (this.current() && usernameKey(name) === usernameKey(this.current())) {
            this.state.set('available');
            this.answer = null;
            return;
        }
        // A reserved name goes to the server too, which says it is taken and suggests another.
        this.state.set('checking');
        this.answer = new Promise((resolve) => {
            this.timer = setTimeout(() => resolve(this.ask(name, asked)), USERNAME_CHECK_PAUSE_MS);
        });
    }

    private async ask(name: string, asked: number): Promise<boolean> {
        try {
            const reply = await this.signIn.checkUsername(name);
            if (asked !== this.asked) return false;
            if (reply.state === 'available') this.state.set('available');
            else if (reply.state === 'invalid') {
                this.problem.set((reply.problem as UsernameProblem) ?? 'characters');
                this.state.set('format');
            } else {
                this.suggestion.set(reply.suggestion ?? '');
                this.state.set('taken');
            }
        } catch {
            if (asked === this.asked) this.state.set('failed');
        }
        return asked === this.asked && this.state() === 'available';
    }

    /**
     * Whether the name can be saved: free, or empty while optional. Waits for an answer on
     * its way; a check that failed is asked again. Marks the box touched, so an empty
     * required box says so.
     */
    async ready(): Promise<boolean> {
        this.touched.set(true);
        clearTimeout(this.timer);
        const name = cleanUsername(this.value());
        if (!name) return this.optional();
        if (this.state() === 'format' || this.state() === 'taken') return false;
        if (this.state() === 'available') return true;
        const asked = ++this.asked;
        this.state.set('checking');
        return this.ask(name, asked);
    }

    /** Use the suggested name. */
    useSuggestion(): void {
        if (this.suggestion()) this.typed(this.suggestion());
    }

    /** The name to send: cleaned, as typed. */
    name(): string {
        return cleanUsername(this.value());
    }
}
