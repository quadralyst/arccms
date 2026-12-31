/** Admin, Users, Team: choosing many people at once, one by number, the link in an email, and who is also an admin. */
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArcZones } from '../../../../core/time/arc-zones.service';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { PageHeaderComponent } from '../../../../../shared/components/page-header/page-header.component';
import { ToastService } from '../../../../../shared/services/toast.service';
import { roleGuard } from '../../../../guards/role.guard';
import { routes } from '../../../../app.routes';
import TeamPageComponent, { routeMeta } from './team.page';
import { TeamService, toCandidates, toTeamMember, type TeamMember } from './team.service';

@Component({ selector: 'arc-page-header', template: '<ng-content></ng-content>' })
class HeaderStub {
    @Input() title = '';
    @Input() subtitle = '';
    @Input() showBack = false;
    @Output() back = new EventEmitter<void>();
}

const member = (over: Partial<TeamMember> = {}): TeamMember =>
    ({ id: 'm1', name: 'Dev One', kind: 'developer', phones: ['+919811111111'], emails: [], accountIds: ['u1'], leaveOut: true, active: true, ...over });
const person = (id: string) => ({ id, name: `Person ${id}`, contact: `${id}@example.com`, joined: Date.parse('2026-12-01T06:00:00Z') });

describe('TeamPageComponent', () => {
    let fixture: ComponentFixture<TeamPageComponent>;
    let link: Record<string, string>;
    const api = { list: vi.fn(), accountsNow: vi.fn(), candidates: vi.fn(), account: vi.fn(), add: vi.fn(), save: vi.fn(), remove: vi.fn() };
    const confirm = { ask: vi.fn() };
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
    const el = () => fixture.nativeElement as HTMLElement;
    const find = <T extends HTMLElement>(selector: string) => el().querySelector<T>(selector)!;
    const settle = async () => { for (let i = 0; i < 3; i++) { await fixture.whenStable(); fixture.detectChanges(); } };
    const press = async (selector: string) => { find<HTMLButtonElement>(selector).click(); await settle(); };
    const type = (selector: string, value: string) => { const input = find<HTMLInputElement>(selector); input.value = value; input.dispatchEvent(new Event('input')); };
    const open = async () => { fixture = TestBed.createComponent(TeamPageComponent); fixture.detectChanges(); await settle(); };

    beforeEach(async () => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        link = {};
        api.list.mockReset().mockResolvedValue([]);
        api.accountsNow.mockReset().mockResolvedValue([]);
        api.candidates.mockReset().mockResolvedValue([person('a'), person('b'), person('c')]);
        api.add.mockReset().mockResolvedValue({ added: 1 });
        api.save.mockReset().mockResolvedValue({ id: 'm1', accounts: 1 });
        api.remove.mockReset().mockResolvedValue({});
        await TestBed.configureTestingModule({
            imports: [TeamPageComponent],
            providers: [
                provideRouter([]),
                { provide: ActivatedRoute, useValue: { snapshot: { get queryParamMap() { return convertToParamMap(link); } } } },
                { provide: ArcZones, useValue: { member: () => 'UTC', site: () => 'UTC', device: () => 'UTC' } },
                { provide: TeamService, useValue: api }, { provide: ConfirmService, useValue: confirm }, { provide: ToastService, useValue: toast },
            ],
        }).overrideComponent(TeamPageComponent, { remove: { imports: [PageHeaderComponent] }, add: { imports: [HeaderStub] } }).compileComponents();
        vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    });

    it('is for admins only, by its route and by its file, and is not taken for a role', () => {
        expect(routeMeta).toMatchObject({ canActivate: [roleGuard], data: { allowedRoles: ['admin'] } });
        const all = (list: typeof routes): typeof routes => list.flatMap((r) => [r, ...all(r.children ?? [])]);
        const users = all(routes).find((r) => r.path === 'users' && r.children?.some((c) => c.path === 'team'))!;
        expect(users.canActivate).toContain(roleGuard);
        expect(users.data!['allowedRoles']).toEqual(['admin']);
        const paths = users.children!.map((c) => c.path);
        expect(paths.indexOf('team')).toBeLessThan(paths.indexOf(':role'));
    });

    it('lists who is on it, what they work as, and who is also an admin', async () => {
        api.list.mockResolvedValue([member(), member({ id: 'm2', name: 'Old Tester', kind: 'tester', active: false, leaveOut: false, accountIds: [] })]);
        api.accountsNow.mockImplementation(async (m: TeamMember) => (m.id === 'm1' ? [{ id: 'u1', name: 'Dev One', admin: true }] : []));
        await open();
        const rows = [...el().querySelectorAll('[data-member]')];
        for (const text of ['Dev One', 'Developer', '+919811111111', 'Also an admin']) expect(rows[0].textContent).toContain(text);
        expect(rows[0].querySelector('a')!.getAttribute('href')).toBe('/admin/users?view=u1');
        for (const text of ['Tester', 'Left the team', 'Not left out', 'No account now']) expect(rows[1].textContent).toContain(text);
        expect(rows[1].querySelector('[data-also-admin]')).toBeNull();
    });

    it('adds many people at once: all of them, less the one left unticked', async () => {
        await open();
        expect(el().textContent).toContain('Nobody is on the team yet.');
        await press('[data-choose]');
        expect(find<HTMLButtonElement>('[data-add-chosen]').disabled).toBe(true);
        await press('[data-all]');
        await press('[data-person]');
        expect(find('[data-add-chosen]').textContent).toContain('Add 2 to the team');
        api.add.mockResolvedValue({ added: 2 });
        await press('[data-add-chosen]');
        expect(api.add).toHaveBeenCalledWith(['b', 'c'], 'developer');
        expect(toast.success).toHaveBeenCalledWith('Added to the team: 2.');
        expect(find('[data-choose-panel]')).toBeNull();
        expect(api.list).toHaveBeenCalledTimes(2);
    });

    it('adds someone by number and email before they sign up, and keeps the form when refused', async () => {
        await open();
        await press('[data-add]');
        type('#team-name', 'New Dev');
        type('#team-phones', '98111 11111, +919822222222');
        type('#team-emails', 'dev@example.com');
        api.save.mockRejectedValueOnce({ details: { reason: 'already-on-team', name: 'Dev One' } });
        await press('[data-save]');
        expect(find('.problem').textContent).toContain('Dev One already has that number or email.');
        expect(find<HTMLInputElement>('#team-name').value).toBe('New Dev');
        await press('[data-save]');
        expect(api.save).toHaveBeenLastCalledWith({ name: 'New Dev', kind: 'developer', phones: ['98111 11111', '+919822222222'], emails: ['dev@example.com'], leaveOut: true, active: true });
        expect(find('[data-form]')).toBeNull();
    });

    it('changes someone, and asks before removing them', async () => {
        api.list.mockResolvedValue([member()]);
        await open();
        await press('[data-edit]');
        await settle();
        find<HTMLInputElement>('input[name="active"]').click();
        await press('[data-save]');
        expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'm1', active: false, leaveOut: true }));
        confirm.ask.mockResolvedValueOnce(false);
        await press('[data-remove]');
        expect(api.remove).not.toHaveBeenCalled();
        confirm.ask.mockResolvedValueOnce(true);
        await press('[data-remove]');
        expect(api.remove).toHaveBeenCalledWith('m1');
    });

    it('asks before adding the person an email\'s link names, and adds nobody by itself', async () => {
        link = { add: 'u9' };
        api.account.mockResolvedValue({ id: 'u9', name: 'Asha' });
        await open();
        expect(find('[data-asked]').textContent).toContain('Add Asha to the team?');
        expect(api.add).not.toHaveBeenCalled();
        await press('[data-ask-yes]');
        expect(api.add).toHaveBeenCalledWith(['u9'], 'developer');
        expect(find('[data-asked]')).toBeNull();
        expect(TestBed.inject(Router).navigate).toHaveBeenCalledWith([], expect.objectContaining({ queryParams: { add: null }, replaceUrl: true }));
    });

    it('keeps the question when adding failed, and does not ask about someone listed', async () => {
        link = { add: 'u9' };
        api.account.mockResolvedValue({ id: 'u9', name: 'Asha' });
        api.add.mockRejectedValueOnce(new Error('down'));
        await open();
        await press('[data-ask-yes]');
        expect(find('[data-asked] .problem').textContent).toContain('did not work');
        link = { add: 'u1' };
        api.list.mockResolvedValue([member()]);
        await open();
        expect(find('[data-asked]')).toBeNull();
        expect(toast.info).toHaveBeenCalledWith('Dev One is on the team already.');
    });

    it('says when the list cannot be read, and tries again', async () => {
        api.list.mockRejectedValueOnce(new Error('down'));
        await open();
        api.list.mockResolvedValue([member()]);
        await press('.failed button');
        expect(el().querySelectorAll('[data-member]')).toHaveLength(1);
    });
});

describe('what the page reads', () => {
    it('takes a malformed record for an empty one, left out and active', () => {
        expect(toTeamMember('m', { accounts: [null, { userDocId: 'u1' }, {}], phones: 'x' }))
            .toEqual({ id: 'm', name: '', kind: 'tester', phones: [], emails: [], accountIds: ['u1'], leaveOut: true, active: true });
    });

    it('offers people who can be added: no admin, app account, detached one or someone listed', () => {
        const at = { toMillis: () => 5 } as never;
        const users = [
            { id: 'ok', name: 'Asha', phone: '+91981', createdAt: at }, { id: 'nameless', email: 'x@example.com' }, { id: 'admin', role: 'admin' as never },
            { id: 'app', by: 'app' }, { id: 'moved', status: 'Detached' as never }, { id: 'u1' },
        ];
        expect(toCandidates(users, [member()])).toEqual([
            { id: 'ok', name: 'Asha', contact: '+91981', joined: 5 }, { id: 'nameless', name: 'x@example.com', contact: 'x@example.com', joined: null },
        ]);
    });
});
