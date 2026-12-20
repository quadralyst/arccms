/**
 * The guided deploy: `npm run deploy` with no options (docs/operations/deploy.html).
 *
 * It asks, one step at a time with a default each, and then deploys:
 *   1. the project (the `.firebaserc` aliases; the `firebase use` one first);
 *   2. its install settings, rebuilt from arccms.config.json every time so the
 *      generated files are never stale, and a stop when this checkout has none
 *      for a project the committed arc-install.ts says is set up (review O5).
 *      A project nothing knows about is offered the first-time setup;
 *   3. what to deploy, including "only the functions changed since the last
 *      deploy", worked out from git and the functions' imports;
 *   4. a summary and the exact command, and for production, the project id
 *      typed back as the confirmation.
 * It remembers the choices per checkout in .arc-deploy-state.json (not
 * committed). `npm run deploy -- <firebase options>` skips all of this.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    DEFAULT_DATABASE_ID, ROOT, configForProject, hasInstallSettings, isMarkedProduction, readArcInstallConfig, readFirebaseAliases,
} from './arc-install-config.mjs';
import {
    checkFunctionsRegion, cliActiveProject, generatedConfigPath, runDeploy,
} from './arc-deploy.mjs';
import { DEFAULT_FUNCTIONS_REGION } from './arc-region.mjs';
import { deployedParts, readState, recordDeploy, writeState } from './arc-deploy-state.mjs';
import {
    TARGET_PATHS, buildAndReadFunctions, changedFilesSince, deployRecord, functionsChange, partChanges, readFunctionsGraph,
} from './arc-deploy-changes.mjs';
import {
    APP_USERS_OWN, APP_USERS_UNCONFIGURED, HOSTING_OFF, OWN_USERS_PATH, PATHS,
    buildModeOf, main as configure, normalizeConfig, sharesDefaultBucket,
} from './arc-configure.mjs';

// ---------------------------------------------------------------------------
// Step 1: the project
// ---------------------------------------------------------------------------

/**
 * The projects to offer: every `.firebaserc` alias, plus the `firebase use`
 * project if it has no alias. The default is the last one deployed from this
 * menu, else the `firebase use` one, else the `default` alias.
 */
export function projectOptions(aliases, active, last) {
    const options = Object.entries(aliases).map(([alias, projectId]) => ({ alias, projectId, label: `${alias} (${projectId})` }));
    if (active && !options.some((o) => o.projectId === active)) options.push({ alias: '', projectId: active, label: active });
    const pick = (id) => options.findIndex((o) => o.projectId === id);
    const byAlias = options.findIndex((o) => o.alias === 'default');
    const index = [pick(last), pick(active), byAlias, 0].find((i) => i >= 0) ?? 0;
    return { options, defaultIndex: index };
}

/**
 * Production is confirmed by typing its id back: a project marked `"production": "yes"`
 * in arccms.config.json (E-D9), the `production` alias, or an id that says prod or live.
 */
export function needsTypedConfirmation(alias, projectId, markedProduction = false) {
    return markedProduction || alias === 'production' || /(^|[-_])(prod|production|live)([-_]|$)/i.test(projectId);
}

// ---------------------------------------------------------------------------
// Step 2: the install settings (review O5)
// ---------------------------------------------------------------------------

// hasInstallSettings lives in arc-install-config.mjs, which the deploy shares; re-exported here.
export { hasInstallSettings };

/** The committed arc-install.ts entry for a project, or null. */
export function committedInstallEntry(tsText, projectId) {
    const start = tsText.indexOf(`${JSON.stringify(projectId)}: {`);
    if (start === -1) return null;
    const end = tsText.indexOf('},', start);
    const entry = {};
    for (const line of tsText.slice(start, end === -1 ? undefined : end).split('\n').slice(1)) {
        const match = /^\s*(\w+):\s*(.+?),?\s*$/.exec(line);
        if (!match) continue;
        try { entry[match[1]] = JSON.parse(match[2]); } catch { /* not a value line */ }
    }
    return entry;
}

/**
 * One line per setting, in plain words. The build line shows only for a project with its
 * own web settings, the one case its build mode applies to (arc:configure --build-mode).
 */
