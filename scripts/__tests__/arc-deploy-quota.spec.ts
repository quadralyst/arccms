/**
 * A project held to 20 vCPU per region: the first full deploy after ARC_FUNCTIONS_CPU=light
 * failed 82 function updates with "Container Healthcheck failed. Quota exceeded for total
 * allowable CPU per project per region" (found 2026-12-04). Each new version starts a test
 * instance while the old version still holds its CPU. The deploy now retries those in
 * batches, the functions with more memory last and one at a time, and deploys the website
 * when the only functions left are updates of functions that already exist.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { cpuQuotaExceeded, quotaBatches, QUOTA_BATCH_SIZE, QUOTA_BATCH_WAIT_MS, retryMessage, retryUnconfirmed, RETRY_ROUNDS, RETRY_WAIT_MS, unconfirmed, websiteDespiteFunctions } from '../arc-deploy.mjs';
// @ts-expect-error: plain ESM script without type declarations
import { largerFunctionIds } from '../arc-built-functions.mjs';

type Fn = { codebase: string; name: string; region: string; operation: string; deleting: boolean };

const REGION = 'us-central1';
const QUOTA = 'Could not create or update Cloud Run service arccms-x, Container Healthcheck failed. '
    + 'Quota exceeded for total allowable CPU per project per region.';

/** The CLI's lines for functions it started (updating unless said), and failed on the CPU quota. */
function quotaOutput(names: string[], { done = [] as string[], operation = 'updating' } = {}) {
    const failed = names.filter((n) => !done.includes(n));
    return [
        ...names.map((n) => `i  functions: ${operation} Node.js 22 (2nd Gen) function arccms:${n}(${REGION})...`),
        ...done.map((n) => `✔  functions[arccms:${n}(${REGION})] Successful ${operation === 'creating' ? 'create' : 'update'} operation.`),
        ...failed.map((n) => `⚠  functions: failed to update function projects/acme-staging/locations/${REGION}/functions/${n}`),
        ...(failed.length ? [`\x1b[31m${QUOTA}\x1b[39m`, 'Functions deploy had errors with the following functions:', ...failed.map((n) => `\tarccms:${n}(${REGION})`),
            'Error: There was an error deploying functions:'] : ['Deploy complete!']),
    ].join('\n');
}

/** A function's deployed id from its retry target, `functions:arccms:arccms.custom.hello` to `arccms-custom-hello`. */
const idOf = (target: string) => `arccms-${target.split(':').pop()!.split('.').slice(1).join('-')}`;

/** The targets of one `firebase deploy --only ...` call. */
const targetsOf = (args: string[]) => args[args.indexOf('--only') + 1].split(',').map(idOf);

/**
 * A stand-in for the Firebase CLI on a project whose region has `free` vCPU left beside the
 * old versions: a run whose test instances need more fails every update on the CPU quota.
 * Light functions take a sixth of a vCPU, the `larger` ones 1 vCPU.
 */
function quotaProject({ free, larger = [] as string[], stuck = [] as string[] }) {
    const calls: string[][] = [];
    const run = vi.fn(async (args: string[]) => {
        calls.push(args);
        const names = targetsOf(args);
        const need = names.reduce((sum, n) => sum + (larger.includes(n) ? 1 : 1 / 6), 0);
        if (need > free) return { status: 1, output: quotaOutput(names) };
        const done = names.filter((n) => !stuck.includes(n));
        return { status: done.length === names.length ? 0 : 1, output: quotaOutput(names, { done }) };
    });
    return { run, calls };
}

const names = (count: number) => Array.from({ length: count }, (_, i) => `arccms-light${String(i).padStart(2, '0')}`);
const fn = (name: string, operation = 'update'): Fn => ({ codebase: 'arccms', name, region: REGION, operation, deleting: operation === 'delete' });

afterEach(() => vi.restoreAllMocks());

