/**
 * After a deploy, the callables it created can be called from a browser, and a blocked
 * one gets the access Firebase grants when it creates one (scripts/arc-callable-access.mjs).
 * On a new project 59 of 81 callables came out without it after rate-limit retries,
 * and the first admin's sign-up failed (2026-12-04).
 */
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error: plain ESM script without type declarations
import { accessProblem, accessVerdict, callablesToCheck, checkAndGrant, grantArgs, grantCommand, policyArgs, policyVerdict, serviceName, targetNames } from '../arc-callable-access.mjs';

describe('accessVerdict', () => {
    it('tells Cloud Run\'s refusal from a function that ran and refused the empty call', () => {
        expect(accessVerdict(403, '<html><title>403 Forbidden</title></html>')).toBe('blocked');
        expect(accessVerdict(403, '{"error":{"status":"PERMISSION_DENIED"}}')).toBe('reachable');
        expect(accessVerdict(401, '{"error":{"status":"UNAUTHENTICATED"}}')).toBe('reachable');
        expect(accessVerdict(404, 'Not Found')).toBe('missing');
        expect(accessVerdict(0, '')).toBe('no-response');
    });
});

describe('callablesToCheck', () => {
    const callables = ['checkEmailAccount', 'claimFirstAdmin', 'custom-pinSignIn'];
    const base = { args: [] as string[], created: [] as string[], callables, firstDeploy: false, retried: false };

    it('checks the callables a deploy created, not the triggers it created', () => {
        expect(callablesToCheck({ ...base, created: ['claimFirstAdmin', 'onUserCreated'] })).toEqual(['claimFirstAdmin']);
        expect(callablesToCheck(base)).toEqual([]);
    });

    it('checks every callable on a first deploy, after retries, or with --probe', () => {
        expect(callablesToCheck({ ...base, firstDeploy: true })).toEqual(callables);
        expect(callablesToCheck({ ...base, retried: true })).toEqual(callables);
        expect(callablesToCheck({ ...base, args: ['--probe'] })).toEqual(callables);
    });

    it('checks nothing with --no-probe', () => {
        expect(callablesToCheck({ ...base, args: ['--no-probe'], firstDeploy: true, created: ['claimFirstAdmin'] })).toEqual([]);
    });

    it('keeps a deploy of some functions to those, so a callable it never deployed is not missing', () => {
        const targets = targetNames(['--only', 'functions:arccms:arccms.claimFirstAdmin,functions:arccms:arccms.custom']);
        expect(targets).toEqual(['claimFirstAdmin', 'custom']);
        expect(callablesToCheck({ ...base, retried: true, targets })).toEqual(['claimFirstAdmin', 'custom-pinSignIn']);
        expect(targetNames(['--only', 'functions'])).toBeNull();
        expect(targetNames(['--only=functions:arccms,hosting'])).toBeNull();
        expect(targetNames(['--project', 'p'])).toBeNull();
        expect(targetNames(['--only', 'hosting'])).toEqual([]);
    });
});

describe('the grant', () => {
    it('is Firebase\'s own: everyone may invoke the callable\'s Cloud Run service', () => {
        expect(serviceName('claimFirstAdmin')).toBe('arccms-claimfirstadmin');
        expect(serviceName('custom-pinSignIn')).toBe('arccms-custom-pinsignin');
        expect(grantArgs('claimFirstAdmin', 'acme-staging', 'us-east1')).toEqual([
            'run', 'services', 'add-iam-policy-binding', 'arccms-claimfirstadmin',
            '--region=us-east1', '--member=allUsers', '--role=roles/run.invoker', '--project=acme-staging', '--quiet',
        ]);
        expect(grantCommand('claimFirstAdmin', 'acme-staging', 'us-east1')).toMatch(/^gcloud run services add-iam-policy-binding arccms-claimfirstadmin /);
    });
});

