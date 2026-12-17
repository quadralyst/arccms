import { RouteMeta } from '@analogjs/router';
import { Component, computed, inject, linkedSignal, OnInit, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { roleGuard } from '../../../../guards/role.guard';

export const routeMeta: RouteMeta = {
    title: 'Cookie notice',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.settings.hub.site-usage.label', allowedRoles: ['admin'] },
};
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { SiteUsageService } from './site-usage.service';
import { GRADIENT_PRESETS, getGradientById, ILocationLookup, ISiteUsageSettings, LocationProvider, readLocationLookup } from './site-usage.model';
import {
    PLACE_PRECISIONS, SUPPORT_GROUP_IDS, readPlacePrecision, readVisitScope,
    type PlacePrecision, type SupportGroup, type VisitScope, type VisitScopeChoice,
} from '../../../../../shared/utils/visit-details';
import { withVisitLock } from '../../../../core/visit/visit-scope';

@Component({
    standalone: true,
    imports: [
        CommonModule,
        ReactiveFormsModule,
        MatCardModule,
        MatIconModule,
        MatSlideToggleModule,
        MatButtonModule,
        MatFormFieldModule,
        MatInputModule,
        MatProgressSpinnerModule, TranslocoPipe],
    templateUrl: './site-usage.page.html',
    styleUrl: './site-usage.page.scss',
})
export default class SiteUsagePageComponent extends BaseComponent implements OnInit {
    private fb = inject(FormBuilder);
    private siteUsageService = inject(SiteUsageService);

    consentForm!: FormGroup;
    gradients = GRADIENT_PRESETS;

    consentEnabled = signal(false);
    isLoading = signal(true);
    isSaving = signal(false);

    /** Looking up the visitor's place for visit details, saved on each change. */
    /**
     * Follows the live setting (the service listens to Settings/site-usage), so a change
     * made elsewhere, such as the admin shell's one-time copy of the old Integrations
     * switch, shows here without a reload. Set at once on a change, before it is saved.
     */
    place = linkedSignal<ILocationLookup>(() => this.siteUsageService.locationLookup());
    savingLocation = signal(false);

    /**
     * How much visit details record (docs/features/visit-details.html#scope): the live
     * setting with the app's lock over it. What the app locked in src/custom/visit-details.ts
     * shows as fixed.
     */
    visit = linkedSignal<VisitScopeChoice>(() => this.siteUsageService.visitScope());
    readonly lock = this.siteUsageService.visitLock;
    readonly supportGroups = SUPPORT_GROUP_IDS;
    readonly precisions = PLACE_PRECISIONS;
    readonly support = computed(() => this.visit().scope === 'support');
    /** The precision shown: the app's lock, else the stored one. */
    readonly precision = computed<PlacePrecision>(() => this.lock.placePrecision ?? this.place().precision ?? 'city');
    savingScope = signal(false);

    ngOnInit(): void {
        this.initForm();
        this.loadSettings();
    }

    private initForm(): void {
        this.consentForm = this.fb.group({
            isEnabled: [false],
            bannerText: ['', [Validators.required, Validators.maxLength(500)]],
            acceptButtonText: ['', [Validators.required, Validators.maxLength(30)]],
            rejectButtonText: ['', [Validators.required, Validators.maxLength(30)]],
            privacyPolicyLink: ['', [Validators.maxLength(500)]],
            gradientId: ['info-blue'],
        });
    }

    private loadSettings(): void {
        this.isLoading.set(true);
        this.siteUsageService.getSettings().subscribe({
            next: (settings) => {
                this.consentForm.patchValue(settings);
                this.consentEnabled.set(settings.isEnabled);
                this.place.set(readLocationLookup(settings.location));
                this.visit.set(withVisitLock(readVisitScope(settings), this.lock));
                this.consentForm.markAsPristine();
                this.isLoading.set(false);
            },
            error: (error) => {
                console.error('Failed to load site usage settings:', error);
                this.notify.error('admin.settings.load_failed');
                this.isLoading.set(false);
            },
        });
    }

    getSelectedGradient() {
        const gradientId = this.consentForm.get('gradientId')?.value || 'info-blue';
        return getGradientById(gradientId);
    }

    selectGradient(gradientId: string): void {
        this.consentForm.patchValue({ gradientId });
        this.consentForm.markAsDirty();
    }

    enableConsent(): void {
        this.consentEnabled.set(true);
        this.consentForm.patchValue({ isEnabled: true });
        this.consentForm.markAsDirty();
    }

    async toggleConsent(enabled: boolean): Promise<void> {
        this.consentEnabled.set(enabled);
        this.consentForm.patchValue({ isEnabled: enabled });

        // Immediately save the toggle state to the database
        try {
            const settings: ISiteUsageSettings = {
                ...this.consentForm.value,
                isEnabled: enabled,
            };
            await this.siteUsageService.saveSettings(settings);
            this.notify.success(enabled ? 'admin.settings.site_usage.turned_on' : 'admin.settings.site_usage.turned_off');
            this.consentForm.markAsPristine();
        } catch (error) {
            console.error('Failed to toggle site usage:', error);
            this.notify.error('admin.settings.banner_switch_failed');
            // Revert the toggle on error
            this.consentEnabled.set(!enabled);
            this.consentForm.patchValue({ isEnabled: !enabled });
        }
    }

    async onSubmit(): Promise<void> {
        if (this.consentForm.invalid) {
            this.consentForm.markAllAsTouched();
            return;
        }

        this.isSaving.set(true);
        try {
            const settings: ISiteUsageSettings = {
                ...this.consentForm.value,
                isEnabled: this.consentEnabled(),
            };
            await this.siteUsageService.saveSettings(settings);
            this.notify.success('common.messages.saved');
            this.consentForm.markAsPristine();
        } catch (error) {
            console.error('Failed to save site usage settings:', error);
            this.notify.error('common.messages.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    /** Saves a change to the place lookup at once; a failure puts the page back as it was. */
    async saveLocation(change: Partial<ILocationLookup>): Promise<void> {
        const before = this.place();
        // A precision the app locked is written as the lock, never as an older stored value.
        const next = { ...before, ...change, ...(this.lock.placePrecision ? { precision: this.lock.placePrecision } : {}) };
        this.place.set(next);
        this.savingLocation.set(true);
        try {
            await this.siteUsageService.saveLocationLookup(next);
            this.notify.success('common.messages.saved');
        } catch (error) {
            console.error('Failed to save the visitor location setting:', error);
            this.notify.error('common.messages.save_failed');
            this.place.set(before);
        } finally {
            this.savingLocation.set(false);
        }
    }

    /** Saves the scope or the support groups at once; a failure puts the page back as it was. */
    async saveVisit(change: { scope?: VisitScope; groups?: SupportGroup[] }): Promise<void> {
        if ((change.scope && this.lock.scope) || (change.groups && this.lock.groups)) return;
        const before = this.visit();
        this.visit.set({ ...before, ...change });
        this.savingScope.set(true);
        try {
            await this.siteUsageService.saveVisitScope({
                ...(change.scope ? { visitScope: change.scope } : {}),
                ...(change.groups ? { visitGroups: change.groups } : {}),
            });
            this.notify.success('common.messages.saved');
        } catch (error) {
            console.error('Failed to save the visit details scope:', error);
            this.notify.error('common.messages.save_failed');
            this.visit.set(before);
        } finally {
            this.savingScope.set(false);
        }
    }

    /** A support group ticked or unticked, in the order of the list. */
    toggleGroup(group: SupportGroup, on: boolean): void {
        const now = this.visit().groups;
        void this.saveVisit({ groups: SUPPORT_GROUP_IDS.filter((g) => (g === group ? on : now.includes(g))) });
    }

    precisionFrom(event: Event): PlacePrecision {
        return readPlacePrecision((event.target as HTMLSelectElement).value);
    }

    providerFrom(event: Event): LocationProvider {
        return (event.target as HTMLSelectElement).value === 'ipinfo' ? 'ipinfo' : 'ipapi';
    }

    checkedFrom(event: Event): boolean {
        return (event.target as HTMLInputElement).checked;
    }
}