describe('cpuQuotaExceeded', () => {
    it('knows Cloud Run\'s CPU quota failure, in colour too', () => {
        expect(cpuQuotaExceeded(quotaOutput(['arccms-a']))).toBe(true);
        expect(cpuQuotaExceeded(`\x1b[1m${QUOTA}\x1b[22m`)).toBe(true);
    });

    it('is not Google\'s per-minute limit on changes, or Eventarc\'s first-deploy setup', () => {
        expect(cpuQuotaExceeded('HTTP Error: 429, Quota exceeded for quota metric \'Write requests\'')).toBe(false);
        expect(cpuQuotaExceeded('Permission denied while using the Eventarc Service Agent.')).toBe(false);
        expect(cpuQuotaExceeded('Container Healthcheck failed. The user-provided container failed to start and listen on the port.')).toBe(false);
    });
});

describe('quotaBatches', () => {
    it(`deploys ${QUOTA_BATCH_SIZE} at a time, the functions with more memory last and one at a time`, () => {
        const light = names(23).map((n) => fn(n));
        const batches = quotaBatches([fn('arccms-readAiFile'), ...light, fn('arccms-reindexSearch')], new Set(['arccms-readAiFile', 'arccms-reindexSearch']));
        expect(batches.map((b: Fn[]) => b.length)).toEqual([10, 10, 3, 1, 1]);
        expect(batches.slice(-2).map((b: Fn[]) => b[0].name)).toEqual(['arccms-readAiFile', 'arccms-reindexSearch']);
        expect(batches.flat()).toHaveLength(25);
    });

    it('with none known to be larger, batches them all', () => {
        expect(quotaBatches(names(4).map((n) => fn(n))).map((b: Fn[]) => b.length)).toEqual([4]);
        expect(quotaBatches([])).toEqual([]);
    });
});

describe('largerFunctionIds', () => {
    const endpoint = (e: Record<string, unknown>) => Object.assign(() => undefined, { __endpoint: { platform: 'gcfv2', ...e } });

    it('names the functions on more memory, or more than 1 vCPU, nested groups included', () => {
        const group = {
            claimFirstAdmin: endpoint({ callableTrigger: {} }),
            light: endpoint({ callableTrigger: {}, cpu: 'gcf_gen1', concurrency: 1 }),
            standard: endpoint({ callableTrigger: {}, cpu: 1 }),
            smallMemory: endpoint({ availableMemoryMb: 256 }),
            reindexSearch: endpoint({ callableTrigger: {}, availableMemoryMb: 512 }),
            custom: { report: endpoint({ cpu: 2 }) },
        };
        expect(largerFunctionIds(group)).toEqual(['arccms-reindexSearch', 'arccms-custom-report']);
    });

    it('never reads a first generation function\'s endpoint, which throws outside Firebase', () => {
        const gen1 = () => undefined;
        Object.defineProperty(gen1, '__endpoint', { get() { throw new Error('GCLOUD_PROJECT is not set'); } });
        expect(largerFunctionIds({ onSignInDeleted: gen1 })).toEqual([]);
    });
});

