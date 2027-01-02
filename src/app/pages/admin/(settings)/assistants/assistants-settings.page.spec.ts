/** Settings, AI assistants: the address, the connected assistants, the switch and Disconnect. */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translocoTestingModule } from '../../../../../test/transloco-test-providers';
import { provideRouter } from '@angular/router';
import { AssistantsService, type AssistantChange, type AssistantConnection } from '../../../../core/assistants/assistants.service';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { NotifyService } from '../../../../../shared/services/notify.service';
import { ArcTimePipe } from '../../../../core/time/arc-time.pipe';
import { Pipe, type PipeTransform } from '@angular/core';
import { AssistantsSettingsPage } from './assistants-settings.page';

@Pipe({ name: 'arcTime', standalone: true })
class TimeStub implements PipeTransform {
    transform = (value: { toMillis(): number }) => `at ${value.toMillis()}`;
}

const at = (ms: number) => ({ toMillis: () => ms }) as AssistantConnection['connectedAt'];
const CLAUDE: AssistantConnection = { id: 'c1', name: 'Claude', place: 'claude.ai', userName: 'Asha <b>', canWrite: true, connectedAt: at(2), lastUsedAt: at(5) };
const SETUP = {
    address: 'https://example.com/mcp', arcTools: [{ name: 'list_content_types', title: 'x', changes: false }], appTools: [{ name: 'water', title: 'Water a bed', changes: true }],
};

