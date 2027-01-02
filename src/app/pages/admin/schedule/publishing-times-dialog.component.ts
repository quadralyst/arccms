import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTime } from '../../../core/time/arc-time.service';
import { ArcZones } from '../../../core/time/arc-zones.service';
import { EVERY_DAY, MOST_TIMES, readPublishingTimes, ScheduleService, type PublishingTimes } from './schedule.service';

/** A Sunday at noon, to name the days of the week from. */
const A_SUNDAY = Date.UTC(2027, 0, 3, 12);
const DAY_MS = 24 * 60 * 60 * 1000;

/** When approved entries go live (docs/features/content.html#publishing-times): the times, the days, and a pause. */
@Component({
    selector: 'arc-publishing-times-dialog',
    standalone: true,
    imports: [MatDialogModule, TranslocoPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
    <h2 mat-dialog-title>{{ 'admin.schedule.times.title' | transloco }}</h2>
    <mat-dialog-content>
        <p class="text-muted">{{ 'admin.schedule.times.intro' | transloco: { zone: zone } }}</p>
        <fieldset>
            <legend>{{ 'admin.schedule.times.times' | transloco }}</legend>
            @for (time of times(); track $index) {
            <div class="time">
                <input type="time" class="form-control" [attr.aria-label]="'admin.schedule.times.times' | transloco" [value]="time" (input)="setTime($index, $any($event.target).value)" data-testid="publishing-time">
                @if (times().length > 1) {
                <button type="button" class="btn btn-outline-secondary" (click)="removeTime($index)" [attr.aria-label]="'common.actions.remove' | transloco"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                }
            </div>
            }
            @if (times().length < most) {
            <button type="button" class="btn btn-link btn-sm p-0" (click)="addTime()" data-testid="publishing-time-add">{{ 'admin.schedule.times.add' | transloco }}</button>
            }
        </fieldset>
        <fieldset>
            <legend>{{ 'admin.schedule.times.days' | transloco }}</legend>
            <div class="days">
                @for (day of week; track day) {
                <label><input type="checkbox" class="form-check-input" [checked]="days().includes(day)" (change)="toggle(day)"> {{ dayName(day) }}</label>
                }
            </div>
        </fieldset>
        <label class="d-block"><input type="checkbox" class="form-check-input me-1" [checked]="paused()" (change)="paused.set(!paused())" data-testid="publishing-paused"> {{ 'admin.schedule.times.pause' | transloco }}</label>
        <p class="small text-muted mb-0">{{ 'admin.schedule.times.pause_hint' | transloco }}</p>
        @if (failed()) { <p class="text-danger mb-0" role="alert">{{ 'admin.schedule.times.failed' | transloco }}</p> }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
        <button type="button" class="btn btn-link" (click)="ref.close()">{{ 'common.actions.cancel' | transloco }}</button>
        <button type="button" class="btn btn-primary" (click)="save()" [disabled]="busy() || !valid()" data-testid="publishing-save">{{ 'common.actions.save' | transloco }}</button>
    </mat-dialog-actions>`,
    styles: [`
        fieldset { margin-bottom: 16px; }
        legend { font-size: 1rem; font-weight: 600; margin-bottom: 4px; }
        .time { display: flex; gap: 8px; max-width: 220px; margin-bottom: 6px; }
        .days { display: flex; flex-wrap: wrap; gap: 6px 16px; }
    `],
})
export class PublishingTimesDialogComponent {
    private schedule = inject(ScheduleService);
    private time = inject(ArcTime);
    readonly ref = inject<MatDialogRef<PublishingTimesDialogComponent, PublishingTimes>>(MatDialogRef);
    private readonly stored = inject<PublishingTimes>(MAT_DIALOG_DATA);
    readonly zone = inject(ArcZones).site();
    readonly most = MOST_TIMES;
    /** Monday first, as most calendars are. */
    readonly week = [...EVERY_DAY.slice(1), 0];

    readonly times = signal<string[]>([...this.stored.times]);
    readonly days = signal<number[]>([...this.stored.days]);
    readonly paused = signal(this.stored.paused);
    readonly busy = signal(false);
    readonly failed = signal(false);
    readonly valid = computed(() => this.days().length > 0 && this.times().every(Boolean));

    dayName(day: number): string {
        return this.time.format(A_SUNDAY + day * DAY_MS, 'EEEE', 'UTC');
    }

    setTime(index: number, value: string): void {
        this.times.update((times) => times.map((time, at) => (at === index ? value : time)));
    }

    removeTime(index: number): void {
        this.times.update((times) => times.filter((_time, at) => at !== index));
    }

    addTime(): void {
        this.times.update((times) => [...times, '']);
    }

    toggle(day: number): void {
        this.days.update((days) => (days.includes(day) ? days.filter((one) => one !== day) : [...days, day]));
    }

    async save(): Promise<void> {
        if (!this.valid() || this.busy()) return;
        this.busy.set(true);
        this.failed.set(false);
        try {
            const times = readPublishingTimes({ times: this.times(), days: this.days(), paused: this.paused() });
            await this.schedule.saveTimes(times);
            this.ref.close(times);
        } catch (error) {
            console.error('The publishing times could not be saved:', error);
            this.failed.set(true);
        } finally {
            this.busy.set(false);
        }
    }
}
