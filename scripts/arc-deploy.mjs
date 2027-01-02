#!/usr/bin/env node
/**
 * `firebase deploy` for this install (specs/coexistence-spec.md, CO-D14, CO3.2).
 *
 * With no arguments it runs the guided deploy (arc-deploy-menu.mjs, docs/operations/deploy.html).
 * With --help, -h or help it prints the options and deploys nothing (asksForHelp).
 * Otherwise it passes every argument through to `firebase deploy`, and:
 *
 * - picks the project the way the Firebase CLI does (--project, else the one
 *   chosen with `firebase use`, else the `default` alias), and always passes it
 *   to the CLI. It used to take the `default` alias whenever --project was
 *   missing while the CLI deployed to the `firebase use` project, so after
 *   `firebase use production` the production project was deployed with the dev
 *   project's config: its database id, its rules targets (review O4);
 * - adds `--config firebase.<projectId>.json` when `npm run arc:configure`
 *   generated one for the target project, so a project set up with a named
 *   database, its own bucket or its own hosting site deploys those. Without that
 *   file this is plain `firebase deploy` against firebase.json. The file is first
 *   rebuilt from firebase.json and arccms.config.json (refreshFirebaseConfig), so a
 *   change to firebase.json reaches it: it used to keep what firebase.json said when
 *   arc:configure last ran, and a new Hosting header never went live (2026-10-24);
 * - builds the functions (`tsc`) before a deploy that includes them. The CLI
 *   uploads functions/lib as it is, so without this a deploy ships the last
 *   build and new functions are silently missing (found 2026-09-24);
 * - retries the functions the CLI started creating or updating but never
 *   reported success for. A deploy of many functions hits Google's per-minute
 *   limit on changes (HTTP 429), and the CLI gives up on a few after its own
 *   retries (found 2026-09-28). The wrapper waits for the limit to reset and
 *   deploys just those, up to RETRY_ROUNDS times. On a project's first deploy the
 *   second-generation triggers fail until Google has set up Eventarc, which takes
 *   minutes, so then it waits FIRST_DEPLOY_WAIT_MS instead (found 2026-10-07). When
 *   Cloud Run's CPU quota refused them (a project held to 20 vCPU per region), the
 *   retries go QUOTA_BATCH_SIZE at a time, and the functions with more memory last,
 *   one at a time (retryUnconfirmed, found 2026-12-04);
 * - deploys the website after functions that did not all deploy only when every one
 *   left is an update of a function that already exists (websiteDespiteFunctions);
 * - fails a functions deploy in which a function still never reported success
 *   after that. The CLI can exit 0 after a rate limit quietly skipped an
 *   update, leaving the old code live (found 2026-09-24);
 * - before a deploy of the whole functions codebase, lists the deployed functions
 *   the build no longer has (a feature turned off in src/custom/features.ts, a
 *   search collection removed) and asks once before letting Firebase delete them;
 *   off a terminal it needs --yes, and stops rather than delete unasked. A
 *   targeted deploy (functions:arccms:arccms.<name>) never deletes anything
 *   (specs/feature-flags-spec.md, section 7);
 * - before a deploy that includes functions, checks that they run next to the
 *   database (scripts/arc-region.mjs): with none deployed yet they go where the
 *   database is; deployed elsewhere, it warns and deploys anyway;
 * - before a deploy that includes functions, sets the cleanup policy of their
 *   container images (scripts/arc-artifact-cleanup.mjs), so the Firebase CLI never
 *   stops at its own question about it; on a first deploy, as soon as the deploy
 *   creates the image repository;
 * - before a deploy that includes functions with the sms feature, checks once per
 *   project that phone sign-in can sign people in (scripts/arc-sign-in-setup.mjs),
 *   and on a terminal offers to set it up; never stops the deploy;
 * - after a deploy that included functions, checks that the callables it created
 *   can be called from a browser, and grants the public access Firebase should
 *   have given to any that cannot (scripts/arc-callable-access.mjs). A callable
 *   whose creation timed out is left without it, and every browser call then fails
 *   with 403 (found 2026-09-23; 59 of 81 on a new project, 2026-12-04). It checks
 *   every callable on a project's first functions deploy, after retries, and with
 *   --probe; --no-probe skips it;
 * - deploys the website without a gap (scripts/arc-hosting-release.mjs): the
 *   build goes to a preview channel first, then one live release holds the build
 *   and the pages the functions published, so the home page and content pages
 *   never drop to the browser app between the deploy and the republish. Every
 *   other target goes through `firebase deploy` as before (`--except hosting`).
 *   When that fails, the website is not deployed, and the deploy says so;
 * - puts the app's own redirects (src/custom/site/redirects.json, scripts/arc-redirects.mjs)
 *   first in the Hosting config of that channel deploy, whichever config the project
 *   uses (firebase.<projectId>.json or firebase.json): the live release copies the
 *   channel's config, so they go live with the build. The app's own headers
 *   (src/custom/site/headers.json, scripts/arc-headers.mjs) go in the same way. A bad
 *   redirects or headers file stops the deploy before anything is built;
 * - for a project marked production (arc:configure --production=yes), needs
 *   --confirm-production=<its project id>, or on a terminal the id typed back;
 *   off a terminal without it, nothing is deployed (productionGuard).
 *
 * With --changed it deploys only what changed since the project's last recorded deploy
 * (runChanged, scripts/arc-deploy-changes.mjs): --plan lists it and deploys nothing, and
 * --since <commit> compares with that commit instead of the record.
 *
 *   node scripts/arc-deploy.mjs --only functions --project default
 *   node scripts/arc-deploy.mjs --changed --project staging --plan
 */
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    DEFAULT_DATABASE_ID, ROOT, configForProject, isMarkedProduction, readArcInstallConfig, readFirebaseAliases, resolveProjectId,
} from './arc-install-config.mjs';
import { deployedParts, readState, recordDeploy, writeState } from './arc-deploy-state.mjs';
import { builtArccms, callableNames, isCloudFunction, largerFunctionIds, triggerIds } from './arc-built-functions.mjs';
import { accessProblem, callablesToCheck, checkAndGrant, targetNames } from './arc-callable-access.mjs';
import {
    HOSTING_OFF, main as configure, normalizeConfig, refreshFirebaseConfig, sharesDefaultBucket, updateFunctionsEnv,
} from './arc-configure.mjs';
import {
    PART_TARGETS, buildAndReadFunctions, changedFilesSince, changedPlan, deployRecord, deployableNames, isAncestor, localHashes, planText,
    readFunctionsGraph, uncommittedFiles,
} from './arc-deploy-changes.mjs';
import { checkSignInSetup, smsBuilt } from './arc-sign-in-setup.mjs';
import {
    applyPolicy, cleanupSetting, cliFoundNoPolicy, ensureCleanupPolicy, forgetPolicy, reportPolicy, watchForRepository,
} from './arc-artifact-cleanup.mjs';
import { enabledFeatures, usernameChoice } from './arc-features.mjs';
import { channelDeployArgs, hostingSiteOf, releaseWebsite, withoutHosting } from './arc-hosting-release.mjs';
import { APP_REDIRECTS, readAppRedirects, writeWebsiteConfig } from './arc-redirects.mjs';
import { APP_HEADERS, readAppHeaders } from './arc-headers.mjs';
import { mcpOn, withMcpRoutes } from './arc-mcp-routes.mjs';
import {
    DEFAULT_FUNCTIONS_REGION, countArccms, databaseLocation, lookupDatabaseLocation, regionDecision, regionWarning,
} from './arc-region.mjs';

/** Retry rounds for functions that never reported success, and the wait before each. */
export const RETRY_ROUNDS = 2;
/** How many times one run deletes trigger stubs and runs again (httpsStubs). */
export const STUB_ROUNDS = 3;
export const RETRY_WAIT_MS = 65_000;
/** The wait before a retry while Google sets up Eventarc for a project's first triggers. */
export const FIRST_DEPLOY_WAIT_MS = 300_000;
/**
 * After Cloud Run's CPU quota refused functions (cpuQuotaExceeded): how many a retry
 * deploys at once, and the pause between those batches. Ten light functions start about
 * 1.7 vCPU of test instances, well inside a project held to 20 vCPU per region.
 */
