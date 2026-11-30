/**
 * Dark mode's rules (specs/usernames-terms-dark-spec.md, D-D1 to D-D4; docs/features/dark-mode.html),
 * plain TypeScript with no imports so the start script vite.config.ts writes into
 * index.html says the same thing before the app loads.
 *
 * With the `dark-mode` feature on, each person chooses Light, Dark or Same as device on
 * their profile. The page then carries `data-bs-theme` (Bootstrap's own switch) and
 * `data-arc-theme` on `<html>`, and `color-scheme`, so form controls and scroll bars
 * follow too. With the feature off nothing is set: the site stays light.
 */

/** What a person chooses. */
export type Appearance = 'system' | 'light' | 'dark';

/** What the page shows. */
export type Theme = 'light' | 'dark';

export const APPEARANCES: readonly Appearance[] = ['system', 'light', 'dark'];

/** Where this browser keeps the choice, read before the app loads (THEME_START_SCRIPT). */
export const APPEARANCE_KEY = 'arc-appearance';

/** A stored value read as a choice; anything else is the device's. */
export function readAppearance(value: unknown): Appearance {
    return value === 'light' || value === 'dark' ? value : 'system';
}

/** The theme a choice shows, given whether the device asks for dark. */
export function themeFor(appearance: Appearance, deviceDark: boolean): Theme {
    if (appearance === 'system') return deviceDark ? 'dark' : 'light';
    return appearance;
}

/**
 * The script vite.config.ts puts in index.html's head while dark mode is on: the choice
 * this browser kept, applied before the first paint, so a dark page never flashes white.
 */
export const THEME_START_SCRIPT =
    `try{var a=localStorage.getItem('${APPEARANCE_KEY}');` +
    `var d=a==='dark'||(a!=='light'&&window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches);` +
    `var t=d?'dark':'light',e=document.documentElement;` +
    `e.setAttribute('data-bs-theme',t);e.setAttribute('data-arc-theme',t);e.style.colorScheme=t;}catch(x){}`;
