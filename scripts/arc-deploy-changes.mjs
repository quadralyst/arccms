/**
 * What changed since a project's last recorded deploy, and what to deploy for it
 * (docs/operations/targeted-deploys.html). Both deploy paths use it: the guided deploy's
 * "Only the functions changed since the last deploy" (arc-deploy-menu.mjs) and
 * `npm run deploy -- --changed` (arc-deploy.mjs), so the two always pick the same targets.
 *
 * Functions are worked out one by one, the app's own (functions/src/custom) included:
 * each function's file and every file it imports, directly or not, against the changed
 * files. Which file defines a function comes from the build's function map
 * (scripts/arc-function-map.mjs), else from the source's `export const <name> = on...(`
 * lines. Only the app's entry file (functions/src/custom/index.ts) still sends every app
 * function: it decides which functions the app has and what they are called.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ROOT, webConfigPath } from './arc-install-config.mjs';
import { builtArccms, isCloudFunction } from './arc-built-functions.mjs';
import { gitHead } from './arc-deploy-state.mjs';

const FUNCTIONS_SRC = resolve(ROOT, 'functions/src');
const FUNCTION_MAP = resolve(ROOT, 'functions/lib/function-map.json');

/** Builds the combined core and app rules: a change to it can change what is deployed. */
const RULES_BUILD = /^scripts\/arc-rules-build\.mjs$/;

/**
 * Files whose changes mean a target should be deployed again. The website's are what its build
 * reads (the scripts are the plugins vite.config.ts imports and what they import; a test checks
 * the list) and firebase.json, for its headers and rewrites. An app's custom/package.json is
 * left out on purpose: every website build counts itself there.
 */
export const TARGET_PATHS = {
    rules: [/^firestore(\.app)?\.rules$/, /^firestore(\.app)?\.indexes\.json$/, RULES_BUILD],
    storage: [/^storage(\.app)?\.rules$/, RULES_BUILD],
    website: [
        /^src\//, /^public\//, /^index\.html$/, /^vite\.config\.ts$/, /^package(-lock)?\.json$/, /^tsconfig[^/]*\.json$/,
        /^firebase\.json$/, /^arccms\.config\.json$/,
        /^scripts\/(vite-[^/]+|pwa-workbox|arc-(configure|environment|headers|install-config|mcp-routes|redirects|site|version|website-build))\.(ts|mjs)$/,
    ],
};

/**
 * Files a part is built from that git ignores, so no commit shows their changes: a deploy
 * records what they held (localHashes), and the next one compares.
 */
const localPaths = (projectId) => ({
    functions: [`functions/.env.${projectId}`],
    website: ['arccms.config.json', relative(ROOT, webConfigPath(projectId)).split('\\').join('/')],
});

/** The `--only` target of each part a deploy records (arc-deploy-state.mjs). */
export const PART_TARGETS = { functions: 'functions:arccms', rules: 'firestore', storage: 'storage', website: 'hosting' };

/**
 * Custom files the functions read through a generated file (scripts/arc-features.mjs).
 * Git does not track the generated files, so a change to the custom file stands for
 * a change to them.
 */
export const GENERATED_FROM = {
    'src/custom/features.ts': ['enabled-features.gen.ts', 'feature-exports.gen.ts', 'feature-tasks.gen.ts'],
    'src/custom/sign-in.ts': ['sign-in.gen.ts'],
    'src/custom/own-account.ts': ['own-account.gen.ts'],
    'src/custom/sms-texts.ts': ['sms-texts.gen.ts'],
    // And the rules that read them.
    'src/app/core/features/feature-registry.ts': ['enabled-features.gen.ts', 'feature-exports.gen.ts', 'feature-tasks.gen.ts'],
    'src/shared/utils/sign-in-strength.ts': ['sign-in.gen.ts'],
    'src/shared/utils/own-account.ts': ['own-account.gen.ts'],
    'src/shared/utils/sms-texts.ts': ['sms-texts.gen.ts'],
    // The default templates the functions fall back on (scripts/arc-site-defaults.mjs).
    ...Object.fromEntries(['public/_site', 'src/custom/site'].flatMap((site) =>
        ['partials', 'list', 'detail'].map((file) => [`${site}/templates/default/${file}.html`, ['site-defaults.gen.ts']]))),
};

