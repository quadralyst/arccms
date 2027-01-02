/**
 * The code files Arc CMS ships in the custom space (docs/app/custom-space.html), with
 * what each exports as shipped. An app fills them in; Arc CMS never edits them again.
 *
 * Read by:
 *   - the test setup (src/test/setup.ts, functions/src/__tests__/setup.ts): core specs
 *     see these shipped values, whatever an app puts in the files, so an app can run
 *     the whole suite. An app's own specs see its real files.
 *   - the docs checks (scripts/docs-checks.mjs): reference/config-keys.html lists these
 *     exports, and nothing else an app's custom code exports.
 *   - src/app/custom-space.spec.ts: in Arc CMS itself, the files are exactly these and
 *     export exactly these values, and every file of the custom space is still as
 *     SHIPPED_FILES records it.
 *
 * A new starter file is added here, and stubbed in the setup file of its side.
 */
import { createHash } from 'node:crypto';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Each starter file, from the repo root, and its exports as Arc CMS ships them. */
export const CUSTOM_STARTERS = [
    { file: 'src/custom/admin-languages.ts', exports: { CUSTOM_ADMIN_LANGUAGES: [] } },
    { file: 'src/custom/admin-routes.ts', exports: { CUSTOM_ADMIN_ROUTES: [] } },
    { file: 'src/custom/app-accounts.ts', exports: { CUSTOM_APP_ACCOUNTS: {} } },
    { file: 'src/custom/brand.ts', exports: { CUSTOM_BRAND: {} } },
    { file: 'src/custom/clock.ts', exports: { CUSTOM_CLOCK: {} } },
    { file: 'src/custom/features.ts', exports: { CUSTOM_FEATURES: {} } },
    { file: 'src/custom/home.ts', exports: { CUSTOM_HOME: {} } },
    { file: 'src/custom/integrations.ts', exports: { CUSTOM_INTEGRATIONS: [] } },
    { file: 'src/custom/languages.ts', exports: { MEMBER_LANGUAGES: [] } },
    // nav.ts shipped with CUSTOM_NAV_CHANGES before nav-changes.ts existed; core reads both.
    { file: 'src/custom/nav.ts', exports: { CUSTOM_NAV: [], CUSTOM_NAV_CHANGES: {} } },
    { file: 'src/custom/nav-changes.ts', exports: { CUSTOM_NAV_CHANGES: {} } },
    { file: 'src/custom/notices.ts', exports: { CUSTOM_NOTICES: {} } },
    { file: 'src/custom/own-account.ts', exports: { CUSTOM_OWN_ACCOUNT: {} } },
    { file: 'src/custom/pricing.ts', exports: { CUSTOM_PRICING: {} } },
    { file: 'src/custom/pwa.ts', exports: { CUSTOM_PWA: {} } },
    { file: 'src/custom/routes.ts', exports: { CUSTOM_ROUTES: [] } },
    { file: 'src/custom/settings-changes.ts', exports: { CUSTOM_SETTINGS_CHANGES: {} } },
    { file: 'src/custom/setup-items.ts', exports: { CUSTOM_SETUP_ITEMS: [] } },
    { file: 'src/custom/sign-in.ts', exports: { CUSTOM_SIGN_IN: {} } },
    { file: 'src/custom/sign-in-page.ts', exports: { CUSTOM_SIGN_IN_PAGE: {} } },
    { file: 'src/custom/sms-texts.ts', exports: { CUSTOM_SMS_TEXTS: [] } },
    { file: 'src/custom/user-dashboard.ts', exports: { CUSTOM_USER_DASHBOARD: null } },
    { file: 'src/custom/visit-details.ts', exports: { CUSTOM_VISIT_DETAILS: {} } },
    { file: 'functions/src/custom/accounts.ts', exports: { ACCOUNT_HOOKS: {} } },
    { file: 'functions/src/custom/index.ts', exports: {} },
    { file: 'functions/src/custom/search-sources.ts', exports: { SEARCH_COLLECTIONS: [], CUSTOM_SEARCH_SOURCES: [] } },
    { file: 'functions/src/custom/email-templates.ts', exports: { APP_EMAIL_TEMPLATES: [], ACCOUNT_EMAIL_LANGUAGES: {} } },
    { file: 'functions/src/custom/admin-emails.ts', exports: { ADMIN_EMAIL_HOOKS: {} } },
    { file: 'functions/src/custom/ai.ts', exports: { AI_PURPOSES: {} } },
    { file: 'functions/src/custom/fresh-code-purposes.ts', exports: { FRESH_CODE_PURPOSES: {} } },
    { file: 'functions/src/custom/mcp.ts', exports: { CUSTOM_MCP_INSTRUCTIONS: '', CUSTOM_MCP_TOOLS: [] } },
    { file: 'functions/src/custom/payments.ts', exports: { PAYMENT_HOOKS: {} } },
    { file: 'functions/src/custom/plans.ts', exports: { PLAN_HOOKS: {} } },
    { file: 'functions/src/custom/referrals.ts', exports: { REFERRAL_HOOKS: {} } },
    { file: 'functions/src/custom/tasks.ts', exports: { CUSTOM_TASKS: [] } },
];

/**
 * Every file Arc CMS ships in the custom space, from the repo root, with a hash of its
 * contents as shipped (shippedHash). The app owns these files: Arc CMS never changes
 * or deletes one again, comments included, so pulling an update never conflicts with
 * what the app wrote (docs/app/custom-space.html#why-updates-never-conflict). A new
 * plug point is a new file, shipped empty and added here; its examples go in the docs.
 */
