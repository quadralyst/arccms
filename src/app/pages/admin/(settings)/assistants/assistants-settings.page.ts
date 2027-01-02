/**
 * Settings, AI assistants (docs/features/mcp.html): the address to give an assistant,
 * how to add it to Claude, and the assistants connected, each with its switch and Disconnect.
 * Every admin sees every admin's connections and can end any of them.
 */
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { AssistantsService, arcToolKey, type AssistantConnection, type AssistantSetup } from '../../../../core/assistants/assistants.service';
import { injectT } from '../../../../core/i18n/inject-t';
import { ArcTimePipe } from '../../../../core/time/arc-time.pipe';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';
import { NotifyService } from '../../../../../shared/services/notify.service';
import { escapeHtml } from '../../../../../shared/utils/escape-html';

@Component({
    selector: 'arc-assistants-settings',
    imports: [TranslocoPipe, ArcTimePipe, LoaderComponent],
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
        this.stop = this.api.watch((connections) => this.connections.set(connections), (error) => {
            console.error('AI assistants:', error);
            this.listFailed.set(true);
        });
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

    private async work({ id }: AssistantConnection, run: () => Promise<void>, undo?: () => void): Promise<void> {
        if (this.busy().has(id)) return;
        this.busy.update((ids) => new Set([...ids, id]));
        try {
            await run();
        } catch (error) {
            console.error('AI assistants:', error);
            undo?.();
            this.notify.error('admin.assistants.failed');
        } finally {
            this.busy.update((ids) => new Set([...ids].filter((one) => one !== id)));
        }
    }
}
