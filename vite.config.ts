/// <reference types="vitest" />

import { defineConfig, type Plugin } from 'vite';
import analog from '@analogjs/platform';
import { dirname, resolve } from 'path';
import { existsSync } from 'node:fs';
import { VitePWA } from 'vite-plugin-pwa';
import { minimal2023Preset } from '@vite-pwa/assets-generator/config';
import { appleIconAsset, resolvePwaConfig, resolvePwaIcon } from './src/app/core/pwa/pwa-config';
import { CUSTOM_PWA } from './src/custom/pwa';
import { resolveFeatures } from './src/app/core/features/feature-registry';
import { resolveAdminLanguages } from './src/app/core/i18n/admin-languages';
import { CUSTOM_ADMIN_LANGUAGES } from './src/custom/admin-languages';
import { CUSTOM_FEATURES } from './src/custom/features';
import { THEME_START_SCRIPT } from './src/app/core/theme/theme';
import { resolveFixedSignIn, resolveNewAccounts, resolvePinStrength, resolveSignInStrength } from './src/shared/utils/sign-in-strength';
import { CUSTOM_SIGN_IN } from './src/custom/sign-in';
import { resolveOwnAccount } from './src/shared/utils/own-account';
import { CUSTOM_OWN_ACCOUNT } from './src/custom/own-account';
import { resolveSmsTexts } from './src/shared/utils/sms-texts';
import { CUSTOM_SMS_TEXTS } from './src/custom/sms-texts';
import { resolveClock } from './src/app/core/time/clock-config';
import { CUSTOM_CLOCK } from './src/custom/clock';
import { resolveVisitDetailsLock } from './src/app/core/visit/visit-scope';
import { CUSTOM_VISIT_DETAILS } from './src/custom/visit-details';
import { CUSTOM_BRAND } from './src/custom/brand';
import { noticeProblems } from './src/shared/utils/notice-text';
import { CUSTOM_NOTICES } from './src/custom/notices';
import { appTitle } from './scripts/vite-app-title';
import { languageRouteCheck } from './scripts/vite-language-routes';
import { oneBuildAtATime } from './scripts/vite-build-order';
import { arcSite } from './scripts/vite-arc-site';
import { signInSheet } from './scripts/vite-sign-in-sheet';
import { ENVIRONMENT_FILE, defaultEnvironment, environmentFor, environmentSwap, projectLine } from './scripts/arc-environment.mjs';
import { routeCode } from './scripts/vite-route-code';
import { pwaWorkbox } from './scripts/pwa-workbox';
import { makeTabIcon, tabIcon } from './scripts/vite-tab-icon';
import { appVersion } from './scripts/arc-version.mjs';
import { vendorScripts } from './scripts/vite-vendor-scripts';

// The app's features (src/custom/features.ts, specs/feature-flags-spec.md). Resolved
// here so a typo or a missing need stops `npm run dev` and `npm run build` at once.
const features = resolveFeatures(CUSTOM_FEATURES);
// The same for the password and PIN strength and the sign-in choices (src/custom/sign-in.ts): a wrong value stops here.
resolveSignInStrength(CUSTOM_SIGN_IN);
resolvePinStrength(CUSTOM_SIGN_IN);
resolveFixedSignIn(CUSTOM_SIGN_IN);
resolveNewAccounts(CUSTOM_SIGN_IN);
// The same for what a person may do to their own account (src/custom/own-account.ts).
resolveOwnAccount(CUSTOM_OWN_ACCOUNT);
// The same for the app's own text messages (src/custom/sms-texts.ts).
resolveSmsTexts(CUSTOM_SMS_TEXTS);
// The same for the clock's skew threshold (src/custom/clock.ts).
resolveClock(CUSTOM_CLOCK);
// The same for the app's lock on the visit details scope (src/custom/visit-details.ts).
resolveVisitDetailsLock(CUSTOM_VISIT_DETAILS);
// The same for the admin languages the app keeps (src/custom/admin-languages.ts).
resolveAdminLanguages(CUSTOM_ADMIN_LANGUAGES);
// The same for the app's sign-up and contact notices (src/custom/notices.ts): a link that
// goes nowhere allowed or an unknown placeholder stops here, before a visitor sees it.
const noticeErrors = noticeProblems(CUSTOM_NOTICES);
if (noticeErrors.length) throw new Error(`The app's notices need fixing (docs/app/sign-up-notice.html):\n  ${noticeErrors.join('\n  ')}`);
// The app's version and build number (custom/package.json, docs/app/version.html): a version
// or label that is not right stops here too. The site reads it as APP_VERSION.
const builtVersion = appVersion();

