import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ChecklistReport } from '../../../../shared/utils/discoverability-checklist';
import type { TranslationKey } from '../../../core/i18n/translation-keys';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { toMoment } from '../../../core/time/arc-time';
import { ArcZones } from '../../../core/time/arc-zones.service';
import { wallClock } from '../../../core/time/zones';
import { reasonKey, wasAsked, type EntryReview } from './entry-review';
import { refusalOf, ScheduleService, type EntryRef, type LinkState } from './schedule.service';

export interface ScheduleData {
    entry: EntryRef;
    title: string;
    review: EntryReview | null;
    /** The editor's own Checks, as the entry is now. */
    checks: ChecklistReport | null;
    /** What Publish would stop on, such as a required field: it cannot be approved either. */
    problem: string;
}

/** `publish`: the editor publishes it now, as its own button does. */
export type ScheduleAnswer = 'publish' | 'approved' | 'back' | 'cancelled';
type When = 'next' | 'picked' | 'now';

/**
 * Review and schedule (docs/features/content.html#review), from both editors. On an entry an
 * AI assistant wrote it shows what there is to judge it by, and lets a person send it back;
 * on any other it is only the question of when it goes live.
 */
@Component({
    selector: 'arc-schedule-dialog',
    standalone: true,
    imports: [ArcTimePipe, MatDialogModule, TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <h2 mat-dialog-title>{{ (asked ? 'admin.schedule.title_review' : 'admin.schedule.title') | transloco: { title: data.title } }}</h2>
    <mat-dialog-content>
        @if (review?.sensitive) {
        <p class="alert alert-warning py-2" role="note" data-testid="schedule-sensitive">{{ 'admin.schedule.sensitive' | transloco }}</p>
        }
        @if (review?.note) {
        <p class="quote">{{ review?.note }}</p>
        }
        @if (review?.claims?.length) {
        <section data-testid="schedule-claims">
            <header class="head">
                <h3>{{ 'admin.schedule.claims' | transloco }}</h3>
                @if (hasLinks) {
                <button type="button" class="btn btn-outline-secondary btn-sm" (click)="checkLinks()" [disabled]="checking()" data-testid="schedule-check-links">{{ (checking() ? 'admin.schedule.checking' : 'admin.schedule.check_links') | transloco }}</button>
                }
            </header>
            <p class="small text-muted">{{ 'admin.schedule.claims_hint' | transloco }}</p>
            <ul class="claims">
                @for (claim of review?.claims; track $index) {
                <li>
                    <span>{{ claim.claim }}</span>
                    @if (isLink(claim.source)) {
                    <a [href]="claim.source" target="_blank" rel="noopener noreferrer nofollow">{{ claim.source }}</a>
                    @if (links()?.[claim.source]; as state) {
                    <span class="link-state" [class.bad]="state === 'gone' || state === 'silent' || state === 'not_public'">{{ linkKey(state) | transloco }}</span>
                    }
                    } @else {
                    <span class="text-muted">{{ claim.source }}</span>
                    }
                </li>
                }
            </ul>
            @if (linksFailed()) { <p class="small text-danger" role="alert">{{ 'admin.schedule.links_failed' | transloco }}</p> }
        </section>
        }
        @if (review?.knownGaps?.length) {
        <section>
            <h3>{{ 'admin.schedule.gaps' | transloco }}</h3>
            <ul>@for (gap of review?.knownGaps; track $index) { <li>@if (gapLabel(gap.check); as label) { <b>{{ label | transloco }}:</b> } {{ gap.why }}</li> }</ul>
        </section>
        }
        @if (review?.similar?.length) {
        <section>
            <h3>{{ 'admin.schedule.similar' | transloco }}</h3>
            <ul>@for (one of review?.similar; track one.id) { <li><a [href]="'/admin/contents/' + data.entry.type + '/edit/' + one.id" target="_blank" rel="noopener">{{ one.title }}</a></li> }</ul>
        </section>
        }
        @if (asked && toImprove.length) {
        <section data-testid="schedule-checks">
            <h3>{{ 'admin.schedule.checks' | transloco: { score: data.checks?.score } }}</h3>
            <ul>@for (key of toImprove; track key) { <li>{{ key | transloco }}</li> }</ul>
        </section>
        }

        @if (sendingBack()) {
        <section>
            <label class="form-label" for="scheduleNote">{{ 'admin.schedule.back_label' | transloco: { name: review?.assistant || ('admin.schedule.assistant' | transloco) } }}</label>
            <textarea id="scheduleNote" class="form-control" rows="4" maxlength="2000" [value]="note()" (input)="note.set($any($event.target).value)" data-testid="schedule-note"></textarea>
        </section>
        } @else if (data.problem) {
        <p class="alert alert-warning py-2" role="alert" data-testid="schedule-problem">{{ data.problem }}</p>
        } @else {
        <fieldset>
            <legend>{{ 'admin.schedule.when' | transloco }}</legend>
            <label class="choice"><input type="radio" class="form-check-input" name="when" [checked]="when() === 'next'" (change)="when.set('next')" data-testid="schedule-next">
                <span>{{ 'admin.schedule.next' | transloco }}
                    @if (next(); as at) { <b>{{ at | arcTime: 'dateTime' : 'site' }}</b> }
                </span></label>
            <label class="choice"><input type="radio" class="form-check-input" name="when" [checked]="when() === 'picked'" (change)="when.set('picked')" data-testid="schedule-picked">
                <span>{{ 'admin.schedule.picked' | transloco }}</span></label>
            @if (when() === 'picked') {
            <div class="pick">
                <input type="datetime-local" class="form-control" [attr.aria-label]="'admin.schedule.picked' | transloco" [value]="picked()" (input)="picked.set($any($event.target).value)" data-testid="schedule-at">
                <p class="small text-muted mb-0">{{ 'admin.schedule.zone' | transloco: { zone: zone } }}
                    @if (!zones.siteIsSet()) { <a href="/admin/settings/localization" target="_blank" rel="noopener">{{ 'admin.schedule.set_zone' | transloco }}</a> }
                </p>
            </div>
            }
            <label class="choice"><input type="radio" class="form-check-input" name="when" [checked]="when() === 'now'" (change)="when.set('now')" data-testid="schedule-now">
                <span>{{ 'admin.schedule.now' | transloco }}</span></label>
            @if (paused() && when() !== 'now') { <p class="small text-warning-emphasis" role="status">{{ 'admin.schedule.paused_note' | transloco }}</p> }
        </fieldset>
        }
        @if (problem(); as why) { <p class="text-danger mb-0" role="alert" data-testid="schedule-refused">{{ why | transloco: { name: holder() } }}</p> }
    </mat-dialog-content>
    <mat-dialog-actions class="schedule-actions">
        @if (sendingBack()) {
        <button type="button" class="btn btn-link" (click)="sendingBack.set(false)">{{ 'common.actions.back' | transloco }}</button>
        <span class="spacer"></span>
        <button type="button" class="btn btn-primary" (click)="sendBack()" [disabled]="busy() || !note().trim()" data-testid="schedule-back-send">{{ 'admin.schedule.back' | transloco }}</button>
        } @else {
        @if (asked && review?.state !== 'back') {
        <button type="button" class="btn btn-outline-secondary" (click)="sendingBack.set(true)" [disabled]="busy()" data-testid="schedule-back">{{ 'admin.schedule.back' | transloco }}</button>
        }
        @if (review?.state === 'approved') {
        <button type="button" class="btn btn-outline-danger" (click)="cancel()" [disabled]="busy()" data-testid="schedule-cancel">{{ 'admin.schedule.cancel' | transloco }}</button>
        }
        <span class="spacer"></span>
        <button type="button" class="btn btn-link" (click)="ref.close()">{{ 'common.actions.close' | transloco }}</button>
        <button type="button" class="btn btn-primary" (click)="go()" [disabled]="busy() || !!data.problem || (when() === 'picked' && !picked())" data-testid="schedule-go">{{ goKey() | transloco }}</button>
        }
    </mat-dialog-actions>`,
    styles: [`
        section, fieldset { margin-bottom: 16px; }
        h3, legend { font-size: 1rem; font-weight: 600; margin: 0 0 4px; }
        ul { margin: 0; padding-left: 20px; }
        li { margin-bottom: 4px; overflow-wrap: anywhere; }
        .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
        .quote { white-space: pre-wrap; overflow-wrap: anywhere; border-left: 3px solid var(--bs-border-color, light-dark(#dee2e6, #33383c)); padding-left: 10px; }
        .claims li { margin-bottom: 8px; }
        .claims a, .claims li > span { display: block; }
        .link-state { font-size: .85rem; color: light-dark(#1e6b34, #8fe0a6); }
        .link-state.bad { color: light-dark(#842029, #ea868f); }
        .choice { display: flex; align-items: baseline; gap: 8px; padding: 6px 0; cursor: pointer; }
        .choice input { flex: 0 0 auto; }
        .pick { padding: 0 0 8px 26px; max-width: 320px; }
        .schedule-actions { display: flex; flex-wrap: wrap; gap: 8px; }
        .spacer { flex: 1 1 auto; }
    `],
})
export class ScheduleDialogComponent {
    readonly data = inject<ScheduleData>(MAT_DIALOG_DATA);
    readonly ref = inject<MatDialogRef<ScheduleDialogComponent, ScheduleAnswer>>(MatDialogRef);
    private schedule = inject(ScheduleService);
    readonly zones = inject(ArcZones);

    readonly review = this.data.review;
    readonly asked = wasAsked(this.review);
    readonly zone = this.zones.site();
    /** The check a gap is about, as the Checks tab words it; null for one of the type's own fields. */
    gapLabel(check: string): string | null {
        return this.data.checks?.results.find(({ id }) => id === check)?.labelKey ?? null;
    }

    readonly toImprove = (this.data.checks?.results ?? []).filter(({ ok }) => !ok).map(({ labelKey }) => labelKey as TranslationKey);
    readonly hasLinks = (this.review?.claims ?? []).some(({ source }) => this.isLink(source));

    readonly when = signal<When>('next');
    readonly picked = signal(this.suggested());
    readonly next = signal<number | null>(null);
    readonly paused = signal(false);
    readonly links = signal<Record<string, LinkState> | null>(null);
    readonly checking = signal(false);
    readonly linksFailed = signal(false);
    readonly sendingBack = signal(false);
    readonly note = signal('');
    readonly busy = signal(false);
    readonly problem = signal<TranslationKey | null>(null);
    /** Who has changes in it, when that is why. */
    readonly holder = signal('');
    readonly goKey = computed<TranslationKey>(() => (this.when() === 'now' ? 'admin.contents.editor.publish' : this.asked ? 'admin.schedule.approve' : 'admin.schedule.schedule'));

    constructor() {
        if (this.review?.suggestedAt && this.picked()) this.when.set('picked');
        void this.plan();
    }

    /** Its time now, else what the assistant suggested, on the site's clock; '' when that has passed. */
    private suggested(): string {
        const at = toMoment(this.review?.publishAt ?? this.review?.suggestedAt ?? null);
        if (at === null || at <= Date.now()) return '';
        const { year, month, day, hour, minute } = wallClock(this.zone, at);
        const two = (value: number) => String(value).padStart(2, '0');
        return `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}`;
    }

    private async plan(): Promise<void> {
        // One that is approved keeps its time until it is given another.
        const keeps = this.review?.state === 'approved' ? toMoment(this.review.publishAt ?? null) : null;
        try {
            const { times, paused } = await this.schedule.plan();
            this.next.set(keeps ?? times[0] ?? null);
            this.paused.set(paused);
        } catch (error) {
            // Only shown: the server finds the time again when it is approved.
            console.error('The next free time could not be read:', error);
        }
    }

    isLink(source: string): boolean {
        return /^https?:\/\//i.test(source);
    }

    linkKey(state: LinkState): TranslationKey {
        return `admin.schedule.link.${state}`;
    }

    async checkLinks(): Promise<void> {
        this.checking.set(true);
        this.linksFailed.set(false);
        try {
            this.links.set(await this.schedule.checkLinks(this.data.entry));
        } catch (error) {
            console.error('The links could not be checked:', error);
            this.linksFailed.set(true);
        } finally {
            this.checking.set(false);
        }
    }

    go(): Promise<void> | void {
        if (this.when() === 'now') return this.ref.close('publish');
        return this.run('approved', async () => {
            const [one] = await this.schedule.approve([this.data.entry], this.when() === 'picked' ? this.picked() : undefined);
            if (one && 'at' in one) return null;
            this.holder.set(one?.name ?? '');
            return reasonKey(one?.why);
        });
    }

    sendBack(): Promise<void> {
        return this.run('back', async () => {
            await this.schedule.sendBack(this.data.entry, this.note().trim());
            return null;
        });
    }

    cancel(): Promise<void> {
        return this.run('cancelled', async () => {
            await this.schedule.cancel(this.data.entry);
            return null;
        });
    }

    /** Asks the server, and closes when it did; else says why not and stays. */
    private async run(answer: ScheduleAnswer, ask: () => Promise<TranslationKey | null>): Promise<void> {
        if (this.busy()) return;
        this.busy.set(true);
        this.problem.set(null);
        try {
            const why = await ask();
            if (why) this.problem.set(why);
            else this.ref.close(answer);
        } catch (error) {
            console.error('The entry could not be scheduled:', error);
            this.problem.set(reasonKey(refusalOf(error)));
        } finally {
            this.busy.set(false);
        }
    }
}
