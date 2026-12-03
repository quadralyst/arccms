/**
 * The app's changes to the admin Settings hub: panels to hide, by id. A hidden panel
 * leaves the hub and its address shows the not-found page. How, with the panel ids:
 * docs/app/admin-menu.html#hide-a-settings-panel. To turn a whole feature off, use
 * features.ts instead. Arc CMS ships this empty and never edits it again.
 */
import type { SettingsChanges } from '../app/core/settings/settings-panels';

export const CUSTOM_SETTINGS_CHANGES: SettingsChanges = {};