describe('policyVerdict', () => {
    const target = { projectId: 'acme-staging', region: 'us-east1' };
    const policy = (members: string[]) => async () => ({ status: 0, stdout: JSON.stringify({ bindings: [{ role: 'roles/run.invoker', members }] }), stderr: '' });

    it('reads the access policy, which starts no instance and shows a grant at once', async () => {
        expect(policyArgs('claimFirstAdmin', 'acme-staging', 'us-east1')).toEqual([
            'run', 'services', 'get-iam-policy', 'arccms-claimfirstadmin', '--region=us-east1', '--project=acme-staging', '--format=json',
        ]);
        expect(await policyVerdict('a', { ...target, gcloud: policy(['allUsers']) })).toEqual({ verdict: 'public' });
        expect(await policyVerdict('a', { ...target, gcloud: policy(['serviceAccount:x@y']) })).toEqual({ verdict: 'private' });
        expect(await policyVerdict('a', { ...target, gcloud: async () => ({ status: 0, stdout: '{}', stderr: '' }) })).toEqual({ verdict: 'private' });
    });

    it('tells a missing service from gcloud that cannot answer, and says why', async () => {
        const failing = (stderr: string) => async () => ({ status: 1, stdout: '', stderr });
        expect(await policyVerdict('a', { ...target, gcloud: failing('ERROR: (gcloud.run.services.get-iam-policy) NOT_FOUND: Resource not found') }))
            .toEqual({ verdict: 'missing' });
        expect(await policyVerdict('a', { ...target, gcloud: failing('ERROR: You do not currently have an active account selected.') }))
            .toEqual({ verdict: 'unknown', why: 'ERROR: You do not currently have an active account selected.' });
        expect(await policyVerdict('a', { ...target, gcloud: async () => ({ status: null, stdout: '', stderr: '', missing: true }) }))
            .toMatchObject({ verdict: 'unknown', noGcloud: true });
    });
});

describe('checkAndGrant', () => {
    const target = { projectId: 'acme-staging', region: 'us-east1', log: vi.fn(), wait: async () => undefined };

    it('grants a callable without public access, says so, and calls none', async () => {
        const policy = vi.fn(async (name: string) => ({ verdict: name === 'checkEmailAccount' ? 'public' : 'private' }));
        const call = vi.fn();
        const grant = vi.fn(async () => ({ ok: true }));
        const log = vi.fn();
        const result = await checkAndGrant(['checkEmailAccount', 'claimFirstAdmin'], { ...target, policy, call, grant, log });
        expect(result).toMatchObject({ blocked: [], missing: [], granted: ['claimFirstAdmin'], unchecked: [] });
        expect(grant).toHaveBeenCalledTimes(1);
        expect(call).not.toHaveBeenCalled();
        expect(log.mock.calls.join('\n')).toMatch(/Granted it now \(allUsers as roles\/run\.invoker\): claimFirstAdmin/);
    });

    it('reports one it could not grant, with why and the line to run, and one not deployed', async () => {
        const policy = vi.fn(async (name: string) => ({ verdict: name === 'gone' ? 'missing' : 'private' }));
        const grant = async () => ({ ok: false, why: 'PERMISSION_DENIED: Permission denied on resource' });
        const result = await checkAndGrant(['claimFirstAdmin', 'gone'], { ...target, policy, grant });
        expect(result).toMatchObject({ blocked: ['claimFirstAdmin'], missing: ['gone'], granted: [] });
        const problem = accessProblem(result, 'acme-staging', 'us-east1');
        expect(problem).toContain('gcloud run services add-iam-policy-binding arccms-claimfirstadmin');
        expect(problem).toContain('PERMISSION_DENIED');
        expect(problem).toContain('Not deployed: gone');
        expect(problem).not.toMatch(/[–—]/);
        expect(accessProblem({ blocked: [], missing: [] }, 'p', 'r')).toBeNull();
    });

    it('without gcloud, calls the callable, and gives one just created a minute before calling it blocked', async () => {
        const policy = async () => ({ verdict: 'unknown', why: 'gcloud is not installed', noGcloud: true });
        // Firebase's own grant reaches the address on the second look.
        let looks = 0;
        const call = vi.fn(async (name: string) => (name === 'fresh' && ++looks < 2 ? 'blocked' : name === 'silent' ? 'no-response' : 'reachable'));
        const wait = vi.fn(async () => undefined);
        const grant = vi.fn(async () => ({ ok: false, why: 'gcloud is not installed' }));
        const log = vi.fn();
        const result = await checkAndGrant(['fresh', 'silent'], { ...target, policy, call, grant, wait, log });
        expect(result).toMatchObject({ blocked: [], granted: [], unchecked: ['silent'] });
        expect(wait).toHaveBeenCalled();
        expect(grant).not.toHaveBeenCalled();
        // One that did not answer is not counted as fine.
        expect(log.mock.calls.join('\n')).toContain('Could not check 1 callable(s): silent');
        expect(log.mock.calls.join('\n')).not.toContain('All 2 callable(s) can be called');
    });

    it('checks nothing when there is nothing to check', async () => {
        const policy = vi.fn();
        expect(await checkAndGrant([], { ...target, policy })).toMatchObject({ blocked: [], missing: [], granted: [] });
        expect(policy).not.toHaveBeenCalled();
    });
});
