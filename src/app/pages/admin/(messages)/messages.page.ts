/**
 * Admin, Messages: what people sent with the site's contact form
 * (specs/site-sections-spec.md, SS5), newest first, in three tabs: New, Done and
 * Possible spam. Reply opens the admin's own email client; Arc CMS sends nothing.
 */
import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { TranslocoPipe } from '@jsverse/transloco';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { injectT } from '../../../core/i18n/inject-t';
import { MessagesAdminService, replyLink, type ContactMessageItem, type MessageStatus } from './messages-admin.service';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../shared/services/notify.service';
import { isSitePath } from '../../../../shared/utils/site-path';

@Component({
    selector: 'arc-messages-inbox',
    standalone: true,
    imports: [LoaderComponent, ArcTimePipe, MatButtonModule, MatButtonToggleModule, TranslocoPipe, PageHeaderComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    host: { ngSkipHydration: 'true' },
    template: `
        <div class="content-area">
            <arc-page-header [title]="'admin.messages.title' | transloco" [subtitle]="'admin.messages.subtitle' | transloco"></arc-page-header>

            <mat-button-toggle-group class="mb-3" [value]="status()" (change)="setStatus($event.value)"
                [attr.aria-label]="'admin.messages.filter' | transloco">
                <mat-button-toggle value="new">{{ 'admin.messages.tab_new' | transloco }}</mat-button-toggle>
                <mat-button-toggle value="done">{{ 'admin.messages.tab_done' | transloco }}</mat-button-toggle>
                <mat-button-toggle value="spam">{{ 'admin.messages.tab_spam' | transloco }}</mat-button-toggle>
            </mat-button-toggle-group>

            @if (status() === 'spam') {
                <p class="text-muted small">{{ 'admin.messages.spam_hint' | transloco }}</p>
            }

            @if (loadError() && !inbox.loading()) {
                <!-- The detail is in the console; the admin reads a plain sentence and can try again. -->
                <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2" role="alert">
                    <span class="flex-grow-1"><strong>{{ 'common.table.load_failed_title' | transloco }}.</strong> {{ 'common.table.load_failed_text' | transloco }}</span>
                    <button type="button" class="btn btn-sm btn-outline-danger" (click)="retry()">{{ 'common.table.retry' | transloco }}</button>
                </div>
            } @else if (!inbox.loading() && !inbox.items().length) {
                <div class="msg-empty" data-testid="messages-empty">
                    <i class="fa-regular fa-envelope" aria-hidden="true"></i>
                    <p>{{ (status() === 'new' ? 'admin.messages.empty_new' : 'admin.messages.empty') | transloco }}</p>
                    @if (status() === 'new') {
                        <p class="text-muted">{{ 'admin.messages.empty_hint' | transloco }}</p>
                    }
                </div>
            }

            <div class="msg-list">
                @for (item of inbox.items(); track item.id) {
                    <article class="msg-item" data-testid="message">
                        <div class="msg-meta">
                            <strong>{{ item.name || item.email }}</strong>
                            @if (item.name) { <a class="text-muted" [href]="'mailto:' + item.email">{{ item.email }}</a> }
                            @if (item.phone) { <a class="text-muted" [href]="'tel:' + item.phone">{{ item.phone }}</a> }
                            <span class="text-muted ms-auto">{{ item.createdAt | arcTime: 'dateTime' }}</span>
                        </div>
                        @if (item.subject) { <h3 class="msg-subject">{{ item.subject }}</h3> }
                        <p class="msg-text">{{ item.message }}</p>
                        @if (item.page) {
                            <div class="msg-page text-muted">
                                <i class="fa-solid fa-link" aria-hidden="true"></i> {{ 'admin.messages.sent_from' | transloco }}
                                <!-- A link only to a path on this site (isSitePath); anything else is plain text. -->
                                @if (isSitePath(item.page)) {
                                    <a [href]="item.page" target="_blank" rel="noopener">{{ item.page }}</a>
                                } @else {
                                    <span data-testid="page-text">{{ item.page }}</span>
                                }
                            </div>
                        }
                        <div class="msg-actions">
                            <a mat-flat-button color="primary" [href]="reply(item)" data-testid="reply">
                                <i class="fa-solid fa-reply me-1" aria-hidden="true"></i>{{ 'admin.messages.reply' | transloco }}
                            </a>
                            @switch (item.status) {
                                @case ('new') {
                                    <button mat-stroked-button (click)="move(item, 'done')">
                                        <i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ 'admin.messages.mark_done' | transloco }}
                                    </button>
                                }
                                @case ('done') {
                                    <button mat-stroked-button (click)="move(item, 'new')">{{ 'admin.messages.mark_new' | transloco }}</button>
                                }
                                @case ('spam') {
                                    <button mat-stroked-button (click)="move(item, 'new')">{{ 'admin.messages.not_spam' | transloco }}</button>
                                }
                            }
                            <button mat-button color="warn" (click)="remove(item)">{{ 'common.actions.delete' | transloco }}</button>
                        </div>
                    </article>
                }
            </div>

            @if (inbox.loading()) {
                <arc-loader kind="block" [count]="2"></arc-loader>
            } @else if (inbox.hasMore()) {
                <button mat-stroked-button (click)="load(true)">{{ 'admin.messages.load_more' | transloco }}</button>
            }
        </div>
    `,
    styles: [`
        .msg-empty { text-align: center; padding: 3rem 1rem; color: var(--bs-secondary-color, light-dark(#6c757d, #838c95)); }
        .msg-empty i { font-size: 2rem; margin-bottom: 0.75rem; }
        .msg-list { display: flex; flex-direction: column; gap: 0.75rem; margin-bottom: 1rem; }
        .msg-item {
            display: flex;
            flex-direction: column;
            gap: 0.5rem;
            padding: 1rem;
            border: 1px solid var(--bs-border-color, light-dark(#dee2e6, #33383c));
            border-radius: 12px;
            background: var(--bs-body-bg, light-dark(#fff, #1e2124));
        }
        .msg-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.75rem; }
        .msg-meta a { font-size: 0.875rem; }
        .msg-subject { font-size: 1rem; font-weight: 600; margin: 0; }
        .msg-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
        .msg-page { font-size: 0.85rem; }
        .msg-page i { margin-right: 0.25rem; }
        .msg-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    `],
})
export default class MessagesInboxPage implements OnInit {
    readonly inbox = inject(MessagesAdminService);
    readonly isSitePath = isSitePath;
    private t = injectT();
    private confirmDialog = inject(ConfirmService);
    private notify = inject(NotifyService);

    readonly status = signal<MessageStatus>('new');
    /** The list did not load: the page says so with Retry, not "no messages". */
    readonly loadError = signal(false);
    /** Whether the read that failed was a Load more, so Retry asks for the same page. */
    private retryMore = false;

    ngOnInit(): void {
        void this.load();
    }

    setStatus(status: MessageStatus): void {
        this.status.set(status);
        void this.load();
    }

    /** The first page for the tab, or the next one with `more`. */
    async load(more = false): Promise<void> {
        this.loadError.set(false);
        try {
            await this.inbox.load(this.status(), more);
        } catch (err) {
            console.error('Messages:', err);
            this.retryMore = more;
            // A first page that failed leaves nothing of the previous filter on screen.
            if (!more) {
                this.inbox.items.set([]);
                this.inbox.hasMore.set(false);
            }
            this.loadError.set(true);
        }
    }

    /** Retry what failed: the first page, or the next page after a failed Load more. */
    retry(): void {
        void this.load(this.retryMore);
    }

    reply(item: ContactMessageItem): string {
        return replyLink(item);
    }

    async move(item: ContactMessageItem, status: MessageStatus): Promise<void> {
        try {
            await this.inbox.setStatus(item, status);
        } catch (err) {
            console.error('Moving the message failed:', err);
            this.notify.error('admin.messages.move_failed');
        }
    }

    async remove(item: ContactMessageItem): Promise<void> {
        const confirmed = await this.confirmDialog.ask({
            titleKey: 'common.dialog.delete',
            dialogMessage: this.t('admin.messages.delete_confirm'),
            btnText: this.t('common.actions.delete'),
            panelType: 'warn',
        });
        if (!confirmed) return;
        try {
            await this.inbox.remove(item);
        } catch (err) {
            console.error('Delete failed:', err);
            this.notify.error('admin.messages.delete_failed');
        }
    }
}
