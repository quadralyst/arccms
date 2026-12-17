/**
 * <arc-busy-label>: a busy button says the wait in its own label, beside its spinner, so a
 * wait shows one sign (F38); the line under it speaks only once no answer has come.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { translocoTestingModule } from '../../../test/transloco-test-providers';
import { english } from '../../../test/english';
import { SLOW_AFTER_MS, STALLED_AFTER_MS } from '../../utils/wait-stage';
import { BusyLabelComponent } from './busy-label.component';
import { WaitLineComponent } from './wait-line.component';

@Component({
    standalone: true,
    imports: [BusyLabelComponent, WaitLineComponent],
    template: `
        <button type="submit" [attr.aria-busy]="busy()">
            <arc-busy-label label="member.auth.continue" [busy]="busy()" [waiting]="waiting()" [words]="words()" />
        </button>
        <arc-wait-line [waiting]="waiting()" [words]="words()" [stalledOnly]="true" />
    `,
})
class HostComponent {
    readonly busy = signal(false);
    readonly waiting = signal(false);
    readonly words = signal('');
}

function render() {
    TestBed.configureTestingModule({ imports: [HostComponent, translocoTestingModule()] });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return {
        fixture,
        host: fixture.componentInstance,
        words: () => el.querySelector('.busy-words')!.textContent!.trim(),
        spinners: () => el.querySelectorAll('.spinner-border').length,
        line: () => el.querySelector('.wait-line')!.textContent!.trim(),
        live: () => el.querySelector('.busy-words')!.getAttribute('aria-live'),
    };
}

describe('BusyLabelComponent', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('shows the button\'s own words and no spinner while nothing waits', () => {
        const { words, spinners, line, live } = render();
        expect(words()).toBe(english('member.auth.continue'));
        expect(spinners()).toBe(0);
        expect(line()).toBe('');
        expect(live()).toBe('polite');
    });

    it('says "Checking…" with one spinner, then "Still checking…"; the line says only that no answer has come', () => {
        const { fixture, host, words, spinners, line } = render();
        host.busy.set(true);
        host.waiting.set(true);
        fixture.detectChanges();
        expect(words()).toBe(english('member.wait.checking'));
        expect(spinners()).toBe(1);
        expect(line()).toBe('');

        vi.advanceTimersByTime(SLOW_AFTER_MS);
        fixture.detectChanges();
        expect(words()).toBe(english('member.wait.still_checking'));
        expect(line()).toBe('');

        vi.advanceTimersByTime(STALLED_AFTER_MS - SLOW_AFTER_MS);
        fixture.detectChanges();
        expect(words()).toBe(english('member.wait.still_checking'));
        expect(line()).toBe(english('member.wait.no_answer'));
        expect(spinners()).toBe(1);

        host.busy.set(false);
        host.waiting.set(false);
        fixture.detectChanges();
        expect(words()).toBe(english('member.auth.continue'));
        expect(spinners()).toBe(0);
        expect(line()).toBe('');
    });

    it('keeps its label while busy without the server, such as while Google\'s window is open', () => {
        const { fixture, host, words, spinners } = render();
        host.busy.set(true);
        fixture.detectChanges();
        expect(words()).toBe(english('member.auth.continue'));
        expect(spinners()).toBe(1);
    });

    it('says the given words for the whole wait, and the line stays quiet', () => {
        const { fixture, host, words, line } = render();
        host.words.set('member.auth.opening');
        host.busy.set(true);
        host.waiting.set(true);
        fixture.detectChanges();
        vi.advanceTimersByTime(STALLED_AFTER_MS);
        fixture.detectChanges();
        expect(words()).toBe(english('member.auth.opening'));
        expect(line()).toBe('');
    });
});