export const QUOTA_BATCH_SIZE = 10;
export const QUOTA_BATCH_WAIT_MS = 30_000;

/** The generated Firebase CLI config for a project. */
export function generatedConfigPath(projectId) {
    return resolve(ROOT, `firebase.${projectId}.json`);
}

/**
 * Whether the arguments ask for the options instead of a deploy. Checked before anything
 * else: --help used to go on to a plain deploy, which builds and deploys everything.
 */
export function asksForHelp(args) {
    return args[0] === 'help' || args.some((a) => a === '--help' || a === '-h');
}

/** The options of `npm run deploy`, for --help and for the guided deploy off a terminal. */
export function deployOptions() {
    return [
        '  npm run deploy                                                     asks what to deploy (in a terminal)',
        '  npm run deploy -- --only functions:arccms --project default        every function',
        '  npm run deploy -- --only functions:arccms:arccms.<name> --project default   one function',
        '  npm run deploy -- --only firestore --project default               database rules and indexes',
        '  npm run deploy -- --only storage --project default                 storage rules',
        '  npm run deploy -- --only hosting --project default                 the website',
        '  npm run deploy -- --changed --project default                     only what changed since the last deploy (--plan to list it)',
        'Without --only or --changed, any other option deploys everything.',
        'The callables a deploy creates are checked afterwards; add --probe to check every one.',
        'A project marked production also needs --confirm-production=<project id>.',
        'Every option: docs/operations/deploy.html',
    ].join('\n');
}

/** The `--project` / `-P` value in firebase arguments, or '' when absent. */
export function projectArg(args) {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg.startsWith('--project=')) return arg.slice('--project='.length);
        if ((arg === '--project' || arg === '-P') && args[i + 1]) return args[i + 1];
    }
    return '';
}

/** Whether a deploy names this target (hosting, storage) in --only; a plain deploy names none. */
export function namesTarget(args, target) {
    const i = args.findIndex((a) => a === '--only' || a.startsWith('--only='));
    if (i === -1) return false;
    const only = args[i].startsWith('--only=') ? args[i].slice('--only='.length) : args[i + 1] || '';
    return only.split(',').some((t) => t.trim().split(':')[0] === target);
}

/** Whether a deploy names hosting in --only (a plain deploy has no hosting target to check). */
export function namesHosting(args) {
    return namesTarget(args, 'hosting');
}

/** Whether a deploy with these arguments deploys functions. */
export function deploysFunctions(args) {
    const i = args.findIndex((a) => a === '--only' || a.startsWith('--only='));
    if (i === -1) return true;
    const only = args[i].startsWith('--only=') ? args[i].slice('--only='.length) : args[i + 1] || '';
    return only.split(',').some((target) => target.trim().startsWith('functions'));
}

/**
 * Whether a deploy covers a whole functions codebase: no --only, or
 * `functions` / `functions:<codebase>`. Only then does the Firebase CLI delete
 * the deployed functions the build no longer has.
 */
export function deploysWholeFunctions(args) {
    const i = args.findIndex((a) => a === '--only' || a.startsWith('--only='));
    if (i === -1) return true;
    const only = args[i].startsWith('--only=') ? args[i].slice('--only='.length) : args[i + 1] || '';
    return only.split(',').map((t) => t.trim()).some((t) => t === 'functions' || /^functions:[\w-]+$/.test(t));
}

/** The deployed ids (`arccms-<name>`) of the functions in a build, nested groups joined with `-`. */
export function functionIds(group, prefix = 'arccms-') {
    return Object.entries(group ?? {}).flatMap(([key, value]) => {
        if (isCloudFunction(value)) return [prefix + key];
        if (value && typeof value === 'object' && !Array.isArray(value)) return functionIds(value, `${prefix}${key}-`);
        return [];
    });
}

/** Whether a deployed function is one of Arc CMS's (the arccms codebase). */
export function inArccms(fn) {
    return (fn.codebase || fn.labels?.['firebase-functions-codebase']) === 'arccms';
}

/** Deployed functions of the arccms codebase that the build does not have. */
export function removedDeployed(deployed, builtIds) {
    const built = new Set(builtIds);
    return deployed
        .filter((fn) => inArccms(fn) && !built.has(fn.id))
        .sort((a, b) => a.id.localeCompare(b.id));
}

/** The same, by id. */
export function removedFunctions(deployed, builtIds) {
    return removedDeployed(deployed, builtIds).map((fn) => fn.id);
}

/**
 * Whether every error a deploy reported was a functions error. The CLI prints
 * `Error: There was an error deploying functions:` for those; a rules or hosting
 * failure prints its own `Error:` line, which a functions retry cannot fix.
 */
export function onlyFunctionErrors(output) {
    const errors = output.replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((line) => /^Error:/.test(line));
    return errors.length > 0 && errors.every((line) => /deploying functions/.test(line));
}

/** Confirmed deletions, by region, as `firebase functions:delete` takes them. */
export function deletesByRegion(fns) {
    const byRegion = {};
    for (const fn of fns) (byRegion[fn.region] ??= []).push(fn.id);
    return byRegion;
}

/**
 * Whether the listed deletions may go ahead: --yes or an explicit --force says
 * so, a terminal asks once, and anything else stops the deploy.
 */
export async function confirmDeletes(removed, args, { isTTY = !!process.stdin.isTTY, ask } = {}) {
    if (!removed.length) return { proceed: true, force: false };
    console.log(`\nThis deploy deletes ${removed.length} function(s) the build no longer has: a feature turned off in `
        + `src/custom/features.ts, a search collection removed, or code renamed.\n  ${removed.join('\n  ')}`);
    if (args.includes('--yes') || args.includes('--force')) return { proceed: true, force: true };
    if (!isTTY) {
        console.error('\nNot deleting without a yes. Run again with --yes to delete them, or deploy only the functions '
            + 'you changed (--only functions:arccms:arccms.<name>), which deletes nothing. Nothing was deployed.');
        return { proceed: false, force: false };
    }
    const answer = await (ask ?? askOnce)('Delete them? [y/N] ');
    if (/^y(es)?$/i.test(answer.trim())) return { proceed: true, force: true };
    console.log('Nothing was deployed.');
    return { proceed: false, force: false };
}

/**
 * Functions the CLI refused to turn from HTTPS into a trigger. A trigger whose create
 * failed (Eventarc not ready, a quota) is left behind as an HTTPS stub, and every later
 * deploy then stops on it (found 2026-12-04). The CLI checks this before it changes
 * anything, so after deleting them the same deploy can simply run again.
 */
export function httpsStubs(output) {
    const stubs = new Map();
    for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
        // Only the arccms codebase: a stub of another app sharing the project is never ours to delete.
        const found = /\[arccms:([\w-]+)\(([\w-]+)\)\] Changing from an HTTPS function to .+ function is not allowed/.exec(line);
        if (found) stubs.set(found[1], { id: found[1], region: found[2] });
    }
    return [...stubs.values()];
}

/**
 * Every stub in the project, not only the one the CLI named: it stops on the first, and a
 * failed first deploy (Eventarc not ready) leaves one for every trigger. A stub is an
 * Arc CMS function deployed as HTTPS whose build is a trigger.
 */
export function stubsInProject(deployed, triggers) {
    const isTrigger = new Set(triggers);
    return (deployed ?? [])
        .filter((fn) => inArccms(fn) && fn.httpsTrigger && isTrigger.has(fn.id))
        .map((fn) => ({ id: fn.id, region: fn.region }));
}

/**
 * Whether the stubs may be deleted so they can be created again. One this deploy left
 * behind (not deployed when it started) goes without asking. One that was there before
 * may be a function someone changed from a callable to a trigger, so --yes, --force or
 * a yes at a terminal says so; anything else stops with the commands to run.
 */
