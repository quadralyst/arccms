/**
 * Settings, AI assistants (docs/features/mcp.html): the address to give an assistant,
 * how to add it to Claude, the assistants connected, each with its switch and Disconnect, and
 * what they changed, with Undo. Every admin sees every admin's, and can end or undo any of them.
 */
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { AssistantsService, arcDidKey, arcToolKey, refusedWhy, type AssistantChange, type AssistantConnection, type AssistantSetup } from '../../../../core/assistants/assistants.service';
import { RouterLink } from '@angular/router';
import { injectT } from '../../../../core/i18n/inject-t';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { ArcTimePipe } from '../../../../core/time/arc-time.pipe';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';
import { NotifyService } from '../../../../../shared/services/notify.service';
import { escapeHtml } from '../../../../../shared/utils/escape-html';

/** Changes shown before Show all. */
const FIRST_CHANGES = 10;

/** Why a change was not undone, by the server's reason (functions/src/mcp/content/save.ts). */
const UNDO_WHY: Record<string, TranslationKey> = {
    'undo-changed': 'admin.assistants.undo_why.changed', 'undo-held': 'admin.assistants.undo_why.held', 'undo-gone': 'admin.assistants.undo_why.gone',
    'undo-published': 'admin.assistants.undo_why.published', 'undo-address': 'admin.assistants.undo_why.address', 'undo-too-old': 'admin.assistants.undo_why.too_old',
};

@Component({
    selector: 'arc-assistants-settings',
    imports: [TranslocoPipe, ArcTimePipe, LoaderComponent, RouterLink],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './assistants-settings.page.html',
    styleUrl: './assistants-settings.page.css',
})
export class AssistantsSettingsPage {
    private readonly api = inject(AssistantsService);
    private readonly confirm = inject(ConfirmService);
    private readonly notify = inject(NotifyService);
    private readonly t = injectT();

    readonly setup = signal<AssistantSetup | null>(null);
    readonly setupFailed = signal(false);
    /** Null until they are read. */
    readonly connections = signal<AssistantConnection[] | null>(null);
    readonly listFailed = signal(false);
    readonly busy = signal<ReadonlySet<string>>(new Set());

    readonly toolKey = arcToolKey;
    readonly tools = computed(() => [...(this.setup()?.arcTools ?? []), ...(this.setup()?.appTools ?? [])]);
    readonly hasChanges = computed(() => this.tools().some((tool) => tool.changes));
    /** For Claude Code, which takes the address on its command line. */
    readonly command = computed(() => `claude mcp add --transport http website ${this.setup()?.address ?? ''}`);

    /** Null until they are read, and while they cannot be. */
    readonly changes = signal<AssistantChange[] | null>(null);
    readonly showAll = signal(false);
    readonly shownChanges = computed(() => (this.showAll() ? this.changes() : this.changes()?.slice(0, FIRST_CHANGES)) ?? []);
    /** The newest change of each entry that still stands: the one before it waits for that to be undone. */
    readonly undoable = computed(() => {
        const last = new Map<string, string>();
        for (const { id, type, docId, version, undoneAt } of this.changes() ?? []) {
            const entry = `${type}/${docId}`;
            if (docId && version && !undoneAt && !last.has(entry)) last.set(entry, id);
        }
        return new Set(last.values());
    });
    readonly didKey = arcDidKey;

    private stop: (() => void) | null = null;

    constructor() {
        afterNextRender(() => {
            void this.load();
            this.watch();
        });
        inject(DestroyRef).onDestroy(() => this.stop?.());
    }

    async load(): Promise<void> {
        this.setupFailed.set(false);
        try {
            this.setup.set(await this.api.setup());
        } catch (error) {
            console.error('AI assistants:', error);
            this.setupFailed.set(true);
        }
    }

    watch(): void {
        this.stop?.();
        this.listFailed.set(false);
        const failed = (error: unknown) => {
            console.error('AI assistants:', error);
            this.listFailed.set(true);
        };
        const stops = [this.api.watch((connections) => this.connections.set(connections), failed), this.api.watchChanges((changes) => this.changes.set(changes), failed)];
        this.stop = () => stops.forEach((stop) => stop());
    }

    async copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            this.notify.success('admin.assistants.copied');
        } catch {
            this.notify.error('admin.assistants.copy_failed');
        }
    }

    nameOf(connection: AssistantConnection): string {
        return connection.name || this.t('admin.assistants.no_name');
    }

    async setWriting(connection: AssistantConnection, input: HTMLInputElement): Promise<void> {
        const canWrite = input.checked;
        await this.work(connection, async () => {
            await this.api.setWriting(connection.id, canWrite);
        }, () => { input.checked = !canWrite; });
    }

    async disconnect(connection: AssistantConnection): Promise<void> {
        const sure = await this.confirm.ask({
            titleKey: 'admin.assistants.disconnect',
            dialogMessage: this.t('admin.assistants.disconnect_sure', { name: escapeHtml(this.nameOf(connection)), person: escapeHtml(connection.userName) }),
            btnText: this.t('admin.assistants.disconnect'),
            panelType: 'warn',
        });
        if (!sure) return;
        await this.work(connection, async () => {
            await this.api.disconnect(connection.id);
            this.notify.success('admin.assistants.disconnected');
        });
    }

    async undo(change: AssistantChange): Promise<void> {
        const sure = await this.confirm.ask({
            titleKey: 'admin.assistants.undo',
            dialogMessage: this.t(change.keptId ? 'admin.assistants.undo_sure' : 'admin.assistants.undo_new_sure', { title: escapeHtml(change.title ?? '') }),
            btnText: this.t('admin.assistants.undo'),
        });
        if (!sure) return;
        await this.work(change, async () => {
            await this.api.undo(change.id);
            this.notify.success('admin.assistants.undone');
        });
    }

    private async work({ id }: { id: string }, run: () => Promise<void>, undo?: () => void): Promise<void> {
        if (this.busy().has(id)) return;
        this.busy.update((ids) => new Set([...ids, id]));
        try {
            await run();
        } catch (error) {
            console.error('AI assistants:', error);
            undo?.();
            this.notify.error(UNDO_WHY[refusedWhy(error)] ?? 'admin.assistants.failed');
        } finally {
            this.busy.update((ids) => new Set([...ids].filter((one) => one !== id)));
        }
    }
}
