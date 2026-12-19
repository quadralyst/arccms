/**
 * Settings, SMS: the provider for text messages (phone sign-in codes) and a
 * test send. With the default Test provider nothing is sent: every message is
 * in Email + SMS, SMS Logs, and the sign-in page shows sign-up codes. Reset codes
 * are shown only when the admin turns that on here, since anyone could then reset
 * any PIN; link codes never are (they would let anyone move a number). The app's own
 * texts (src/custom/sms-texts.ts) are listed with a box for each one's template id.
 */
import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { injectT } from '../../../../core/i18n/inject-t';
import { CountryPickerComponent } from '../../../../../shared/components/country-picker/country-picker.component';
import { PhoneCountryComponent } from '../../../../../shared/components/phone-country/phone-country.component';
import { countryByIso, countryName, defaultFirst, flagUrl } from '../../../../../shared/data/countries';
import { SMS_TEXTS } from '../../../../core/settings/sms-texts';
import { normalizePhone, withoutTrunk } from '../../../../../shared/utils/identifier.util';
import { fillSmsText } from '../../../../../shared/utils/sms-texts';
import { DEFAULT_SMS_FORM, MAX_SMS_DAILY_LIMIT, SmsSettingsForm, SmsSettingsService, validDailyLimit } from './sms-settings.service';

