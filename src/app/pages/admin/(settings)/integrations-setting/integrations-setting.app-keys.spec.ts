/**
 * App keys on Settings > Integrations (docs/app/app-keys.html), with an app that
 * declares two integrations in src/custom/integrations.ts.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { Firestore } from '@angular/fire/firestore';
import { of } from 'rxjs';
import IntegrationsSettingPageComponent from './integrations-setting.page';
import { IntegrationsSettingService } from './integrations-setting.service';
import { DEFAULT_INTEGRATIONS_SETTINGS } from './integrations-setting.model';

vi.mock('../../../../../custom/integrations', () => ({
    CUSTOM_INTEGRATIONS: [
        {
            id: 'catalog',
            name: 'Catalog service',
            help: 'Looks up sets by number.',
            link: 'https://example.com/keys',
            fields: [
                { key: 'api-key', label: 'API key', secret: true },
                { key: 'region', label: 'Region', placeholder: 'eu' },
            ],
        },
        { id: 'web-search', name: 'Web search', fields: [{ key: 'token', label: 'Token', secret: true }] },
        { id: 'Bad Id', name: 'Left out', fields: [{ key: 'x', label: 'X' }] },
    ],
}));

const stub = (preview: string, secret: boolean) => ({ preview, secret, setAt: '2026-12-05T10:00:00.000Z', setBy: 'admin@example.com' });
const SAVED_SECRET = stub('••••alue', true);

describe('Settings > Integrations: App keys', () => {
    let component: IntegrationsSettingPageComponent;
    let fixture: ComponentFixture<IntegrationsSettingPageComponent>;
    let service: { getIntegrationsSettings: ReturnType<typeof vi.fn>; saveIntegrationsSettings: ReturnType<typeof vi.fn>; saveAppKeys: ReturnType<typeof vi.fn> };

    function open(app?: Record<string, Record<string, unknown>>) {
        service.getIntegrationsSettings.mockReturnValue(of({ ...DEFAULT_INTEGRATIONS_SETTINGS, ...(app ? { app } : {}) }));
        fixture = TestBed.createComponent(IntegrationsSettingPageComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const el = (): HTMLElement => fixture.nativeElement;
    const card = (id: string) => el().querySelector(`[data-app-integration="${id}"]`) as HTMLElement;
    const field = (id: string, key: string) => card(id).querySelector(`[data-app-field="${key}"]`) as HTMLElement;
    const catalog = () => component.appIntegrations.find((i) => i.id === 'catalog')!;

    beforeEach(async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        service = {
            getIntegrationsSettings: vi.fn(),
            saveIntegrationsSettings: vi.fn().mockResolvedValue(undefined),
            saveAppKeys: vi.fn(async (_id: string, changes: Record<string, { value: string; secret: boolean } | null>) =>
                Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, change ? stub(change.secret ? '••••' + change.value.slice(-4) : change.value, change.secret) : null]))),
        };
        await TestBed.configureTestingModule({
            imports: [IntegrationsSettingPageComponent, NoopAnimationsModule],
            providers: [
                provideRouter([]),
                { provide: Firestore, useValue: {} },
                { provide: IntegrationsSettingService, useValue: service },
            ],
        }).compileComponents();
    });

    it('shows a card per valid integration, with its name, help and link, and leaves a bad one out', () => {
        open();
        expect(el().querySelector('.app-keys')).not.toBeNull();
        expect(el().querySelectorAll('[data-app-integration]').length).toBe(2);
        expect(card('catalog').textContent).toContain('Catalog service');
        expect(card('catalog').textContent).toContain('Looks up sets by number.');
        expect((card('catalog').querySelector('a.get-key') as HTMLAnchorElement).href).toBe('https://example.com/keys');
        expect(card('web-search')).not.toBeNull();
        expect(el().querySelector('[data-app-integration="Bad Id"]')).toBeNull();
    });

    it('shows an empty secret as a password field, and fills a plain field with its saved value', () => {
        open({ catalog: { region: stub('us', false) } });
        const secret = field('catalog', 'api-key').querySelector('input') as HTMLInputElement;
        expect(secret.type).toBe('password');
        expect(component.appForms['catalog'].get('region')!.value).toBe('us');
    });

    it('shows a saved secret only as its preview, with Replace and Clear, and no field', () => {
        open({ catalog: { 'api-key': SAVED_SECRET } });
        const secretField = field('catalog', 'api-key');
        expect(secretField.querySelector('input')).toBeNull();
        expect(secretField.querySelector('.masked')!.textContent!.trim()).toBe('••••alue');
        expect(secretField.querySelector('.replace-secret')).not.toBeNull();
        expect(secretField.querySelector('.clear-secret')).not.toBeNull();
        expect(component.appForms['catalog'].get('api-key')!.value).toBe('');
    });

    it('shows dots only for a field the app made secret after it was saved as plain', () => {
        open({ catalog: { 'api-key': stub('plain-value-shown', false) } });
        expect(field('catalog', 'api-key').querySelector('.masked')!.textContent!.trim()).toBe('••••');
        expect(el().innerHTML).not.toContain('plain-value-shown');
    });

    it('replaces a saved secret only with a new value, and keeps it when nothing is typed', async () => {
        open({ catalog: { 'api-key': SAVED_SECRET } });
        component.replaceSecret('catalog', 'api-key');
        fixture.detectChanges();
        expect(field('catalog', 'api-key').querySelector('input')).not.toBeNull();
        expect(component.appChanged(catalog())).toBe(false);

        component.appForms['catalog'].get('api-key')!.setValue('  sk-new  ');
        expect(component.appChanges(catalog())).toEqual({ 'api-key': { value: 'sk-new', secret: true } });
        await component.saveApp(catalog());

        expect(service.saveAppKeys).toHaveBeenCalledWith('catalog', { 'api-key': { value: 'sk-new', secret: true } });
        expect(component.stubOf('catalog', 'api-key')!.preview).toBe('••••-new');
        expect(service.saveIntegrationsSettings).not.toHaveBeenCalled();
        expect(component.secretState('catalog', 'api-key')).toBe('saved');
        expect(component.appForms['catalog'].get('api-key')!.value).toBe('');
    });

    it('clears a saved secret on save, and Keep the saved key undoes a clear', async () => {
        open({ catalog: { 'api-key': SAVED_SECRET } });
        component.clearSecret('catalog', 'api-key');
        expect(component.appChanges(catalog())).toEqual({ 'api-key': null });
        component.keepSecret('catalog', 'api-key');
        expect(component.appChanged(catalog())).toBe(false);

        component.clearSecret('catalog', 'api-key');
        await component.saveApp(catalog());
        expect(service.saveAppKeys).toHaveBeenCalledWith('catalog', { 'api-key': null });
        expect(component.hasSaved('catalog', 'api-key')).toBe(false);
        expect(component.secretState('catalog', 'api-key')).toBe('edit');
    });

    it('saves only the changed fields of the one integration, and an emptied plain field as a clear', async () => {
        open({ catalog: { 'api-key': SAVED_SECRET, region: stub('us', false) }, 'web-search': { token: stub('••••', true) } });
        component.appForms['catalog'].get('region')!.setValue('');
        await component.saveApp(catalog());
        expect(service.saveAppKeys).toHaveBeenCalledTimes(1);
        expect(service.saveAppKeys).toHaveBeenCalledWith('catalog', { region: null });
        expect(component.hasSaved('catalog', 'region')).toBe(false);
        expect(component.hasSaved('catalog', 'api-key')).toBe(true);
        expect(component.hasSaved('web-search', 'token')).toBe(true);
        expect(service.saveIntegrationsSettings).not.toHaveBeenCalled();
    });

    it('Cancel puts back the saved values', () => {
        open({ catalog: { region: stub('us', false) } });
        component.appForms['catalog'].get('region')!.setValue('eu');
        component.appForms['catalog'].get('api-key')!.setValue('typed');
        component.resetApp(catalog());
        expect(component.appForms['catalog'].get('region')!.value).toBe('us');
        expect(component.appForms['catalog'].get('api-key')!.value).toBe('');
        expect(component.appChanged(catalog())).toBe(false);
    });

    it('keeps the typed values and the saved state when the save fails', async () => {
        service.saveAppKeys.mockRejectedValueOnce(new Error('denied'));
        open();
        component.appForms['catalog'].get('api-key')!.setValue('sk-new');
        await component.saveApp(catalog());
        expect(component.savingApp()).toBeNull();
        expect(component.hasSaved('catalog', 'api-key')).toBe(false);
        expect(component.appForms['catalog'].get('api-key')!.value).toBe('sk-new');
    });

    it('ignores a saved entry that is not a preview, and integrations the app no longer declares', () => {
        open({ catalog: { region: 'us', 'api-key': { preview: 42 } }, gone: { key: stub('x', false) } });
        expect(component.hasSaved('catalog', 'api-key')).toBe(false);
        expect(component.appForms['catalog'].get('region')!.value).toBe('');
        expect(component.hasSaved('gone', 'key')).toBe(false);
    });
});