// The install's PWA settings (src/custom/pwa.ts over the core defaults, docs/features/pwa.html),
// on when the features ask for it.
const pwa = resolvePwaConfig(CUSTOM_PWA, features.has('pwa'));
const pwaIcon = resolvePwaIcon(CUSTOM_PWA, (path) => existsSync(resolve(path)));
// Which code files the service worker stores up front (src/custom/pwa.ts routeCode,
// specs/app-route-code-spec.md): with 'visited', the default, what every page starts with.
const storedCode = routeCode(pwa.routeCode);

// The Firebase project this build talks to (specs/app-project-settings-spec.md): with
// ARC_PROJECT=<alias or id>, that project's web settings (npm run deploy sets it to the
// project it deploys to); without it, the `default` alias's when arc:configure wrote its
// firebase-web.<id>.ts, else the environment file (environment.prod.ts in a production
// build unless USE_DEV_ENV=true). The environment files ship with no project, so a copy
// that has not been set up stops here with what to run (scripts/arc-environment.mjs).
const arcProject = process.env['ARC_PROJECT'];
let projectLogged = false;
function projectEnvironmentFor(mode: string) {
  const found = arcProject
    ? environmentFor(arcProject)
    : defaultEnvironment({ production: mode === 'production' && process.env['USE_DEV_ENV'] !== 'true' });
  if (!projectLogged) console.log(projectLine(found));
  projectLogged = true;
  return found;
}

// Nitro's own, set before Nitro does it from inside the dev server (releaseClosedServer).
(globalThis as { defineNitroConfig?: (config: unknown) => unknown }).defineNitroConfig ??= (config) => config;

/**
 * Limit plugins to the browser (client) build. Analog builds the browser and the
 * server bundles with the same plugin instances, and the PWA plugin keeps the last
 * config it is given: the server one, so it wrote no service worker. Here it never
 * sees the server config.
 */
function clientOnly(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => {
    const hook = plugin.configResolved;
    const handler = typeof hook === 'function' ? hook : hook?.handler;
    return {
      ...plugin,
      applyToEnvironment: (env) => env.name === 'client',
      ...(handler && {
        configResolved(config) {
          if (!config.build.ssr) return handler.call(this, config);
        },
      }),
    };
  });
}

/**
 * Dark mode (docs/features/dark-mode.html): the look this browser kept, set on <html> before the
 * first paint, so a dark page never flashes white while the app loads. Only while the
 * `dark-mode` feature is on; without it the page stays light and nothing is added.
 */
function themeStart(): Plugin {
  return {
    name: 'arc-theme-start',
    transformIndexHtml: () =>
      features.has('dark-mode') ? [{ tag: 'script', children: THEME_START_SCRIPT, injectTo: 'head-prepend' }] : [],
  };
}