@Component({
    selector: 'arc-sms-settings',
    standalone: true,
    imports: [FormsModule, TranslocoPipe, RouterLink, CountryPickerComponent, PhoneCountryComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="settings-section">
            <h3 class="mb-2">{{ 'admin.settings.sms.title' | transloco }}</h3>
            <p class="text-muted mb-2">{{ 'admin.settings.sms.intro' | transloco }}</p>
            <!-- The phone sign-in switch is in Sign-up and roles: say where it stands, and link to it. -->
            <p class="mb-4 phone-status">
                @if (phoneSignIn()) {
                    <i class="fa-solid fa-circle-check text-success me-1"></i>{{ 'admin.settings.sms.phone_on' | transloco }}
                } @else {
                    <i class="fa-solid fa-circle-minus text-muted me-1"></i>{{ 'admin.settings.sms.phone_off' | transloco }}
                }
                <a routerLink="/admin/settings/user" class="ms-1">{{ 'admin.settings.sms.phone_switch_link' | transloco }}</a>
            </p>

            @if (form().provider === 'log') {
                <div class="alert alert-warning d-flex gap-2 align-items-start">
                    <i class="fa-solid fa-triangle-exclamation mt-1"></i>
                    <span>{{ 'admin.settings.sms.test_mode_warning' | transloco }}</span>
                </div>
                <div class="form-check form-switch mb-3 reset-codes">
                    <input id="smsShowResetCodes" type="checkbox" class="form-check-input" role="switch"
                        [ngModel]="form().showResetCodes" (ngModelChange)="update('showResetCodes', $event)" />
                    <label class="form-check-label" for="smsShowResetCodes">{{ 'admin.settings.sms.show_reset_codes' | transloco }}</label>
                    <small class="d-block mt-1" [class.text-danger]="form().showResetCodes" [class.text-muted]="!form().showResetCodes">
                        {{ 'admin.settings.sms.show_reset_codes_hint' | transloco }}
                    </small>
                </div>
            }

            <div class="mb-3">
                <label class="form-label" for="smsProvider">{{ 'admin.settings.sms.provider' | transloco }}</label>
                <select id="smsProvider" class="form-select" [ngModel]="form().provider" (ngModelChange)="update('provider', $event)">
                    <option value="log">{{ 'admin.settings.sms.provider_log' | transloco }}</option>
                    <option value="msg91">{{ 'admin.settings.sms.provider_msg91' | transloco }}</option>
                </select>
            </div>

            @if (form().provider === 'msg91') {
                <div class="mb-3">
                    <label class="form-label" for="msg91Key">{{ 'admin.settings.sms.msg91_auth_key' | transloco }}</label>
                    <input id="msg91Key" type="password" class="form-control" autocomplete="off"
                        [placeholder]="hasAuthKey() ? '••••••••••••' : ''"
                        [ngModel]="form().msg91AuthKey" (ngModelChange)="update('msg91AuthKey', $event)" />
                    @if (hasAuthKey()) {
                        <small class="text-muted d-block mt-1">{{ 'admin.settings.sms.msg91_auth_key_hint' | transloco }}</small>
                    }
                </div>
                <div class="mb-3">
                    <label class="form-label" for="msg91Template">{{ 'admin.settings.sms.msg91_template' | transloco }}</label>
                    <input id="msg91Template" type="text" class="form-control"
                        [ngModel]="form().msg91OtpTemplateId" (ngModelChange)="update('msg91OtpTemplateId', $event)" />
                    <small class="text-muted d-block mt-1">{{ 'admin.settings.sms.msg91_template_hint' | transloco }}</small>
                </div>
                <!-- A real provider costs money: the site stops sending for the day at this many. -->
                <div class="mb-3 daily-limit">
                    <label class="form-label" for="smsDailyLimit">{{ 'admin.settings.sms.daily_limit' | transloco }}</label>
                    <input id="smsDailyLimit" type="number" class="form-control" min="1" [max]="maxDailyLimit" step="1" inputmode="numeric"
                        [ngModel]="form().dailyLimit" (ngModelChange)="update('dailyLimit', $event)" />
                    <small class="text-muted d-block mt-1">{{ 'admin.settings.sms.daily_limit_hint' | transloco }}</small>
                </div>
            }

            <div class="mb-3 countries">
                <label class="form-label" for="smsCountries">{{ 'admin.settings.sms.countries' | transloco }}</label>
                <arc-country-picker inputId="smsCountries" [value]="form().allowedCountries" (valueChange)="setCountries($event)" />
                <small class="text-muted d-block mt-1">{{ 'admin.settings.sms.countries_hint' | transloco }}</small>
            </div>
            <!-- With one country it is the default too: nothing to choose. -->
            @if (form().allowedCountries.length > 1) {
                <div class="mb-3 default-country">
                    <label class="form-label" for="smsDefaultCountry">{{ 'admin.settings.sms.default_country' | transloco }}</label>
                    <div class="input-group">
                        <span class="input-group-text"><img [src]="flag(form().defaultCountry)" alt="" width="20" height="15" /></span>
                        <select id="smsDefaultCountry" class="form-select" [ngModel]="form().defaultCountry" (ngModelChange)="update('defaultCountry', $event)">
                            @for (iso of form().allowedCountries; track iso) {
                                <option [value]="iso">{{ name(iso) }} (+{{ code(iso) }})</option>
                            }
                        </select>
                    </div>
                    <small class="text-muted d-block mt-1">{{ 'admin.settings.sms.default_country_hint' | transloco }}</small>
                </div>
            }

            <!-- The app's own texts: worded in its code, registered with the provider by the admin. -->
            @if (texts.length) {
                <div class="app-texts mb-4">
                    <h4>{{ 'admin.settings.sms.texts_title' | transloco }}</h4>
                    <p class="text-muted small">{{ 'admin.settings.sms.texts_intro' | transloco }}</p>
                    @for (text of texts; track text.id) {
                        <div class="app-text border rounded p-3 mb-3">
                            <strong [id]="'smsText-' + text.id">{{ text.name }}</strong>
                            <p class="wording my-2">{{ text.text }}</p>
                            <label class="form-label" [for]="'smsTemplate-' + text.id">{{ 'admin.settings.sms.texts_template' | transloco }}</label>
                            <input type="text" class="form-control" autocomplete="off" [id]="'smsTemplate-' + text.id"
                                [attr.aria-describedby]="'smsText-' + text.id"
                                [ngModel]="form().textTemplateIds[text.id] ?? ''" (ngModelChange)="setTemplateId(text.id, $event)" />
                            @if (form().provider !== 'log' && !form().textTemplateIds[text.id]?.trim()) {
                                <small class="text-danger d-block mt-1">{{ 'admin.settings.sms.texts_template_missing' | transloco }}</small>
                            }
                        </div>
                    }
                </div>
            }

            <button class="btn btn-primary" (click)="save()" [disabled]="saving()">
                @if (saving()) { <i class="fas fa-spinner fa-spin me-1"></i> {{ 'common.actions.saving' | transloco }} }
                @else { <i class="fas fa-save me-1"></i> {{ 'admin.settings.sms.save' | transloco }} }
            </button>
            @if (saveMessage()) { <span class="ms-3 text-success"><i class="fas fa-check me-1"></i> {{ saveMessage() }}</span> }

            <hr class="my-4" />

            <h4>{{ 'admin.settings.sms.test_title' | transloco }}</h4>
            @if (texts.length) {
                <div class="mb-2 test-what">
                    <label class="form-label" for="smsTestText">{{ 'admin.settings.sms.test_what' | transloco }}</label>
                    <select id="smsTestText" class="form-select" [ngModel]="testText()" (ngModelChange)="testText.set($event)">
                        <option value="">{{ 'admin.sms_logs.purpose_otp' | transloco }}</option>
                        @for (text of texts; track text.id) { <option [value]="text.id">{{ text.name }}</option> }
                    </select>
                    @if (testSample()) { <small class="text-muted d-block mt-1 wording">{{ testSample() }}</small> }
                </div>
            }
            <div class="d-flex gap-2 align-items-start test-row">
                <div class="input-group flex-nowrap">
                    <arc-phone-country [countries]="testCountries()" [value]="testCountryShown()"
                        (valueChange)="testCountry.set($event)" (chosen)="testBox.focus()" />
                    <input #testBox type="tel" class="form-control" autocomplete="off"
                        [placeholder]="testCountryShown() === 'IN' ? '98765 43210' : ''"
                        [attr.aria-label]="'admin.settings.sms.test_phone' | transloco"
                        [ngModel]="testPhone()" (ngModelChange)="testPhone.set($event)" (keydown.enter)="sendTest()" />
                </div>
                <button class="btn btn-outline-primary text-nowrap" (click)="sendTest()" [disabled]="testing() || !testPhone()">
                    @if (testing()) { <i class="fas fa-spinner fa-spin me-1"></i> }
                    {{ 'admin.settings.sms.test_send' | transloco }}
                </button>
            </div>
            @if (testMessage()) {
                <small class="d-block mt-2" [class.text-danger]="testFailed()" [class.text-success]="!testFailed()">{{ testMessage() }}</small>
            }


            <p class="mt-4 mb-0">
                <a routerLink="/admin/sms-logs"><i class="fa-solid fa-comment-sms me-1"></i>{{ 'admin.settings.sms.logs_link' | transloco }}</a>
            </p>
        </div>
    `,
    styles: [`
        .settings-section { max-width: 760px; }
        h3 { font-size: 1.25rem; font-weight: 600; color: light-dark(#212529, #c5c9cd); }
        h4 { font-size: 1rem; font-weight: 600; margin-bottom: 0.75rem; }
        .test-row, .test-what { max-width: 420px; }
        .wording { white-space: pre-line; overflow-wrap: anywhere; }
        .daily-limit input { max-width: 160px; }
        .default-country .input-group { max-width: 360px; }
        .default-country img { border-radius: 2px; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.1); }
    `],
})
export class SmsSettingsPage implements OnInit {
    private readonly service = inject(SmsSettingsService);
    private readonly t = injectT();
    private readonly transloco = inject(TranslocoService);
    private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

    readonly form = signal<SmsSettingsForm>({ ...DEFAULT_SMS_FORM });
    readonly maxDailyLimit = MAX_SMS_DAILY_LIMIT;
    readonly hasAuthKey = signal(false);
    readonly phoneSignIn = signal(false);
    readonly saving = signal(false);
    readonly saveMessage = signal('');

    /** The app's own texts; none, and the page says nothing about them. */
    readonly texts = SMS_TEXTS;
    /** What the test sends: one of the app's texts by id, or a sign-in code when empty. */
    readonly testText = signal('');
    /** The chosen text as the test sends it, its blanks filled with the samples. */
    readonly testSample = computed(() => {
        const text = this.texts.find((t) => t.id === this.testText());
        return text ? fillSmsText(text.text, text.samples ?? {}) : '';
    });

    readonly testPhone = signal('');
    /** The test number's country: the one chosen beside it, else the default. */
    readonly testCountry = signal('');
    readonly testCountries = computed(() => defaultFirst(this.form().allowedCountries, this.form().defaultCountry));
    readonly testCountryShown = computed(() =>
        this.form().allowedCountries.includes(this.testCountry()) ? this.testCountry() : this.form().defaultCountry);
    readonly testing = signal(false);
    readonly testMessage = signal('');
    readonly testFailed = signal(false);

    ngOnInit(): void {
        this.service.load().then(({ form, hasAuthKey, phoneSignIn }) => {
            this.form.set(form);
            this.hasAuthKey.set(hasAuthKey);
            this.phoneSignIn.set(phoneSignIn);
        }).catch((err) => console.error('SMS settings: load failed', err));
    }

    update<K extends keyof SmsSettingsForm>(key: K, value: SmsSettingsForm[K]): void {
        this.form.update((f) => ({ ...f, [key]: value }));
        this.saveMessage.set('');
    }

    setTemplateId(textId: string, templateId: string): void {
        this.update('textTemplateIds', { ...this.form().textTemplateIds, [textId]: templateId });
    }

    /** The allowed countries; a default that was taken off becomes the first one left. */
    setCountries(countries: string[]): void {
        const defaultCountry = countries.includes(this.form().defaultCountry) ? this.form().defaultCountry : countries[0];
        this.form.update((f) => ({ ...f, allowedCountries: countries, defaultCountry }));
        this.saveMessage.set('');
    }

    name(iso: string): string {
        return countryName(iso, this.lang());
    }

    code(iso: string): string {
        return countryByIso(iso)?.code ?? '';
    }

    flag(iso: string): string {
        return flagUrl(iso);
    }

    async save(): Promise<void> {
        this.saving.set(true);
        try {
            await this.service.save(this.form());
            if (this.form().msg91AuthKey.trim()) this.hasAuthKey.set(true);
            // The box shows what was saved: a number it could not take is the default.
            this.update('dailyLimit', validDailyLimit(this.form().dailyLimit));
            this.update('msg91AuthKey', '');
            this.saveMessage.set(this.t('admin.settings.sms.saved'));
        } catch (err) {
            console.error('SMS settings: save failed', err);
        } finally {
            this.saving.set(false);
        }
    }

    /** The test number with its country code, as the sign-in page sends one; as typed when it is not a number. */
    testNumber(): string {
        const country = countryByIso(this.testCountryShown());
        if (!country) return this.testPhone();
        return normalizePhone(withoutTrunk(this.testPhone(), country.trunk), country.code) ?? this.testPhone();
    }

    async sendTest(): Promise<void> {
        if (!this.testPhone() || this.testing()) return;
        this.testing.set(true);
        this.testMessage.set('');
        try {
            const text = this.testText();
            const result = await (text ? this.service.sendTest(this.testNumber(), text) : this.service.sendTest(this.testNumber()));
            this.testFailed.set(result.status === 'failed' || result.status === 'limited');
            // The provider's own reply stays in the console; the admin reads what to check.
            if (result.status === 'failed') console.warn('SMS test not sent:', result.error);
            this.testMessage.set(
                result.status === 'failed' ? this.t('admin.settings.sms.test_failed')
                    : result.status === 'limited' ? this.t(text ? 'admin.settings.sms.test_text_limited' : 'admin.settings.sms.test_limited')
                        : result.status === 'logged' ? this.t('admin.settings.sms.test_logged')
                            : this.t('admin.settings.sms.test_sent'),
            );
        } catch (err: any) {
            console.error('SMS test failed:', err);
            this.testFailed.set(true);
            this.testMessage.set(this.t('admin.settings.sms.test_failed'));
        } finally {
            this.testing.set(false);
        }
    }
}
