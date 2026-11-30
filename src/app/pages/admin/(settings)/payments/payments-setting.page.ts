import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { FormBuilder, FormGroup, ReactiveFormsModule, FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatSelectModule } from '@angular/material/select';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { EmailTemplateEditorComponent } from '../../../../../shared/components/email-template-editor/email-template-editor.component';
import { TestEmailComponent } from '../../../../../shared/components/test-email/test-email.component';
import { roleGuard } from '../../../../guards/role.guard';
import { PaymentSettingsService, PAYMENT_EMAIL_DEFINITIONS } from './payment-settings.service';
import { MASKED_VALUE } from './payment-settings.model';
import { IEmailTemplate, PaymentEmailType } from '../../(waitlists)/email-template.model';
import { LoaderComponent } from '../../../../../shared/components/loader/loader.component';

export const routeMeta: RouteMeta = {
    title: 'Payments',
    canActivate: [roleGuard],
    data: { titleKey: 'admin.settings.hub.payments.label', allowedRoles: ['admin'] },
};

@Component({
    standalone: true,
    imports: [
        LoaderComponent, CommonModule,
        ReactiveFormsModule,
        FormsModule,
        MatCardModule,
        MatFormFieldModule,
        MatInputModule,
        MatButtonModule,
        MatIconModule,
        MatProgressSpinnerModule,
        MatSlideToggleModule,
        MatSelectModule,
        MatExpansionModule,
        MatTooltipModule,
        MatDialogModule,
        EmailTemplateEditorComponent, TranslocoPipe],
    template: `
        <div class="payments-settings">
            <h3 class="settings-title">{{ 'admin.settings.hub.payments.label' | transloco }}</h3>
            <p class="text-muted mb-4">{{ 'admin.settings.payments.subtitle' | transloco }}</p>

            @if (isLoading()) {
                <arc-loader kind="block" [count]="2"></arc-loader>
            } @else {
                <!-- ═══════════ Connection ═══════════ -->
                <mat-card class="mb-4 integration-card">
                    <mat-card-header>
                        <mat-card-title><i class="fa-solid fa-credit-card me-2"></i>{{ 'admin.settings.payments.dodo' | transloco }}</mat-card-title>
                        <mat-card-subtitle>{{ 'admin.settings.payments.keys_note' | transloco }}</mat-card-subtitle>
                    </mat-card-header>
                    <mat-card-content class="pt-3">
                        <form [formGroup]="form" (ngSubmit)="save()">
                            <div class="mb-3">
                                <mat-slide-toggle formControlName="enabled" color="primary">{{ 'admin.settings.payments.enable' | transloco }}</mat-slide-toggle>
                            </div>

                            <div class="row">
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.mode' | transloco }}</mat-label>
                                        <mat-select formControlName="mode">
                                            <mat-option value="test">{{ 'admin.settings.payments.test' | transloco }}</mat-option>
                                            <mat-option value="live">{{ 'admin.settings.payments.live' | transloco }}</mat-option>
                                        </mat-select>
                                    </mat-form-field>
                                </div>
                            </div>

                            <div class="row">
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.test_key' | transloco }}</mat-label>
                                        <input matInput formControlName="testApiKey" type="password" autocomplete="off" placeholder="dodo_test_..." />
                                    </mat-form-field>
                                </div>
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.live_key' | transloco }}</mat-label>
                                        <input matInput formControlName="liveApiKey" type="password" autocomplete="off" placeholder="dodo_live_..." />
                                    </mat-form-field>
                                </div>
                            </div>

                            <div class="row">
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.webhook_secret' | transloco }}</mat-label>
                                        <input matInput formControlName="webhookSecret" type="password" autocomplete="off" placeholder="whsec_..." />
                                    </mat-form-field>
                                </div>
                            </div>

                            <div class="row">
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.success_url' | transloco }}</mat-label>
                                        <input matInput formControlName="successUrl" autocomplete="off" placeholder="https://your-site.com/checkout/success" />
                                    </mat-form-field>
                                </div>
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.cancel_url' | transloco }}</mat-label>
                                        <input matInput formControlName="cancelUrl" autocomplete="off" placeholder="https://your-site.com/pricing" />
                                    </mat-form-field>
                                </div>
                            </div>

                            <div class="webhook-hint">
                                <i class="fa-solid fa-circle-info me-1"></i>
                                {{ 'admin.settings.payments.webhook_note' | transloco }}
                                <code>arccms-dodoWebhook</code> {{ 'admin.settings.payments.webhook_note_end' | transloco }}
                            </div>

                            <div class="action-row mt-3">
                                <button mat-stroked-button type="button" (click)="testConnection()" [disabled]="isTesting()">
                                    @if (isTesting()) { <mat-spinner diameter="18" class="me-2"></mat-spinner> {{ 'admin.settings.payments.testing' | transloco }} }
                                    @else { <i class="fa-solid fa-plug me-2"></i> {{ 'admin.settings.payments.test_connection' | transloco }} }
                                </button>
                                <button mat-raised-button color="primary" type="submit" [disabled]="isSaving() || form.pristine">
                                    @if (isSaving()) { <mat-spinner diameter="18" class="me-2"></mat-spinner> {{ 'common.actions.saving' | transloco }} }
                                    @else { <i class="fa-solid fa-floppy-disk me-2"></i> {{ 'common.actions.save' | transloco }} }
                                </button>
                            </div>
                        </form>
                    </mat-card-content>
                </mat-card>

                <!-- ═══════════ Email templates ═══════════ -->
                <mat-card class="mb-4 integration-card">
                    <mat-card-header>
                        <mat-card-title><i class="fa-solid fa-envelope me-2"></i>{{ 'admin.settings.payments.emails' | transloco }}</mat-card-title>
                        <mat-card-subtitle>{{ 'admin.settings.payments.emails_note' | transloco }}</mat-card-subtitle>
                    </mat-card-header>
                    <mat-card-content class="pt-3">
                        <mat-accordion>
                            @for (def of emailDefs; track def.type) {
                                <mat-expansion-panel>
                                    <mat-expansion-panel-header>
                                        <mat-panel-title>{{ 'admin.settings.payments.types.' + def.type | transloco }}</mat-panel-title>
                                        <mat-panel-description>
                                            {{ (templates[def.type].isActive ? 'admin.settings.payments.template_on' : 'admin.settings.payments.template_off') | transloco }}
                                        </mat-panel-description>
                                    </mat-expansion-panel-header>

                                    <div class="mb-2">
                                        <mat-slide-toggle [(ngModel)]="templates[def.type].isActive" color="primary">
                                            {{ 'admin.settings.payments.send_this' | transloco }}
                                        </mat-slide-toggle>
                                    </div>
                                    <div class="row">
                                        <div class="col-md-6">
                                            <mat-form-field appearance="outline" class="w-100">
                                                <mat-label>{{ 'admin.settings.email.sender_name' | transloco }}</mat-label>
                                                <input matInput [ngModel]="templates[def.type].senderName" (ngModelChange)="onFieldChange(def.type, 'senderName', $event)" />
                                            </mat-form-field>
                                        </div>
                                        <div class="col-md-6">
                                            <mat-form-field appearance="outline" class="w-100">
                                                <mat-label>{{ 'admin.settings.email.sender_email' | transloco }}</mat-label>
                                                <input matInput [ngModel]="templates[def.type].senderEmail" (ngModelChange)="onFieldChange(def.type, 'senderEmail', $event)" />
                                            </mat-form-field>
                                        </div>
                                    </div>
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.settings.payments.subject' | transloco }}</mat-label>
                                        <input matInput [ngModel]="templates[def.type].subject" (ngModelChange)="onFieldChange(def.type, 'subject', $event)" />
                                    </mat-form-field>
                                    <label class="editor-label">{{ 'admin.settings.payments.body' | transloco }}</label>
                                    <arc-email-template-editor
                                        [placeholders]="paymentTags"
                                        [value]="templates[def.type].template"
                                        (contentChange)="onFieldChange(def.type, 'template', $event)">
                                    </arc-email-template-editor>

                                    <!-- Test → confirm → save gate -->
                                    <div class="template-footer">
                                        @if (awaitingConfirm()[def.type]) {
                                            <div class="confirm-box">
                                                <span class="confirm-q"><mat-icon class="me-1" aria-hidden="true">mark_email_read</mat-icon> {{ 'admin.settings.payments.received_question' | transloco }}</span>
                                                <span class="confirm-actions">
                                                    <button mat-stroked-button type="button" (click)="confirmReceived(def.type, false)">{{ 'admin.settings.payments.not_yet' | transloco }}</button>
                                                    <button mat-raised-button color="primary" type="button" (click)="confirmReceived(def.type, true)">{{ 'admin.settings.payments.received_yes' | transloco }}</button>
                                                </span>
                                            </div>
                                        }
                                        <div class="footer-row">
                                            <span class="confirm-hint">
                                                @if (confirmed()[def.type]) {
                                                    <mat-icon class="ok" aria-hidden="true">check_circle</mat-icon> {{ 'admin.settings.payments.test_confirmed' | transloco }}
                                                } @else {
                                                    {{ 'admin.settings.payments.test_prompt' | transloco }}
                                                }
                                            </span>
                                            <span class="footer-actions">
                                                <button mat-stroked-button type="button" (click)="sendTest(def)" [disabled]="!templates[def.type].template">
                                                    <mat-icon class="me-1" aria-hidden="true">send</mat-icon> {{ 'admin.settings.payments.test_email' | transloco }}
                                                </button>
                                                <button mat-raised-button color="primary" type="button" (click)="saveTemplate(def.type)" [disabled]="savingType() === def.type || !confirmed()[def.type]">
                                                    @if (savingType() === def.type) { <mat-spinner diameter="18" class="me-2"></mat-spinner> {{ 'common.actions.saving' | transloco }} }
                                                    @else { {{ 'admin.settings.payments.save_template' | transloco }} }
                                                </button>
                                            </span>
                                        </div>
                                    </div>
                                </mat-expansion-panel>
                            }
                        </mat-accordion>
                    </mat-card-content>
                </mat-card>
            }
        </div>
    `,
    styles: [`
        .payments-settings { max-width: 900px; }
        .settings-title { font-size: 1.25rem; font-weight: 600; color: light-dark(#212529, #c5c9cd); margin-bottom: 4px; }
        .integration-card { border: 1px solid light-dark(#dee2e6, #33383c); box-shadow: none !important; }
        mat-card-title { font-size: 1rem !important; font-weight: 600; }
        .webhook-hint { font-size: 0.8rem; color: light-dark(#495057, #a1a8af); background: light-dark(#f8f9fa, #232629); border-left: 3px solid var(--arc-admin-accent); border-radius: 6px; padding: 10px 14px; margin-top: 8px; }
        .webhook-hint code { background: light-dark(#e9ecef, #2c3034); padding: 1px 5px; border-radius: 3px; }
        .editor-label { display: block; font-size: 0.8rem; color: light-dark(#6c757d, #838c95); margin: 4px 0 6px; }
        .template-footer { margin-top: 12px; }
        .footer-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
        .footer-actions { display: flex; gap: 8px; }
        .confirm-hint { font-size: 0.8rem; color: light-dark(#6c757d, #838c95); display: inline-flex; align-items: center; gap: 4px; }
        .confirm-hint .ok { color: #198754; font-size: 18px; height: 18px; width: 18px; }
        .confirm-box { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
            background: light-dark(#fff8e1, #4a3f1c); border: 1px solid #ffe69c; border-radius: 8px; padding: 10px 14px; margin-bottom: 10px; }
        .confirm-q { display: inline-flex; align-items: center; font-size: 0.875rem; font-weight: 500; color: light-dark(#664d03, #e2cd8d); }
        .confirm-actions { display: flex; gap: 8px; }
    `],
})
export default class PaymentsSettingPageComponent extends BaseComponent implements OnInit {
    private fb = inject(FormBuilder);
    private service = inject(PaymentSettingsService);
    private dialog = inject(MatDialog);