describe('retryUnconfirmed', () => {
    const firebaseArgs = ['deploy', '--config', 'firebase.acme-staging.json', '--project', 'staging', '--force', '--except', 'hosting'];
    const quiet = () => vi.fn();

    it('gets 84 light functions and 2 larger ones through a project with 3 vCPU free, in one run', async () => {
        const larger = ['arccms-readAiFile', 'arccms-reindexSearch'];
        const all = [...names(84), ...larger];
        // Which functions have more memory comes from the functions build.
        const build = {
            readAiFile: Object.assign(() => undefined, { __endpoint: { platform: 'gcfv2', availableMemoryMb: 512 } }),
            reindexSearch: Object.assign(() => undefined, { __endpoint: { platform: 'gcfv2', availableMemoryMb: 512 } }),
        };
        const { run, calls } = quotaProject({ free: 3, larger });
        const sleep = vi.fn(async (_ms: number) => undefined);
        const log = quiet();
        const done = await retryUnconfirmed({
            missing: unconfirmed(quotaOutput(all)), firebaseArgs, lastOutput: quotaOutput(all), run, readBuild: async () => build, sleep, log,
        });
        expect(done).toMatchObject({ missing: [], retried: true, clean: true, explained: true });
        // Nine batches of light functions, then each larger one alone: every function once.
        expect(calls.map((args) => targetsOf(args).length)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 4, 1, 1]);
        expect(calls.slice(-2).map(targetsOf)).toEqual([['arccms-readAiFile'], ['arccms-reindexSearch']]);
        expect(calls.flatMap(targetsOf).sort()).toEqual([...all].sort());
        // A full deploy's retry is a command the CLI accepts: --only, never --except.
        for (const args of calls) expect(args).not.toContain('--except');
        expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([RETRY_WAIT_MS, ...Array(10).fill(QUOTA_BATCH_WAIT_MS)]);
        // It says why it is batching.
        const said = log.mock.calls.map(([line]) => line).join('\n');
        expect(said).toContain('Cloud Run\'s CPU quota for this region was full');
        expect(said).toContain(`84 at most ${QUOTA_BATCH_SIZE} at a time, then the 2 with more memory (1 vCPU each) one at a time`);
        expect(said).toContain('> batch 11 of 11: firebase deploy');
    });

    it('batches from the second round when the quota first shows in a retry', async () => {
        const all = names(12);
        let first = true;
        const run = vi.fn(async (args: string[]) => {
            const n = targetsOf(args);
            if (first) { first = false; return { status: 1, output: quotaOutput(n) }; }
            return { status: 0, output: quotaOutput(n, { done: n }) };
        });
        const rateLimited = `${all.map((n) => `i  functions: updating Node.js 22 (2nd Gen) function arccms:${n}(${REGION})...`).join('\n')}\nHTTP Error: 429, Quota exceeded for quota metric`;
        const result = await retryUnconfirmed({ missing: unconfirmed(rateLimited), firebaseArgs, lastOutput: rateLimited, run, readBuild: async () => ({}), sleep: async () => undefined, log: quiet() });
        expect(result).toMatchObject({ missing: [], clean: true });
        expect(run.mock.calls.map(([args]) => targetsOf(args).length)).toEqual([12, 10, 2]);
    });

    it('without the CPU quota, retries all of them in one run, as before', async () => {
        const all = names(15);
        const run = vi.fn(async (args: string[]) => ({ status: 0, output: quotaOutput(targetsOf(args), { done: targetsOf(args) }) }));
        const output = `${all.map((n) => `i  functions: updating Node.js 22 (2nd Gen) function arccms:${n}(${REGION})...`).join('\n')}\nHTTP Error: 429`;
        const log = quiet();
        const result = await retryUnconfirmed({ missing: unconfirmed(output), firebaseArgs, lastOutput: output, run, readBuild: async () => ({}), sleep: async () => undefined, log });
        expect(result).toMatchObject({ missing: [], clean: true, retried: true });
        expect(run).toHaveBeenCalledTimes(1);
        expect(log.mock.calls.join('\n')).not.toContain('batch');
    });

    it('stops after the last round with what is still left, and keeps deletes out of the retries', async () => {
        const { run } = quotaProject({ free: 3, stuck: ['arccms-light03'] });
        const output = `${quotaOutput(names(5))}\ni  functions: deleting Node.js 22 (2nd Gen) function arccms:arccms-old(${REGION})...`;
        const result = await retryUnconfirmed({ missing: unconfirmed(output), firebaseArgs, lastOutput: output, run, readBuild: async () => ({}), sleep: async () => undefined, log: quiet() });
        expect(run).toHaveBeenCalledTimes(RETRY_ROUNDS);
        expect(result.missing.map((f: Fn) => f.name)).toEqual(['arccms-old', 'arccms-light03']);
        expect(result).toMatchObject({ clean: false, explained: true });
        expect(run.mock.calls.flatMap(([args]) => targetsOf(args))).not.toContain('arccms-old');
    });

    it('a create the first run started stays a create when the retry finds the function and updates it', async () => {
        const run = vi.fn(async (args: string[]) => ({ status: 1, output: quotaOutput(targetsOf(args)) }));
        const output = quotaOutput(['arccms-new'], { operation: 'creating' });
        const result = await retryUnconfirmed({ missing: unconfirmed(output), firebaseArgs, lastOutput: output, run, readBuild: async () => ({}), sleep: async () => undefined, log: quiet() });
        expect(result.missing).toEqual([expect.objectContaining({ name: 'arccms-new', operation: 'create' })]);
        expect(websiteDespiteFunctions({ missing: result.missing, mainStatus: 1, mainOutput: output, explained: result.explained })).toBe(false);
    });

    it('a run that failed without naming the functions it left is not explained', async () => {
        const run = vi.fn(async () => ({ status: 1, output: 'Error: [arccms:arccms-onUserCreated(us-central1)] Changing from an HTTPS function to a background triggered function is not allowed.' }));
        const output = quotaOutput(names(3));
        const result = await retryUnconfirmed({ missing: unconfirmed(output), firebaseArgs, lastOutput: output, run, readBuild: async () => ({}), sleep: async () => undefined, log: quiet() });
        expect(result).toMatchObject({ missing: [], clean: false, explained: false });
    });

    it('still batches when the build cannot be read, all of them light', async () => {
        const { run } = quotaProject({ free: 3 });
        const output = quotaOutput(names(11));
        const result = await retryUnconfirmed({
            missing: unconfirmed(output), firebaseArgs, lastOutput: output, run, readBuild: async () => { throw new Error('no build'); }, sleep: async () => undefined, log: quiet(),
        });
        expect(result).toMatchObject({ missing: [], clean: true });
        expect(run.mock.calls.map(([args]) => targetsOf(args).length)).toEqual([10, 1]);
    });
});

