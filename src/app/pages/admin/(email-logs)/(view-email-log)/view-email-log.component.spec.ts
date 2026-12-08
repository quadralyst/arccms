/**
 * The email log's detail ends in every case: the content, a plain message that none was
 * stored, and for a file its link, "No longer stored", or that it could not be reached.
 * It never stays on "Loading...".
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArcTime } from '../../../../core/time/arc-time.service';
import { ArcStorage } from '../../../../core/config/arc-storage';
import { EmailLogStore } from '../email-log.store';
import ViewEmailLogComponent from './view-email-log.component';
import { EMAIL_FRAME_SANDBOX } from '../../../../../shared/utils/email-preview';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const en = JSON.parse(readFileSync(resolve(__dirname, '../../../../../assets/i18n/en.json'), 'utf8'));

const getDownloadURL = vi.fn();
vi.mock('@angular/fire/storage', () => ({ getDownloadURL: (...a: unknown[]) => getDownloadURL(...a), ref: (_s: unknown, p: string) => ({ path: p }) }));

describe('ViewEmailLogComponent', () => {
    const item = signal<Record<string, unknown> | null>(null);
    let storageGet: ReturnType<typeof vi.fn>;

    function open() {
        const fixture = TestBed.createComponent(ViewEmailLogComponent);
        fixture.detectChanges();
        return fixture;
    }

    beforeEach(() => {
        item.set(null);
        getDownloadURL.mockReset();
        storageGet = vi.fn(() => Promise.resolve({}));
        TestBed.configureTestingModule({
            imports: [ViewEmailLogComponent, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' }, preloadLangs: true })],
            providers: [
                { provide: EmailLogStore, useValue: { currentItem: item, getById: vi.fn() } },
                { provide: ArcStorage, useValue: { get: storageGet } },
                { provide: ArcTime, useValue: { format: () => 'a time' } },
            ],
        });
    });

    afterEach(() => vi.useRealTimers());

    it('names the close button, and the tags heading is a button a keyboard reaches', () => {
        item.set({ status: 'success', processedTemplate: '<p>x</p>' });
        const fixture = open();
        const close = fixture.nativeElement.querySelector('.header button') as HTMLButtonElement;
        expect(close.getAttribute('aria-label')).toBe('Close');
        const toggle = fixture.nativeElement.querySelector('button.section-toggle') as HTMLButtonElement;
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        toggle.click();
        fixture.detectChanges();
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });

    it('shows the stored email in a frame', () => {
        item.set({ status: 'success', processedTemplate: '<p>Hello</p>' });
        const fixture = open();
        expect(fixture.nativeElement.querySelector('iframe.email-preview')).toBeTruthy();
        expect(fixture.nativeElement.textContent).not.toContain('was not stored');
        expect(fixture.nativeElement.textContent).not.toContain('do not open from here');
    });

    it('opens a link in a new tab, keeps the unsubscribe link for the recipient, and runs no script', () => {
        // The review's "Loading...": a link followed inside the frame loaded the app there with
        // no scripts and no stylesheet, for good. Now it opens in a new tab.
        item.set({ status: 'success', processedTemplate: '<p><a href="/admin/reports">Open it in Reports</a> <a href="https://site.example/unsubscribe?e=1&t=2">Unsubscribe</a></p>' });
        const fixture = open();
        const frame = fixture.nativeElement.querySelector('iframe.email-preview') as HTMLIFrameElement;
        expect(frame.getAttribute('sandbox')).toBe(EMAIL_FRAME_SANDBOX);
        expect(frame.getAttribute('sandbox')).not.toMatch(/allow-scripts|allow-same-origin/);
        const doc = frame.getAttribute('srcdoc') ?? '';
        expect(doc).toMatch(/^<base target="_blank">/);
        expect(doc).toContain('<a href="/admin/reports" target="_blank" rel="noopener noreferrer">');
        expect(doc).not.toContain('unsubscribe?e=1');
        expect(fixture.nativeElement.textContent).toContain('Unsubscribe and preference links do not open from here');
    });

    it('says plainly that no content was stored, instead of an empty frame', () => {
        item.set({ status: 'success', processedTemplate: '  ', template: '' });
        const fixture = open();
        expect(fixture.nativeElement.querySelector('iframe.email-preview')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('The content of this email was not stored');
    });

    it('says why it shows the template: a stopped email was never filled in, not an older log', () => {
        item.set({ status: 'skipped', subject: '##TITLE##', template: '<p>##TITLE##</p>' });
        const fixture = open();
        const note = (fixture.nativeElement.querySelector('.alert-info') as HTMLElement).textContent?.trim();
        expect(note).toBe(en.admin.email_logs.raw_template_not_sent);
        expect(fixture.nativeElement.textContent).not.toContain('older logs');

        item.set({ status: 'skipped', subject: '##TITLE##', processedSubject: 'Lesson 4', template: '<p>##TITLE##</p>', processedTemplate: '<p>Lesson 4</p>' });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.alert-info')).toBeNull();
        expect((fixture.nativeElement.querySelector('.subject-line') as HTMLElement).textContent).toContain('Lesson 4');
    });

    it('ends a file whose link never comes, with a message, not Loading', async () => {
        vi.useFakeTimers();
        storageGet.mockReturnValue(new Promise(() => undefined));
        item.set({ status: 'success', processedTemplate: '<p>x</p>', attachments: [{ name: 'a.csv', contentType: 'text/csv', size: 3, path: 'email-logs/1/a.csv' }] });
        const fixture = open();
        TestBed.tick();
        expect(fixture.nativeElement.textContent).toContain('Loading...');
        await vi.advanceTimersByTimeAsync(10_500);
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).not.toContain('Loading...');
        expect(fixture.nativeElement.textContent).toContain('Could not reach the file');
    });

    it('says a file that is gone is no longer stored', async () => {
        getDownloadURL.mockRejectedValue(new Error('object-not-found'));
        item.set({ status: 'success', processedTemplate: '<p>x</p>', attachments: [{ name: 'a.csv', contentType: 'text/csv', size: 3, path: 'email-logs/1/a.csv' }] });
        const fixture = open();
        TestBed.tick();
        await fixture.whenStable();
        await new Promise((r) => setTimeout(r, 0));
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('No longer stored');
    });
});