    /** Per-template gate: a test email must be sent and confirmed before saving. */
    confirmed = signal<Record<string, boolean>>({});
    awaitingConfirm = signal<Record<string, boolean>>({});

    form!: FormGroup;
    isLoading = signal(true);
    isSaving = signal(false);
    isTesting = signal(false);
    savingType = signal<string | null>(null);

    emailDefs = PAYMENT_EMAIL_DEFINITIONS;
    templates: Record<string, IEmailTemplate> = {};

    /** Tags surfaced as insertable chips in the email body editor. */
    paymentTags = [
        '##NAME##', '##PAYMENT_AMOUNT##', '##CURRENCY##', '##PAYMENT_STATUS##',
        '##SUBSCRIPTION_PLAN##', '##RENEWAL_DATE##', '##TRIAL_ENDS_AT##',
    ];

    ngOnInit(): void {
        this.form = this.fb.group({
            enabled: [false],
            mode: ['test'],
            testApiKey: [''],
            liveApiKey: [''],
            webhookSecret: [''],
            successUrl: [''],
            cancelUrl: [''],
        });
        this.initTemplates();
        this.load();
    }

    private defaultTemplate(def: { type: PaymentEmailType; subject: string; template: string }): IEmailTemplate {
        return {
            type: def.type,
            scope: 'payments',
            senderEmail: '',
            senderName: '',
            subject: def.subject,
            template: def.template,
            isActive: false,
        };
    }