export async function confirmStubDeletes(stubs, deployedBefore, args, projectId, { isTTY = !!process.stdin.isTTY, ask, ours = new Set() } = {}) {
    const before = Array.isArray(deployedBefore) ? deployedBefore : null;
    // `ours`: stubs this deploy already deleted once, so it made the ones there now.
    const asking = stubs.filter((stub) => !ours.has(stub.id) && (!before || before.some((fn) => fn.id === stub.id)));
    console.log(`\n${stubs.length} trigger function(s) exist only as HTTPS functions, which the Firebase CLI will not turn into triggers: `
        + `most likely a create that failed part way (Eventarc not ready yet, or a quota). Deleting them lets this deploy create them properly.`
        + `\n  ${stubs.map((stub) => `${stub.id}(${stub.region})`).join('\n  ')}`);
    if (!asking.length || args.includes('--yes') || args.includes('--force')) return true;
    if (isTTY) {
        // Said apart from the question, since the guided deploy asks its own short one.
        console.log(`${asking.map((stub) => stub.id).join(', ')} ${asking.length === 1 ? 'was' : 'were'} deployed before this deploy started.`);
        const answer = await (ask ?? askOnce)('Delete and create again? [y/N] ');
        if (/^y(es)?$/i.test(answer.trim())) return true;
    }
    console.error('\nNot deleted. Delete them, then deploy again:');
    for (const [region, ids] of Object.entries(deletesByRegion(stubs))) {
        console.error(`  firebase functions:delete ${ids.join(' ')} --region ${region} --project ${projectId} --force`);
    }
    return false;
}

async function askOnce(question) {
    // Line mode: terminal mode redraws the question as you type, so it showed twice.
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    try {
        return await rl.question(question);
    } finally {
        rl.close();
    }
}

/** A project's install settings from arccms.config.json, defaults filled in. */
export function projectConfig(projectId) {
    return normalizeConfig(configForProject(readArcInstallConfig(), projectId));
}

function parseDotenv(text) {
    const values = {};
    for (const line of text.split('\n')) {
        const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
        if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
    return values;
}

/**
 * What stops the functions deploying with the settings arccms.config.json gives a project, or ''.
 *
 * The Firebase CLI reads functions/.env, then functions/.env.<projectId> over it, and neither
 * it nor the build objects when the second is missing: a checkout without that git-ignored
 * file, such as a worktree, deploys every function against the `(default)` database and
 * reports success. So what those two files give is compared with what the config says.
 */
export function functionsEnvProblem(projectId, config, functionsDir = resolve(ROOT, 'functions'), { usernames = false } = {}) {
    const read = (file) => {
        const path = resolve(functionsDir, file);
        return existsSync(path) ? parseDotenv(readFileSync(path, 'utf8')) : {};
    };
    const projectFile = `.env.${projectId}`;
    const wanted = parseDotenv(updateFunctionsEnv('', config));
    // The web API key matters only to username sign-in: an install without usernames
    // deploys as before, even when its functions/.env.<project> predates the key.
    if (!usernames) delete wanted.ARC_WEB_API_KEY;
    const found = { ...read('.env'), ...read(projectFile) };
    const wrong = Object.keys(wanted).filter((key) => found[key] !== wanted[key]);
    if (!wrong.length) return '';
    const details = wrong.map((key) => `  ${key}: arccms.config.json says ${wanted[key]}, the functions would get ${found[key] ?? 'nothing'}`);
    const missing = existsSync(resolve(functionsDir, projectFile)) ? '' : `functions/${projectFile} is missing. `;
    return `${missing}The functions would deploy to ${projectId} with the wrong settings:\n${details.join('\n')}\n`
        + `Run npm run arc:configure -- --project=${projectId} to write them, then deploy again. Nothing was deployed.`;
}

/** The region a project's functions run in. */
export function functionsRegionOf(projectId) {
    return projectConfig(projectId).functionsRegion || DEFAULT_FUNCTIONS_REGION;
}

/**
 * Before a functions deploy: are the functions next to the database
 * (scripts/arc-region.mjs)? With no Arc CMS function deployed yet they are
 * simply set to run where the database is, and the deploy goes on: it builds
 * the website after this check, so the site calls the functions in the region
 * just chosen. Deployed elsewhere: a warning, unless turned off for the
 * project, and the deploy goes on. Returns `{ proceed, decision }`.
 *
 * `deps` replaces the lookups, the listing and the config writer in tests.
 */
export function checkFunctionsRegion(projectId, { deps = {} } = {}) {
    const {
        config = projectConfig(projectId), state = readState(), save = writeState,
        lookup = lookupDatabaseLocation, list = listDeployed, write = configure, log = console.log,
    } = deps;
    const found = databaseLocation(state, projectId, config.databaseId || DEFAULT_DATABASE_ID, lookup);
    if (found.state !== state) {
        try { save(found.state); } catch { /* a remembered location is a convenience */ }
    }
    const region = config.functionsRegion || DEFAULT_FUNCTIONS_REGION;
    let decision = regionDecision({ location: found.location, region, deployedArccms: 0 });
    if (decision.kind === 'ok') return { proceed: true, decision };
    decision = regionDecision({ location: found.location, region, deployedArccms: countArccms(list(projectId)) });

    if (decision.kind === 'adopt') {
        const messages = [];
        if (write([`--project=${projectId}`, `--functions-region=${decision.suggested}`], undefined, (line) => messages.push(line)) !== 0) {
            log(messages.join('\n'));
            return { proceed: false, decision };
        }
        log(adoptMessage(decision));
        return { proceed: true, decision };
    }
    if (!found.state.regionWarningOff?.[projectId]) log(`\n${regionWarning(decision, projectId)}\n`);
    return { proceed: true, decision };
}

/**
 * What a first deploy says when it sets the functions region. arccms.config.json is
 * ignored by git, so the region lives on only in this checkout (and in the committed
 * arc-install.ts): wherever the file is recreated, as in CI, it must be given again.
 */
export function adoptMessage({ suggested, location }) {
    return `\nThe functions will run in ${suggested}, next to your database (${location}).`
        + ' Saved in arccms.config.json, which git ignores, and in src/environments/arc-install.ts: commit that one, the website reads it.'
        + ` Where arccms.config.json is recreated, as in CI, add --functions-region=${suggested} to arc:configure,`
        + ` or a later deploy puts the functions in ${DEFAULT_FUNCTIONS_REGION} again.`;
}

/** Whether a deploy with these arguments publishes the website: hosting named, or no --only at all. */
export function deploysWebsite(args) {
    return namesHosting(args) || !args.some((a) => a === '--only' || a.startsWith('--only='));
}

/** The functions deployed in a project, or null when the CLI cannot list them. */
function listDeployed(projectId) {
    const result = spawnSync('firebase', ['functions:list', '--json', '--project', projectId], {
        encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024,
    });
    try {
        const parsed = JSON.parse(String(result.stdout || ''));
        return parsed.status === 'success' && Array.isArray(parsed.result) ? parsed.result : null;
    } catch {
        return null;
    }
}

/**
 * Whether a deploy deploys functions and nothing else. Only then can a clean
 * retry clear the first run's failure: in a mixed deploy the failure may have
 * come from rules or hosting, which the retry does not touch.
 */
export function deploysOnlyFunctions(args) {
    const i = args.findIndex((a) => a === '--only' || a.startsWith('--only='));
    if (i === -1) return false;
    const only = args[i].startsWith('--only=') ? args[i].slice('--only='.length) : args[i + 1] || '';
    const targets = only.split(',').map((t) => t.trim()).filter(Boolean);
    return targets.length > 0 && targets.every((t) => t.startsWith('functions'));
}

/**
 * The `firebase` arguments for a deploy. An explicit --config/-c wins; otherwise
 * the target project's generated config is added when it exists. The project is
 * always named, so the CLI deploys to the project whose config this is.
 */
export function deployArgs(args, generatedExists, projectId, cwd = process.cwd()) {
    const passthrough = args.filter((a) => a !== '--no-probe' && a !== '--probe' && a !== '--yes' && !a.startsWith('--confirm-production='));
    const withProject = projectArg(passthrough) || !projectId ? passthrough : [...passthrough, '--project', projectId];
    const hasConfig = passthrough.some((a) => a === '--config' || a === '-c' || a.startsWith('--config='));
    if (hasConfig || !generatedExists || !projectId) return ['deploy', ...withProject];
    const config = generatedConfigPath(projectId);
    return ['deploy', '--config', relative(cwd, config) || config, ...withProject];
}

/**
 * The project the Firebase CLI deploys to when no --project is given: the one
 * chosen with `firebase use` for this directory (it falls back to the
 * `default` alias itself), or '' when the CLI cannot say.
 */
export function cliActiveProject(run = spawnSync) {
    const result = run('firebase', ['use', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' });
    try {
        const parsed = JSON.parse(String(result.stdout || ''));
        return parsed.status === 'success' && typeof parsed.result === 'string' ? parsed.result : '';
    } catch {
        return '';
    }
}

/** The project a deploy targets: --project, else the CLI's active project, else the `default` alias. */
export function deployProject(args, aliases, active = () => cliActiveProject()) {
    const explicit = projectArg(args);
    if (explicit) return resolveProjectId(explicit, aliases);
    return active() || resolveProjectId('', aliases);
}

/**
 * Functions the CLI started working on but never reported success for, from its
 * output. Lines look like
 *   `i  functions: updating Node.js 22 (2nd Gen) function arccms:arccms-search(us-central1)...`
 *   `✔  functions[arccms:arccms-search(us-central1)] Successful update operation.`
 */
export function unconfirmedFunctions(output) {
    return unconfirmed(output).map((fn) => `${fn.name}(${fn.region})`);
}

/**
 * The same, with each function's codebase, what the CLI was doing to it (`create`,
 * `update` or `delete`) and whether it was a delete. Colour codes are stripped first,
 * so the patterns hold when the CLI writes colour.
 */
export function unconfirmed(output) {
    const started = new Map();
    const confirmed = new Set();
    for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
        const start = /\b(creating|updating|deleting) .*? function (?:([\w-]+):)?([\w-]+)\(([\w-]+)\)\.\.\./.exec(line);
        if (start) {
            started.set(`${start[3]}(${start[4]})`, {
                codebase: start[2] || '', name: start[3], region: start[4],
                operation: { creating: 'create', updating: 'update', deleting: 'delete' }[start[1]], deleting: start[1] === 'deleting',
            });
        }
        const done = /functions\[(?:[\w-]+:)?([\w-]+)\(([\w-]+)\)\] Successful (?:create|update|delete) operation/.exec(line);
        if (done) confirmed.add(`${done[1]}(${done[2]})`);
    }
    return [...started.entries()]
        .filter(([key]) => !confirmed.has(key))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, fn]) => fn);
}