export function installSummary(config) {
    const hosting = config.hostingSite === HOSTING_OFF
        ? 'off'
        : config.hostingSite ? `its own site, ${config.hostingSite}` : "the project's main site";
    const appUsers = !config.appUsersPath || config.appUsersPath === APP_USERS_UNCONFIGURED
        ? 'none'
        : config.appUsers === APP_USERS_OWN ? "this site's own users" : `${config.appUsersPath} in ${config.appUsersDatabase || DEFAULT_DATABASE_ID}`;
    return [
        `Database:   ${config.databaseId || DEFAULT_DATABASE_ID}`,
        `Website:    ${hosting}`,
        `Storage:    ${config.storageBucket || 'the default bucket'}${config.storagePrefix ? `, folder ${config.storagePrefix}` : ''}`
            + `${sharesDefaultBucket(config) ? ' (shared with the other app, so no storage rules)' : ''}`,
        `App users:  ${appUsers}`,
        `Functions:  ${config.functionsRegion || DEFAULT_FUNCTIONS_REGION}`,
        ...(config.firebaseConfig && config.hostingSite !== HOSTING_OFF
            ? [`Build:      ${buildModeOf(config) === 'production' ? 'like production' : 'development (debug tools, instance label on sign-in)'}`]
            : []),
    ];
}

/**
 * Why deploying this project from this checkout is unsafe, or [] when it is not.
 * The committed arc-install.ts is what the website reads; the functions and rules
 * read the files this checkout generates. Deploying one without the other
 * would split the install across two databases.
 */
export function installProblems({ projectId, settings, committed }) {
    if (!settings && committed) {
        const database = committed.databaseId || DEFAULT_DATABASE_ID;
        return [
            `${projectId} is set up with the database "${database}" (src/environments/arc-install.ts, committed), `
            + 'but this checkout has no settings for it in arccms.config.json. Copy arccms.config.json from where the '
            + 'install was set up, then run the deploy again.',
        ];
    }
    if (settings && committed) {
        const want = settings.databaseId || DEFAULT_DATABASE_ID;
        const has = committed.databaseId || DEFAULT_DATABASE_ID;
        if (want !== has) {
            return [`arccms.config.json says the database is "${want}", but src/environments/arc-install.ts says "${has}".`];
        }
    }
    return [];
}

// ---------------------------------------------------------------------------
// Step 3: what to deploy
// ---------------------------------------------------------------------------

// TARGET_PATHS (which files each target is deployed for) is in arc-deploy-changes.mjs.

/**
 * The deploy menu for a project. `changed` is from changedFunctions() (null
 * when there is no earlier deploy to compare with); `dirty` says which other
 * targets changed since their last deploy.
 */
export function deployChoices({ websiteOn, changed, dirty = {}, storageOn = true }) {
    const mark = (key) => (dirty[key] ? '  (changed since the last deploy)' : '');
    // Any project: the deploy builds the website with that project's settings (E-D6).
    const website = !!websiteOn;
    const choices = [];
    if (changed && changed.targets.length) {
        choices.push({
            key: 'changed',
            label: `Only the functions changed since the last deploy (${changed.names.length})`,
            only: changed.targets,
        });
    }
    choices.push(
        {
            key: 'everything',
            label: `Everything: functions, database rules and indexes${storageOn ? ', storage rules' : ''}${website ? ', website' : ''}`,
            only: ['functions:arccms', 'firestore', ...(storageOn ? ['storage'] : []), ...(website ? ['hosting'] : [])],
            website,
        },
        { key: 'functions', label: 'All functions', only: ['functions:arccms'] },
        { key: 'rules', label: `Database rules and indexes${mark('rules')}`, only: ['firestore'] },
    );
    if (storageOn) choices.push({ key: 'storage', label: `Storage rules${mark('storage')}`, only: ['storage'] });
    if (website) choices.push({ key: 'website', label: `Website: build, publish, then the static pages${mark('website')}`, only: ['hosting'], website: true });
    return choices;
}

// ---------------------------------------------------------------------------
// Only the functions changed since the last deploy: arc-deploy-changes.mjs, which
// `npm run deploy -- --changed` uses too. Re-exported for the specs and callers that
// read them from here.
// ---------------------------------------------------------------------------

export {
    GENERATED_FROM, affectedFunctions, changedFilesSince, deployableNames, functionTargets, functionsGraph,
} from './arc-deploy-changes.mjs';

