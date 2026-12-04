/**
 * After a deploy, every callable it created can be called from a browser
 * (docs/operations/deploy.html#check-the-callables).
 *
 * Firebase lets everyone invoke a callable (`allUsers` as `roles/run.invoker`) when it
 * creates one. A create that hit Google's rate limit, or a first deploy that needed
 * retries, can leave some without it, and the browser then gets "The request was not
 * authenticated" (found 2026-09-23, and on a new project 2026-12-04: 59 of 81). A later
 * deploy never grants it again. So `npm run deploy` checks the callables a deploy
 * created, and every callable after a first deploy or one that needed retries, and
 * grants the access itself to any that lack it: the same grant Firebase makes, so
 * nothing new is opened. `--probe` checks every callable; `--no-probe` skips the check.
 *
 * It reads each callable's access policy with gcloud, which starts no instance (calling
 * 81 callables would start 81, on a project short of CPU) and is right at once (a grant
 * takes a minute to reach the function's address). Without gcloud it calls them instead.
 *
 * functions/scripts/check-callable-access.sh does the same check by hand.
 */
import { spawn } from 'node:child_process';

/** How many callables are checked at once. */
export const CHECK_AT_ONCE = 4;

/** How long a callable checked by calling it may take to show a grant Firebase just made. */
const HTTP_RECHECKS = [20_000, 20_000, 20_000];

/** What a call to a callable's address says about its access. */
export function accessVerdict(status, body) {
    if (!status) return 'no-response';
    if (status === 404) return 'missing';
    // Cloud Run refusing before the function runs answers with an HTML page; a function
    // that ran and refused the empty call answers with JSON, which means it is reachable.
    if (status === 403 && /403 Forbidden/i.test(body ?? '')) return 'blocked';
    return 'reachable';
}

/**
 * The callables to check after a deploy: every callable in the build when asked
 * (`--probe`), on a project's first functions deploy, or after a deploy that needed
 * retries; otherwise the callables this deploy created. None with `--no-probe`.
 * `targets`: the names a deploy of some functions only was limited to (targetNames).
 */
export function callablesToCheck({ args, created, callables, firstDeploy, retried, targets = null }) {
    if (args.includes('--no-probe')) return [];
    const inTargets = (name) => !targets || targets.some((t) => name === t || name.startsWith(`${t}-`));
    if (args.includes('--probe') || firstDeploy || retried) return callables.filter(inTargets);
    const isCallable = new Set(callables);
    return created.filter((name) => isCallable.has(name));
}

/**
 * The names a deploy is limited to, from `--only functions:arccms:arccms.<group>.<name>`
 * (`<group>-<name>`), or null when it deploys all the functions.
 */
export function targetNames(args) {
    const i = args.findIndex((a) => a === '--only' || a.startsWith('--only='));
    if (i === -1) return null;
    const only = (args[i].startsWith('--only=') ? args[i].slice('--only='.length) : args[i + 1] || '').split(',').map((t) => t.trim());
    if (only.some((t) => t === 'functions' || /^functions:[\w-]+$/.test(t))) return null;
    return only.flatMap((t) => {
        const found = /^functions:arccms:arccms\.(.+)$/.exec(t);
        return found ? [found[1].split('.').join('-')] : [];
    });
}

/** The Cloud Run service of a callable: `arccms-` and its name in lower case. */
export function serviceName(name) {
    return `arccms-${name}`.toLowerCase();
}

/** The gcloud arguments that let everyone invoke a callable. */
export function grantArgs(name, projectId, region) {
    return ['run', 'services', 'add-iam-policy-binding', serviceName(name),
        `--region=${region}`, '--member=allUsers', '--role=roles/run.invoker', `--project=${projectId}`, '--quiet'];
}

/** The line a person runs when the deploy could not grant it. */
export function grantCommand(name, projectId, region) {
    return `gcloud ${grantArgs(name, projectId, region).join(' ')}`;
}

/** The gcloud arguments that read a callable's access policy. */
export function policyArgs(name, projectId, region) {
    return ['run', 'services', 'get-iam-policy', serviceName(name), `--region=${region}`, `--project=${projectId}`, '--format=json'];
}

/** Run gcloud; never throws. `missing` when gcloud is not installed. */
export function runGcloud(args) {
    return new Promise((done) => {
        let stdout = '';
        let stderr = '';
        let child;
        try {
            child = spawn('gcloud', args, { shell: process.platform === 'win32' });
        } catch (error) {
            done({ status: null, stdout, stderr: String(error?.message ?? error), missing: error?.code === 'ENOENT' });
            return;
        }
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', (error) => done({ status: null, stdout, stderr: String(error?.message ?? error), missing: error?.code === 'ENOENT' }));
        child.on('close', (status) => done({ status, stdout, stderr, missing: false }));
    });
}

/** gcloud's last meaningful line, to say why it failed. */
function lastLine(text) {
    return String(text ?? '').trim().split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
}

/**
 * What a callable's access policy says: `public` (everyone may invoke it), `private`,
 * `missing` (no such service), or `unknown` with why (gcloud missing, not signed in, no
 * permission). Only `public` lets a browser call it.
 */