/**
 * The `--only` targets that redeploy these functions. A grouped function's id
 * joins its groups with `-` (`arccms-search`); the CLI selects it as
 * `functions:<codebase>:arccms.search`. Deletes are left out: a redeploy
 * cannot finish a delete, so those are reported instead.
 */
export function retryTargets(functions) {
    return functions
        .filter((fn) => !fn.deleting)
        .map((fn) => `functions:${fn.codebase ? `${fn.codebase}:` : ''}${fn.name.split('-').join('.')}`);
}

/**
 * The deploy arguments with `--only` replaced by these targets. `--except` goes
 * too: the CLI refuses both together, and a deploy with no --only has
 * `--except hosting` (found 2026-10-07, every full deploy's retry failed).
 */
export function retryArgs(firebaseArgs, targets) {
    const out = [];
    for (let i = 0; i < firebaseArgs.length; i++) {
        const arg = firebaseArgs[i];
        if (arg === '--only' || arg === '--except') { i++; continue; }
        if (arg.startsWith('--only=') || arg.startsWith('--except=')) continue;
        out.push(arg);
    }
    return [...out, '--only', targets.join(',')];
}

/**
 * Whether the CLI said Google is still setting up Eventarc, as on a project's
 * first second-generation triggers: "Permission denied while using the Eventarc
 * Service Agent" and "Retry the deployment in a few minutes".
 */
