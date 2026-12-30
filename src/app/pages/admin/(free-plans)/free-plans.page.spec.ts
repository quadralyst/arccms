/** Admin, Free plans: the running list, the ended one, paging and what it says when it cannot read. */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, Input } from '@angular/core';
import { provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArcZones } from '../../../core/time/arc-zones.service';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import FreePlansPageComponent from './free-plans.page';
import { FreePlansService, type FreePlanListRow } from './free-plans.service';

@Component({ selector: 'arc-page-header', template: '' })
class HeaderStub {
    @Input() title = '';
    @Input() subtitle = '';
}

const row = (over: Partial<FreePlanListRow> = {}): FreePlanListRow => ({
    freePlanId: 'f1', userId: 'rec1', person: 'Pat', planFor: null, forName: null, plan: 'Gold monthly',
    from: Date.parse('2026-12-30T06:00:00Z'), until: Date.parse('2027-01-30T12:00:00Z'), note: 'Early tester', givenBy: 'Asha', endedAt: null, endedWhy: null, ...over,
});

describe('FreePlansPageComponent', () => {
    let fixture: ComponentFixture<FreePlansPageComponent>;
    const api = { list: vi.fn() };
    const el = () => fixture.nativeElement as HTMLElement;
    const settle = async () => { await fixture.whenStable(); fixture.detectChanges(); };
    const press = async (selector: string) => { el().querySelector<HTMLButtonElement>(selector)!.click(); await settle(); };
    const open = async () => { fixture = TestBed.createComponent(FreePlansPageComponent); fixture.detectChanges(); await settle(); };

    beforeEach(async () => {
        api.list.mockReset().mockResolvedValue({ rows: [], next: null });
        await TestBed.configureTestingModule({
            imports: [FreePlansPageComponent],
            providers: [provideRouter([]), { provide: ArcZones, useValue: { member: () => 'UTC', site: () => 'Asia/Kolkata', device: () => 'UTC' } }, { provide: FreePlansService, useValue: api }],
        }).overrideComponent(FreePlansPageComponent, { remove: { imports: [PageHeaderComponent] }, add: { imports: [HeaderStub] } }).compileComponents();
    });

    it('lists who has one, for whom, which, until when, from whom and why, with a link to the person', async () => {
        api.list.mockResolvedValue({ rows: [row(), row({ freePlanId: 'f2', planFor: 'p1', forName: 'One' })], next: 'users/rec1/freePlans/f2' });
        await open();
        expect(api.list).toHaveBeenCalledWith(false, null);
        const rows = [...el().querySelectorAll('[data-free-plan]')];
        for (const text of ['Pat', 'The account itself', 'Gold monthly', '2027', 'Asha', 'Early tester']) expect(rows[0].textContent).toContain(text);
        expect(rows[1].textContent).toContain('One');
        expect(rows[0].querySelector('a')!.getAttribute('href')).toBe('/admin/users?view=rec1');
        api.list.mockResolvedValue({ rows: [row({ freePlanId: 'f3' })], next: null });
        await press('[data-more]');
        expect(api.list).toHaveBeenLastCalledWith(false, 'users/rec1/freePlans/f2');
        expect(el().querySelectorAll('[data-free-plan]')).toHaveLength(3);
        expect(el().querySelector('[data-more]')).toBeNull();
    });

    it('shows the ended ones apart, with why each ended', async () => {
        await open();
        expect(el().textContent).toContain('Nobody has a free plan');
        api.list.mockResolvedValue({ rows: [row({ endedAt: Date.now(), endedWhy: 'paid' })], next: null });
        await press('[data-show-ended]');
        expect(api.list).toHaveBeenLastCalledWith(true, null);
        expect(el().textContent).toContain('A payment took its place');
        expect(el().querySelector('[data-show-ended]')!.getAttribute('aria-pressed')).toBe('true');
    });

    it('tells a missing index from a failure, and tries again', async () => {
        api.list.mockRejectedValueOnce({ details: { reason: 'index-needed' } });
        await open();
        expect(el().querySelector('.alert-warning')!.textContent).toContain('database index');
        api.list.mockRejectedValueOnce(new Error('down'));
        await press('[data-show-ended]');
        expect(el().querySelector('[role="alert"]')).not.toBeNull();
        api.list.mockResolvedValue({ rows: [row()], next: null });
        await press('.failed button');
        expect(el().querySelectorAll('[data-free-plan]')).toHaveLength(1);
    });
});