describe('retryMessage', () => {
    it('says the larger ones only when there are some', () => {
        const message = retryMessage({ count: 12, round: 1, wait: RETRY_WAIT_MS, quota: true, batches: [[], []], larger: 0 });
        expect(message).toContain('12 at most 10 at a time, 30 seconds apart');
        expect(message).not.toContain('more memory');
        expect(message).toContain('Waiting 65 seconds first (retry 1 of 2)');
        expect(retryMessage({ count: 1, round: 2, wait: RETRY_WAIT_MS, quota: true, batches: [[]], larger: 1 }))
            .toContain('the 1 with more memory (1 vCPU each) one at a time');
    });

    it('keeps the plain retry\'s words without the quota', () => {
        expect(retryMessage({ count: 2, round: 1, wait: 300_000, eventarc: true })).toContain('Google is still setting up Eventarc');
        expect(retryMessage({ count: 2, round: 1, wait: 300_000, eventarc: true })).toContain('Waiting 5 minutes');
    });
});

describe('websiteDespiteFunctions', () => {
    const failedRun = 'Error: There was an error deploying functions:';

    it('deploys the website when the only functions left are updates of ones that already exist', () => {
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a'), fn('arccms-b')], mainStatus: 1, mainOutput: failedRun })).toBe(true);
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a')], mainStatus: 0, mainOutput: '' })).toBe(true);
    });

    it('skips it when a function is left uncreated: the website could call a function that is not there', () => {
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a'), fn('arccms-new', 'create')], mainStatus: 1, mainOutput: failedRun })).toBe(false);
    });

    it('skips it for a delete left, a failed delete, a failure it cannot explain, or nothing left at all', () => {
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a'), fn('arccms-old', 'delete')], mainStatus: 1, mainOutput: failedRun })).toBe(false);
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a')], mainStatus: 1, mainOutput: failedRun, deleteFailed: true })).toBe(false);
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a')], mainStatus: 1, mainOutput: failedRun, explained: false })).toBe(false);
        expect(websiteDespiteFunctions({ missing: [], mainStatus: 1, mainOutput: failedRun })).toBe(false);
    });

    it('skips it when the first run failed on more than functions (rules, indexes)', () => {
        const rules = `${failedRun}\nError: Compilation errors in firestore.rules`;
        expect(websiteDespiteFunctions({ missing: [fn('arccms-a')], mainStatus: 1, mainOutput: rules })).toBe(false);
    });
});