/**
 * Changes that affect every function: outside the source, and the entry every function
 * starts from (index.ts and what it runs first: the region, which file to load, the CPU and
 * the instances kept running), which no function's own file imports.
 */
export const ALL_FUNCTIONS = [
    /^functions\/package(-lock)?\.json$/, /^functions\/tsconfig.*\.json$/, /^functions\/\.env/,
    /^functions\/src\/(index|region|load-functions|functions-cpu|keep-warm)\.ts$/, /^scripts\/arc-(function-map|features)\.mjs$/,
];

/** The app's entry file, relative to functions/src: a change to it sends every app function. */
export const APP_ENTRY = 'custom/index.ts';

/** The app's functions, by their path in the `arccms` group (`custom.<name>`). */
const APP_PREFIX = 'custom.';

// ---------------------------------------------------------------------------
// The source and the build
// ---------------------------------------------------------------------------

function sourceFiles(dir) {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
        return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
    });
}

/**
 * What each source file imports and which functions it defines, from the
 * source text. Relative to functions/src, with `.ts` names.
 */
export function functionsGraph(files) {
    const imports = new Map();
    const defines = new Map();
    for (const [file, code] of files) {
        const deps = [];
        // `from './x.js'`, `import('./x.js')` and a bare `import './x.js'`, in either kind of quotes.
        for (const match of code.matchAll(/(?:\bfrom|\bimport\s*\(|\bimport)\s*(['"])(\.{1,2}\/[^'"]+)\1/g)) {
            deps.push(join(dirname(file), match[2]).split('\\').join('/').replace(/\.js$/, '.ts'));
        }
        imports.set(file, deps);
        // Second generation (onCall(...), onDocumentDeleted(...)) and first (functionsV1.region(...)...).
        const names = [...code.matchAll(/export const (\w+)\s*=\s*(?:(?:on[A-Z]\w*|beforeUser\w*)\s*(?:<[^>]*>)?\s*\(|functionsV1\b)/g)].map((m) => m[1]);
        if (names.length) defines.set(file, names);
    }
    return { imports, defines };
}

/** The graph of functions/src as it is on disk. */
export function readFunctionsGraph(dir = FUNCTIONS_SRC) {
    return functionsGraph(sourceFiles(dir).map((path) => [relative(dir, path).split('\\').join('/'), readFileSync(path, 'utf8')]));
}

/** The build's function map (`{ <path>: [file.js, exportName] }`), or null when there is none. */
export function readFunctionMap(path = FUNCTION_MAP) {
    try {
        const map = JSON.parse(readFileSync(path, 'utf8'));
        return map && typeof map.functions === 'object' ? map.functions : null;
    } catch {
        return null;
    }
}

/**
 * The names a deploy can target in the built `arccms` group: each core function, and each
 * of the app's own as `custom.<name>` (nested groups joined with dots), the form
 * `functions:arccms:arccms.custom.<name>` takes.
 */
export function deployableNames(arccms) {
    const names = [];
    for (const [name, value] of Object.entries(arccms ?? {})) {
        if (isCloudFunction(value)) names.push(name);
        else if (name === 'custom') names.push(...groupPaths(value, APP_PREFIX));
    }
    return names.sort();
}

function groupPaths(group, prefix) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return [];
    return Object.entries(group).flatMap(([key, value]) => {
        if (isCloudFunction(value)) return [prefix + key];
        return groupPaths(value, `${prefix}${key}.`);
    });
}

/**
 * Builds the functions and reads what the build exports and where each is defined.
 * `{ deployable, map }`, or `{ error }` when the build fails or cannot be read.
 */
export async function buildAndReadFunctions({ quiet = true } = {}) {
    const build = spawnSync('npm', ['run', 'build', '--prefix', resolve(ROOT, 'functions')], {
        encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit', shell: process.platform === 'win32',
    });
    if (build.status !== 0) return { error: 'The functions build failed. Run npm run build --prefix functions to see why.' };
    try {
        return { deployable: deployableNames(await builtArccms()), map: readFunctionMap() };
    } catch (error) {
        // A setting the build refuses (ARC_FUNCTIONS_CPU, ARC_KEEP_WARM) stops it: say which.
        return { error: `The functions build could not be read: ${error.message}` };
    }
}

// ---------------------------------------------------------------------------
// Which functions a change reaches
// ---------------------------------------------------------------------------

/** Every file a file depends on, itself included. */
function closure(graph, file, seen = new Set()) {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const dep of graph.imports.get(file) ?? []) closure(graph, dep, seen);
    return seen;
}

/**
 * The source files that define a function: the build's map when it places it, else the
 * files whose `export const` lines name it (core files for a core function, the app's for
 * an app function).
 */
function definingFiles(graph, name, map) {
    const place = map?.[name];
    if (place) {
        const file = String(place[0]).replace(/\.js$/, '.ts');
        if (graph.imports.has(file)) return [file];
    }
    const app = name.startsWith(APP_PREFIX);
    const own = app ? name.split('.').pop() : name;
    return [...graph.defines].filter(([file, names]) => file.startsWith('custom/') === app && names.includes(own)).map(([file]) => file);
}

/** Whether a function was deployed last time. An older record names the app's group as `custom`. */
function known(name, previous) {
    return previous.includes(name) || (name.startsWith(APP_PREFIX) && previous.includes('custom'));
}

/** Functions the last deploy had that the build no longer has. */
export function removedFunctions(previous, deployable) {
    if (!previous) return [];
    const hasApp = deployable.some((name) => name.startsWith(APP_PREFIX));
    return previous.filter((name) => !deployable.includes(name) && !(name === 'custom' && hasApp)).sort();
}

/** Why a function is in: a new one. */
export const NEW_FUNCTION = 'new since the last deploy';
/** Why a function is in: no file in the source defines it, and the source changed. */
export const NOT_FOUND = 'its definition was not found in the source, which changed';

/**
 * The functions to deploy for these changed files (repo-relative paths). `deployable` is
 * every function the build exports (deployableNames); `previous` the names deployed last
 * time, so new functions are included; `map` the build's function map. Returns
 * `{ all, because, names, why }`: `all` (with `because`, the file) when the change touches
 * every function; otherwise each name with `why[name]`, the changed file that brought it in
 * (or NEW_FUNCTION, NOT_FOUND).
 */
export function affectedFunctions({ graph, changed, deployable, previous, map = null }) {
    const because = changed.find((path) => ALL_FUNCTIONS.some((re) => re.test(path)));
    if (because) return { all: true, because, names: [...deployable], why: {} };
    // Changed source files, relative to functions/src, each with the changed path that stands for it.
    const changedSrc = new Map();
    for (const path of [...changed].sort()) {
        if (path.startsWith('functions/src/')) changedSrc.set(path.slice('functions/src/'.length), path);
        for (const generated of GENERATED_FROM[path] ?? []) if (!changedSrc.has(generated)) changedSrc.set(generated, path);
    }
    const why = {};
    for (const name of deployable) {
        if (previous && !known(name, previous)) { why[name] = NEW_FUNCTION; continue; }
        if (!changedSrc.size) continue;
        if (name.startsWith(APP_PREFIX) && changedSrc.has(APP_ENTRY)) { why[name] = changedSrc.get(APP_ENTRY); continue; }
        const files = definingFiles(graph, name, map);
        // A function the source defines in some other way: deploy it whenever the source changed.
        if (!files.length) { why[name] = NOT_FOUND; continue; }
        const hits = files.flatMap((file) => [...closure(graph, file)].filter((dep) => changedSrc.has(dep)));
        if (hits.length) why[name] = changedSrc.get(hits.sort()[0]);
    }
    return { all: false, names: Object.keys(why).sort(), why };
}

/** `--only` targets for function names (`custom.<name>` for the app's own). */
export function functionTargets(names) {
    return names.map((name) => `functions:arccms:arccms.${name}`);
}

/**
 * The functions part of "only what changed", the same for the guided deploy and --changed:
 * affectedFunctions, its `--only` targets, and the functions removed since the last deploy.
 */
export function functionsChange({ files, graph, deployable, previous, map = null }) {
    const affected = affectedFunctions({ graph, changed: files, deployable, previous, map });
    return {
        ...affected,
        targets: affected.all ? ['functions:arccms'] : functionTargets(affected.names),
        removed: removedFunctions(previous, deployable),
    };
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

function git(args) {
    const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    return result.status === 0 ? result.stdout : null;
}

/** Files changed in the working tree and not committed: edited, staged or new. A moved file counts in both places. */
export function uncommittedFiles(run = git) {
    const files = new Set();
    for (const line of (run(['status', '--porcelain', '--no-renames', '--untracked-files=all']) ?? '').split('\n')) {
        const path = line.slice(3).trim();
        if (path) files.add(path);
    }
    return files;
}

/** Whether `commit` is `other` or comes before it. */
export function isAncestor(commit, other, run = git) {
    return run(['merge-base', '--is-ancestor', commit, other]) !== null;
}

/** Files changed since a commit, committed or not (the deploy builds the working tree). */
export function changedFilesSince(commit, run = git) {
    if (!commit || run(['cat-file', '-e', `${commit}^{commit}`]) === null) return null;
    const committed = run(['diff', '--name-only', '--no-renames', commit, 'HEAD']) ?? '';
    const files = new Set(committed.split('\n').filter(Boolean));
    for (const path of uncommittedFiles(run)) files.add(path);
    return [...files];
}

/** What each ignored file holds now, scrambled, by part: `{ part: { path: hash or '' when there is none } }`. */
export function localHashes(projectId, root = ROOT) {
    const hash = (path) => (existsSync(resolve(root, path)) ? createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex') : '');
    return Object.fromEntries(Object.entries(localPaths(projectId)).map(([part, paths]) => [part, Object.fromEntries(paths.map((path) => [path, hash(path)]))]));
}

/**
 * What a deploy that worked is recorded with (arc-deploy-state.mjs, recordDeploy): the commit,
 * and what the commit does not say: the files deployed without being committed, which may be
 * put back since, and what the ignored files held. Read before the deploy.
 */
export function deployRecord(projectId) {
    return { commit: gitHead(), at: new Date().toISOString(), dirty: [...uncommittedFiles()], local: localHashes(projectId) };
}

/**
 * The files changed for one part since it was recorded, or since `since`: what git says, what
 * was deployed uncommitted, and the ignored files that hold something else now (`notInGit`).
 * `unseen` are ignored files no deploy recorded. Null without a commit git knows.
 */
export function partChanges({ part, recorded = {}, since = '', filesSince, local = {} }) {
    const known = filesSince(since || recorded?.commit);
    if (!known) return null;
    const files = new Set([...known, ...(recorded?.dirty ?? [])]);
    const notInGit = new Set();
    const unseen = [];
    for (const [path, hash] of Object.entries(local[part] ?? {})) {
        const before = recorded?.local?.[path];
        if (before === undefined) { if (hash) unseen.push(path); continue; }
        if (before === hash) continue;
        files.add(path);
        notInGit.add(path);
    }
    return { files: [...files], notInGit, unseen };
}

// ---------------------------------------------------------------------------
// --changed: every part
// ---------------------------------------------------------------------------

/**
 * What `--changed` deploys: for each part (functions, rules, storage, website), the files
 * changed since its baseline, and the targets they bring in. The baseline is `since` when
 * given, else the part's recorded deploy (`history`, one project's record in
 * .arc-deploy-state.json). `filesSince(commit)` lists the changed files, or null for no
 * commit or one git does not know; `functions` is `{ graph, deployable, map }`; `local` what
 * the files git ignores hold now (localHashes).
 *
 * Returns `{ lines, targets, parts, missing, functions, stop }`: `lines` are
 * `{ target, why }` to print, `parts` the parts compared (recorded after a deploy),
 * `missing` the parts with no baseline, `unseen` the ignored files nothing can be said about, `functions` the functionsChange result, and
 * `stop`, when set, why nothing may be deployed.
 */
export function changedPlan({ history = {}, since = '', filesSince, functions, websiteOn = true, storageOn = true, uncommitted = new Set(), local = {} }) {
    const ignored = new Set();
    const mark = (path) => (ignored.has(path) ? `${path} (not in git)` : uncommitted.has(path) ? `${path} (not committed)` : path);
    const parts = ['functions', 'rules', ...(storageOn ? ['storage'] : []), ...(websiteOn ? ['website'] : [])];
    const lines = [];
    const compared = [];
    const missing = [];
    const unseen = [];
    let change = null;
    for (const part of parts) {
        const found = partChanges({ part, recorded: history[part], since, filesSince, local });
        if (!found) {
            missing.push({ part, commit: since || history[part]?.commit || '' });
            continue;
        }
        const { files } = found;
        for (const path of found.notInGit) ignored.add(path);
        unseen.push(...found.unseen);
        compared.push(part);
        if (part === 'functions') {
            change = functionsChange({ files, ...functions, previous: history.functions?.names });
            if (change.all) lines.push({ target: 'functions:arccms', why: `${mark(change.because)}, which every function depends on` });
            else for (const name of change.names) lines.push({ target: functionTargets([name])[0], why: change.why[name].includes('/') ? mark(change.why[name]) : change.why[name] });
        } else {
            const hit = files.filter((path) => TARGET_PATHS[part].some((re) => re.test(path))).sort()[0];
            if (hit) lines.push({ target: PART_TARGETS[part], why: mark(hit) });
        }
    }
    let stop = '';
    if (!compared.length) {
        stop = since
            ? `Git does not know the commit ${since} in this checkout, so there is nothing to compare with. Nothing was deployed.`
            : 'This checkout has no record of an earlier deploy to this project to compare with, so it cannot tell what changed. '
                + 'Pass --since <commit> with the commit last deployed, or run a full deploy. Nothing was deployed.';
    } else if (change && !change.all && change.removed.length) {
        stop = `These functions were removed from the code since the last deploy:\n  ${change.removed.join('\n  ')}\n`
            + 'A deploy of only the changed functions never deletes them. Run a full functions deploy, which does: '
            + 'npm run deploy -- --only functions:arccms --project <alias> --yes. Nothing was deployed.';
    }
    return {
        lines, targets: lines.map((line) => line.target), parts: compared, missing, unseen, functions: change, stop,
        namesRecorded: !!history.functions?.names,
    };
}

/** What --changed prints about its plan, one line each. */
export function planText(plan, { projectId, since = '' }) {
    const out = [];
    const from = since ? `since ${since}` : 'since the last deploy from this checkout';
    if (plan.functions?.all) out.push(`A change reaches every function, so all of them deploy (${plan.functions.because}).`);
    if (plan.lines.length) {
        out.push(`Changed ${from}, for ${projectId}:`);
        const width = Math.max(...plan.lines.map((line) => line.target.length));
        for (const line of plan.lines) out.push(`  ${line.target.padEnd(width)}  ${line.why}`);
    } else if (!plan.stop) {
        out.push(`Nothing to deploy: nothing changed ${from}.`);
    }
    for (const { part, commit } of plan.missing) {
        out.push(commit
            ? `Not compared: ${part}. Git does not know ${commit}, the commit it was last deployed from.`
            : `Not compared: ${part}. No deploy of it from this checkout is recorded; pass --since <commit> to compare it.`);
    }
    for (const path of plan.unseen ?? []) {
        out.push(`Not compared: ${path}. Git does not track it, and no deploy from this checkout has recorded what it held. If you changed it, deploy what uses it in full.`);
    }
    if (plan.parts.includes('functions') && !plan.namesRecorded) {
        out.push('No earlier functions deploy from this checkout recorded its function names, so functions removed since then are not checked.');
    }
    return out;
}
