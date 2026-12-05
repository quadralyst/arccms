import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_INTEGRATIONS, appIntegrations, type AppIntegration } from './app-integrations';

describe('app integrations (src/custom/integrations.ts, docs/app/app-keys.html)', () => {
    afterEach(() => vi.restoreAllMocks());

    const ok: AppIntegration = { id: 'catalog', name: 'Catalog', fields: [{ key: 'api-key', label: 'API key', secret: true }] };

    it('ships empty: no App keys section', () => {
        expect(APP_INTEGRATIONS).toEqual([]);
    });

    it('keeps a valid declaration, with secret false unless set', () => {
        const list = appIntegrations([
            ok,
            { id: 'web-search2', name: 'Search', help: 'Finds prices.', link: 'https://example.com', fields: [{ key: 'region', label: 'Region', placeholder: 'eu' }] },
        ]);
        expect(list).toEqual([
            { id: 'catalog', name: 'Catalog', fields: [{ key: 'api-key', label: 'API key', secret: true }] },
            { id: 'web-search2', name: 'Search', help: 'Finds prices.', link: 'https://example.com', fields: [{ key: 'region', label: 'Region', secret: false, placeholder: 'eu' }] },
        ]);
    });

    it.each([
        ['an id with capitals', { ...ok, id: 'Catalog' }, 'is not lowercase'],
        ['an id with a dot', { ...ok, id: 'cat.alog' }, 'is not lowercase'],
        ['an id with a leading hyphen', { ...ok, id: '-catalog' }, 'is not lowercase'],
        ['an id over 40 characters', { ...ok, id: 'a'.repeat(41) }, 'is not lowercase'],
        ['no name', { ...ok, name: ' ' }, 'has no name'],
        ['no fields', { ...ok, fields: [] }, 'has no fields'],
        ['only bad fields', { ...ok, fields: [{ key: 'API_KEY', label: 'Key' }] }, 'has no fields'],
    ])('leaves out an integration with %s, with a console error naming it', (_what, entry, message) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(appIntegrations([entry as AppIntegration])).toEqual([]);
        expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain(message);
        expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('src/custom/integrations.ts');
    });

    it('leaves out a repeated id, a bad or repeated field key and a field with no label, keeping the rest', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const list = appIntegrations([
            { ...ok, fields: [
                { key: 'api-key', label: 'API key', secret: true },
                { key: 'api-key', label: 'Again' },
                { key: 'a.b', label: 'Dotted' },
                { key: 'user', label: '' },
            ] },
            { ...ok, name: 'Second' },
        ]);
        expect(list).toEqual([{ id: 'catalog', name: 'Catalog', fields: [{ key: 'api-key', label: 'API key', secret: true }] }]);
        const text = error.mock.calls.map((c) => String(c[0])).join('\n');
        expect(text).toContain('"catalog" is listed twice');
        expect(text).toContain('Field "api-key" of app integration "catalog" is listed twice');
        expect(text).toContain('Field "a.b"');
        expect(text).toContain('Field "user" of app integration "catalog" has no label');
    });

    it('drops a link that is not https, keeping the integration', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(appIntegrations([{ ...ok, link: 'javascript:alert(1)' }])[0].link).toBeUndefined();
        expect(appIntegrations([{ ...ok, link: 'http://example.com' }])[0].link).toBeUndefined();
        expect(error).toHaveBeenCalledTimes(2);
    });
});