export const SHIPPED_FILES = {
    'custom/README.md': 'b75fe696180b271e',
    // The app's version and build number (docs/app/version.html): 0.0.1, no build yet.
    // Arc CMS's own builds never count, so it stays as shipped here.
    'custom/package.json': '8e3b2836b7429a0f',
    'docs/custom/README.md': '155f5a1e1e588b44',
    'functions/src/custom/accounts.ts': 'ea52a2a201319665',
    'functions/src/custom/admin-emails.ts': '8b84834aa1c6ce4b',
    'functions/src/custom/ai.ts': '454e15a999fac573',
    'functions/src/custom/email-templates.ts': 'a15388a8c3cc73ec',
    'functions/src/custom/fresh-code-purposes.ts': 'e2fe83a3e121f985',
    'functions/src/custom/index.ts': 'bc37230ec1e6fa32',
    'functions/src/custom/mcp.ts': '7213ba5997cf3b00',
    'functions/src/custom/payments.ts': '04a936ba0d3523a1',
    'functions/src/custom/plans.ts': '459c46128985c4ce',
    'functions/src/custom/public-callables.txt': 'bd3f72e171f12f56',
    'functions/src/custom/referrals.ts': 'fdc9ec42a5fa75f6',
    'functions/src/custom/search-sources.ts': '74da7f252bd88529',
    'functions/src/custom/tasks.ts': 'f85645f72f973f77',
    'src/custom/README.md': '19d24bc0d239b2e1',
    'src/custom/admin-languages.ts': 'b4fcc0e1dd67e0d5',
    'src/custom/admin-routes.ts': '6aff666bfefdd201',
    'src/custom/app-accounts.ts': '98766b44091a8f0c',
    'src/custom/brand.ts': '1d20a8595c79ea1f',
    'src/custom/clock.ts': '1d143597b6347503',
    'src/custom/features.ts': '3de9e391c9514eb2',
    'src/custom/home.ts': 'bc67fe8100ed3a16',
    'src/custom/i18n/en.json': 'ca3d163bab055381',
    'src/custom/i18n/hi.json': 'ca3d163bab055381',
    'src/custom/integrations.ts': '826153bc31cb6ab9',
    'src/custom/languages.ts': 'be2ef3b018631e32',
    'src/custom/nav-changes.ts': 'ee4433ead8d6c0a9',
    'src/custom/nav.ts': 'ff6e1483758b4f0a',
    'src/custom/notices.ts': 'd6fa1f28f80af9ad',
    'src/custom/own-account.ts': '5abf856518df7999',
    'src/custom/pages/.gitkeep': 'e3b0c44298fc1c14',
    'src/custom/pricing.ts': '96fcbf1a6953629d',
    'src/custom/pwa.ts': 'a37b04ebdd546a00',
    'src/custom/routes.ts': 'bb7388f7df4aae16',
    'src/custom/settings-changes.ts': 'b670ba1150e51ffd',
    'src/custom/setup-items.ts': '4a4f7e8023ab3a70',
    'src/custom/sign-in.ts': '5f916ed4918bab96',
    'src/custom/sign-in-page.ts': '99a406ddce02d276',
    'src/custom/sms-texts.ts': 'd4fb1d8c840496e9',
    'src/custom/styles.css': '049c0e18bde8bd11',
    'src/custom/user-dashboard.ts': '3bc2d0bdeb9f01a4',
    'src/custom/visit-details.ts': 'ce60ed61b58ce9fe',
};

/** The hash SHIPPED_FILES records for a file's contents, the same on any line endings. */
export function shippedHash(text) {
    return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
}

const RULE = 'Arc CMS never changes a file it has shipped in the custom space: the app owns it, so a change conflicts with the app on its next update. Leave it as shipped; put a new plug point in a new file, shipped empty, and examples in the docs (docs/app/custom-space.html#why-updates-never-conflict).';

/**
 * What differs in the custom space from what Arc CMS shipped, one line per file:
 * a shipped file changed or deleted, or a new file not recorded yet. `files` maps
 * each file in the custom space now, from the repo root, to its contents. Empty when
 * everything is as shipped. Only Arc CMS itself checks this: in an app the files are
 * the app's to change.
 */
export function starterChanges(files, shipped = SHIPPED_FILES) {
    const problems = [];
    for (const [file, hash] of Object.entries(shipped)) {
        if (!(file in files)) problems.push(`${file} was deleted. ${RULE}`);
        else if (shippedHash(files[file]) !== hash) problems.push(`${file} changed from what Arc CMS shipped. ${RULE}`);
    }
    for (const file of Object.keys(files).filter((f) => !(f in shipped)).sort()) {
        problems.push(`${file} is new in the custom space. If it is a new starter file, ship it empty and record it in SHIPPED_FILES in scripts/custom-starters.mjs: '${file}': '${shippedHash(files[file])}',`);
    }
    return problems;
}

/** The folders whose specs are the app's own, from the repo root. */
export const APP_SPEC_FOLDERS = ['src/custom/', 'functions/src/custom/', 'custom/'];

/** Whether a spec file (an absolute path) is the app's own rather than Arc CMS's. */
export function isAppSpec(testPath, repoRoot = REPO_ROOT) {
    if (!testPath) return false;
    const path = relative(repoRoot, testPath).split('\\').join('/');
    return APP_SPEC_FOLDERS.some((folder) => path.startsWith(folder));
}

/** A fresh copy of a starter file's shipped exports, for a test to change freely. */
export function starterExports(file) {
    const starter = CUSTOM_STARTERS.find((s) => s.file === file);
    if (!starter) throw new Error(`${file} is not a custom starter file (scripts/custom-starters.mjs)`);
    return structuredClone(starter.exports);
}

/**
 * What a spec sees for a starter file: the shipped exports in a core spec, the real
 * file in an app's own spec. `actual` loads the real file.
 */
export function starterFor(file, testPath, actual) {
    return isAppSpec(testPath) ? actual() : starterExports(file);
}
