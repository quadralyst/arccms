/**
 * A trigger whose create failed is left as an HTTPS function, and every later deploy
 * stopped on "Changing from an HTTPS function to a background triggered function is not
 * allowed" (a new project, 2026-12-04). The deploy deletes such a stub and runs again:
 * without asking when this deploy left it, after a yes when it was there before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { checkCallablesAfterDeploy, confirmStubDeletes, httpsStubs, runDeletingStubs, STUB_ROUNDS, stubsInProject } from '../arc-deploy.mjs';

// The CLI's words (firebase-tools, deploy/functions/release/planner.js), with its colours.
const refused = [
    'i  functions: preparing codebase arccms for deployment',
    '\x1b[1m\x1b[31mError:\x1b[39m\x1b[22m [arccms:arccms-onUserCreated(us-east1)] Changing from an HTTPS function to a background triggered function is not allowed. Please delete your function and create a new one instead.',
    'Error: [arccms:arccms-onAppEventCreate(us-east1)] Changing from an HTTPS function to a background triggered function is not allowed. Please delete your function and create a new one instead.',
].join('\n');

afterEach(() => vi.restoreAllMocks());

describe('httpsStubs', () => {
    it('names each function the CLI would not turn from HTTPS into a trigger, with its region', () => {
        expect(httpsStubs(refused)).toEqual([
            { id: 'arccms-onUserCreated', region: 'us-east1' },
            { id: 'arccms-onAppEventCreate', region: 'us-east1' },
        ]);
    });

    it('names only the arccms codebase\'s, never another app\'s in the same project', () => {
        expect(httpsStubs('Error: [default:onOrder(us-east1)] Changing from an HTTPS function to a background triggered function is not allowed.')).toEqual([]);
    });

    it('finds none in an ordinary failure, or a change the other way', () => {
        expect(httpsStubs('Error: There was an error deploying functions')).toEqual([]);
        expect(httpsStubs('Error: [arccms:arccms-x(us-east1)] Changing from a background triggered function to an HTTPS function is not allowed.')).toEqual([]);
    });
});

describe('confirmStubDeletes', () => {
    const stubs = [{ id: 'arccms-onUserCreated', region: 'us-east1' }];
    const quiet = () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        return vi.spyOn(console, 'error').mockImplementation(() => undefined);
    };

    it('deletes without asking a stub this deploy left behind', async () => {
        quiet();
        const ask = vi.fn();
        await expect(confirmStubDeletes(stubs, [{ id: 'arccms-checkEmailAccount' }], [], 'acme-staging', { isTTY: false, ask })).resolves.toBe(true);
        expect(ask).not.toHaveBeenCalled();
    });

    it('asks about one that was deployed before, and stops with the commands without a yes', async () => {
        const error = quiet();
        const before = [{ id: 'arccms-onUserCreated' }];
        await expect(confirmStubDeletes(stubs, before, [], 'acme-staging', { isTTY: true, ask: async () => 'y' })).resolves.toBe(true);
        await expect(confirmStubDeletes(stubs, before, ['--yes'], 'acme-staging', { isTTY: false })).resolves.toBe(true);
        await expect(confirmStubDeletes(stubs, before, [], 'acme-staging', { isTTY: true, ask: async () => 'n' })).resolves.toBe(false);
        await expect(confirmStubDeletes(stubs, before, [], 'acme-staging', { isTTY: false })).resolves.toBe(false);
        expect(error.mock.calls.join('\n')).toContain('firebase functions:delete arccms-onUserCreated --region us-east1 --project acme-staging --force');
    });

    it('asks when the deployed functions could not be listed', async () => {
        quiet();
        await expect(confirmStubDeletes(stubs, null, [], 'acme-staging', { isTTY: false })).resolves.toBe(false);
    });
});

describe('stubsInProject', () => {
    it('finds every Arc CMS trigger deployed as HTTPS, since the CLI names only the first', () => {
        const deployed = [
            { id: 'arccms-onUserCreated', region: 'us-east1', codebase: 'arccms', httpsTrigger: {} },
            { id: 'arccms-onAppEventCreate', region: 'us-east1', codebase: 'arccms', httpsTrigger: {} },
            { id: 'arccms-onPageWrite', region: 'us-east1', codebase: 'arccms', eventTrigger: {} },
            { id: 'arccms-checkEmailAccount', region: 'us-east1', codebase: 'arccms', callableTrigger: {} },
            { id: 'arccms-webhook', region: 'us-east1', codebase: 'arccms', httpsTrigger: {} },
            { id: 'onUserCreated', region: 'us-east1', codebase: 'default', httpsTrigger: {} },
        ];
        const triggers = ['arccms-onUserCreated', 'arccms-onAppEventCreate', 'arccms-onPageWrite'];
        expect(stubsInProject(deployed, triggers)).toEqual([
            { id: 'arccms-onUserCreated', region: 'us-east1' },
            { id: 'arccms-onAppEventCreate', region: 'us-east1' },
        ]);
        expect(stubsInProject(null, triggers)).toEqual([]);
    });
});

describe('runDeletingStubs', () => {
    const one = (id: string) => `Error: [arccms:${id}(us-east1)] Changing from an HTTPS function to a background triggered function is not allowed.`;
    const stub = (id: string) => ({ id, region: 'us-east1', codebase: 'arccms', httpsTrigger: {} });
    const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

    it('deletes every stub at once and runs the deploy again', async () => {
        quiet();
        const outputs = [{ status: 1, output: one('arccms-a') }, { status: 0, output: '' }, { status: 0, output: 'Deploy complete!' }];
        const run = vi.fn(async () => outputs.shift()!);
        const confirm = vi.fn(async () => true);
        const result = await runDeletingStubs(['deploy', '--only', 'functions'], {
            run, projectId: 'p', confirm,
            list: () => [stub('arccms-a'), stub('arccms-b'), stub('arccms-c')],
            readTriggers: async () => ['arccms-a', 'arccms-b', 'arccms-c'],
        });
        expect(result.status).toBe(0);
        expect(run).toHaveBeenCalledTimes(3);
        expect(run.mock.calls[1]).toEqual(['firebase', ['functions:delete', 'arccms-a', 'arccms-b', 'arccms-c', '--region', 'us-east1', '--project', 'p', '--force']]);
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('runs no more than STUB_ROUNDS times, and stops when a stub it deleted comes back in the same run', async () => {
        quiet();
        const run = vi.fn(async (_cmd: string, args: string[]) => (args[0] === 'functions:delete' ? { status: 0, output: '' } : { status: 1, output: one('arccms-a') }));
        const result = await runDeletingStubs(['deploy'], { run, projectId: 'p', confirm: async () => true, list: () => [], readTriggers: async () => [] });
        expect(result.status).toBe(1);
        // The deploy, one delete, the deploy again: then arccms-a is named again, and it stops.
        expect(run).toHaveBeenCalledTimes(3);
        expect(STUB_ROUNDS).toBeGreaterThan(1);
    });

    it('returns the failure as it was when the user says no or the delete fails', async () => {
        quiet();
        const refused = { status: 1, output: one('arccms-a') };
        const noRun = vi.fn(async () => refused);
        expect(await runDeletingStubs(['deploy'], { run: noRun, projectId: 'p', confirm: async () => false, list: () => [], readTriggers: async () => [] })).toBe(refused);
        expect(noRun).toHaveBeenCalledTimes(1);
        const failDelete = vi.fn(async (_cmd: string, args: string[]) => (args[0] === 'functions:delete' ? { status: 1, output: '' } : refused));
        expect(await runDeletingStubs(['deploy'], { run: failDelete, projectId: 'p', confirm: async () => true, list: () => [], readTriggers: async () => [] })).toBe(refused);
        expect(failDelete).toHaveBeenCalledTimes(2);
    });

    it('does not ask twice about a stub this deploy already deleted once', async () => {
        quiet();
        const ask = vi.fn(async () => 'y');
        const before = [{ id: 'arccms-a' }];
        const ours = new Set<string>();
        const stubs = [{ id: 'arccms-a', region: 'us-east1' }];
        await confirmStubDeletes(stubs, before, [], 'p', { isTTY: true, ask, ours });
        ours.add('arccms-a');
        await expect(confirmStubDeletes(stubs, before, [], 'p', { isTTY: true, ask, ours })).resolves.toBe(true);
        expect(ask).toHaveBeenCalledTimes(1);
    });
});

describe('checkCallablesAfterDeploy', () => {
    const fn = (callable: boolean) => Object.assign(() => undefined, { __endpoint: callable ? { callableTrigger: {} } : { eventTrigger: {} } });
    const build = async () => ({ claimFirstAdmin: fn(true), checkEmailAccount: fn(true), onUserCreated: fn(false), custom: { pinSignIn: fn(true) } });
    const base = { args: ['--only', 'functions'], status: 0, created: [] as string[], retried: false, deployedBefore: [], projectId: 'p', region: 'us-east1', readBuild: build };
    const none = { blocked: [], missing: [], granted: [], unchecked: [], why: {} };

    it('checks every callable on a project\'s first functions deploy, and only the created ones later', async () => {
        const checkAccess = vi.fn(async () => none);
        await checkCallablesAfterDeploy({ ...base, checkAccess });
        expect(checkAccess.mock.calls[0][0]).toEqual(['claimFirstAdmin', 'checkEmailAccount', 'custom-pinSignIn']);
        await checkCallablesAfterDeploy({ ...base, deployedBefore: [{ id: 'arccms-x', codebase: 'arccms' }], created: ['claimFirstAdmin', 'onUserCreated'], checkAccess });
        expect(checkAccess.mock.calls[1][0]).toEqual(['claimFirstAdmin']);
    });

    it('fails the deploy on a blocked callable, and on a missing one only when the deploy itself worked', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const missing = async () => ({ ...none, missing: ['claimFirstAdmin'] });
        expect(await checkCallablesAfterDeploy({ ...base, checkAccess: missing })).toBe(1);
        expect(await checkCallablesAfterDeploy({ ...base, status: 2, checkAccess: missing })).toBe(2);
        const blocked = async () => ({ ...none, blocked: ['claimFirstAdmin'] });
        expect(await checkCallablesAfterDeploy({ ...base, status: 2, checkAccess: blocked })).toBe(2);
        expect(await checkCallablesAfterDeploy({ ...base, checkAccess: async () => none })).toBe(0);
    });

    it('after retries in a deploy of one function, checks just that one', async () => {
        const checkAccess = vi.fn(async () => none);
        await checkCallablesAfterDeploy({ ...base, args: ['--only', 'functions:arccms:arccms.custom.pinSignIn'], deployedBefore: null, retried: true, checkAccess });
        expect(checkAccess.mock.calls[0][0]).toEqual(['custom-pinSignIn']);
    });
});
