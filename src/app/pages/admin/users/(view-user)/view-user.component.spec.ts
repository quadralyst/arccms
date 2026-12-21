/**
 * View User Component Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { ActivatedRoute, Router } from '@angular/router';
import { of } from 'rxjs';

const readSignupVisit = vi.hoisted(() => vi.fn());
vi.mock('../../../../core/visit/signup-visit', () => ({ readSignupVisit }));

import ViewUserComponent from './view-user.component';
import { UserStore } from '../user.store';
import { ToastService } from '../../../../../shared/services/toast.service';
import { GlobalService } from '../../../../../shared/services/global.service';
import { UserService } from '../user.service';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';

describe('ViewUserComponent', () => {
    let component: ViewUserComponent;
    let fixture: ComponentFixture<ViewUserComponent>;

    const mockUser = {
        id: 'user-1',
        name: 'Test User',
        email: 'test@example.com',
        status: 'Active',
        role: 'user',
        isActive: true,
        emailVerified: true,
        createdAt: { seconds: Date.now() / 1000 },
        updatedAt: { seconds: Date.now() / 1000 },
    };

    const mockUserStore = {
        items: signal([mockUser]),
        currentItem: signal<Record<string, unknown>>(mockUser),
        missingId: signal(''),
        getById: vi.fn(),
    };

    const mockToastService = {
        success: vi.fn(),
        error: vi.fn(),
    };

    const mockGlobalService = {
        debugMode: false,
        showCurrentYear: () => 2025,
    };

    const mockUserService = { setPlanRenewal: vi.fn() };
    const mockConfirm = { ask: vi.fn() };

    const mockRouter = {
        navigate: vi.fn(),
    };

    const mockActivatedRoute = {
        params: of({}),
        paramMap: of({ get: () => null }),
    };

    beforeEach(async () => {
        readSignupVisit.mockReset().mockResolvedValue(null);
        await TestBed.configureTestingModule({
            imports: [ViewUserComponent, BrowserAnimationsModule],
            providers: [
                { provide: UserStore, useValue: mockUserStore },
                { provide: ToastService, useValue: mockToastService },
                { provide: GlobalService, useValue: mockGlobalService },
                { provide: Router, useValue: mockRouter },
                { provide: ActivatedRoute, useValue: mockActivatedRoute },
                { provide: UserService, useValue: mockUserService },
                { provide: ConfirmService, useValue: mockConfirm },
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(ViewUserComponent);
        component = fixture.componentInstance;
        mockUserStore.currentItem.set(mockUser);
        mockUserStore.missingId.set('');
        component.id = 'user-1';
        fixture.detectChanges();
    });

    describe('Initialization', () => {
        it('should create the component', () => {
            expect(component).toBeTruthy();
        });

        it('should return currentItem from store', () => {
            expect(component.currentItem).toBe(mockUser);
        });
    });

    describe('ID Input', () => {
        it('should call getById when id is set', () => {
            component.id = 'user-1';
            expect(mockUserStore.getById).toHaveBeenCalledWith('user-1');
        });

        it('should not call getById for empty id', () => {
            mockUserStore.getById.mockClear();
            component.id = '';
            expect(mockUserStore.getById).not.toHaveBeenCalled();
        });
    });

    describe('Close Action', () => {
        it('should emit close event', () => {
            const closeSpy = vi.spyOn(component.close, 'emit');

            component.closeView();

            expect(closeSpy).toHaveBeenCalled();
        });
    });

    describe('Date Formatting', () => {
        it('should format Firebase timestamp', () => {
            const timestamp = { seconds: 1702500000 };
            const result = component.formatDisplayDate(timestamp);
            expect(result).toBeTruthy();
            expect(result).not.toBe('None');
        });

        it('says None for a missing date', () => {
            expect(component.formatDisplayDate(null)).toBe('None');
        });

        it('says None for an undefined date', () => {
            expect(component.formatDisplayDate(undefined)).toBe('None');
        });

        it('should format regular Date object', () => {
            const date = new Date('2024-01-15');
            const result = component.formatDisplayDate(date);
            expect(result).toBeTruthy();
            expect(result).toContain('2024');
        });
    });

    describe('Status Badge Class', () => {
        it('should return success class for active status', () => {
            mockUserStore.currentItem = signal({ ...mockUser, status: 'Active' });
            expect(component.getStatusBadgeClass()).toBe('bg-success');
        });

        it('should return warning class for pending status', () => {
            mockUserStore.currentItem = signal({ ...mockUser, status: 'Pending' });
            expect(component.getStatusBadgeClass()).toBe('bg-warning text-dark');
        });

        it('should return danger class for disabled status', () => {
            mockUserStore.currentItem = signal({ ...mockUser, status: 'Disable' });
            expect(component.getStatusBadgeClass()).toBe('bg-danger');
        });

        it('should return secondary class for unknown status', () => {
            mockUserStore.currentItem = signal({ ...mockUser, status: 'Unknown' });
            expect(component.getStatusBadgeClass()).toBe('bg-secondary');
        });

        it('should return secondary class when no current item', () => {
            mockUserStore.currentItem = signal(null);
            expect(component.getStatusBadgeClass()).toBe('bg-secondary');
        });
    });

    describe('A person with no email (docs/app/app-accounts.html)', () => {
        it('shows None and no empty mailto: link', () => {
            mockUserStore.currentItem.set({ ...mockUser, email: '', by: 'app' });
            fixture.detectChanges();
            const el: HTMLElement = fixture.nativeElement;
            expect(el.querySelector('a[href^="mailto:"]')).toBeNull();
            expect(el.textContent).toContain('None');
        });

        it('says the status and role in the admin\'s language, and names the close button', () => {
            mockUserStore.currentItem.set({ ...mockUser, status: 'Detached', role: 'admin', isActive: false });
            fixture.detectChanges();
            const el: HTMLElement = fixture.nativeElement;
            expect(component.statusText()).toBe('Detached');
            expect(el.textContent).toContain('Admin');
            expect(el.textContent).toContain('Blocked');
            expect(el.querySelector('.close-btn')!.getAttribute('aria-label')).toBe('Close');
        });

        it('says Sign-in off with the app\'s reason for an account its app turned off (F50)', () => {
            mockUserStore.currentItem.set({ ...mockUser, email: '', by: 'app', status: 'Off', isActive: false, signInOff: { reason: 'Removed by the owner' } });
            fixture.detectChanges();
            const el: HTMLElement = fixture.nativeElement;
            expect(component.statusText()).toBe('Sign-in off');
            expect(component.getStatusBadgeClass()).toBe('bg-warning text-dark');
            expect(el.textContent).toContain('Why sign-in is off');
            expect(el.textContent).toContain('Removed by the owner');
            expect(el.textContent).not.toContain('Blocked');
        });

        it('links an email that is there', () => {
            mockUserStore.currentItem.set({ ...mockUser, email: 'a@b.co' });
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelector('a[href="mailto:a@b.co"]')).not.toBeNull();
        });
    });

    describe('opened from a link (docs/features/users-and-roles.html#links)', () => {
        it("never shows another person's record that the store still holds while this one loads", () => {
            fixture.componentRef.setInput('id', 'user-2');
            fixture.detectChanges();
            const text = (fixture.nativeElement as HTMLElement).textContent!;
            expect(component.currentItem).toBeNull();
            expect(text).not.toContain('Test User');
            expect(text).toContain('Loading');
        });

        it('says the person no longer exists when no record has the id', () => {
            fixture.componentRef.setInput('id', 'gone');
            mockUserStore.missingId.set('gone');
            fixture.detectChanges();
            const text = (fixture.nativeElement as HTMLElement).textContent!;
            expect(text).toContain('That user no longer exists.');
            expect(text).not.toContain('Test User');
        });
    });

    describe('visit details (docs/features/visit-details.html)', () => {
        it('reads the account\'s visit details and shows them', async () => {
            readSignupVisit.mockResolvedValue({ utmSource: 'news', city: 'Pune', signupMethod: 'email' });
            mockUserStore.currentItem.set({ ...mockUser, id: 'user-2' });
            component.id = 'user-2';
            expect(readSignupVisit).toHaveBeenLastCalledWith(expect.anything(), 'user-2');
            await fixture.whenStable();
            fixture.detectChanges();
            const section = (fixture.nativeElement as HTMLElement).querySelector('[data-visit-details-section]');
            expect(section?.querySelector('[data-visit-field="city"]')?.textContent).toContain('Pune');
        });

        it('shows no section for an account with none', async () => {
            await fixture.whenStable();
            fixture.detectChanges();
            expect((fixture.nativeElement as HTMLElement).querySelector('[data-visit-details-section]')).toBeNull();
        });

        it('never shows one account\'s details on another opened meanwhile', async () => {
            let answer!: (v: unknown) => void;
            readSignupVisit.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
            component.id = 'user-slow';
            component.id = 'user-3';
            answer({ city: 'Pune' });
            await fixture.whenStable();
            expect(component.visit()).toBeNull();
        });
    });

    describe('plan (docs/features/entitlements.html)', () => {
        const subscriber = { ...mockUser, isPro: true, providerSubscriptionId: 'sub_1', premiumTierLabel: 'Gold', premiumExpiresAt: new Date('2027-02-01T12:00:00Z') };
        const plan = () => fixture.nativeElement.querySelector('[data-plan-section]') as HTMLElement | null;
        const show = async (record: Record<string, unknown>) => {
            mockUserStore.currentItem.set(record);
            fixture.detectChanges();
            await fixture.whenStable();
        };
        beforeEach(() => {
            mockUserService.setPlanRenewal.mockReset().mockResolvedValue({ renews: false });
            mockConfirm.ask.mockReset().mockResolvedValue(true);
        });

        it('shows no plan for a person without a subscription', async () => {
            await show(mockUser);
            expect(plan()).toBeNull();
        });

        it('stops a renewal after asking, then offers to renew again', async () => {
            expect(component.paymentsOn).toBe(true);
            await show(subscriber);
            expect(plan()?.textContent).toContain('Gold');
            plan()!.querySelector<HTMLButtonElement>('[data-plan-stop]')!.click();
            await fixture.whenStable();
            expect(mockConfirm.ask).toHaveBeenCalledWith(expect.objectContaining({ titleKey: 'admin.users.view.plan_stop_title', panelType: 'warn' }));
            expect(mockUserService.setPlanRenewal).toHaveBeenCalledWith('user-1', false);
            fixture.detectChanges();
            expect(plan()!.querySelector('[data-plan-stop]')).toBeNull();
            plan()!.querySelector<HTMLButtonElement>('[data-plan-renew]')!.click();
            await fixture.whenStable();
            expect(mockUserService.setPlanRenewal).toHaveBeenLastCalledWith('user-1', true);
        });

        it('changes nothing when the admin says no, and says so when the provider refuses', async () => {
            await show(subscriber);
            mockConfirm.ask.mockResolvedValueOnce(false);
            await component.setRenews(false);
            expect(mockUserService.setPlanRenewal).not.toHaveBeenCalled();
            mockUserService.setPlanRenewal.mockRejectedValueOnce(new Error('unavailable'));
            await component.setRenews(false);
            fixture.detectChanges();
            expect(plan()!.querySelector('[role="alert"]')).not.toBeNull();
            expect(plan()!.querySelector('[data-plan-stop]')).not.toBeNull();
        });

        it('offers no renewal for a plan already closed', async () => {
            await show({ ...subscriber, isPro: false, premiumCancelAtEnd: true });
            expect(plan()!.querySelector('[data-plan-stop]')).toBeNull();
            expect(plan()!.querySelector('[data-plan-renew]')).toBeNull();
        });
    });
});