export function eventarcSettingUp(output) {
    return /Eventarc Service Agent|first time using 2nd gen functions/i.test(output.replace(/\x1b\[[0-9;]*m/g, ''));
}

/** How long to wait before retrying the functions this output left unconfirmed. */
export function retryWaitMs(output) {
    return eventarcSettingUp(output) ? FIRST_DEPLOY_WAIT_MS : RETRY_WAIT_MS;
}

/**
 * Whether Cloud Run refused a new version for want of CPU: "Container Healthcheck failed.
 * Quota exceeded for total allowable CPU per project per region". Each new version starts a
 * test instance while the old version's instances still hold their CPU, so a project held to
 * 20 vCPU per region runs out when many functions deploy at once (found 2026-12-04, 82 of 86
 * on the first deploy after ARC_FUNCTIONS_CPU=light).
 */
export function cpuQuotaExceeded(output) {
    return /Quota exceeded for total allowable CPU/i.test(output.replace(/\x1b\[[0-9;]*m/g, ''));
}

/**
 * The functions to retry after the CPU quota refused them, in the batches a retry deploys:
 * QUOTA_BATCH_SIZE at a time, and the `larger` ones (more memory, so 1 vCPU each even with
 * ARC_FUNCTIONS_CPU=light; largerFunctionIds) last, one at a time.
 */
export function quotaBatches(functions, larger = new Set()) {
    const small = functions.filter((fn) => !larger.has(fn.name));
    const batches = [];
    for (let i = 0; i < small.length; i += QUOTA_BATCH_SIZE) batches.push(small.slice(i, i + QUOTA_BATCH_SIZE));
    return [...batches, ...functions.filter((fn) => larger.has(fn.name)).map((fn) => [fn])];
}

/** A wait as the deploy says it: seconds, or minutes from two minutes up. */
function waitText(ms) {
    return ms >= 120_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
}

/** Why a retry round runs, as the deploy says it. */
export function retryMessage({ count, round, wait, eventarc = false, quota = false, batches = [], larger = 0 }) {
    const retry = `(retry ${round} of ${RETRY_ROUNDS})`;
    if (quota) {
        const small = count - larger;
        const order = [
            ...(small ? [`${small} at most ${QUOTA_BATCH_SIZE} at a time`] : []),
            ...(larger ? [`${small ? 'then ' : ''}the ${larger} with more memory (1 vCPU each) one at a time`] : []),
        ].join(', ');
        return `\n${count} function(s) did not deploy: Cloud Run's CPU quota for this region was full `
            + '("Quota exceeded for total allowable CPU"). Each new version starts a test instance while the old one still holds '
            + 'its CPU, so a project held to 20 vCPU per region runs out when many deploy at once. '
            + `Deploying them in ${batches.length} batch(es) instead: ${order}, ${waitText(QUOTA_BATCH_WAIT_MS)} apart. `
            + `Waiting ${waitText(wait)} first ${retry}.`;
    }
    const why = eventarc
        ? 'Google is still setting up Eventarc for this project\'s first triggers, which takes a few minutes.'
        : 'Likely Google\'s per-minute limit on changes, or on a project\'s first deploy, a build that started before Google finished setting up.';
    return `\n${count} function(s) never reported success. ${why} Waiting ${waitText(wait)}, then deploying just those ${retry}.`;
}

/**
 * Retries the functions a deploy started but never confirmed (unconfirmed), RETRY_ROUNDS
 * rounds at most, each after a wait (retryWaitMs). Once the CPU quota refused any
 * (cpuQuotaExceeded), every later round deploys them in quotaBatches, so the test instances
 * of one batch fit beside the old versions. Deletes are carried over, never retried.
 * `run(args)` runs one `firebase` command; `readBuild` reads the functions build, for which
 * functions have more memory; `sleep(ms)` waits.
 *
 * Returns the functions still unconfirmed (`missing`, each with the operation the first run
 * started on it), the ones created, whether it retried,
 * whether the last round was `clean` (every run exited 0 and confirmed everything), whether
 * every failed run was `explained` by the functions it named (a run that failed for another
 * reason, such as a trigger stub it could not delete, is not), and the last round's output.
 */
export async function retryUnconfirmed({
    missing, firebaseArgs, lastOutput, run, readBuild, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), log = console.log,
}) {
    const created = [];
    let retried = false;
    let clean = false;
    let explained = true;
    let quota = false;
    let larger = null;
    // What the first run did to each function: a create that failed part way leaves a function
    // the retry then updates, but it was never live, so it stays a create.
    const key = (fn) => `${fn.name}(${fn.region})`;
    const firstOperation = new Map(missing.map((fn) => [key(fn), fn.operation]));
    for (let round = 1; round <= RETRY_ROUNDS && retryTargets(missing).length; round++) {
        retried = true;
        const deletes = missing.filter((fn) => fn.deleting);
        const retryable = missing.filter((fn) => !fn.deleting);
        quota = quota || cpuQuotaExceeded(lastOutput);
        if (quota && !larger) {
            try { larger = new Set(largerFunctionIds(await readBuild())); } catch { larger = new Set(); }
        }
        const batches = quota ? quotaBatches(retryable, larger) : [retryable];
        const wait = retryWaitMs(lastOutput);
        log(retryMessage({
            count: retryable.length, round, wait, eventarc: eventarcSettingUp(lastOutput), quota, batches,
            larger: quota ? retryable.filter((fn) => larger.has(fn.name)).length : 0,
        }));
        const outputs = [];
        const left = [];
        clean = true;
        for (let i = 0; i < batches.length; i++) {
            await sleep(i === 0 ? wait : QUOTA_BATCH_WAIT_MS);
            const again = retryArgs(firebaseArgs, retryTargets(batches[i]));
            log(`> ${batches.length > 1 ? `batch ${i + 1} of ${batches.length}: ` : ''}firebase ${again.join(' ')}`);
            const result = await run(again);
            outputs.push(result.output);
            created.push(...createdFunctions(result.output));
            const unfinished = unconfirmed(result.output);
            left.push(...unfinished.map((fn) => ({ ...fn, operation: firstOperation.get(key(fn)) ?? fn.operation })));
            if (result.status !== 0) {
                clean = false;
                if (!unfinished.length || !onlyFunctionErrors(result.output)) explained = false;
            }
        }
        lastOutput = outputs.join('\n');
        missing = [...deletes, ...left];
        if (missing.length) clean = false;
    }
    return { missing, created, retried, clean, explained, lastOutput };
}

/**
 * Whether the website still deploys after functions that did not all deploy. Only when every
 * function left is an update of one that already exists, whose old version still answers the
 * website's calls; every failed run failed on functions alone and named them (`explained`);
 * the first run's errors were all functions errors; and no delete failed. A function left
 * uncreated, or a rules failure, still skips the website: it could call a function that is
 * not there. The deploy still fails, naming the functions to redeploy.
 */
export function websiteDespiteFunctions({ missing, mainStatus, mainOutput, explained = true, deleteFailed = false }) {
    return missing.length > 0 && missing.every((fn) => fn.operation === 'update') && explained && !deleteFailed
        && (mainStatus === 0 || onlyFunctionErrors(mainOutput));
}

/** What the deploy says before it deploys the website after functions that did not all deploy. */
export const WEBSITE_DESPITE_FUNCTIONS = '\nThe functions left are updates of functions that already exist, and their old versions '
    + 'still answer, so the website is deployed now. The deploy still ends with an error until those functions are redeployed.';

/** What a deploy that included the website says when an earlier step failed, so the website was skipped. */
export function websiteSkippedMessage(projectId) {
    return `\nThe website was not deployed: the deploy failed before it. Once the rest is deployed, deploy the website alone `
        + `and publish its pages:\n  npm run deploy -- --only hosting --project ${projectId}\n  npm run seed -- ${projectId}`;
}

/**
 * What the deploy adds when the Firebase CLI asks about the image cleanup policy after
 * all: its question does not show through the wrapper, only a bare `>` (found 2026-10-30).
 */
export const CLEANUP_PROMPT_HINT = '\nThe Firebase CLI is asking how many days to keep the functions\' container images. '
    + 'Type a number and press Enter; after the deploy, Arc CMS sets the project\'s artifactCleanupDays (1 unless set).\n';

/** Whether the CLI can ask its own questions in this deploy: a terminal, and neither --force nor --non-interactive. */
export function cliMayAsk(args, isTTY = !!process.stdin.isTTY) {
    return isTTY && !args.includes('--force') && !args.includes('--non-interactive');
}

/** Runs a command with its output streamed live and also collected. */
function run(cmd, args) {
    return new Promise((resolvePromise) => {
        const child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'], shell: process.platform === 'win32' });
        let output = '';
        const hint = cmd === 'firebase' && cliMayAsk(args);
        const collect = (stream) => (chunk) => {
            stream.write(chunk);
            if (hint && !cliFoundNoPolicy(output) && cliFoundNoPolicy(output + chunk)) process.stdout.write(CLEANUP_PROMPT_HINT);
            output += chunk;
        };
        child.stdout.on('data', collect(process.stdout));
        child.stderr.on('data', collect(process.stderr));
        child.on('close', (code) => resolvePromise({ status: code ?? 1, output }));
        child.on('error', (err) => resolvePromise({ status: 1, output: String(err) }));
    });
}

/**
 * Functions the CLI created in this deploy (not updated), by the plain name the
 * callable check takes: `arccms-foo` is `foo`, `arccms-custom-foo` is
 * `custom-foo`. Functions outside the arccms group are left out.
 */
export function createdFunctions(output) {
    const names = new Set();
    for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
        const done = /functions\[(?:[\w-]+:)?arccms-([\w-]+)\([\w-]+\)\] Successful create operation/.exec(line);
        if (done) names.add(done[1]);
    }
    return [...names].sort();
}

/**
 * What a deploy builds first (specs/app-project-settings-spec.md, E-D6). A deploy always
 * builds what it deploys: the website for the project it goes to, and the functions
 * (unless the guided deploy built them moments ago, to see what changed). Rules and
 * indexes need no build. There is no way to skip the website build.
 */
export function buildsFor({ website, functions, functionsBuilt = false }) {
    return [...(website ? ['website'] : []), ...(functions && !functionsBuilt ? ['functions'] : [])];
}

/** The environment of a website build for a project: that project's web settings (ARC_PROJECT, E-D3). */
export function websiteBuildEnv(projectId, env = process.env) {
    const { USE_DEV_ENV: _old, ...rest } = env;
    return { ...rest, ARC_PROJECT: projectId };
}

/**
 * The website build's own options, taken off the deploy's arguments so Firebase never sees
 * them (docs/app/version.html): `--no-bump` and `--label=<text>`, handed to `npm run build`
 * as ARC_NO_BUMP and ARC_BUILD_LABEL.
 */
export function splitBuildFlags(args) {
    const env = {};
    const rest = [];
    for (const arg of args) {
        if (arg === '--no-bump') env.ARC_NO_BUMP = '1';
        else if (arg.startsWith('--label=')) env.ARC_BUILD_LABEL = arg.slice('--label='.length);
        else rest.push(arg);
    }
    return { rest, env };
}

/** The `--confirm-production=<project id>` value, or null when it is not given. */
export function confirmProductionArg(args) {
    const arg = args.find((a) => a.startsWith('--confirm-production='));
    return arg === undefined ? null : arg.slice('--confirm-production='.length);
}

/**
 * The production guard for a deploy started outside the guided deploy, which asks
 * for the id itself. A project marked production deploys only with
 * `--confirm-production=<its project id>`, or with the id typed back on a terminal
 * (`'ask'`); off a terminal without the flag it is refused, so a script or CI job
 * can never deploy the live project by mistake. A project not marked is not
 * touched, and a flag naming another project is refused for any project.
 * Returns `'ok'`, `'ask'` or the reason it is refused.
 */
export function productionGuard(args, projectId, { marked = false, isTTY = false } = {}) {
    const given = confirmProductionArg(args);
    if (given !== null && given !== projectId) {
        return `--confirm-production=${given} does not match ${projectId}, the project this deploys to. Nothing was deployed.`;
    }
    if (!marked || given === projectId) return 'ok';
    if (isTTY) return 'ask';
    return `${projectId} is marked production. Add --confirm-production=${projectId} to deploy it. Nothing was deployed.`;
}

/**
 * Run a firebase command; when it stops on half-created trigger stubs (httpsStubs), delete
 * every stub in the project (stubsInProject: the CLI names only the first) and run it again,
 * STUB_ROUNDS times at most. `deletedStubs` carries over between the runs of one deploy,
 * so a stub it deleted once is never asked about again.
 */
