import { RouteMeta } from '@analogjs/router';
import { Component, inject, linkedSignal, OnInit, signal } from '@angular/core';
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
        const next = { ...before, ...change };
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

    providerFrom(event: Event): LocationProvider {
        return (event.target as HTMLSelectElement).value === 'ipinfo' ? 'ipinfo' : 'ipapi';
    }

    checkedFrom(event: Event): boolean {
        return (event.target as HTMLInputElement).checked;
    }
}
