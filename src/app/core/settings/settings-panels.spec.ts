import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { UrlSegment } from '@angular/router';
import {
    HIDDEN_SETTINGS,
    HIDDEN_SETTINGS_ROUTE,
    SETTING_PANEL_IDS,
    SETTING_PANEL_URLS,
    firstVisiblePanel,
    hiddenSettings,
    hiddenSettingsMatcher,
    isHiddenSettingRoute,
    visibleSettings,
    type SettingPanelId,
} from './settings-panels';
import { featureOfPath, isCorePath } from '../features/feature-routes';
import { routes } from '../../app.routes';

const PAGES = resolve(__dirname, '../../pages');
const SETTINGS_DIR = join(PAGES, 'admin/(settings)');

const segments = (url: string) => url.split('/').filter(Boolean).map((path) => ({ path }) as UrlSegment);
const match = (matcher: ReturnType<typeof hiddenSettingsMatcher>, url: string) => matcher(segments(url), {} as never, {} as never);
const hide = (...ids: SettingPanelId[]) => new Set(ids);
const allOn = () => true;

/** The file router's address for each settings page file with a default export (as feature-coverage.spec.ts works it out). */
function settingsFileUrls(): string[] {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
    });
    return files(SETTINGS_DIR)
        .filter((f) => f.endsWith('.page.ts') && f !== join(SETTINGS_DIR, 'settings.page.ts') && /export default/.test(readFileSync(f, 'utf8')))
        .map((f) => relative(PAGES, f).replace(/\.page\.ts$/, '').replace(/\([^)]*\)\//g, ''));
}

describe('Settings panels', () => {
    it('lists every hub panel, in the order the hub shows them', () => {
        const source = readFileSync(join(SETTINGS_DIR, 'settings.page.ts'), 'utf8');
        const hubIds = [...source.matchAll(/id: '([\w-]+)', group:/g)].map((m) => m[1]);
        expect(SETTING_PANEL_IDS).toEqual(hubIds);
    });

    it('gives each panel its hub address and, where the file router makes one, its second address', () => {
        for (const id of SETTING_PANEL_IDS) expect(SETTING_PANEL_URLS[id][0]).toBe(`admin/settings/${id}`);
        const second = SETTING_PANEL_IDS.flatMap((id) => SETTING_PANEL_URLS[id].slice(1));
        expect(second.sort()).toEqual(settingsFileUrls().sort());
    });

    it('keeps both addresses of a panel with the same owner, so hiding one never takes another page', () => {
        for (const id of SETTING_PANEL_IDS) {
            const owners = SETTING_PANEL_URLS[id].map((url) => {
                const path = url.split('/');
                return featureOfPath(path) ?? (isCorePath(path) ? 'core' : 'none');
            });
            expect(new Set(owners).size, id).toBe(1);
            expect(owners[0], id).not.toBe('none');
        }
    });

    describe('as shipped (empty starter)', () => {
        it('hides nothing, so every Arc CMS install looks as before', () => {
            expect(HIDDEN_SETTINGS.size).toBe(0);
            for (const url of SETTING_PANEL_IDS.flatMap((id) => SETTING_PANEL_URLS[id])) {
                expect(HIDDEN_SETTINGS_ROUTE.matcher!(segments(url), {} as never, {} as never), url).toBeNull();
                expect(isHiddenSettingRoute('/' + url)).toBe(false);
            }
        });

        it('lands /admin/settings on About', () => {
            expect(firstVisiblePanel()).toBe('about');
        });

        it('sits right after the feature-off route', () => {
            expect(routes[1]).toBe(HIDDEN_SETTINGS_ROUTE);
        });
    });

    describe('with panels hidden', () => {
        it('answers a hidden panel on both its addresses, and below them', () => {
            const matcher = hiddenSettingsMatcher(hide('search', 'localization'));
            for (const url of ['/admin/settings/search', '/admin/search/search-settings', '/admin/settings/localization', '/admin/localization/localization-settings', '/admin/settings/search/more']) {
                expect(match(matcher, url), url).toEqual({ consumed: segments(url) });
            }
        });

        it('leaves every other page alone, the Search page included', () => {
            const matcher = hiddenSettingsMatcher(hide('search'));
            for (const url of ['/admin/search', '/admin/search/anything', '/admin/settings', '/admin/settings/about', '/admin/settings/searching', '/search']) {
                expect(match(matcher, url), url).toBeNull();
            }
        });

        it('tells a link to a hidden panel, whatever its query', () => {
            expect(isHiddenSettingRoute('/admin/settings/email?tab=provider', hide('email'))).toBe(true);
            expect(isHiddenSettingRoute('/admin/settings/email#top', hide('email'))).toBe(true);
            expect(isHiddenSettingRoute('/admin/settings/sms', hide('email'))).toBe(false);
        });

        it('keeps the hub panels that are neither hidden nor off, in order', () => {
            const panels = [{ id: 'about' }, { id: 'search', feature: 'search' as const }, { id: 'sms', feature: 'sms' as const }, { id: 'misc' }];
            expect(visibleSettings(panels, hide('misc'), (f) => f !== 'sms').map((p) => p.id)).toEqual(['about', 'search']);
        });

        it('lands on the first panel left when About is hidden, and on none when all are', () => {
            expect(firstVisiblePanel(hide('about'), allOn)).toBe('localization');
            expect(firstVisiblePanel(hide(...SETTING_PANEL_IDS), allOn)).toBeUndefined();
        });

        it('skips a panel whose feature is off when it picks the landing', () => {
            const ids = SETTING_PANEL_IDS.filter((id) => id !== 'search');
            expect(firstVisiblePanel(hide(...ids), allOn)).toBe('search');
            expect(firstVisiblePanel(hide(...ids), (f) => f !== 'search')).toBeUndefined();
        });

        it('leaves out an id that is not a panel, and says so', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const hidden = hiddenSettings({ hide: ['search', 'nope' as SettingPanelId] });
            expect([...hidden]).toEqual(['search']);
            expect(error).toHaveBeenCalledWith(expect.stringContaining('"nope"'));
            error.mockRestore();
        });
    });
});
