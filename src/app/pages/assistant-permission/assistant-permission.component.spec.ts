/** The page where an admin lets an AI assistant in, or does not. */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { translocoTestingModule } from '../../../test/transloco-test-providers';
import { AssistantsService, type AssistantAsking } from '../../core/assistants/assistants.service';
import { AuthState } from '../(auth)/auth.store';
import { AssistantPermissionComponent } from './assistant-permission.component';

const ASKED = {
    response_type: 'code', client_id: 'arc1.abc', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', state: 'a+b',
    code_challenge: 'c', code_challenge_method: 'S256', resource: 'https://example.com/mcp',
};
const CLAUDE: AssistantAsking = {
    kind: 'claude', name: 'Claude', place: 'claude.ai', site: 'Garden Club',
    arcTools: [{ name: 'list_content_types', title: 'From the server', changes: false }], appTools: [{ name: 'water', title: 'Water a bed', changes: true }],
};

async function open({ person = { role: 'admin', email: 'asha@example.com' } as unknown, params = ASKED as Record<string, string>, asking = vi.fn().mockResolvedValue(CLAUDE), answer = vi.fn().mockResolvedValue('https://claude.ai/done') } = {}) {
    const navigate = vi.fn().mockResolvedValue(true);
    const logout = vi.fn(() => of(undefined));
    await TestBed.configureTestingModule({
        imports: [AssistantPermissionComponent, translocoTestingModule()],
        providers: [
            { provide: AssistantsService, useValue: { asking, answer } },
            { provide: AuthState, useValue: { recordReady: vi.fn().mockResolvedValue(person), logout } },
            { provide: Router, useValue: { navigate } },
            { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(params) } } },
        ],
    }).compileComponents();
    const fixture: ComponentFixture<AssistantPermissionComponent> = TestBed.createComponent(AssistantPermissionComponent);
    const leaveTo = vi.spyOn(fixture.componentInstance, 'leaveTo').mockImplementation(() => undefined);
    fixture.detectChanges();
    await fixture.componentInstance.start();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const press = async (selector: string) => {
        el.querySelector<HTMLButtonElement>(selector)!.click();
        await new Promise((done) => setTimeout(done));
        fixture.detectChanges();
    };
    return { fixture, page: fixture.componentInstance, el, press, navigate, logout, asking, answer, leaveTo };
}

describe('AssistantPermissionComponent', () => {
    beforeEach(() => sessionStorage.clear());

    it('says who asks, where the answer goes and what it will be able to do', async () => {
        const { el, asking } = await open();
        expect(asking).toHaveBeenCalledWith(ASKED);
        expect(el.querySelector('h1')!.textContent).toBe('Claude wants to connect to Garden Club');
        expect(el.querySelector('[data-place]')!.textContent).toContain('claude.ai');
        expect([...el.querySelectorAll('.tools li')].map((li) => li.textContent!.trim())).toEqual(['See the kinds of content and their fields', 'Water a bed']);
        expect(el.textContent).toContain('It cannot publish or delete content.');
        // Claude's own name proves the app, not who started it.
        expect(el.querySelector('.warn')!.textContent).toContain('only if you started it yourself');
    });

    it('asks about an app on this computer without a name too', async () => {
        const { el } = await open({ asking: vi.fn().mockResolvedValue({ ...CLAUDE, kind: 'other', name: '', place: '' }) });
        expect(el.querySelector('h1')!.textContent).toBe('An app on this computer wants to connect to Garden Club');
        expect(el.querySelector('.warn')).not.toBeNull();
    });

    it('allows only on a press, with the switch as it is, and goes back to the assistant', async () => {
        const { page, answer, leaveTo, press, el } = await open();
        expect(answer).not.toHaveBeenCalled();
        page.canWrite.set(false);
        await press('[data-allow]');
        expect(answer).toHaveBeenCalledWith(ASKED, true, false);
        expect(leaveTo).toHaveBeenCalledWith('https://claude.ai/done');
        expect(el.querySelector('h1')!.textContent).toBe('Connected');
        expect(sessionStorage.length).toBe(0);
    });

    it('takes a no back too', async () => {
        const { answer, leaveTo, press, el } = await open();
        await press('[data-refuse]');
        expect(answer).toHaveBeenCalledWith(ASKED, false, true);
        expect(leaveTo).toHaveBeenCalled();
        expect(el.querySelector('h1')!.textContent).toBe('Not connected');
    });

    it('leaves the switch out when nothing it can do changes anything', async () => {
        const { el, press, answer } = await open({ asking: vi.fn().mockResolvedValue({ ...CLAUDE, appTools: [] }) });
        expect(el.querySelector('#ask-write')).toBeNull();
        await press('[data-allow]');
        expect(answer).toHaveBeenCalledWith(ASKED, true, false);
    });

    it('sends somebody signed out to sign in, and back with the whole request', async () => {
        const { navigate, asking } = await open({ person: null });
        const [path, { queryParams }] = navigate.mock.calls[0];
        expect(path).toEqual(['/signup']);
        const back = new URL(queryParams.redirect, 'https://example.com');
        expect(back.pathname).toBe('/assistant-permission');
        expect(Object.fromEntries(back.searchParams)).toEqual(ASKED);
        expect(asking).not.toHaveBeenCalled();
    });

    it('keeps a request too long for that address in the tab, and picks it up again', async () => {
        const long = { ...ASKED, state: 's'.repeat(3000) };
        const { navigate } = await open({ person: null, params: long });
        expect(navigate.mock.calls[0][1].queryParams.redirect).toBe('/assistant-permission');
        TestBed.resetTestingModule();
        const { asking } = await open({ params: {} });
        expect(asking).toHaveBeenCalledWith(long);
    });

    it('turns away somebody who is not an admin, and lets them use another account', async () => {
        const { el, asking, press, logout, navigate } = await open({ person: { role: 'user', email: 'meera@example.com' } });
        expect(el.textContent).toContain('meera@example.com');
        expect(asking).not.toHaveBeenCalled();
        await press('[data-another]');
        expect(logout).toHaveBeenCalled();
        expect(navigate.mock.calls[0][0]).toEqual(['/signup']);
    });

    it('says a link does not work when it holds no request or one the server refuses', async () => {
        expect((await open({ params: {} })).page.state()).toBe('unknown');
        TestBed.resetTestingModule();
        const refused = vi.fn().mockRejectedValue({ details: { reason: 'assistant-unknown' } });
        expect((await open({ asking: refused })).page.state()).toBe('unknown');
    });

    it('offers to try again after a fault, and keeps the question when the answer did not arrive', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect((await open({ asking: vi.fn().mockRejectedValue(new Error('offline')) })).el.querySelector('[data-retry]')).not.toBeNull();
        TestBed.resetTestingModule();
        const { press, el, page, leaveTo } = await open({ answer: vi.fn().mockRejectedValue({ details: { reason: 'assistant-full' } }) });
        await press('[data-allow]');
        expect(el.querySelector('[role=alert]')!.textContent).toContain('as many assistants as fit');
        expect(page.state()).toBe('asking');
        expect(leaveTo).not.toHaveBeenCalled();
    });

    it('asks nothing while another website shows it inside its own page', async () => {
        const { page } = await open();
        Object.defineProperty(page, 'window', { value: { top: {}, self: window } });
        await page.start();
        expect(page.state()).toBe('framed');
    });
});