export async function policyVerdict(name, { projectId, region, gcloud = runGcloud }) {
    const result = await gcloud(policyArgs(name, projectId, region));
    if (result.missing) return { verdict: 'unknown', why: 'gcloud is not installed', noGcloud: true };
    if (result.status !== 0) {
        const why = lastLine(result.stderr);
        return /NOT_FOUND|could not be found|does not exist/i.test(why) ? { verdict: 'missing' } : { verdict: 'unknown', why };
    }
    try {
        const bindings = JSON.parse(result.stdout || '{}').bindings ?? [];
        const open = bindings.some((b) => b.role === 'roles/run.invoker' && (b.members ?? []).includes('allUsers'));
        return { verdict: open ? 'public' : 'private' };
    } catch {
        return { verdict: 'unknown', why: 'gcloud answered something that is not a policy' };
    }
}

/** Call one callable with empty data, as the browser would, and say what came back. */
export async function callCallable(name, { projectId, region, fetchFn = fetch }) {
    try {
        const response = await fetchFn(`https://${region}-${projectId}.cloudfunctions.net/arccms-${name}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: {} }),
            signal: AbortSignal.timeout(20_000),
        });
        return accessVerdict(response.status, await response.text());
    } catch {
        return 'no-response';
    }
}

/** A call's answer in the policy's words. */
const FROM_CALL = { reachable: 'public', blocked: 'private', missing: 'missing', 'no-response': 'unknown' };

/** Each name's result, CHECK_AT_ONCE at a time. */
async function eachName(names, fn) {
    const out = new Map();
    for (let i = 0; i < names.length; i += CHECK_AT_ONCE) {
        const batch = names.slice(i, i + CHECK_AT_ONCE);
        const results = await Promise.all(batch.map((name) => fn(name)));
        batch.forEach((name, j) => out.set(name, results[j]));
    }
    return out;
}

/**
 * Check these callables and grant access to the ones without it. Returns the ones still
 * blocked (with why), the ones not deployed, the ones granted, and the ones it could not
 * check (with why).
 */
export async function checkAndGrant(names, {
    projectId, region, policy, call, grant, log = console.log,
    wait = (ms) => new Promise((done) => setTimeout(done, ms)),
} = {}) {
    const result = { blocked: [], missing: [], granted: [], unchecked: [], why: {} };
    if (!names.length) return result;
    const policyOf = policy ?? ((name) => policyVerdict(name, { projectId, region }));
    const callOne = call ?? ((name) => callCallable(name, { projectId, region }));
    const grantOne = grant ?? (async (name) => {
        const run = await runGcloud(grantArgs(name, projectId, region));
        if (run.missing) return { ok: false, why: 'gcloud is not installed' };
        return run.status === 0 ? { ok: true } : { ok: false, why: lastLine(run.stderr) };
    });
    log(`\n> Checking that ${names.length} callable(s) can be called from a browser on ${projectId}`);

    // The policy where gcloud can read it; otherwise a call, as a browser would make it.
    const byCall = new Set();
    const verdicts = await eachName(names, async (name) => {
        const read = await policyOf(name);
        if (read.verdict !== 'unknown') return read;
        byCall.add(name);
        const verdict = FROM_CALL[await callOne(name)];
        return verdict === 'unknown' ? { verdict, why: read.why ? `${read.why}, and it did not answer a call` : 'it did not answer a call' } : { verdict, why: read.why };
    });
    // A call answers 403 for a minute after Firebase's own grant: give those that minute.
    let refused = names.filter((name) => byCall.has(name) && verdicts.get(name).verdict === 'private');
    for (const ms of HTTP_RECHECKS) {
        if (!refused.length) break;
        await wait(ms);
        const again = await eachName(refused, async (name) => FROM_CALL[await callOne(name)]);
        for (const [name, verdict] of again) if (verdict !== 'private') verdicts.set(name, { verdict });
        refused = refused.filter((name) => verdicts.get(name).verdict === 'private');
    }

    for (const name of names) {
        const { verdict, why } = verdicts.get(name);
        if (verdict === 'missing') result.missing.push(name);
        if (verdict === 'unknown') { result.unchecked.push(name); result.why[name] = why; }
        if (verdict !== 'private') continue;
        const granted = await grantOne(name);
        if (granted.ok) result.granted.push(name);
        else { result.blocked.push(name); result.why[name] = granted.why || why; }
    }
    if (result.granted.length) {
        log(`${result.granted.length} callable(s) were created without public access, which Firebase grants when it creates one. `
            + `Granted it now (allUsers as roles/run.invoker): ${result.granted.join(', ')}.`);
    }
    if (result.unchecked.length) {
        log(`Could not check ${result.unchecked.length} callable(s): ${result.unchecked.map((n) => `${n} (${result.why[n]})`).join(', ')}. `
            + 'Check them with functions/scripts/check-callable-access.sh.');
    }
    const fine = names.length - result.blocked.length - result.missing.length - result.unchecked.length;
    if (fine === names.length) log(`All ${names.length} callable(s) can be called.`);
    return result;
}

/** What the deploy says about callables still blocked or missing, or null. */
export function accessProblem({ blocked, missing, why = {} }, projectId, region) {
    const lines = [];
    if (blocked.length) {
        lines.push('These callables cannot be called from a browser (Cloud Run answers 403), and the deploy could not grant the access. Run, with gcloud signed in:');
        for (const name of blocked) lines.push(`  ${grantCommand(name, projectId, region)}${why[name] ? `\n    (${why[name]})` : ''}`);
    }
    if (missing.length) {
        lines.push(`Not deployed: ${missing.join(', ')}. Rebuild (npm run build --prefix functions) and deploy again.`);
    }
    return lines.length ? lines.join('\n') : null;
}
