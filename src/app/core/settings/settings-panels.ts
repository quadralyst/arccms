/**
 * The Settings hub's panels by id, every address each one answers on, and the panels
 * this app hides (CUSTOM_SETTINGS_CHANGES in src/custom/settings-changes.ts,
 * docs/app/admin-menu.html#hide-a-settings-panel).
 *
 * Hiding a panel takes it out of the hub, answers its addresses with the not-found
 * page and drops setup panel rows that point at it. It changes screens, not data:
 * the settings it holds keep their saved or default values, and the security rules
 * still let an admin write them. To turn a whole feature off, use
 * src/custom/features.ts instead.
 */
import { inject } from '@angular/core';
import { Router, type Route, type UrlMatcher, type UrlSegment, type UrlTree } from '@angular/router';
import { CUSTOM_SETTINGS_CHANGES } from '../../../custom/settings-changes';
import { isOn } from '../features/features';
import { featureOfPath } from '../features/feature-routes';
import type { FeatureId } from '../features/feature-registry';

/**
 * Each panel, in the order the hub lists them, with the addresses it answers on:
 * /admin/settings/<id>, and the file router's second address when the page file has
 * a default export. A second address is listed exactly: the search panel's sits
 * inside admin/search/, which is the Search page's own.
 */
export const SETTING_PANEL_URLS = {
    'about': ['admin/settings/about', 'admin/about/about-settings'],
    'localization': ['admin/settings/localization', 'admin/localization/localization-settings'],
    'misc': ['admin/settings/misc'],
    'message': ['admin/settings/message', 'admin/message/message'],
    'site-usage': ['admin/settings/site-usage', 'admin/site-usage/site-usage'],
    'discoverability': ['admin/settings/discoverability'],
    'user': ['admin/settings/user', 'admin/user-setting/user-setting'],
    'app-audience': ['admin/settings/app-audience'],
    'email': ['admin/settings/email', 'admin/email-setting/email-setting'],
    'sms': ['admin/settings/sms'],
    'automations': ['admin/settings/automations'],
    'payments': ['admin/settings/payments', 'admin/payments/payments-setting'],
    'analytics': ['admin/settings/analytics', 'admin/analytics-setting/analytics-setting'],
    'ai': ['admin/settings/ai'],
    'assistants': ['admin/settings/assistants'],
    'integrations': ['admin/settings/integrations', 'admin/integrations-setting/integrations-setting'],
    'search': ['admin/settings/search', 'admin/search/search-settings'],
} as const satisfies Record<string, readonly string[]>;

/** A Settings hub panel, by the id in its address: /admin/settings/<id>. */
export type SettingPanelId = keyof typeof SETTING_PANEL_URLS;

/** Every panel id, in the order the hub lists them. */
export const SETTING_PANEL_IDS = Object.keys(SETTING_PANEL_URLS) as SettingPanelId[];

/** The app's changes to the Settings hub (src/custom/settings-changes.ts). */
export interface SettingsChanges {
    /** Panels to take out of the hub, by id. Their addresses answer with the not-found page. */
    hide?: readonly SettingPanelId[];
}

/**
 * The panel ids an app's changes hide. An id that is not a panel is left out with a
 * console error naming it; the type check already refuses one written in the file.
 */
export function hiddenSettings(changes: SettingsChanges): ReadonlySet<SettingPanelId> {
    const hidden = new Set<SettingPanelId>();
    for (const id of changes.hide ?? []) {
        if (id in SETTING_PANEL_URLS) hidden.add(id);
        else console.error(`Settings panel "${id}" does not exist; it is left out (src/custom/settings-changes.ts).`);
    }
    return hidden;
}

/** The panels this app hides. */
export const HIDDEN_SETTINGS = hiddenSettings(CUSTOM_SETTINGS_CHANGES);

/** The URL path (segments, no query or fragment) of an address such as '/admin/settings/email?x=1'. */
function pathOf(url: string): string[] {
    return url.split(/[?#]/)[0].split('/').filter(Boolean);
}

/** The hidden panel an address belongs to, if any: one of its addresses, or below one. */
export function hiddenPanelOf(path: readonly string[], hidden: ReadonlySet<SettingPanelId> = HIDDEN_SETTINGS): SettingPanelId | undefined {
    const joined = path.join('/');
    for (const id of hidden) {
        if (SETTING_PANEL_URLS[id].some((url) => joined === url || joined.startsWith(url + '/'))) return id;
    }
    return undefined;
}

/** Whether a link such as '/admin/settings/email' goes to a hidden panel. */
export function isHiddenSettingRoute(route: string, hidden: ReadonlySet<SettingPanelId> = HIDDEN_SETTINGS): boolean {
    return hiddenPanelOf(pathOf(route), hidden) !== undefined;
}

/** The panels the hub shows: not hidden, and not in a feature that is off. Keeps their order. */
export function visibleSettings<T extends { id: string; feature?: FeatureId }>(
    panels: readonly T[],
    hidden: ReadonlySet<string> = HIDDEN_SETTINGS,
    on: (id: FeatureId) => boolean = isOn,
): T[] {
    return panels.filter((panel) => !hidden.has(panel.id) && (!panel.feature || on(panel.feature)));
}

/** The first panel the hub shows, where /admin/settings lands; none when every panel is hidden or off. */
export function firstVisiblePanel(
    hidden: ReadonlySet<SettingPanelId> = HIDDEN_SETTINGS,
    on: (id: FeatureId) => boolean = isOn,
): SettingPanelId | undefined {
    return visibleSettings(SETTING_PANEL_IDS.map((id) => ({ id, feature: featureOfPath(['admin', 'settings', id]) })), hidden, on)[0]?.id;
}

/** Where /admin/settings goes: its first panel, or the dashboard when it has none. */
export function settingsLanding(): UrlTree {
    const first = firstVisiblePanel();
    return inject(Router).createUrlTree(first ? ['/admin/settings', first] : ['/admin/dashboard']);
}

/** Matches every address of a hidden panel, consuming the whole URL. */
export function hiddenSettingsMatcher(hidden: ReadonlySet<SettingPanelId> = HIDDEN_SETTINGS): UrlMatcher {
    return (segments: UrlSegment[]) =>
        hiddenPanelOf(segments.map((s) => s.path), hidden) ? { consumed: segments } : null;
}

/** Near the top of the route table: a hidden panel answers with the not-found page. */
export const HIDDEN_SETTINGS_ROUTE: Route = {
    matcher: hiddenSettingsMatcher(),
    title: 'Page Not Found | Arc CMS',
    loadComponent: () => import('../../pages/not-found.page').then((m) => m.default),
};
