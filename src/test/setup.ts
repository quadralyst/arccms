/**
 * Vitest Setup File for Angular Testing
 * 
 * This file initializes the Angular testing environment for Vitest.
 */


import { ReadableStream } from 'stream/web';
(global as any).ReadableStream = ReadableStream;
import 'zone.js';
import 'zone.js/testing';

import { afterEach, beforeEach, expect, vi } from 'vitest';
import { InMemoryBroadcastChannel } from './in-memory-broadcast-channel';

// Node's BroadcastChannel reaches every worker thread and outlives a spec file's zone.js:
// each spec gets one that stays in its own file (see in-memory-broadcast-channel.ts).
// Set, not stubbed, so a spec's vi.unstubAllGlobals() never brings Node's back.
(globalThis as { BroadcastChannel: unknown }).BroadcastChannel = InMemoryBroadcastChannel;
afterEach(() => InMemoryBroadcastChannel.closeAll());

/**
 * Core specs test Arc CMS as it ships: each custom starter file reads as Arc CMS
 * ships it, empty (scripts/custom-starters.mjs), whatever an app built on it puts
 * there, so an app can still run the whole suite. Every feature is on, no member
 * language is added, no app route or menu item exists. An app's own specs
 * (src/custom, custom) see the real files. A spec about a particular choice mocks
 * the file itself, which wins over this.
 */
async function starter(file: string, actual: () => Promise<unknown>) {
    // @ts-expect-error: plain ESM script without type declarations
    const { starterFor } = await import('../../scripts/custom-starters.mjs');
    return starterFor(file, expect.getState().testPath, actual);
}
vi.mock('../custom/admin-languages', (actual) => starter('src/custom/admin-languages.ts', actual));
vi.mock('../custom/admin-routes', (actual) => starter('src/custom/admin-routes.ts', actual));
vi.mock('../custom/app-accounts', (actual) => starter('src/custom/app-accounts.ts', actual));
vi.mock('../custom/brand', (actual) => starter('src/custom/brand.ts', actual));
vi.mock('../custom/clock', (actual) => starter('src/custom/clock.ts', actual));
vi.mock('../custom/features', (actual) => starter('src/custom/features.ts', actual));
vi.mock('../custom/home', (actual) => starter('src/custom/home.ts', actual));
vi.mock('../custom/integrations', (actual) => starter('src/custom/integrations.ts', actual));
vi.mock('../custom/languages', (actual) => starter('src/custom/languages.ts', actual));
vi.mock('../custom/nav', (actual) => starter('src/custom/nav.ts', actual));
vi.mock('../custom/nav-changes', (actual) => starter('src/custom/nav-changes.ts', actual));
vi.mock('../custom/notices', (actual) => starter('src/custom/notices.ts', actual));
vi.mock('../custom/own-account', (actual) => starter('src/custom/own-account.ts', actual));
vi.mock('../custom/pricing', (actual) => starter('src/custom/pricing.ts', actual));
vi.mock('../custom/pwa', (actual) => starter('src/custom/pwa.ts', actual));
vi.mock('../custom/routes', (actual) => starter('src/custom/routes.ts', actual));
vi.mock('../custom/settings-changes', (actual) => starter('src/custom/settings-changes.ts', actual));
vi.mock('../custom/setup-items', (actual) => starter('src/custom/setup-items.ts', actual));
vi.mock('../custom/sign-in', (actual) => starter('src/custom/sign-in.ts', actual));
vi.mock('../custom/sign-in-page', (actual) => starter('src/custom/sign-in-page.ts', actual));
vi.mock('../custom/sms-texts', (actual) => starter('src/custom/sms-texts.ts', actual));
vi.mock('../custom/visit-details', (actual) => starter('src/custom/visit-details.ts', actual));
vi.mock('../custom/user-dashboard', (actual) => starter('src/custom/user-dashboard.ts', actual));
// The app's brand files (src/custom/logo.*, sign-in-image.*): none in a core spec, like a fresh install.
vi.mock('../app/core/brand/app-brand-files', async (actual) => {
    // @ts-expect-error: plain ESM script without type declarations
    const { isAppSpec } = await import('../../scripts/custom-starters.mjs');
    return isAppSpec(expect.getState().testPath) ? actual() : { APP_LOGO: '', SIGN_IN_IMAGE: '' };
});
import { getTestBed, TestBed } from '@angular/core/testing';
import {
    BrowserTestingModule,
    platformBrowserTesting,
} from '@angular/platform-browser/testing';
import { translocoTestingModule } from './transloco-test-providers';

// Initialize the Angular testing environment
getTestBed().initTestEnvironment(
    BrowserTestingModule,
    platformBrowserTesting()
);

/**
 * Transloco for every spec, without 150 specs having to ask for it.
 *
 * The admin UI reads its strings through Transloco (M6), so any spec that
 * renders an admin component needs the service present — including the many
 * that render it only incidentally, through <arc-page-header> or the side
 * navbar. `configureTestingModule` accumulates across calls, so this merges
 * with whatever the spec configures next; a spec needing a different language
 * just imports `translocoTestingModule({ lang })` itself, and the later
 * configuration wins.
 */
beforeEach(() => {
    TestBed.configureTestingModule({ imports: [translocoTestingModule()] });
});


/**
 * The icon assets, for every spec that renders an icon picker.
 *
 * `arc-icon-picker` fetches `/assets/icons/fa-index.json` on init, and it is
 * pulled in incidentally by the content-type pages the way Transloco is. In
 * jsdom that relative URL has no origin to resolve against, so each spec
 * logged an ERR_INVALID_URL and silently fell back to the offline list —
 * noise that also meant no spec ever exercised the index-backed path.
 *
 * A spec that wants different icons stubs `IconLibraryService` directly;
 * this only answers requests nothing else has claimed.
 */
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? '');

    if (url.startsWith('/assets/icons/fa-index.json')) {
        return Promise.resolve(new Response(JSON.stringify({
            version: 'test',
            icons: [
                { n: 'folder', l: 'Folder', s: ['solid', 'regular'], t: 'directory archive' },
                { n: 'file', l: 'File', s: ['solid', 'regular'], t: 'document page' },
                { n: 'magnifying-glass', l: 'Magnifying Glass', s: ['solid'], t: 'find zoom', a: 'search' },
                { n: 'github', l: 'GitHub', s: ['brands'], t: 'git code' },
            ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }

    if (url.startsWith('/assets/icons/fa-paths-')) {
        const style = url.slice('/assets/icons/fa-paths-'.length).replace('.json', '');
        return Promise.resolve(new Response(JSON.stringify({
            version: 'test',
            style,
            paths: {
                folder: ['0 0 512 512', 'M64 480H448'],
                file: ['0 0 384 512', 'M0 64C0 28.7'],
                'magnifying-glass': ['0 0 512 512', 'M416 208c0 45.9'],
                github: ['0 0 496 512', 'M165.9 397.4c0 2'],
            },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }

    return realFetch(input, init);
}) as typeof fetch;