// ---------------------------------------------------------------------------
// The first-time setup
// ---------------------------------------------------------------------------

/**
 * `arc:configure` flags from the setup answers. `shared`: the project also
 * runs another app (Arc CMS as its backend).
 */
export function setupFlags(projectId, answers) {
    const flags = [`--project=${projectId}`, `--profile=${answers.shared ? 'backend' : 'standalone'}`];
    if (answers.database) flags.push(`--database=${answers.database}`);
    if (answers.site) flags.push(`--site=${answers.site}`);
    if (answers.bucket) flags.push(`--bucket=${answers.bucket}`);
    if (answers.prefix) flags.push(`--prefix=${answers.prefix}`);
    if (answers.appUsers === 'own') flags.push(`--app-users=${APP_USERS_OWN}`);
    if (answers.appUsers === 'host') {
        flags.push(`--app-users-database=${answers.appUsersDatabase || DEFAULT_DATABASE_ID}`);
        flags.push(`--app-users-path=${answers.appUsersPath || OWN_USERS_PATH}`);
    }
    return flags;
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

async function choose(rl, question, options, defaultIndex = 0) {
    console.log(`\n${question}`);
    options.forEach((o, i) => console.log(`  ${i + 1}) ${o.label}${i === defaultIndex ? '   (default)' : ''}`));
    for (;;) {
        const answer = (await rl.question(`Choose 1-${options.length} [${defaultIndex + 1}]: `)).trim();
        if (!answer) return options[defaultIndex];
        const n = Number(answer);
        if (Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1];
        console.log('Type one of the numbers above, or press Enter for the default.');
    }
}

async function ask(rl, question, fallback = '') {
    const answer = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim();
    return answer || fallback;
}

async function yes(rl, question, fallback = true) {
    const answer = (await rl.question(`${question} (${fallback ? 'Y/n' : 'y/N'}): `)).trim().toLowerCase();
    return answer ? answer.startsWith('y') : fallback;
}

/** The first-time setup's questions. Returns the answers, or null when stopped. */
export async function askSetup(rl, projectId) {
    console.log(`\n${projectId} has no Arc CMS settings yet. A few questions set it up (you can change them later).`);
    const use = await choose(rl, 'How is this Firebase project used?', [
        { label: 'Only by Arc CMS: its own website or app', shared: false },
        { label: 'Shared with another app: Arc CMS runs next to it, as its admin or backend', shared: true },
    ]);
    const answers = { shared: use.shared };
    if (use.shared) {
        console.log('\nNext to another app, Arc CMS keeps its own database, website and storage, so neither app touches the other\'s.');
        answers.database = await ask(rl, 'Arc CMS database name', 'arccms');
        const site = await choose(rl, 'Arc CMS website', [
            { label: 'Its own site (a second Firebase Hosting site in this project)', value: 'own' },
            { label: 'No website: Arc CMS is the admin only', value: HOSTING_OFF },
        ]);
        answers.site = site.value === 'own' ? await ask(rl, 'Site name', `${projectId}-arccms`) : HOSTING_OFF;
        answers.bucket = await ask(rl, 'Storage bucket for Arc CMS uploads', `${projectId}-arccms`);
        answers.prefix = await ask(rl, 'Folder in it', 'arccms/');
        // The App audience is the other app's users: ask only where they are.
        const path = await ask(rl, 'Where does the other app keep its users? <collection>/{id}, or none', 'users/{id}');
        if (path.toLowerCase() === 'none') {
            answers.appUsers = 'none';
        } else {
            answers.appUsers = 'host';
            answers.appUsersPath = path;
            answers.appUsersDatabase = await ask(rl, 'In which database', DEFAULT_DATABASE_ID);
        }
    } else {
        const site = await yes(rl, 'Publish the website on this project\'s main site?', true);
        if (!site) answers.site = HOSTING_OFF;
        // The App audience is this site's own users: nothing to ask.
        answers.appUsers = 'own';
    }
    return answers;
}

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------

function optionHelp() {
    return [
        'npm run deploy with no options asks what to deploy; this is not a terminal, so pass them:',
        '  npm run deploy -- --only functions:arccms --project default        every function',
        '  npm run deploy -- --only functions:arccms:arccms.<name> --project default   one function',
        '  npm run deploy -- --only firestore --project default               database rules and indexes',
        '  npm run deploy -- --only storage --project default                 storage rules',
        '  npm run deploy -- --only hosting --project default                 the website (build it first)',
        '  npm run deploy -- --changed --project default                     only what changed since the last deploy (--plan to list it)',
        'The callables a deploy creates are checked afterwards; add --probe to check every one.',
        'A project marked production also needs --confirm-production=<project id>.',
    ].join('\n');
}

export async function runMenu({ input = process.stdin, output = process.stdout } = {}) {
    if (!input.isTTY) {
        console.log(optionHelp());
        return 1;
    }
    const rl = createInterface({ input, output });
    try {
        return await menu(rl);
    } finally {
        rl.close();
    }
}

async function menu(rl) {
    const state = readState();
    const aliases = readFirebaseAliases();
    const active = cliActiveProject();

    // 1. The project.
    const { options, defaultIndex } = projectOptions(aliases, active, state.lastProject);
    if (!options.length) {
        console.error('No Firebase project here: run firebase use --add first.');
        return 1;
    }
    const project = await choose(rl, 'Which Firebase project?', [...options, { label: 'Another project id', other: true }], defaultIndex);
    const projectId = project.other ? await ask(rl, 'Project id') : project.projectId;
    if (!projectId) return 1;
    const alias = project.other ? '' : project.alias;

    // 2. Its install settings.
    let file = readArcInstallConfig();
    const installText = existsSync(PATHS.install) ? readFileSync(PATHS.install, 'utf8') : '';
    const committed = committedInstallEntry(installText, projectId);
    if (!hasInstallSettings(file, projectId) && !committed) {
        const setUp = await yes(rl, `\n${projectId} has no Arc CMS settings in this checkout. Set it up now?`, true);
        if (setUp) {
            const answers = await askSetup(rl, projectId);
            if (configure(setupFlags(projectId, answers)) !== 0) return 1;
            if (answers.shared) {
                // A deploy would create a missing database itself, in the project's
                // default location: create the resources first, where they belong.
                console.log('\nCreate the resources above first (the database in the same location as the other app), then run npm run deploy again.');
                console.log('Commit src/environments/arc-install.ts too: the website reads it.');
                return 0;
            }
            file = readArcInstallConfig();
        } else {
            console.log('It deploys as a standalone site on the (default) database.');
        }
    }
    const settings = hasInstallSettings(file, projectId) ? normalizeConfig(configForProject(file, projectId)) : null;
    const problems = installProblems({ projectId, settings, committed });
    if (problems.length) {
        for (const problem of problems) console.error(`\n${problem}`);
        console.error('Nothing was deployed.');
        return 1;
    }
    if (settings) {
        // Rebuild the generated files from arccms.config.json, so they are never stale.
        const before = installText;
        const messages = [];
        if (configure([`--project=${projectId}`], PATHS, (line) => messages.push(line)) !== 0) {
            console.error(messages.join('\n'));
            return 1;
        }
        if (existsSync(PATHS.install) && readFileSync(PATHS.install, 'utf8') !== before) {
            console.log('\nsrc/environments/arc-install.ts was updated from arccms.config.json. Commit it with this deploy.');
        }
    }
    const config = settings ?? normalizeConfig({});
    console.log(`\n${projectId}`);
    for (const line of installSummary(config)) console.log(`  ${line}`);

    // 3. What to deploy.
    const history = state.deployed?.[projectId] ?? {};
    const made = deployRecord(projectId);
    const changesOf = (part) => partChanges({ part, recorded: history[part], filesSince: changedFilesSince, local: made.local });
    const sinceFunctions = changesOf('functions');
    console.log('\nBuilding the functions to see what changed...');
    const build = await buildAndReadFunctions();
    if (build.error) {
        console.error(`${build.error} Nothing was deployed.`);
        return 1;
    }
    const { deployable } = build;
    let changed = null;
    if (sinceFunctions) {
        const change = functionsChange({
            files: sinceFunctions.files, graph: readFunctionsGraph(), deployable, map: build.map, previous: history.functions?.names,
        });
        changed = change.all ? null : { names: change.names, targets: change.targets };
        if (change.all) console.log(`A change affects every function (${change.because}), so "All functions" is the one to pick.`);
        else if (!change.names.length) console.log('No function changed since the last deploy from this checkout.');
        for (const path of sinceFunctions.unseen) console.log(`${path} is not in git, and no deploy from this checkout has recorded what it held. If you changed it, pick "All functions".`);
        if (change.removed.length) console.log(`Removed from the code since then: ${change.removed.join(', ')}. "All functions" deletes them from the project.`);
    } else {
        console.log('No earlier functions deploy from this checkout to compare with, so the changed-functions choice is not offered.');
    }
    const dirty = {};
    for (const [key, patterns] of Object.entries(TARGET_PATHS)) {
        dirty[key] = !!changesOf(key)?.files.some((path) => patterns.some((re) => re.test(path)));
    }
    const websiteOn = config.hostingSite !== HOSTING_OFF;
    const storageOn = !sharesDefaultBucket(config);
    if (!storageOn) console.log('Storage rules are not offered: Arc CMS shares the default bucket with the other app, and a bucket has one rules file (docs/operations/deploy.html).');
    const choices = deployChoices({ websiteOn, changed, dirty, storageOn });
    const lastKey = state.choice?.[projectId];
    const preferred = Math.max(0, choices.findIndex((c) => c.key === lastKey));
    const choice = await choose(rl, 'What to deploy?', choices, lastKey ? preferred : 0);

    // The functions run next to the database: set on a first deploy, a warning after.
    if (choice.only.some((target) => target.startsWith('functions'))) {
        const region = checkFunctionsRegion(projectId);
        if (!region.proceed) return 1;
        if (region.decision.kind === 'warn' && !readState().regionWarningOff?.[projectId]
            && !(await yes(rl, 'Warn about this on every deploy to this project?', true))) {
            const latest = readState();
            writeState({ ...latest, regionWarningOff: { ...latest.regionWarningOff, [projectId]: true } });
        }
    }

    // 4. Confirm.
    const generated = existsSync(generatedConfigPath(projectId));
    const args = ['--only', choice.only.join(','), '--project', projectId];
    console.log('\nAbout to deploy');
    console.log(`  Project:  ${project.other ? projectId : project.label}`);
    console.log(`  Config:   ${generated ? relative(ROOT, generatedConfigPath(projectId)) : 'firebase.json'}`);
    console.log(`  What:     ${choice.label}`);
    if (choice.website) console.log(`  First:    build the website with ${projectId}'s settings; after: publish its static pages`);
    console.log(`  Command:  npm run deploy -- ${args.join(' ')}`);
    if (needsTypedConfirmation(alias, projectId, isMarkedProduction(file, projectId))) {
        const typed = await ask(rl, `\nThis is ${projectId}. Type the project id to deploy`);
        if (typed !== projectId) {
            console.log('Not deployed.');
            return 1;
        }
    } else if (!(await yes(rl, '\nDeploy?', true))) {
        console.log('Not deployed.');
        return 1;
    }

    // 5. Deploy. The deploy builds the website itself, for this project (E-D6).
    // The functions were built above, to see what changed. A deploy of all the
    // functions lists any it would delete and asks here, on the menu's prompt.
    const result = await runDeploy(args, {
        // The production confirmation was step 4.
        built: true, record: false, isTTY: true, regionChecked: true, productionConfirmed: true,
        ask: async () => ((await yes(rl, 'Delete them?', false)) ? 'y' : 'n'),
        askSignInSetup: async () => ((await yes(rl, 'Set it up now?', true)) ? 'y' : 'n'),
    });
    // runDeploy has checked the callables it created, and granted any blocked one its access.
    if (result.status === 0 && choice.website) {
        spawnSync('node', [resolve(ROOT, 'functions/scripts/call-seed.cjs'), projectId], { stdio: 'inherit' });
    }

    // 6. Remember.
    if (result.status === 0) {
        const parts = choice.key === 'changed' ? ['functions'] : deployedParts(choice.only.join(','));
        // Read again: the region check may have remembered things since the start.
        const latest = readState();
        const next = recordDeploy(latest, projectId, parts, { ...made, names: deployable });
        writeState({ ...next, lastProject: projectId, choice: { ...latest.choice, [projectId]: choice.key } });
        console.log(`\nDone: ${choice.label} on ${projectId}.`);
    }
    return result.status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = await runMenu();
}