export async function runDeletingStubs(cmdArgs, { run, projectId, list, readTriggers, confirm, deletedStubs = new Set() }) {
    let result = await run('firebase', cmdArgs);
    for (let round = 0; round < STUB_ROUNDS && result.status !== 0; round++) {
        const named = httpsStubs(result.output);
        if (!named.length) break;
        // Named again in this same call after being deleted: the delete did not take. Stop.
        if (round > 0 && named.every((stub) => deletedStubs.has(stub.id))) break;
        let triggers = [];
        try { triggers = await readTriggers(); } catch { /* the named ones still go */ }
        const found = new Map([...named, ...stubsInProject(list(projectId), triggers)].map((stub) => [stub.id, stub]));
        const stubs = [...found.values()];
        if (!(await confirm(stubs))) break;
        let deleted = true;
        for (const [region, ids] of Object.entries(deletesByRegion(stubs))) {
            const del = ['functions:delete', ...ids, '--region', region, '--project', projectId, '--force'];
            console.log(`> firebase ${del.join(' ')}`);
            if ((await run('firebase', del)).status !== 0) { deleted = false; break; }
            for (const id of ids) deletedStubs.add(id);
        }
        if (!deleted) break;
        console.log(`> firebase ${cmdArgs.join(' ')}`);
        result = await run('firebase', cmdArgs);
    }
    return result;
}

/**
 * After a deploy that included functions, even a failed one (the next would not create
 * those callables again): check the callables and grant the access any lacks. Returns the
 * deploy's status, 1 when a callable is still blocked, or one is missing after a deploy
 * that otherwise worked.
 */
export async function checkCallablesAfterDeploy({ args, status, created, retried, deployedBefore, projectId, region, readBuild, checkAccess }) {
    let callables = [];
    try {
        callables = callableNames(await readBuild());
    } catch (error) {
        console.warn(`Could not read the functions build to check the callables: ${error.message}`);
    }
    const names = callablesToCheck({
        args, created, callables, retried, targets: targetNames(args),
        firstDeploy: Array.isArray(deployedBefore) && !deployedBefore.some(inArccms),
    });
    const access = await checkAccess(names, { projectId, region });
    const problem = accessProblem({ ...access, missing: status === 0 ? access.missing : [] }, projectId, region);
    if (!problem) return status;
    console.error(`\n${problem}`);
    return status || 1;
}

/**
 * Deploys with these `firebase deploy` arguments: the flag path, and what the
 * guided deploy (arc-deploy-menu.mjs) runs. Returns the exit status and the
 * functions this deploy created. `options.built`: the functions are built
 * already, so skip the build. A successful deploy is recorded for the guided
 * deploy's "only what changed" (arc-deploy-state.mjs) unless `options.record`
 * is false (the menu records its own, with the function names).
 */