    /** Populate template objects synchronously so the form renders before the async load resolves. */
    private initTemplates(): void {
        for (const def of this.emailDefs) {
            this.templates[def.type] = this.defaultTemplate(def);
        }
    }

    private load(): void {
        this.service.getSettings().subscribe({
            next: (settings) => {
                this.form.patchValue(settings);
                this.form.markAsPristine();
                this.isLoading.set(false);
            },
            error: () => this.isLoading.set(false),
        });

        this.service.getPaymentTemplates()
            .then((saved) => {
                // Overwrite defaults with any saved templates.
                for (const def of this.emailDefs) {
                    if (saved[def.type]) {
                        this.templates[def.type] = saved[def.type];
                    }
                }
            })
            .catch((e) => console.error('Failed to load payment templates', e));
    }

    async save(): Promise<void> {
        if (this.isSaving()) return;
        this.isSaving.set(true);
        try {
            await this.service.saveSettings(this.form.getRawValue());
            // Re-mask saved secrets locally.
            this.form.patchValue({
                testApiKey: this.form.value.testApiKey ? MASKED_VALUE : '',
                liveApiKey: this.form.value.liveApiKey ? MASKED_VALUE : '',
                webhookSecret: this.form.value.webhookSecret ? MASKED_VALUE : '',
            });
            this.form.markAsPristine();
            this.notify.success('admin.settings.payments.saved');
        } catch (e) {
            console.error(e);
            this.notify.error('admin.settings.payments.save_failed');
        } finally {
            this.isSaving.set(false);
        }
    }

