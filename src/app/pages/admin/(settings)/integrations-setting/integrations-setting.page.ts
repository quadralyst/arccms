import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { FormBuilder, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { roleGuard } from '../../../../guards/role.guard';
import { IntegrationsSettingService } from './integrations-setting.service';
import { DEFAULT_INTEGRATIONS_SETTINGS } from './integrations-setting.model';
import { isOn } from '../../../../core/features/features';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';
import { APP_INTEGRATIONS, type AppIntegration, type AppKeyChanges, type AppKeyStub, type AppKeyStubs } from '../../../../core/settings/app-integrations';

/** A saved secret's state on the page: shown masked, being replaced, or cleared when saved. */
export type SecretState = 'saved' | 'edit' | 'clear';

export const routeMeta: RouteMeta = {
    title: 'Integrations',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.settings.hub.integrations.label', allowedRoles: ['admin'] },
};

@Component({
    standalone: true,
    imports: [
        LoaderComponent, CommonModule,
        ReactiveFormsModule,
        MatCardModule,
        MatFormFieldModule,
        MatInputModule,
        MatButtonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatTooltipModule,
        MatSelectModule,
        MatSlideToggleModule, TranslocoPipe],
    template: `
        <div class="integrations-settings">
            <h3 class="settings-title">{{ 'admin.settings.hub.integrations.label' | transloco }}</h3>
            <p class="text-muted mb-4">{{ 'admin.settings.integrations.subtitle' | transloco }}</p>

            @if (isLoading()) {
                <arc-loader kind="block" [count]="2"></arc-loader>
            } @else {

                <!-- ═══════════════════ Unsplash Card ═══════════════════ -->
                <mat-card class="mb-4 integration-card">
                    <mat-card-header>
                        <mat-card-title>
                            <i class="fa-solid fa-image me-2"></i>
                            {{ 'admin.settings.integrations.unsplash' | transloco }}
                        </mat-card-title>
                        <mat-card-subtitle>
                            {{ 'admin.settings.integrations.unsplash_subtitle' | transloco }}
                        </mat-card-subtitle>
                    </mat-card-header>

                    <mat-card-content class="pt-3">
                        <!-- Unsplash Setup Guide -->
                        <div class="setup-guide-section">
                            <div class="setup-guide-header" (click)="showUnsplashGuide.set(!showUnsplashGuide())">
                                <i class="fa-solid fa-image guide-icon unsplash-accent me-2"></i>
                                <span class="setup-guide-title">{{ 'admin.settings.integrations.unsplash_guide' | transloco }}</span>
                                <button mat-icon-button type="button" class="toggle-btn" [attr.aria-label]="'admin.settings.integrations.unsplash_guide' | transloco" [attr.aria-expanded]="showUnsplashGuide()">
                                    <mat-icon aria-hidden="true">{{ showUnsplashGuide() ? 'expand_less' : 'expand_more' }}</mat-icon>
                                </button>
                            </div>

                            @if (showUnsplashGuide()) {
                            <div class="setup-guide-body">
                                <p class="guide-intro unsplash-intro">
                                    {{ 'admin.settings.integrations.unsplash_intro' | transloco }}
                                </p>

                                <div class="setup-step">
                                    <div class="step-number-badge unsplash-badge">1</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.unsplash_s1_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s1_a' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s1_b' | transloco"></li>
                                            <li>{{ 'admin.settings.integrations.unsplash_s1_c' | transloco }}</li>
                                        </ol>
                                    </div>
                                </div>

                                <div class="setup-step">
                                    <div class="step-number-badge unsplash-badge">2</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.unsplash_s2_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s2_a' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s2_b' | transloco"></li>
                                            <li>{{ 'admin.settings.integrations.unsplash_s2_c' | transloco }}</li>
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s2_d' | transloco"></li>
                                        </ol>
                                    </div>
                                </div>

                                <div class="setup-step last">
                                    <div class="step-number-badge unsplash-badge">3</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.unsplash_s3_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s3_a' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s3_b' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.unsplash_s3_c' | transloco"></li>
                                        </ol>
                                        <p class="step-note">
                                            <i class="fa-solid fa-circle-info me-1"></i>
                                            {{ 'admin.settings.integrations.unsplash_note' | transloco }}
                                        </p>
                                    </div>
                                </div>
                            </div>
                            }
                        </div>

                        <!-- Unsplash Form Fields -->
                        <form [formGroup]="unsplashForm" (ngSubmit)="saveUnsplash()">
                            <div class="mt-3">
                                <div class="row">
                                    <div class="col-md-6">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.access_key' | transloco }}</mat-label>
                                            <input
                                                matInput
                                                formControlName="accessKey"
                                                [type]="showAccessKey() ? 'text' : 'password'"
                                                [placeholder]="'admin.settings.integrations.access_key_placeholder' | transloco"
                                                autocomplete="off"
                                            />
                                            <button
                                                mat-icon-button
                                                matSuffix
                                                type="button"
                                                (click)="showAccessKey.set(!showAccessKey())"
                                                [matTooltip]="(showAccessKey() ? 'common.actions.hide' : 'common.actions.show') | transloco"
                                                [attr.aria-label]="'admin.settings.integrations.show_access_key' | transloco"
                                                [attr.aria-pressed]="showAccessKey()"
                                            >
                                                <mat-icon aria-hidden="true">{{ showAccessKey() ? 'visibility_off' : 'visibility' }}</mat-icon>
                                            </button>
                                        </mat-form-field>
                                    </div>

                                    <div class="col-md-6">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.secret_key' | transloco }}</mat-label>
                                            <input
                                                matInput
                                                formControlName="secretKey"
                                                [type]="showSecretKey() ? 'text' : 'password'"
                                                [placeholder]="'admin.settings.integrations.secret_key_placeholder' | transloco"
                                                autocomplete="off"
                                            />
                                            <button
                                                mat-icon-button
                                                matSuffix
                                                type="button"
                                                (click)="showSecretKey.set(!showSecretKey())"
                                                [matTooltip]="(showSecretKey() ? 'common.actions.hide' : 'common.actions.show') | transloco"
                                                [attr.aria-label]="'admin.settings.integrations.show_secret_key' | transloco"
                                                [attr.aria-pressed]="showSecretKey()"
                                            >
                                                <mat-icon aria-hidden="true">{{ showSecretKey() ? 'visibility_off' : 'visibility' }}</mat-icon>
                                            </button>
                                        </mat-form-field>
                                    </div>
                                </div>

                                <p class="hint-text">
                                    <i class="fa-solid fa-circle-info me-1"></i>
                                    <span [innerHTML]="'admin.settings.integrations.unsplash_hint' | transloco"></span>
                                </p>
                            </div>

                            <!-- Unsplash Save -->
                            <div class="action-row mt-3">
                                <button
                                    mat-stroked-button
                                    type="button"
                                    (click)="resetUnsplash()"
                                    [disabled]="isSavingUnsplash() || unsplashForm.pristine"
                                >
                                    {{ 'common.actions.cancel' | transloco }}
                                </button>
                                <button
                                    mat-raised-button
                                    color="primary"
                                    type="submit"
                                    [disabled]="isSavingUnsplash() || unsplashForm.pristine"
                                >
                                    @if (isSavingUnsplash()) {
                                        <mat-spinner diameter="20" class="me-2"></mat-spinner>
                                        {{ 'common.actions.saving' | transloco }}
                                    } @else {
                                        <i class="fa-solid fa-floppy-disk me-2"></i>
                                        {{ 'admin.settings.integrations.save_unsplash' | transloco }}
                                    }
                                </button>
                            </div>
                        </form>
                    </mat-card-content>
                </mat-card>

                <!-- ═══════════════════ Geolocation Card ═══════════════════ -->
                <!-- Only signup forms record a visitor's location, so it goes with them. -->
                @if (formsOn) {
                <mat-card class="mb-4 integration-card">
                    <mat-card-header>
                        <mat-card-title>
                            <i class="fa-solid fa-location-dot me-2"></i>
                            {{ 'admin.settings.integrations.geo' | transloco }}
                        </mat-card-title>
                        <mat-card-subtitle>
                            {{ 'admin.settings.integrations.geo_subtitle' | transloco }}
                        </mat-card-subtitle>
                    </mat-card-header>

                    <mat-card-content class="pt-3">
                        <!-- Geolocation Setup Guide -->
                        <div class="setup-guide-section">
                            <div class="setup-guide-header" (click)="showGeoGuide.set(!showGeoGuide())">
                                <i class="fa-solid fa-location-dot guide-icon geo-accent me-2"></i>
                                <span class="setup-guide-title">{{ 'admin.settings.integrations.geo_guide' | transloco }}</span>
                                <button mat-icon-button type="button" class="toggle-btn" [attr.aria-label]="'admin.settings.integrations.geo_guide' | transloco" [attr.aria-expanded]="showGeoGuide()">
                                    <mat-icon aria-hidden="true">{{ showGeoGuide() ? 'expand_less' : 'expand_more' }}</mat-icon>
                                </button>
                            </div>

                            @if (showGeoGuide()) {
                            <div class="setup-guide-body">
                                <p class="guide-intro geo-intro">
                                    {{ 'admin.settings.integrations.geo_intro' | transloco }}
                                </p>

                                <div class="setup-step">
                                    <div class="step-number-badge geo-badge">1</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.geo_s1_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.geo_s1_a' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.geo_s1_b' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.geo_s1_c' | transloco"></li>
                                        </ol>
                                    </div>
                                </div>

                                <div class="setup-step">
                                    <div class="step-number-badge geo-badge">2</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.geo_s2_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.geo_s2_a' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.geo_s2_b' | transloco"></li>
                                            <li [innerHTML]="'admin.settings.integrations.geo_s2_c' | transloco"></li>
                                        </ol>
                                    </div>
                                </div>

                                <div class="setup-step last">
                                    <div class="step-number-badge geo-badge">3</div>
                                    <div class="step-content">
                                        <h6 class="step-title">{{ 'admin.settings.integrations.geo_s3_title' | transloco }}</h6>
                                        <ol class="step-instructions">
                                            <li [innerHTML]="'admin.settings.integrations.geo_s3_a' | transloco"></li>
                                            <li>{{ 'admin.settings.integrations.geo_s3_b' | transloco }}</li>
                                            <li [innerHTML]="'admin.settings.integrations.geo_s3_c' | transloco"></li>
                                        </ol>
                                        <p class="step-note">
                                            <i class="fa-solid fa-circle-info me-1"></i>
                                            {{ 'admin.settings.integrations.geo_note' | transloco }}
                                        </p>
                                    </div>
                                </div>
                            </div>
                            }
                        </div>

                        <!-- Geolocation Form Fields -->
                        <form [formGroup]="geoForm" (ngSubmit)="saveGeo()">
                            <div class="mt-3">
                                <div class="mb-3">
                                    <mat-slide-toggle
                                        formControlName="geoEnabled"
                                        color="primary"
                                    >
                                        {{ 'admin.settings.integrations.geo_enable' | transloco }}
                                    </mat-slide-toggle>
                                    <p class="hint-text mt-1">
                                        {{ 'admin.settings.integrations.geo_disabled_hint' | transloco }}
                                    </p>
                                </div>

                                @if (geoForm.get('geoEnabled')?.value) {
                                <div class="row">
                                    <div class="col-md-6">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.geo_provider' | transloco }}</mat-label>
                                            <mat-select formControlName="geoApiProvider">
                                                <mat-option value="ipapi">{{ 'admin.settings.integrations.geo_ipapi_option' | transloco }}</mat-option>
                                                <mat-option value="ipinfo">{{ 'admin.settings.integrations.geo_ipinfo_option' | transloco }}</mat-option>
                                                <mat-option value="custom">{{ 'admin.settings.integrations.geo_custom_option' | transloco }}</mat-option>
                                            </mat-select>
                                        </mat-form-field>
                                    </div>

                                    @if (geoForm.get('geoApiProvider')?.value === 'ipapi') {
                                    <div class="col-md-6 d-flex align-items-center">
                                        <p class="hint-text mb-0">
                                            <i class="fa-solid fa-circle-check text-success me-1"></i>
                                            {{ 'admin.settings.integrations.geo_ipapi_hint' | transloco }}
                                        </p>
                                    </div>
                                    }

                                    @if (geoForm.get('geoApiProvider')?.value === 'ipinfo') {
                                    <div class="col-md-6">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.geo_token' | transloco }}</mat-label>
                                            <input
                                                matInput
                                                formControlName="geoApiKey"
                                                [placeholder]="'admin.settings.integrations.geo_token_placeholder' | transloco"
                                                autocomplete="off"
                                            />
                                            <mat-hint [innerHTML]="'admin.settings.integrations.geo_token_hint' | transloco"></mat-hint>
                                        </mat-form-field>
                                    </div>
                                    }

                                    @if (geoForm.get('geoApiProvider')?.value === 'custom') {
                                    <div class="col-md-6">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.geo_key' | transloco }}</mat-label>
                                            <input
                                                matInput
                                                formControlName="geoApiKey"
                                                [placeholder]="'admin.settings.integrations.geo_key_placeholder' | transloco"
                                                autocomplete="off"
                                            />
                                        </mat-form-field>
                                    </div>
                                    }
                                </div>

                                @if (geoForm.get('geoApiProvider')?.value === 'custom') {
                                <div class="row">
                                    <div class="col-12">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.settings.integrations.geo_endpoint' | transloco }}</mat-label>
                                            <input
                                                matInput
                                                formControlName="geoApiEndpoint"
                                                [placeholder]="'admin.settings.integrations.geo_endpoint_placeholder' | transloco"
                                                autocomplete="off"
                                            />
                                            <mat-hint>{{ 'admin.settings.integrations.geo_endpoint_hint' | transloco }}</mat-hint>
                                        </mat-form-field>
                                    </div>
                                </div>
                                }
                                }
                            </div>

                            <!-- Geolocation Save -->
                            <div class="action-row mt-3">
                                <button
                                    mat-stroked-button
                                    type="button"
                                    (click)="resetGeo()"
                                    [disabled]="isSavingGeo() || geoForm.pristine"
                                >
                                    {{ 'common.actions.cancel' | transloco }}
                                </button>
                                <button
                                    mat-raised-button
                                    color="primary"
                                    type="submit"
                                    [disabled]="isSavingGeo() || geoForm.pristine"
                                >
                                    @if (isSavingGeo()) {
                                        <mat-spinner diameter="20" class="me-2"></mat-spinner>
                                        {{ 'common.actions.saving' | transloco }}
                                    } @else {
                                        <i class="fa-solid fa-floppy-disk me-2"></i>
                                        {{ 'admin.settings.integrations.save_geo' | transloco }}
                                    }
                                </button>
                            </div>
                        </form>
                    </mat-card-content>
                </mat-card>
                }

                <!-- ═══════════════════ App keys (src/custom/integrations.ts) ═══════════════════ -->
                <!-- Only when the app declares a service: docs/app/app-keys.html. -->
                @if (appIntegrations.length) {
                <section class="app-keys" aria-labelledby="app-keys-title">
                    <h4 id="app-keys-title" class="section-title">{{ 'admin.settings.integrations.app_keys' | transloco }}</h4>
                    <p class="text-muted mb-3">{{ 'admin.settings.integrations.app_keys_subtitle' | transloco }}</p>

                    @for (integration of appIntegrations; track integration.id) {
                    <mat-card class="mb-4 integration-card" [attr.data-app-integration]="integration.id">
                        <mat-card-header>
                            <mat-card-title>
                                <i class="fa-solid fa-key me-2"></i>
                                {{ integration.name }}
                            </mat-card-title>
                            @if (integration.help || integration.link) {
                            <mat-card-subtitle>
                                {{ integration.help }}
                                @if (integration.link) {
                                <a class="get-key" [href]="integration.link" target="_blank" rel="noopener noreferrer">{{ 'admin.settings.integrations.app_get_key' | transloco }}</a>
                                }
                            </mat-card-subtitle>
                            }
                        </mat-card-header>

                        <mat-card-content class="pt-3">
                            <form [formGroup]="appForms[integration.id]" (ngSubmit)="saveApp(integration)">
                                <div class="row">
                                    @for (field of integration.fields; track field.key) {
                                    <div class="col-md-6" [attr.data-app-field]="field.key">
                                        @if (field.secret && secretState(integration.id, field.key) !== 'edit') {
                                        <div class="saved-secret">
                                            <span class="saved-secret-label">{{ field.label }}</span>
                                            @if (secretState(integration.id, field.key) === 'saved') {
                                            <span class="saved-secret-value">
                                                {{ 'admin.settings.integrations.app_saved_secret' | transloco }}
                                                <span class="masked">{{ secretPreview(integration.id, field.key) }}</span>
                                            </span>
                                            <span class="saved-secret-actions">
                                                <button mat-button type="button" class="replace-secret" (click)="replaceSecret(integration.id, field.key)">{{ 'admin.settings.integrations.app_replace' | transloco }}</button>
                                                <button mat-button type="button" class="clear-secret" (click)="clearSecret(integration.id, field.key)">{{ 'common.actions.clear' | transloco }}</button>
                                            </span>
                                            } @else {
                                            <span class="saved-secret-value cleared">{{ 'admin.settings.integrations.app_cleared_on_save' | transloco }}</span>
                                            <span class="saved-secret-actions">
                                                <button mat-button type="button" class="keep-secret" (click)="keepSecret(integration.id, field.key)">{{ 'admin.settings.integrations.app_keep' | transloco }}</button>
                                            </span>
                                            }
                                        </div>
                                        } @else {
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ field.label }}</mat-label>
                                            <input
                                                matInput
                                                [formControlName]="field.key"
                                                [type]="field.secret && !isShown(integration.id, field.key) ? 'password' : 'text'"
                                                [placeholder]="field.placeholder ?? ''"
                                                autocomplete="off"
                                            />
                                            @if (field.secret) {
                                            <button
                                                mat-icon-button
                                                matSuffix
                                                type="button"
                                                (click)="toggleShown(integration.id, field.key)"
                                                [matTooltip]="(isShown(integration.id, field.key) ? 'common.actions.hide' : 'common.actions.show') | transloco"
                                                [attr.aria-label]="'admin.settings.integrations.app_show_value' | transloco: { label: field.label }"
                                                [attr.aria-pressed]="isShown(integration.id, field.key)"
                                            >
                                                <mat-icon aria-hidden="true">{{ isShown(integration.id, field.key) ? 'visibility_off' : 'visibility' }}</mat-icon>
                                            </button>
                                            }
                                            @if (field.secret && hasSaved(integration.id, field.key)) {
                                            <mat-hint>{{ 'admin.settings.integrations.app_replace_hint' | transloco }}</mat-hint>
                                            }
                                        </mat-form-field>
                                        @if (field.secret && hasSaved(integration.id, field.key)) {
                                        <button mat-button type="button" class="keep-secret mb-2" (click)="keepSecret(integration.id, field.key)">{{ 'admin.settings.integrations.app_keep' | transloco }}</button>
                                        }
                                        }
                                    </div>
                                    }
                                </div>

                                <div class="action-row mt-3">
                                    <button
                                        mat-stroked-button
                                        type="button"
                                        (click)="resetApp(integration)"
                                        [disabled]="savingApp() === integration.id || !appChanged(integration)"
                                    >
                                        {{ 'common.actions.cancel' | transloco }}
                                    </button>
                                    <button
                                        mat-raised-button
                                        color="primary"
                                        type="submit"
                                        class="save-app"
                                        [disabled]="savingApp() === integration.id || !appChanged(integration)"
                                    >
                                        @if (savingApp() === integration.id) {
                                            <mat-spinner diameter="20" class="me-2"></mat-spinner>
                                            {{ 'common.actions.saving' | transloco }}
                                        } @else {
                                            <i class="fa-solid fa-floppy-disk me-2"></i>
                                            {{ 'admin.settings.integrations.save_app' | transloco: { name: integration.name } }}
                                        }
                                    </button>
                                </div>
                            </form>
                        </mat-card-content>
                    </mat-card>
                    }
                </section>
                }

            }
        </div>
    `,
    styles: [`
        .integrations-settings {
            max-width: 900px;
        }

        .settings-title {
            font-size: 1.25rem;
            font-weight: 600;
            color: light-dark(#212529, #c5c9cd);
            margin-bottom: 4px;
        }

        /* Integration Cards */
        .integration-card {
            border: 1px solid light-dark(#dee2e6, #33383c);
            box-shadow: none !important;
        }

        mat-card-title {
            font-size: 1rem !important;
            font-weight: 600;
        }

        .hint-text {
            font-size: 0.8rem;
            color: light-dark(#6c757d, #838c95);
            margin-top: 4px;
            margin-bottom: 0;
        }

        .hint-text a {
            color: var(--arc-admin-accent);
        }

        /* Setup Guide (shared) */
        .setup-guide-section {
            border: 1px solid light-dark(#e9ecef, #2c3034);
            border-radius: 8px;
            overflow: hidden;
            background: light-dark(#fafbfc, #212427);
        }

        .setup-guide-header {
            display: flex;
            align-items: center;
            padding: 12px 16px;
            cursor: pointer;
            user-select: none;
            font-size: 0.9rem;
            font-weight: 600;
            color: light-dark(#212529, #c5c9cd);
        }

        .setup-guide-header:hover {
            background-color: light-dark(#f0f2f4, #282b2f);
        }

        .guide-icon {
            font-size: 0.9rem;
        }

        .setup-guide-title {
            flex: 1;
        }

        .toggle-btn {
            margin-left: auto;
            flex-shrink: 0;
        }

        .setup-guide-body {
            padding: 0 16px 16px;
        }

        /* Unsplash accent */
        .unsplash-accent { color: light-dark(#111, #d5d9db); }
        .unsplash-badge { background: #111; }
        .unsplash-intro {
            background: light-dark(#f5f5f5, #26292c);
            border-left: 3px solid light-dark(#111, #d5d9db);
        }

        /* Geolocation accent */
        .geo-accent { color: #e74c3c; }
        .geo-badge { background: #e74c3c; }
        .geo-intro {
            background: light-dark(#fef2f0, #24272a);
            border-left: 3px solid #e74c3c;
        }

        .guide-intro {
            font-size: 0.85rem;
            color: light-dark(#495057, #a1a8af);
            margin-bottom: 20px;
            padding: 10px 14px;
            border-radius: 6px;
        }

        .setup-step {
            display: flex;
            gap: 16px;
            padding-bottom: 24px;
            margin-bottom: 4px;
            position: relative;
        }

        .setup-step::before {
            content: '';
            position: absolute;
            left: 15px;
            top: 36px;
            bottom: 0;
            width: 2px;
            background: light-dark(#dee2e6, #33383c);
        }

        .setup-step.last::before {
            display: none;
        }

        .step-number-badge {
            flex-shrink: 0;
            width: 32px;
            height: 32px;
            border-radius: 50%;
            color: #fff;
            display: flex;
            align-items: center;
            justify-content: center;
            font-weight: 700;
            font-size: 0.85rem;
            position: relative;
            z-index: 1;
        }

        .step-content {
            flex: 1;
            min-width: 0;
        }

        .step-title {
            font-weight: 600;
            color: light-dark(#212529, #c5c9cd);
            margin-bottom: 8px;
            font-size: 0.95rem;
        }

        .step-instructions {
            margin: 0;
            padding-left: 18px;
            font-size: 0.85rem;
            color: light-dark(#495057, #a1a8af);
            line-height: 1.7;
        }

        .step-instructions li {
            margin-bottom: 4px;
        }

        .step-instructions li:last-child {
            margin-bottom: 0;
        }

        .step-instructions a {
            color: var(--arc-admin-accent);
        }

        .step-instructions code {
            background: light-dark(#e9ecef, #2c3034);
            padding: 1px 5px;
            border-radius: 3px;
            font-size: 0.8rem;
        }

        /* App keys */
        .section-title {
            font-size: 1.05rem;
            font-weight: 600;
            color: light-dark(#212529, #c5c9cd);
            margin: 8px 0 4px;
        }

        .get-key {
            color: var(--arc-admin-accent);
            white-space: nowrap;
        }

        .saved-secret {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 4px 12px;
            min-height: 56px;
            padding: 6px 12px;
            margin-bottom: 22px;
            border: 1px solid light-dark(#dee2e6, #33383c);
            border-radius: 4px;
        }

        .saved-secret-label {
            flex-basis: 100%;
            font-size: 0.75rem;
            color: light-dark(#6c757d, #838c95);
        }

        .saved-secret-value {
            font-size: 0.9rem;
            color: light-dark(#212529, #c5c9cd);
        }

        .saved-secret-value .masked {
            letter-spacing: 2px;
            margin-right: 6px;
        }

        .saved-secret-value.cleared {
            color: light-dark(#b02a37, #ea868f);
        }

        .saved-secret-actions {
            margin-left: auto;
        }

        .step-note {
            margin-top: 12px;
            padding: 10px 14px;
            background: light-dark(#fff8e1, #4a3f1c);
            border-radius: 6px;
            border-left: 3px solid #ffc107;
            font-size: 0.85rem;
            color: light-dark(#495057, #a1a8af);
        }
    `],
})
export default class IntegrationsSettingPageComponent extends BaseComponent implements OnInit {
    private fb = inject(FormBuilder);
    private integrationsSettingService = inject(IntegrationsSettingService);

    unsplashForm!: FormGroup;
    geoForm!: FormGroup;
    readonly formsOn = isOn('forms');

    isLoading = signal(true);
    isSavingUnsplash = signal(false);
    isSavingGeo = signal(false);
    showAccessKey = signal(false);
    showSecretKey = signal(false);
    showUnsplashGuide = signal(true);
    showGeoGuide = signal(true);

    private originalUnsplash: any = null;
    private originalGeo: any = null;

    /** The app's own services (src/custom/integrations.ts); the section shows only when there is one. */
    appIntegrations: readonly AppIntegration[] = APP_INTEGRATIONS;
    /** One form per integration, by id, a control per field key. A secret's control holds only a new value. */
    appForms: Record<string, FormGroup> = {};
    /** The integration being saved, if any. */
    savingApp = signal<string | null>(null);
    /** Each secret field's state, by "id/key". */
    private secretStates = signal<Record<string, SecretState>>({});
    /** Secret fields whose typed value is shown, by "id/key". */
    private shown = signal<Record<string, boolean>>({});
    /** What the page knows of the saved fields: previews only, never a secret (docs/app/app-keys.html). */
    private appStubs: AppKeyStubs = {};

    ngOnInit(): void {
        this.initForms();
        this.loadSettings();
    }

    private initForms(): void {
        this.unsplashForm = this.fb.group({
            accessKey: [''],
            secretKey: [''],
        });

        this.geoForm = this.fb.group({
            geoEnabled: [false],
            geoApiProvider: ['ipapi'],
            geoApiKey: [''],
            geoApiEndpoint: [''],
        });

        for (const integration of this.appIntegrations) {
            const controls: Record<string, string[]> = {};
            for (const field of integration.fields) controls[field.key] = [''];
            this.appForms[integration.id] = this.fb.group(controls);
        }
    }

    /** Puts the saved app keys on the page: plain values in their fields, secrets only as a preview. */
    private loadAppKeys(saved: unknown): void {
        const stubs: AppKeyStubs = {};
        const source = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
        for (const integration of this.appIntegrations) {
            const stored = source[integration.id];
            const kept: Record<string, AppKeyStub> = {};
            for (const field of integration.fields) {
                const stub = stored && typeof stored === 'object' ? (stored as Record<string, unknown>)[field.key] : undefined;
                if (isStub(stub)) kept[field.key] = stub;
            }
            stubs[integration.id] = kept;
        }
        this.appStubs = stubs;
        for (const integration of this.appIntegrations) this.resetApp(integration);
    }

    private slot(id: string, key: string): string {
        return `${id}/${key}`;
    }

    /** What is saved for this field, if anything: its preview, who set it and when. */
    stubOf(id: string, key: string): AppKeyStub | undefined {
        return this.appStubs[id]?.[key];
    }

    /** Whether a value is saved for this field. */
    hasSaved(id: string, key: string): boolean {
        return !!this.stubOf(id, key);
    }

    /**
     * What the page shows of a saved secret: its preview, or dots only when it was saved
     * as a plain field before the app made it secret (saving it again fixes the preview).
     */
    secretPreview(id: string, key: string): string {
        const stub = this.stubOf(id, key);
        return stub?.secret ? stub.preview : '••••';
    }

    /** A plain field's saved value, as the page shows it; empty for a secret. */
    private plainValue(id: string, key: string): string {
        const stub = this.stubOf(id, key);
        return stub && !stub.secret ? stub.preview : '';
    }

    /** A secret field's state: masked when saved, a field to type in otherwise. */
    secretState(id: string, key: string): SecretState {
        return this.secretStates()[this.slot(id, key)] ?? (this.hasSaved(id, key) ? 'saved' : 'edit');
    }

    private setSecretState(id: string, key: string, state: SecretState): void {
        this.secretStates.update((states) => ({ ...states, [this.slot(id, key)]: state }));
    }

    isShown(id: string, key: string): boolean {
        return !!this.shown()[this.slot(id, key)];
    }

    toggleShown(id: string, key: string): void {
        this.shown.update((shown) => ({ ...shown, [this.slot(id, key)]: !shown[this.slot(id, key)] }));
    }

    /** Type a new value for a saved secret; the saved one stays until the new one is saved. */
    replaceSecret(id: string, key: string): void {
        this.appForms[id].get(key)!.setValue('');
        this.setSecretState(id, key, 'edit');
    }

    /** Remove a saved secret when the integration is saved. */
    clearSecret(id: string, key: string): void {
        this.appForms[id].get(key)!.setValue('');
        this.setSecretState(id, key, 'clear');
    }

    /** Back to the saved secret, dropping a new value or a clear. */
    keepSecret(id: string, key: string): void {
        this.appForms[id].get(key)!.setValue('');
        this.setSecretState(id, key, 'saved');
    }

    /**
     * What saving would change, by field key: a new value, or null to clear it. A plain
     * field changes when its value differs from the saved one; a secret only when a new
     * value is typed or it is cleared.
     */
    appChanges(integration: AppIntegration): AppKeyChanges {
        const changes: AppKeyChanges = {};
        const form = this.appForms[integration.id];
        for (const field of integration.fields) {
            const typed = String(form.get(field.key)?.value ?? '').trim();
            if (field.secret) {
                const state = this.secretState(integration.id, field.key);
                if (state === 'clear' && this.hasSaved(integration.id, field.key)) changes[field.key] = null;
                else if (state === 'edit' && typed) changes[field.key] = { value: typed, secret: true };
            } else if (typed !== this.plainValue(integration.id, field.key)) {
                if (typed) changes[field.key] = { value: typed, secret: false };
                else if (this.hasSaved(integration.id, field.key)) changes[field.key] = null;
            }
        }
        return changes;
    }

    appChanged(integration: AppIntegration): boolean {
        return Object.keys(this.appChanges(integration)).length > 0;
    }

    /** Back to the saved values: plain fields filled in, secrets masked when saved. */
    resetApp(integration: AppIntegration): void {
        const form = this.appForms[integration.id];
        const states: Record<string, SecretState> = {};
        for (const field of integration.fields) {
            form.get(field.key)!.setValue(field.secret ? '' : this.plainValue(integration.id, field.key));
            if (field.secret) states[this.slot(integration.id, field.key)] = this.hasSaved(integration.id, field.key) ? 'saved' : 'edit';
        }
        this.secretStates.update((current) => ({ ...current, ...states }));
        form.markAsPristine();
    }

    async saveApp(integration: AppIntegration): Promise<void> {
        if (this.savingApp()) return;
        const changes = this.appChanges(integration);
        if (!Object.keys(changes).length) return;

        this.savingApp.set(integration.id);
        try {
            const stubs = await this.integrationsSettingService.saveAppKeys(integration.id, changes);
            const saved = { ...this.appStubs[integration.id] };
            for (const key of Object.keys(changes)) {
                const stub = stubs?.[key];
                if (isStub(stub)) saved[key] = stub;
                else delete saved[key];
            }
            this.appStubs = { ...this.appStubs, [integration.id]: saved };
            this.resetApp(integration);
            this.notify.success('admin.settings.integrations.app_saved', { name: integration.name });
        } catch (error) {
            console.error(`Error saving the keys of app integration ${integration.id}:`, error);
            this.notify.error('admin.settings.integrations.app_save_failed', { name: integration.name });
        } finally {
            this.savingApp.set(null);
        }
    }

    private loadSettings(): void {
        this.integrationsSettingService.getIntegrationsSettings().subscribe({
            next: (settings) => {
                if (settings.unsplash) {
                    this.unsplashForm.patchValue(settings.unsplash);
                }
                if (settings.geo) {
                    this.geoForm.patchValue(settings.geo);
                }
                this.unsplashForm.markAsPristine();
                this.geoForm.markAsPristine();
                this.originalUnsplash = this.unsplashForm.getRawValue();
                this.originalGeo = this.geoForm.getRawValue();

                if (settings.unsplash?.accessKey) {
                    this.showUnsplashGuide.set(false);
                }
                if (settings.geo?.geoEnabled) {
                    this.showGeoGuide.set(false);
                }
                this.loadAppKeys(settings.app);
                this.isLoading.set(false);
            },
            error: () => {
                this.unsplashForm.patchValue(DEFAULT_INTEGRATIONS_SETTINGS.unsplash);
                this.geoForm.patchValue(DEFAULT_INTEGRATIONS_SETTINGS.geo);
                this.unsplashForm.markAsPristine();
                this.geoForm.markAsPristine();
                this.originalUnsplash = this.unsplashForm.getRawValue();
                this.originalGeo = this.geoForm.getRawValue();
                this.loadAppKeys(undefined);
                this.isLoading.set(false);
            },
        });
    }

    resetUnsplash(): void {
        if (this.originalUnsplash) {
            this.unsplashForm.patchValue(this.originalUnsplash);
            this.unsplashForm.markAsPristine();
        }
    }

    resetGeo(): void {
        if (this.originalGeo) {
            this.geoForm.patchValue(this.originalGeo);
            this.geoForm.markAsPristine();
        }
    }

    async saveUnsplash(): Promise<void> {
        if (this.isSavingUnsplash()) return;

        this.isSavingUnsplash.set(true);
        try {
            const payload = {
                unsplash: this.unsplashForm.getRawValue(),
                geo: this.originalGeo,
            };
            await this.integrationsSettingService.saveIntegrationsSettings(payload);
            this.originalUnsplash = this.unsplashForm.getRawValue();
            this.unsplashForm.markAsPristine();
            this.notify.success('admin.settings.integrations.unsplash_saved');
        } catch (error) {
            console.error('Error saving Unsplash settings:', error);
            this.notify.error('admin.settings.integrations.unsplash_save_failed');
        } finally {
            this.isSavingUnsplash.set(false);
        }
    }

    async saveGeo(): Promise<void> {
        if (this.isSavingGeo()) return;

        this.isSavingGeo.set(true);
        try {
            const payload = {
                unsplash: this.originalUnsplash,
                geo: this.geoForm.getRawValue(),
            };
            await this.integrationsSettingService.saveIntegrationsSettings(payload);
            this.originalGeo = this.geoForm.getRawValue();
            this.geoForm.markAsPristine();
            this.notify.success('admin.settings.integrations.geo_saved');
        } catch (error) {
            console.error('Error saving Geolocation settings:', error);
            this.notify.error('admin.settings.integrations.geo_save_failed');
        } finally {
            this.isSavingGeo.set(false);
        }
    }
}

/** A field's saved preview, as saveAppKeys writes it. */
function isStub(value: unknown): value is AppKeyStub {
    return !!value && typeof value === 'object' && typeof (value as AppKeyStub).preview === 'string' && (value as AppKeyStub).preview !== '';
}