export async function runDeploy(allArgs, options = {}) {
    const { rest: args, env: buildFlags } = splitBuildFlags(allArgs);
    const projectId = deployProject(args, readFirebaseAliases());
    if (!projectId) {
        console.error('No Firebase project: pass --project=<alias or id>, run firebase use, or add a "default" alias to .firebaserc.');
        return { status: 1, created: [] };
    }
    // Before anything runs: the guided deploy has asked already (options.productionConfirmed).
    if (!options.productionConfirmed) {
        const guard = productionGuard(args, projectId, {
            marked: isMarkedProduction(readArcInstallConfig(), projectId), isTTY: options.isTTY ?? !!process.stdin.isTTY,
        });
        if (guard === 'ask') {
            const typed = await (options.askProductionId ?? askOnce)(`\n${projectId} is marked production. Type the project id to deploy: `);
            if (typed.trim() !== projectId) {
                console.log('Not deployed.');
                return { status: 1, created: [] };
            }
        } else if (guard !== 'ok') {
            console.error(guard);
            return { status: 1, created: [] };
        }
    }
    // Before the config is read: a first deploy may set the functions region.
    if (deploysFunctions(args) && !options.regionChecked) {
        if (!checkFunctionsRegion(projectId).proceed) return { status: 1, created: [] };
    }
    // After the region check, which may write these settings.
    if (deploysFunctions(args) && projectId) {
        const usernames = (await usernameChoice()).mode !== 'off';
        const problem = functionsEnvProblem(projectId, projectConfig(projectId), undefined, { usernames });
        if (problem) {
            console.error(`\n${problem}`);
            return { status: 1, created: [] };
        }
    }
    // firebase.<projectId>.json is derived from firebase.json: rebuild it first, so a change
    // there (a Hosting header, a rewrite) reaches this deploy too.
    const refreshed = (options.refreshConfig ?? refreshFirebaseConfig)(projectId);
    if (refreshed === 'updated' || refreshed === 'created') console.log(`> ${relative(ROOT, generatedConfigPath(projectId))} rebuilt from firebase.json`);
    const generated = !!projectId && existsSync(generatedConfigPath(projectId));
    // Hosting off (arc:configure --site=none) leaves no hosting in the generated
    // config, so say that plainly rather than pass on the CLI's error (review O2).
    const generatedConfig = generated ? JSON.parse(readFileSync(generatedConfigPath(projectId), 'utf8')) : null;
    if (generatedConfig && namesHosting(args) && !generatedConfig.hosting) {
        console.error(`Hosting is off for ${projectId} (arc:configure --site=none): there is no website to deploy here.`);
        return { status: 1, created: [] };
    }
    // Arc CMS in another app's bucket: its storage rules would replace the
    // other app's, so the generated config has none (review F).
    if (generatedConfig && namesTarget(args, 'storage') && !generatedConfig.storage) {
        console.error(`Storage rules are not deployed for ${projectId}: Arc CMS keeps its files in the default bucket, which another app uses, `
            + 'and a bucket has one rules file, so this would replace that app\'s rules. Give Arc CMS its own bucket first (docs/operations/deploy.html).');
        return { status: 1, created: [] };
    }
    // The website goes its own way, keeping the published pages; the rest through `firebase deploy`.
    const firebaseConfig = generatedConfig ?? readJsonFile(resolve(ROOT, 'firebase.json'));
    const website = deploysWebsite(args) && !!firebaseConfig?.hosting;
    // The app's redirects and headers, checked before anything is built or deployed.
    let redirects = [];
    let headers = [];
    let assistants = false;
    if (website) {
        try {
            redirects = readAppRedirects(ROOT);
            headers = readAppHeaders(ROOT, firebaseConfig);
            assistants = await mcpOn();
        } catch (error) {
            console.error(`${error.message}\nNothing was deployed.`);
            return { status: 1, created: [] };
        }
    }
    const dryRun = args.includes('--dry-run');
    // What this deploy is recorded with, read before it builds anything.
    const made = projectId && !dryRun && options.record !== false ? deployRecord(projectId) : null;
    const mainArgs = website ? withoutHosting(args) : args;
    const firebaseArgs = mainArgs ? deployArgs(mainArgs, generated, projectId) : null;
    const builds = buildsFor({ website, functions: deploysFunctions(args), functionsBuilt: !!options.built });
    // The website first: if it does not build, nothing is deployed.
    if (builds.includes('website')) {
        console.log(`> npm run build (the website, with ${projectId}'s settings)`);
        const build = spawnSync('npm', ['run', 'build'], {
            cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', env: { ...websiteBuildEnv(projectId), ...buildFlags },
        });
        if (build.status !== 0) {
            console.error('\nThe website build failed, so nothing was deployed.');
            return { status: build.status ?? 1, created: [] };
        }
    }
    if (builds.includes('functions')) {
        console.log('> npm run build --prefix functions');
        const build = spawnSync('npm', ['run', 'build', '--prefix', resolve(ROOT, 'functions')], {
            stdio: 'inherit', shell: process.platform === 'win32',
        });
        if (build.status !== 0) {
            console.error('\nThe functions build failed, so nothing was deployed.');
            return { status: build.status ?? 1, created: [] };
        }
    }
    if (deploysFunctions(args) && !options.signInSetupChecked && smsBuilt()) {
        await checkSignInSetup(projectId, {
            state: readState(), save: writeState, ask: options.askSignInSetup ?? askOnce, isTTY: options.isTTY ?? !!process.stdin.isTTY,
        });
    }
    // The functions deployed before this deploy: what it may delete, whether it is the
    // project's first, and which functions it is creating (half-created trigger stubs).
    // Listed for a deploy of all the functions only: a targeted one skips the wait.
    const list = options.listDeployed ?? listDeployed;
    const deployedBefore = deploysFunctions(args) && deploysWholeFunctions(args) && !args.includes('--dry-run') ? list(projectId) : null;
    // Functions the user agreed to delete, so they can be finished off if the CLI skips them.
    let toDelete = [];
    if (deploysFunctions(args) && deploysWholeFunctions(args)) {
        const deployed = deployedBefore ?? listDeployed(projectId);
        if (!deployed) {
            console.warn('Could not list the deployed functions; the Firebase CLI will ask before deleting any.');
        } else {
            let built;
            try {
                built = await (options.builtArccms ?? builtArccms)();
            } catch (error) {
                // A setting the build refuses (ARC_FUNCTIONS_CPU, ARC_KEEP_WARM): say it, not a stack trace.
                console.error(`\nThe functions build could not be read, so nothing was deployed: ${error.message}`);
                return { status: 1, created: [] };
            }
            const removed = removedDeployed(deployed, functionIds(built));
            const { proceed, force } = await confirmDeletes(removed.map((fn) => fn.id), args, options);
            if (!proceed) return { status: 1, created: [] };
            if (force && !firebaseArgs.includes('--force')) firebaseArgs.push('--force');
            toDelete = removed;
        }
    }
    // The image cleanup policy, so the CLI does not stop to ask (arc-artifact-cleanup.mjs).
    // Read after the region check: a first deploy may just have chosen the region.
    let cleanup = null;
    let cleanupWatch = null;
    if (deploysFunctions(args) && !args.includes('--dry-run')) {
        cleanup = { region: functionsRegionOf(projectId), setting: cleanupSetting(projectConfig(projectId)), deps: options.cleanupDeps ?? cleanupDeps() };
        const first = await ensureCleanupPolicy(projectId, cleanup);
        if (first === 'missing' || first === 'failed') cleanupWatch = watchForRepository(projectId, cleanup);
    }
    // A run that stopped on half-created trigger stubs: delete every stub and run it again.
    const deletedStubs = new Set();
    const runFixingStubs = (cmdArgs) => runDeletingStubs(cmdArgs, {
        run, projectId, list, deletedStubs,
        readTriggers: async () => triggerIds(await (options.builtArccms ?? builtArccms)()),
        confirm: (stubs) => confirmStubDeletes(stubs, deployedBefore, args, projectId, { ...options, ours: deletedStubs }),
    });
    let deploy = { status: 0, output: '' };
    if (firebaseArgs) {
        console.log(`> firebase ${firebaseArgs.join(' ')}`);
        deploy = await runFixingStubs(firebaseArgs);
    }
    // A first deploy has created the repository by now; the retries below find the policy set.
    if (cleanupWatch) await cleanupWatch.stop();
    else if (cleanup && cliFoundNoPolicy(deploy.output)) {
        // The remembered policy is gone (removed by hand, or the repository recreated): set it again.
        try { cleanup.deps.save(forgetPolicy(cleanup.deps.readState(), projectId)); } catch { /* a remembered policy is a convenience */ }
        const again = await applyPolicy(projectId, cleanup);
        reportPolicy(again.result, projectId, cleanup, again.output);
    }
    let status = deploy.status;
    const created = new Set(createdFunctions(deploy.output));

    // The functions the CLI started but never confirmed, retried (in batches after the CPU quota refused them).
    const retry = await retryUnconfirmed({
        missing: unconfirmed(deploy.output), firebaseArgs, lastOutput: deploy.output, run: runFixingStubs,
        readBuild: options.builtArccms ?? builtArccms, sleep: options.sleep,
    });
    const { retried, lastOutput } = retry;
    const missing = retry.missing;
    for (const name of retry.created) created.add(name);
    // A clean retry clears the first run's failure when that failure was only functions.
    if (retry.retried && retry.clean && (status === 0 || deploysOnlyFunctions(args) || onlyFunctionErrors(deploy.output))) status = 0;
    // When any function fails to create or update, the CLI skips every delete, and a
    // targeted retry never deletes. Finish the deletes the user agreed to.
    let deleteFailed = false;
    if (toDelete.length) {
        const stillThere = (listDeployed(projectId) ?? []).filter((fn) => toDelete.some((d) => d.id === fn.id));
        if (stillThere.length) {
            console.log(`\nThe Firebase CLI skipped deleting ${stillThere.length} function(s); deleting them now.`);
            for (const [region, ids] of Object.entries(deletesByRegion(stillThere))) {
                const del = ['functions:delete', ...ids, '--region', region, '--project', projectId, '--force'];
                console.log(`> firebase ${del.join(' ')}`);
                const result = await run('firebase', del);
                if (result.status !== 0) {
                    console.error(`\nCould not delete ${ids.join(', ')}. Delete them with: firebase ${del.join(' ')}`);
                    status = status || 1;
                    deleteFailed = true;
                }
            }
        }
    }
    if (missing.length) {
        const names = missing.map((fn) => `${fn.name}(${fn.region})${fn.deleting ? ', a delete' : ''}`);
        console.error(`\nThese functions were started but never reported success, so the old version may still be live:\n  ${names.join('\n  ')}\nRedeploy them: npm run deploy -- --only ${retryTargets(missing).join(',') || 'functions:<codebase>:<group>.<name>'}`);
        if (eventarcSettingUp(lastOutput)) {
            console.error('Google is still setting up Eventarc for this project\'s first triggers. Wait a few minutes, then run the same deploy again.');
        } else if (cpuQuotaExceeded(lastOutput)) {
            console.error('Cloud Run\'s CPU quota for this region was still full. Wait a few minutes for idle instances to stop, then redeploy them.');
        }
        status = status || 1;
    }

    const websiteConfigPath = generated ? generatedConfigPath(projectId) : null;
    if (website && dryRun) console.log('--dry-run: the website was built, and not uploaded or released.');
    else if (website && status === 0) status = await (options.deployWebsite ?? deployWebsite)(projectId, websiteConfigPath, firebaseConfig, redirects, headers, assistants);
    else if (website && websiteDespiteFunctions({
        missing, mainStatus: deploy.status, mainOutput: deploy.output, explained: retry.explained, deleteFailed,
    })) {
        console.log(WEBSITE_DESPITE_FUNCTIONS);
        // The status stays the functions' failure; a website failure says its own.
        await deployWebsite(projectId, websiteConfigPath, firebaseConfig, redirects, headers, assistants);
    } else if (website) console.error(websiteSkippedMessage(projectId));

    // Every callable the deploy created can be called from a browser (arc-callable-access.mjs).
    if (projectId && deploysFunctions(args) && !args.includes('--dry-run')) {
        status = await checkCallablesAfterDeploy({
            args, status, created: [...created], retried, deployedBefore, projectId, region: functionsRegionOf(projectId),
            readBuild: options.builtArccms ?? builtArccms, checkAccess: options.checkAccess ?? checkAndGrant,
        });
    }
    if (status === 0 && made) {
        const parts = deployedParts(flagValue(args, '--only'), flagValue(args, '--except'));
        if (parts.length) {
            try {
                const record = { ...made };
                // With the function names, so the next --changed sees new and removed functions.
                if (parts.includes('functions')) {
                    try { record.names = deployableNames(await (options.builtArccms ?? builtArccms)()); } catch { /* the commit alone still counts */ }
                }
                (options.writeState ?? writeState)(recordDeploy((options.readState ?? readState)(), projectId, parts, record));
            } catch { /* a record is a convenience; never fail a deploy over it */ }
        }
    }
    return { status, created: [...created].sort() };
}

/** A flag's value, as `--flag value` or `--flag=value`; null without the flag. */
function flagValue(args, flag) {
    const i = args.findIndex((a) => a === flag || a.startsWith(`${flag}=`));
    if (i === -1) return null;
    return args[i] === flag ? args[i + 1] || '' : args[i].slice(flag.length + 1);
}

/**
 * `--changed`, `--plan` and `--since <commit>` taken off the deploy's arguments. `since` is
 * null when --since is not given, and '' when it is given without a commit.
 */