describe('AssistantsSettingsPage', () => {
    let api: Record<'setup' | 'watch' | 'watchChanges' | 'undo' | 'setWriting' | 'disconnect', ReturnType<typeof vi.fn>>;
    let notify: Record<'success' | 'error', ReturnType<typeof vi.fn>>;
    let ask: ReturnType<typeof vi.fn>;
    let stop: ReturnType<typeof vi.fn>;

    async function open(connections: AssistantConnection[] = [CLAUDE], changes: AssistantChange[] = []) {
        api.watchChanges.mockImplementation((next: (list: AssistantChange[]) => void) => { next(changes); return stop; });
        api.watch.mockImplementation((next: (list: AssistantConnection[]) => void) => { next(connections); return stop; });
        TestBed.configureTestingModule({
            imports: [AssistantsSettingsPage, translocoTestingModule()],
            providers: [provideRouter([]), { provide: AssistantsService, useValue: api }, { provide: NotifyService, useValue: notify }, { provide: ConfirmService, useValue: { ask } }],
        }).overrideComponent(AssistantsSettingsPage, { remove: { imports: [ArcTimePipe] }, add: { imports: [TimeStub] } });
        await TestBed.compileComponents();
        const fixture = TestBed.createComponent(AssistantsSettingsPage);
        fixture.detectChanges();
        await fixture.componentInstance.load();
        fixture.componentInstance.watch();
        fixture.detectChanges();
        const el: HTMLElement = fixture.nativeElement;
        const settled = async () => { await new Promise((done) => setTimeout(done)); fixture.detectChanges(); };
        return { fixture, page: fixture.componentInstance, el, settled };
    }

    beforeEach(() => {
        api = { setup: vi.fn().mockResolvedValue(SETUP), watch: vi.fn(), watchChanges: vi.fn(), undo: vi.fn().mockResolvedValue(undefined), setWriting: vi.fn().mockResolvedValue(undefined), disconnect: vi.fn().mockResolvedValue(undefined) };
        notify = { success: vi.fn(), error: vi.fn() };
        ask = vi.fn().mockResolvedValue(true);
        stop = vi.fn();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    it('shows the address to give, and copies it', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
        const { el, settled } = await open();
        expect(el.querySelector<HTMLInputElement>('#assistant-address')!.value).toBe('https://example.com/mcp');
        el.querySelector<HTMLButtonElement>('[data-copy]')!.click();
        await settled();
        expect(writeText).toHaveBeenCalledWith('https://example.com/mcp');
        expect(notify.success).toHaveBeenCalledWith('admin.assistants.copied');
        expect(el.textContent).toContain('claude mcp add --transport http website https://example.com/mcp');
        vi.unstubAllGlobals();
    });

    it('lists each connection, whose it is and when it was last used', async () => {
        const { el } = await open([CLAUDE, { ...CLAUDE, id: 'c2', name: '', place: '', lastUsedAt: undefined }]);
        const [one, two] = [...el.querySelectorAll('[data-connection]')].map((li) => li.textContent!.replace(/\s+/g, ' '));
        expect(one).toContain('Claude');
        expect(one).toContain('Connected by Asha <b>');
        expect(one).toContain('Last used at 5');
        expect(two).toContain('An app on a computer');
        expect(two).toContain('Not used yet');
    });

    it('says so when none is connected or the address is not known', async () => {
        api.setup.mockResolvedValue({ ...SETUP, address: '' });
        const { el } = await open([]);
        expect(el.textContent).toContain('None yet.');
        expect(el.textContent).toContain('The address is not known yet');
        expect(el.querySelector('#assistant-address')).toBeNull();
    });

    it('turns changes off, and puts the switch back when that fails', async () => {
        const { el, settled } = await open();
        const input = el.querySelector<HTMLInputElement>('#write-c1')!;
        input.click();
        await settled();
        expect(api.setWriting).toHaveBeenCalledWith('c1', false);
        api.setWriting.mockRejectedValueOnce(new Error('offline'));
        input.checked = true;
        input.click();
        await settled();
        expect(input.checked).toBe(true);
        expect(notify.error).toHaveBeenCalledWith('admin.assistants.failed');
    });

    it('has no switch when no tool changes anything', async () => {
        api.setup.mockResolvedValue({ ...SETUP, appTools: [] });
        expect((await open()).el.querySelector('#write-c1')).toBeNull();
    });

    it('disconnects after asking, with names shown as text', async () => {
        const { el, settled } = await open();
        ask.mockResolvedValueOnce(false);
        el.querySelector<HTMLButtonElement>('[data-disconnect]')!.click();
        await settled();
        expect(api.disconnect).not.toHaveBeenCalled();
        el.querySelector<HTMLButtonElement>('[data-disconnect]')!.click();
        await settled();
        expect(ask.mock.calls[1][0].dialogMessage).toContain('Asha &lt;b&gt;');
        expect(api.disconnect).toHaveBeenCalledWith('c1');
    });

    describe('what it changed', () => {
        const change = (id: string, more: Partial<AssistantChange> = {}): AssistantChange => ({ id, userName: 'Asha', assistant: 'Claude', tool: 'update_draft', did: '', at: at(9), type: 'articles', docId: 'a', title: 'Roses <i>', version: '1', keptId: 'k', ...more });
        const rows = (el: HTMLElement) => [...el.querySelectorAll('[data-change]')].map((li) => li.textContent!.replace(/\s+/g, ' ').trim());

        it('is not there until something was changed', async () => {
            expect((await open()).el.textContent).not.toContain('What it changed');
        });

        it('names each change, links the entry, and offers Undo on the last one of an entry that still stands', async () => {
            const { el } = await open([CLAUDE], [
                change('5', { tool: 'submit_for_review', version: undefined, keptId: undefined }), change('4', { undoneAt: at(10) }), change('3'), change('2', { tool: 'create_draft', keptId: undefined }),
                change('1', { tool: 'water', did: 'Watered bed 2', type: undefined, docId: undefined, title: undefined, version: undefined, keptId: undefined }),
            ]);
            const shown = rows(el);
            expect(shown[0]).toContain('Asked for a review: Roses <i>');
            expect(shown[0]).toContain('Claude, connected by Asha, at 9');
            expect(shown[1]).toContain('Undone');
            expect(shown[4]).toMatch(/^Watered bed 2 ?Claude/);
            expect(shown.map((text) => text.endsWith('Undo'))).toEqual([false, false, true, false, false]);
            expect(el.querySelector('[data-change] a')!.getAttribute('href')).toBe('/admin/edit/articles/a');
        });

        it('undoes after asking, saying when that deletes a draft, and why it could not', async () => {
            const { el, settled } = await open([CLAUDE], [change('2', { tool: 'create_draft', keptId: undefined })]);
            api.undo.mockRejectedValueOnce({ details: { reason: 'undo-published' } });
            el.querySelector<HTMLButtonElement>('[data-undo]')!.click();
            await settled();
            expect(ask.mock.calls[0][0].dialogMessage).toContain('Delete the draft <strong>Roses &lt;i&gt;</strong>');
            expect(notify.error).toHaveBeenCalledWith('admin.assistants.undo_why.published');
            el.querySelector<HTMLButtonElement>('[data-undo]')!.click();
            await settled();
            expect(api.undo).toHaveBeenLastCalledWith('2');
            expect(notify.success).toHaveBeenCalledWith('admin.assistants.undone');
        });

        it('shows ten, and the rest on request', async () => {
            const { el, settled } = await open([CLAUDE], Array.from({ length: 12 }, (_, n) => change(`${n}`, { docId: `${n}` })));
            expect(rows(el)).toHaveLength(10);
            el.querySelector<HTMLButtonElement>('[data-show-all]')!.click();
            await settled();
            expect(rows(el)).toHaveLength(12);
            expect(el.querySelector('[data-show-all]')).toBeNull();
        });
    });

    it('offers to try again when something cannot be loaded, and stops watching when it closes', async () => {
        api.setup.mockRejectedValue(new Error('offline'));
        const { el, fixture } = await open();
        expect(el.querySelector('[data-retry-setup]')).not.toBeNull();
        api.watch.mockImplementation((_next: unknown, failed: (error: unknown) => void) => { failed(new Error('denied')); return stop; });
        fixture.componentInstance.watch();
        fixture.detectChanges();
        expect(el.querySelector('[data-retry-list]')).not.toBeNull();
        fixture.destroy();
        expect(stop).toHaveBeenCalled();
    });
});
