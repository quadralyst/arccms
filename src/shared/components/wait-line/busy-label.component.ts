/**
 * A busy button's label (docs/app/sign-in.html#waiting): the button's own words, and
 * while it waits on the server the wait's words in their place, "Checking…" at once and
 * "Still checking…" after 4 seconds, with the button's spinner. One sign per wait: the
 * line under the button then speaks only once no answer has come
 * (`<arc-wait-line [stalledOnly]="true">`). Said politely to a screen reader.
 *
 *     <button type="submit" [disabled]="saving()" [attr.aria-busy]="saving()">
 *         <arc-busy-label [label]="'member.auth.continue'" [busy]="saving()" [waiting]="saving()" />
 *     </button>
 *     <arc-wait-line [waiting]="saving()" [stalledOnly]="true" />
 *
 * `busy` shows the spinner; `waiting` swaps the words. They differ where the button is
 * busy without the server, such as while Google's own window is open: the label stays.
 * `words` says something else for the whole wait, such as "Opening…".
 */
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { WAIT_WORDS, waitStage } from '../../utils/wait-stage';

@Component({
    selector: 'arc-busy-label',
    standalone: true,
    imports: [TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<span class="busy-words" aria-live="polite">{{ key() | transloco }}</span>@if (busy()) {<span class="spinner-border spinner-border-sm ms-2" aria-hidden="true"></span>}`,
    styles: [`
        :host { display: inline-flex; align-items: center; justify-content: center; }
        .spinner-border { flex: none; }
    `],
})
export class BusyLabelComponent {
    /** The button's own words, a translation key. */
    readonly label = input.required<string>();
    /** Shows the spinner. */
    readonly busy = input(false);
    /** Waiting on the server: the wait's words replace the label. */
    readonly waiting = input(false);
    /** A key to say for the whole wait instead of the stage's words. */
    readonly words = input('');

    readonly stage = waitStage(() => this.waiting());
    readonly key = computed(() => {
        const stage = this.stage();
        if (stage === 'idle') return this.label();
        // Past 12 seconds the line under the button says no answer has come; the button keeps "Still checking…".
        return this.words() || (stage === 'stalled' ? WAIT_WORDS.slow : WAIT_WORDS[stage]);
    });
}