/** The iPhone home screen icon and name (other browsers read the manifest). */
function appleLinks(): Plugin {
  return {
    name: 'arc-pwa-apple-links',
    apply: 'build',
    applyToEnvironment: (env) => env.name === 'client',
    transformIndexHtml: () =>
      pwa.enabled
        ? [
            { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon-180x180.png' }, injectTo: 'head' },
            { tag: 'meta', attrs: { name: 'apple-mobile-web-app-title', content: pwa.shortName }, injectTo: 'head' },
          ]
        : [],
  };
}

/**
 * Let go of a dev server when Vite closes it. Every change to this file or to
 * anything it imports (such as src/custom/features.ts) restarts the dev server,
 * and upstream bugs kept each old one in memory, Angular compiler and all
 * (about 500 MB), until `npm run dev` ran out of memory after a few restarts:
 * - Analog starts a Nitro (the API server: a file watcher and a worker thread) in
 *   `configureServer` and never closes it. The hook hands over each Nitro as it is
 *   built, and it is closed with the server that started it.
 * - Vite gives the new server the old server's environments and keeps them for
 *   good, and through their plugins every server before. The list is emptied.
 * - exsolve (Nitro's module resolver) keeps failed lookups as errors in a global
 *   cache, and an error's stack holds the functions of the server that made it.
 *   Those are dropped; a later lookup just tries again.
 * - Nitro sets a global `defineNitroConfig` once, from inside the first server's
 *   setup, which it then holds. It is set first, at the top of this file.
 */
function releaseClosedServer() {
  let nitro: { close(): Promise<void> } | undefined;
  const plugin: Plugin = {
    name: 'arc-release-closed-server',
    apply: 'serve',
    configureServer(server) {
      const environments: Record<string, unknown> = server.environments;
      server.httpServer?.once('close', () => {
        nitro?.close().catch((error) => server.config.logger.error(`Closing the API server failed: ${error}`));
        nitro = undefined;
        for (const name of Object.keys(environments)) delete environments[name];
        const resolved = (globalThis as { __EXSOLVE_CACHE__?: Map<string, unknown> }).__EXSOLVE_CACHE__;
        resolved?.forEach((value, key) => value instanceof Error && resolved.delete(key));
      });
    },
  };
  return {
    plugin,
    nitroHooks: {
      'build:before': (built: { close(): Promise<void> }) => {
        nitro = built;
      },
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(async ({ mode }) => {
  const projectEnvironment = projectEnvironmentFor(mode);
  const release = releaseClosedServer();
  // The tab's icon, made from the app's icon when it has one (scripts/vite-tab-icon.ts).
  const tab = await makeTabIcon(pwaIcon);
  return {
    build: {
      target: ['es2020'],
    },
    define: {
      // APP_VERSION (src/app/core/version/app-version.ts), fixed for this build.
      __ARC_APP_VERSION__: JSON.stringify(builtVersion),
    },
    server: {
      /**
       * Honour an assigned port.
       *
       * Vite otherwise hardcodes 5173 and silently increments when that is
       * taken, which leaves a supervising process watching a port nothing is
       * listening on. Reading PORT lets a second dev server be started
       * alongside a running one. Unset falls back to Vite's own default.
       */
      port: process.env['PORT'] ? Number(process.env['PORT']) : undefined,
    },
    resolve: {
      mainFields: ['module'],
    },
    plugins: [
      // The environment file every import of src/environments/environment.ts gets: the
      // project's (projectEnvironmentFor above); environment.ts itself needs no swap.
      environmentSwap(resolve(projectEnvironment.file) === resolve(ENVIRONMENT_FILE) ? null : projectEnvironment.file),
      // Frees a closed dev server (see releaseClosedServer).
      release.plugin,
      // The public website: core's public/ with the app's src/custom/site/ laid over it,
      // served from .arc-build/public, and the header, footer and manifest for the app
      // (scripts/arc-site.mjs, docs/website/overview.html).
      // With the tab icon's files at the root when the app has an icon.
      arcSite({ notices: CUSTOM_NOTICES, extra: tab?.files }),
      // The tab's icon in index.html: the app's when it has one, else /favicon.ico (docs/features/pwa.html#tab-icon).
      tabIcon(tab, pwaIcon),
      // PWA (docs/features/pwa.html): manifest, icons and service worker, only when the install turns it on.
      // Browser build only: Analog also builds the server bundle with these plugins,
      // and the PWA plugin skips the service worker when it last saw a server build.
      appleLinks(),
      // The kept light or dark look before the first paint, while dark mode is on.
      themeStart(),
      // The tab's text before the app starts: the app's name, never Arc CMS's (withAppTitle).
      appTitle(CUSTOM_BRAND.name),
      // Asks for the sign-in page's stylesheet as /signup opens (scripts/vite-sign-in-sheet.ts).
      signInSheet(),
      // Bootstrap's script, served with the app rather than from a CDN (scripts/vite-vendor-scripts.ts).
      vendorScripts(),
      // Warns when an app page's address is also a language code, such as /de (docs/features/languages.html).
      languageRouteCheck(),
      ...(pwa.enabled ? [storedCode.recorder] : []),
      ...clientOnly(VitePWA({
        disable: !pwa.enabled,
        // Never swap versions under someone: the update bar asks first (PwaService).
        registerType: 'prompt',
        injectRegister: false,
        manifest: {
          id: '/',
          name: pwa.name,
          short_name: pwa.shortName,
          description: pwa.description,
          theme_color: pwa.themeColor,
          background_color: pwa.backgroundColor,
          display: 'standalone',
          start_url: pwa.startUrl,
          scope: '/',
        },
        // Every icon size (Android, maskable, iPhone) made from one image.
        pwaAssets: {
          disabled: !pwa.enabled,
          image: pwaIcon,
          // The home screen icons only: the tab icon is made by tabIcon() above, PWA or not.
          // appleIcon: 'fill' in src/custom/pwa.ts makes the iPhone icon fill its square (no white tile).
          preset: {
            ...minimal2023Preset,
            transparent: { ...minimal2023Preset.transparent, favicons: [] },
            apple: { ...minimal2023Preset.apple, ...appleIconAsset(pwa) },
          },
          overrideManifestIcons: true,
          // Its head links name the source image, which is not published; appleLinks() adds the one needed.
          includeHtmlHeadLinks: false,
          injectThemeColor: true,
          // The icon lives outside public/; write the generated icons to the site root.
          integration: { publicDir: resolve(dirname(pwaIcon)), outDir: resolve('dist/client') },
        },
        // What the service worker stores and how it answers (scripts/pwa-workbox.ts).
        workbox: pwaWorkbox({
          transform: storedCode.transform,
          navigationTimeoutSeconds: pwa.navigationTimeoutSeconds,
        }),
      })),
      // Only the browser bundle is built (ssr is off below). If server rendering is
      // ever turned back on, the browser and server bundles are built one after the
      // other, not at once, which needs less memory (scripts/vite-build-order.ts).
      ...oneBuildAtATime(analog({
        // The app's own file-based pages (docs/app/custom-space.html), next to src/app/pages.
        additionalPagesDirs: ['/src/custom/pages'],
        // No server rendering and nothing prerendered: the home page is published by
        // the functions as static /index.html and /{lang}/index.html
        // (specs/own-website-spec.md, W4), and every other route is the SPA
        // fallback, __shell.html, copied from dist/client/index.html by the
        // post-build step (package.json "build"; firebase.json rewrites serve it).
        // One browser bundle makes the build faster and lighter.
        ssr: false,
        // No Cloud Functions server bundle, which firebase.json never deploys.
        static: true,
        prerender: {
          routes: [],
        },
        nitro: {
          hooks: release.nitroHooks,
          preset: 'firebase',
          firebase: {
            gen: 2,
            nodeVersion: '22',
            serverFunctionName: 'server',
          },
          externals: {
            inline: [],
            external: ['firebase-admin/app', 'firebase-admin/firestore'],
          },
        },
      })),
    ],
  };
});