export function splitChangedFlags(args) {
    let changed = false;
    let plan = false;
    let since = null;
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '--changed') changed = true;
        else if (arg === '--plan') plan = true;
        else if (arg === '--since') since = args[i + 1] && !args[i + 1].startsWith('-') ? args[++i] : '';
        else if (arg.startsWith('--since=')) since = arg.slice('--since='.length);
        else rest.push(arg);
    }
    return { changed, plan, since, rest };
}

/** Why the --changed options cannot run as given, or ''. */
export function changedFlagsProblem({ changed, plan, since, rest }) {
    if (!changed && (plan || since !== null)) return '--plan and --since go with --changed. Nothing was deployed.';
    if (!changed) return '';
    if (since === '') return '--since needs a commit: --since <commit>. Nothing was deployed.';
    if (rest.some((a) => a === '--only' || a.startsWith('--only=') || a === '--except' || a.startsWith('--except='))) {
        return '--changed works out the targets itself, so it takes no --only or --except. Nothing was deployed.';
    }
    return '';
}

/**
 * `npm run deploy -- --changed`: only what changed since the project's last recorded deploy
 * from this checkout, or since `--since <commit>` (arc-deploy-changes.mjs, changedPlan). It
 * builds the functions, prints each target with the changed file that brought it in, and
 * deploys those targets through runDeploy; `--plan` stops after the list. With nothing to
 * compare with, or a function removed (a targeted deploy never deletes), nothing is deployed.
 * After a deploy that worked, every part it compared is recorded at the current commit, the
 * functions with their names. With `--since`, a part last recorded before that commit is only
 * recorded when all of it was deployed: nothing looked at the changes in between. After the
 * website, the static pages are published again, as the guided deploy's Website choice does.
 *
 * `options` replaces, in tests: `readFunctions` (the build), `filesSince`, `graph`,
 * `uncommitted`, `local`, `isAncestor`, `readState`, `writeState`, `config`, `deploy` (runDeploy) and `seed`.
 */
export async function runChanged(allArgs, options = {}) {
    const flags = splitChangedFlags(allArgs);
    const problem = changedFlagsProblem(flags);
    if (problem) {
        console.error(problem);
        return { status: 1, created: [] };
    }
    const { plan: planOnly, rest } = flags;
    const since = flags.since ?? '';
    const projectId = deployProject(rest, readFirebaseAliases());
    if (!projectId) {
        console.error('No Firebase project: pass --project=<alias or id>, run firebase use, or add a "default" alias to .firebaserc.');
        return { status: 1, created: [] };
    }
    const config = options.config ?? projectConfig(projectId);
    console.log('> npm run build --prefix functions (to see which functions changed)');
    const build = await (options.readFunctions ?? buildAndReadFunctions)({ quiet: false });
    if (build.error) {
        console.error(`\n${build.error} Nothing was deployed.`);
        return { status: 1, created: [] };
    }
    const read = options.readState ?? readState;
    const history = read().deployed?.[projectId] ?? {};
    const made = deployRecord(projectId);
    const plan = changedPlan({
        history,
        since,
        filesSince: options.filesSince ?? changedFilesSince,
        functions: { graph: options.graph ?? readFunctionsGraph(), deployable: build.deployable, map: build.map },
        websiteOn: config.hostingSite !== HOSTING_OFF,
        storageOn: !sharesDefaultBucket(config),
        uncommitted: options.uncommitted ?? uncommittedFiles(),
        local: options.local ?? localHashes(projectId),
    });
    console.log('');
    for (const line of planText(plan, { projectId, since })) console.log(line);
    if (plan.stop) {
        console.error(`\n${plan.stop}`);
        return { status: 1, created: [] };
    }
    if (planOnly) {
        if (plan.targets.length) console.log(`\n--plan: nothing was deployed. To deploy these, run it again without --plan.`);
        return { status: 0, created: [] };
    }
    if (!plan.targets.length) return { status: 0, created: [] };
    const deployArgsList = [...rest, ...(projectArg(rest) ? [] : ['--project', projectId]), '--only', plan.targets.join(',')];
    const result = await (options.deploy ?? runDeploy)(deployArgsList, { ...options, built: true, record: false });
    // As the guided deploy's Website choice: publish the static pages again after the website.
    if (rest.includes('--dry-run')) return result;
    if (result.status === 0 && plan.targets.includes('hosting')) {
        (options.seed ?? ((id) => spawnSync('node', [resolve(ROOT, 'functions/scripts/call-seed.cjs'), id], { stdio: 'inherit' })))(projectId);
    }
    if (result.status === 0) {
        try {
            const behind = since ? plan.parts.filter((part) => history[part]?.commit
                && !plan.targets.includes(PART_TARGETS[part])
                && !(options.isAncestor ?? isAncestor)(since, history[part].commit)) : [];
            const parts = plan.parts.filter((part) => !behind.includes(part));
            (options.writeState ?? writeState)(recordDeploy(read(), projectId, parts, { ...made, names: build.deployable }));
            for (const part of behind) {
                console.log(`Not recorded as up to date: ${part}. This checkout last recorded it at ${history[part].commit.slice(0, 8)}, before ${since}, and the changes in between were not looked at.`);
            }
        } catch { /* a record is a convenience; never fail a deploy over it */ }
    }
    return result;
}

/** The image cleanup policy's state and log, as a deploy uses them. */
function cleanupDeps() {
    return { readState, save: writeState, log: console.log };
}

/** Whether the seo feature is on (src/custom/features.ts); when that cannot be read, its files are kept. */
async function seoOn() {
    try {
        return [...(await enabledFeatures())].includes('seo');
    } catch {
        return true;
    }
}

function readJsonFile(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return null;
    }
}

/**
 * The website, keeping the published pages: the build to the deploy channel,
 * then one live release of the build and the published files. Returns the exit status.
 * With app redirects, headers or the addresses AI assistants connect to (arc-mcp-routes.mjs),
 * the channel deploy uses a copy of the project's config with them in (writeWebsiteConfig),
 * removed once the channel has it.
 */
async function deployWebsite(projectId, configPath, firebaseConfig, redirects = [], headers = [], assistants = false) {
    const base = assistants ? withMcpRoutes(firebaseConfig) : firebaseConfig;
    const websiteConfig = writeWebsiteConfig(projectId, base, redirects, ROOT, headers, assistants);
    if (assistants) console.log('> the addresses AI assistants connect to (the mcp feature)');
    if (redirects.length) console.log(`> ${redirects.length} redirect(s) from ${APP_REDIRECTS}, ahead of Arc CMS's own`);
    if (headers.length) console.log(`> ${headers.length} header rule(s) from ${APP_HEADERS}`);
    const used = websiteConfig ?? configPath;
    const channelArgs = channelDeployArgs({ projectId, configPath: used ? relative(process.cwd(), used) || used : null });
    console.log(`> firebase ${channelArgs.join(' ')}`);
    let channel;
    try {
        channel = await run('firebase', channelArgs);
    } finally {
        if (websiteConfig) rmSync(websiteConfig, { force: true });
    }
    if (channel.status !== 0) {
        console.error('\nThe website build could not be uploaded; the live site is unchanged.');
        return channel.status || 1;
    }
    const site = hostingSiteOf(firebaseConfig, projectId);
    try {
        console.log(`> releasing the build to ${site}, keeping the published pages`);
        await releaseWebsite({ site, seo: await seoOn() });
        return 0;
    } catch (error) {
        console.error(`\nThe website was not released: ${error.message}\nThe live site is unchanged. Run the same deploy again.`);
        return 1;
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    if (asksForHelp(args)) {
        console.log(`npm run deploy: what to pass it. Nothing was deployed.\n${deployOptions()}`);
    } else if (args.length === 0) {
        // No options: the guided deploy, or the list of options off a terminal. Its
        // own process: the menu imports this module, which is still loading here.
        const menu = spawnSync(process.execPath, [resolve(ROOT, 'scripts/arc-deploy-menu.mjs')], { stdio: 'inherit' });
        process.exitCode = menu.status ?? 1;
    } else if (args.some((a) => a === '--changed' || a === '--plan' || a === '--since' || a.startsWith('--since='))) {
        process.exitCode = (await runChanged(args)).status;
    } else {
        process.exitCode = (await runDeploy(args)).status;
    }
}
