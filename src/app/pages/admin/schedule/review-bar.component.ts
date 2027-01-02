import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { wasAsked, type EntryReview } from './entry-review';
import { ScheduleService, type EntryRef } from './schedule.service';

/** After a save, before asking whether an approved entry still is what was approved: a run of saves asks once. */
const SETTLES_MS = 2500;

/**
 * One line over both editors while an entry waits for a review or for its time
 * (docs/features/content.html#review), with the button for what to do about it.
 */
@Component({
    selector: 'arc-review-bar',
    standalone: true,
    imports: [ArcTimePipe, TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <div class="review-bar" [class.warn]="warns()" role="status" data-testid="review-bar">
        <i [class]="warns() ? 'fa-solid fa-triangle-exclamation' : 'fa-regular fa-clock'" aria-hidden="true"></i>
        <span class="review-text">
            @if (review().state === 'approved') {
            {{ 'admin.schedule.bar.approved' | transloco }} <b>{{ review().publishAt | arcTime: 'dateTime' : 'site' }}</b>.&ngsp;
            }
            @if (textKey(); as key) { {{ key | transloco: { name: review().assistant || ('admin.schedule.assistant' | transloco), by: review().byName || '?' } }} }
            @if (review().state === 'back' && review().answer) { <span class="answer">{{ review().answer }}</span> }
        </span>
        <button type="button" class="btn btn-primary btn-sm" (click)="open.emit()" [disabled]="off()" data-testid="review-bar-open">{{ buttonKey() | transloco }}</button>
    </div>`,
    styles: [`
        :host { display: block; flex: 0 0 auto; }
        .review-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 14px; font-size: .9rem; background: light-dark(#e7f0ff, #1c2d4a); color: light-dark(#084298, #a9c7ff); border-bottom: 1px solid light-dark(#b6d0fb, #2b4470); }
        .review-bar.warn { background: light-dark(#fff3cd, #4a3f1c); color: light-dark(#4d3800, #e2cb8d); border-bottom-color: light-dark(#ffe08a, #6b5a26); }
        .review-text { flex: 1 1 220px; overflow-wrap: anywhere; }
        .answer { display: block; white-space: pre-wrap; max-height: 6em; overflow-y: auto; }
    `],
})
export class ReviewBarComponent {
    private schedule = inject(ScheduleService);
    readonly review = input.required<EntryReview>();
    /** The entry as it is stored now; its version moves with every save. */
    readonly entry = input.required<EntryRef>();
    readonly off = input(false);
    readonly open = output<void>();

    /** Approved, and its words changed since: it would not go live. */
    readonly changed = signal(false);
    readonly warns = computed(() => this.changed() || ['held', 'failed'].includes(this.review().state));
    readonly textKey = computed<TranslationKey | null>(() => {
        const { state, heldWhy } = this.review();
        if (state === 'approved') return this.changed() ? 'admin.schedule.bar.changed' : null;
        if (state === 'held') return heldWhy === 'unfinished' ? 'admin.schedule.bar.held_unfinished' : 'admin.schedule.bar.held_changed';
        if (state === 'failed') return 'admin.schedule.bar.failed';
        return state === 'back' ? 'admin.schedule.bar.back' : 'admin.schedule.bar.pending';
    });
    readonly buttonKey = computed<TranslationKey>(() => {
        const { state } = this.review();
        if (this.changed() || state === 'held' || state === 'failed') return wasAsked(this.review()) ? 'admin.schedule.approve_again' : 'admin.schedule.schedule_again';
        return state === 'approved' ? 'admin.schedule.change' : 'admin.schedule.review';
    });

    constructor() {
        let asked = '';
        let approval = '';
        effect((onCleanup) => {
            const { type, id, version } = this.entry();
            const approved = this.review().state === 'approved';
            const { publishAt, approvedAt } = this.review();
            const now = JSON.stringify([publishAt, approvedAt]);
            // Approved again: what it says now is what was approved.
            if (now !== approval) this.changed.set(false);
            approval = now;
            const mark = `${type}/${id}/${version}/${now}`;
            if (!approved) {
                asked = '';
                this.changed.set(false);
                return;
            }
            if (mark === asked) return;
            const timer = setTimeout(async () => {
                asked = mark;
                try {
                    const changed = await this.schedule.changedSince({ type, id });
                    if (asked === mark) this.changed.set(changed);
                } catch (error) {
                    console.warn('Could not ask whether the entry changed since it was approved:', error);
                }
            }, SETTLES_MS);
            onCleanup(() => clearTimeout(timer));
        });
    }
}