    async testConnection(): Promise<void> {
        this.isTesting.set(true);
        try {
            const result = await this.service.testConnection();
            if (result.success) {
                this.notify.success('admin.settings.payments.connected', { mode: result.mode });
            } else {
                // Dodo's own words stay in the console; the admin reads what to check.
                console.warn('Dodo connection test refused:', result.error);
                this.notify.error('admin.settings.payments.connect_failed');
            }
        } catch (e) {
            console.error(e);
            this.notify.error('admin.settings.payments.test_failed');
        } finally {
            this.isTesting.set(false);
        }
    }

    async saveTemplate(type: string): Promise<void> {
        this.savingType.set(type);
        try {
            await this.service.savePaymentTemplate(this.templates[type]);
            const refreshed = await this.service.getPaymentTemplates();
            if (refreshed[type]) this.templates[type] = refreshed[type];
            this.notify.success('admin.settings.payments.template_saved');
        } catch (e) {
            console.error(e);
            this.notify.error('admin.settings.payments.template_save_failed');
        } finally {
            this.savingType.set(null);
        }
    }

    /** Update a template field and invalidate any prior test confirmation. */
    onFieldChange(type: string, key: 'senderName' | 'senderEmail' | 'subject' | 'template', value: string): void {
        (this.templates[type] as unknown as Record<string, string>)[key] = value;
        if (this.confirmed()[type] || this.awaitingConfirm()[type]) {
            this.confirmed.update((m) => ({ ...m, [type]: false }));
            this.awaitingConfirm.update((m) => ({ ...m, [type]: false }));
        }
    }

    /** Open the shared test-email dialog (sends via the EmailLogs pipeline), then ask for confirmation. */
    sendTest(def: { type: PaymentEmailType }): void {
        const tpl = this.templates[def.type];
        if (!tpl?.template) {
            this.notify.error('admin.settings.payments.test_needs_content');
            return;
        }
        const ref = this.dialog.open(TestEmailComponent, {
            width: '90vw',
            maxWidth: '1000px',
            maxHeight: '90vh',
            panelClass: 'test-email-dialog',
            data: {
                formValue: {
                    senderName: tpl.senderName,
                    senderEmail: tpl.senderEmail,
                    subject: tpl.subject,
                    previewText: tpl.previewText || '',
                },
                contentTemplate: tpl.template,
                allSelectedTemplateData: { type: def.type },
            },
        });
        ref.afterClosed().subscribe(() => {
            // The test is sent from inside the dialog; once it closes, confirm receipt.
            this.awaitingConfirm.update((m) => ({ ...m, [def.type]: true }));
        });
    }

    /** Record whether the admin received the test email; gates the Save button. */
    confirmReceived(type: string, received: boolean): void {
        this.awaitingConfirm.update((m) => ({ ...m, [type]: false }));
        if (received) {
            this.confirmed.update((m) => ({ ...m, [type]: true }));
            this.notify.success('admin.settings.payments.test_received');
        } else {
            this.notify.error('admin.settings.payments.test_not_received');
        }
    }
}
