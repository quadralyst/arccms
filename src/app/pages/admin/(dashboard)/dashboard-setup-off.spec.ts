/**
 * The "Finish setting up" panel switched off (off: ['setup-panel'] in
 * src/custom/features.ts, docs/features/setup-panel.html): the dashboard shows neither
 * the panel nor its folded button, even with rows pending, and never runs the checks.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { signal } from '@angular/core';
import type { SetupRow } from '../../../core/setup/setup-items';
import { ActivatedRoute, NavigationEnd, Router } from '@angular/router';
import { of } from 'rxjs';

vi.mock('../../../../custom/features', () => ({ CUSTOM_FEATURES: { off: ['setup-panel'] } }));

import { Firestore } from '@angular/fire/firestore';
import { headerTestProviders } from '../../../../test/header-test-providers';
import { isOn } from '../../../core/features/features';
import DashboardComponent from './dashboard.page';
import { AnalyticsStore } from './analytics.store';
import { AnalyticsConnectionStatusService } from '../../../../shared/services/analytics-connection-status.service';
import { EmailConfigStatusService } from '../../../../shared/services/email-config-status.service';
import { SetupStatusService } from '../../../core/setup/setup-status.service';
import { GoogleOAuthService } from '../../../../shared/services/google-oauth.service';
import { SiteUsageService } from '../(settings)/site-usage/site-usage.service';
import { ContentTypesStore } from '../contents/content-types/content-types.store';
import { DraftContentsService } from '../contents/draft-content-store/draft-contents.service';
import { MediaManagerService } from '../(media)/media-manager.service';
import { AudienceService } from '../(audience)/audience.service';
import { UserService } from '../users/user.service';
import { WaitlistAdminStore } from '../(waitlists)/waitlist.store';

describe('dashboard with the setup panel off', () => {
    let fixture: ComponentFixture<DashboardComponent>;
    const audience = {
        countContacts: vi.fn().mockResolvedValue(0),
        countContactsSince: vi.fn().mockResolvedValue(0),
        countContactsByConsent: vi.fn().mockResolvedValue(0),
        getRecentContacts: vi.fn().mockReturnValue(of([])),
    };
    const waitlists = { items: signal([]), subscribe: vi.fn() };
    const count = { getCollectionTotalCount: vi.fn().mockReturnValue(of(0)) };
    const row: SetupRow = {
        item: { id: 'email', icon: 'fa-solid fa-envelope', route: '/admin/settings/email', pending: async () => null },
        need: { required: true, title: 'Email', why: 'Email is off.' },
    };
    // Rows pending and loaded, as if the checks had run: the switch alone must hide them.
    const setup = { rows: signal<SetupRow[]>([row]), loaded: signal(true), collapsed: signal(false), setCollapsed: vi.fn(), load: vi.fn() };

    beforeEach(async () => {
        vi.clearAllMocks();
        await TestBed.configureTestingModule({
            imports: [DashboardComponent],
            providers: [
                ...headerTestProviders(),
                {
                    provide: Router, useValue: {
                        navigate: vi.fn(),
                        createUrlTree: vi.fn().mockReturnValue({ toString: () => '' }),
                        serializeUrl: vi.fn().mockReturnValue(''),
                        events: of(new NavigationEnd(0, '/', '/')),
                    },
                },
                { provide: ActivatedRoute, useValue: { paramMap: of({ get: vi.fn(), keys: [] }) } },
                { provide: AnalyticsStore, useValue: { items: signal([]), isLoading: signal(false), getAll: vi.fn(), unsubscribeStore: vi.fn() } },
                { provide: ContentTypesStore, useValue: { items: signal([]), isLoading: signal(false), isSuccess: signal(true), getAll: vi.fn(), unsubscribeStore: vi.fn() } },
                { provide: DraftContentsService, useValue: count },
                { provide: MediaManagerService, useValue: count },
                { provide: UserService, useValue: count },
                { provide: AudienceService, useValue: audience },
                {
                    provide: EmailConfigStatusService, useValue: {
                        isEmailConfigured: () => false, isLoading: () => false, bannerDismissed: () => false,
                        shouldShowBanner: () => false, dismissBanner: vi.fn(), debugMode: () => false,
                    },
                },
                {
                    provide: AnalyticsConnectionStatusService, useValue: {
                        isConnected: () => false, isLoading: () => false, propertyName: () => null,
                        propertyId: () => null, lastSyncDate: () => null,
                    },
                },
                { provide: SiteUsageService, useValue: { bannerEnabled: signal(false), settingsLoaded: signal(true) } },
                { provide: GoogleOAuthService, useValue: {} },
                { provide: WaitlistAdminStore, useValue: waitlists },
                { provide: Firestore, useValue: {} },
                { provide: SetupStatusService, useValue: setup },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(DashboardComponent);
        fixture.detectChanges();
    });

    it('is off, and every other default feature stays on', () => {
        expect(isOn('setup-panel')).toBe(false);
        expect(isOn('analytics')).toBe(true);
    });

    it('never runs the checks behind the panel', () => {
        expect(setup.load).not.toHaveBeenCalled();
    });

    it('shows no panel and gives the dashboard its full width', () => {
        const el: HTMLElement = fixture.nativeElement;
        expect(el.querySelector('.dashboard-setup')).toBeNull();
        expect(el.querySelector('[data-testid="setup-panel"]')).toBeNull();
        expect(el.querySelector('.dashboard-layout')?.classList).not.toContain('with-setup');
    });

    it('shows no folded button either', () => {
        setup.collapsed.set(true);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('[data-testid="setup-todo"]')).toBeNull();
        setup.collapsed.set(false);
    });
});
