/** The free plans an account was given, as its owner reads them on the account page. */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Firestore } from '@angular/fire/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getDocs, collection } = vi.hoisted(() => ({ getDocs: vi.fn(), collection: vi.fn((_db: unknown, ...path: string[]) => path.join('/')) }));
vi.mock('@angular/fire/firestore', async (original) => ({ ...(await original<object>()), getDocs, collection }));

import { ArcZones } from '../../core/time/arc-zones.service';
import { FreePlanHistoryComponent } from './free-plan-history.component';

const day = (iso: string) => new Date(`${iso}T06:00:00Z`);
const answer = (...records: Record<string, unknown>[]) => ({ docs: records.map((data, i) => ({ id: `f${i}`, data: () => data })) });

describe('FreePlanHistoryComponent', () => {
    let fixture: ComponentFixture<FreePlanHistoryComponent>;
    const text = () => (fixture.nativeElement.textContent as string).replace(/\s+/g, ' ');
    const open = async (accountId: string | null) => {
        fixture = TestBed.createComponent(FreePlanHistoryComponent);
        fixture.componentRef.setInput('accountId', accountId);
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
    };

    beforeEach(() => {
        vi.clearAllMocks();
        TestBed.configureTestingModule({
            imports: [FreePlanHistoryComponent],
            providers: [
                { provide: Firestore, useValue: {} },
                { provide: ArcZones, useValue: { member: () => 'UTC', site: () => 'UTC', device: () => 'UTC' } },
            ],
        });
    });

    it('shows what was given, changed and ended, newest first, and no private note', async () => {
        getDocs.mockResolvedValue(answer(
            { planFor: null, forName: null, plan: 'Silver', from: day('2025-03-01'), until: day('2025-04-01'), state: 'ended', endedAt: day('2025-03-10'), endedWhy: 'paid' },
            { planFor: 'p1', forName: 'One', plan: 'Gold', from: day('2026-12-30'), until: day('2027-02-28'), state: 'running', changes: [{ at: day('2027-01-05'), from: day('2027-01-30'), to: day('2027-02-28') }], note: 'secret' },
        ));
        await open('rec1');
        expect(collection).toHaveBeenCalledWith(expect.anything(), 'users', 'rec1', 'freePlans');
        const items = [...fixture.nativeElement.querySelectorAll('li')].map((li: HTMLElement) => li.textContent!.replace(/\s+/g, ' '));
        expect(items).toHaveLength(2);
        expect(items[0]).toMatch(/Gold for One.*Given on.*2026.*the end moved from.*to.*Free until.*2027/);
        expect(items[1]).toMatch(/Silver.*Given on.*when a payment took its place/);
        expect(text()).not.toContain('secret');
    });

    it('shows nothing for an account that never had one, one that is not known, or a read that fails', async () => {
        getDocs.mockResolvedValue(answer());
        await open('rec1');
        expect(text().trim()).toBe('');
        getDocs.mockClear();
        await open(null);
        expect(getDocs).not.toHaveBeenCalled();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        getDocs.mockRejectedValue(new Error('denied'));
        await open('rec1');
        expect(text().trim()).toBe('');
        warn.mockRestore();
    });
});
