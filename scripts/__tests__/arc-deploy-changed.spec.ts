/**
 * Only what changed (scripts/arc-deploy-changes.mjs): the app's own functions one by one, and
 * `npm run deploy -- --changed` (scripts/arc-deploy.mjs, runChanged), which must pick the same
 * functions as the guided deploy's "Only the functions changed since the last deploy".
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    NEW_FUNCTION, TARGET_PATHS, affectedFunctions, changedPlan, deployableNames, functionsChange, functionsGraph, localHashes, planText, removedFunctions,
} from '../arc-deploy-changes.mjs';
import { deployChoices } from '../arc-deploy-menu.mjs';
import { changedFlagsProblem, runChanged, runDeploy, splitChangedFlags } from '../arc-deploy.mjs';
import { gitHead } from '../arc-deploy-state.mjs';

// An app shaped like a real one: eight functions of its own over six files, and one core function.
const graph = functionsGraph([
    ['init.ts', 'export const db = 1;'],
    ['search/search.ts', "import { db } from '../init.js';\nexport const search = onCall(async () => {});"],
    ['custom/index.ts', [
        "export * from './scan/callables.js';", "export * from './value/callables.js';", "export * from './vault/callables.js';",
        "export * from './dashboard/callables.js';", "export * from './notes/callables.js';", "export * from './notes/triggers.js';",
    ].join('\n')],
    ['custom/scan/scans.ts', "import { db } from '../../init.js';\nexport function recentScans() {}"],
    ['custom/scan/callables.ts', "import { recentScans } from './scans.js';\nexport const listScans = onCall(async () => {});\nexport const saveScan = onCall(async () => {});"],
    ['custom/value/callables.ts', "import { db } from '../../init.js';\nexport function estimate() {}\nexport const estimateValue = onCall(async () => {});"],
    ['custom/vault/callables.ts', "import { recentScans } from '../scan/scans.js';\nexport const vaultItems = onCall(async () => {});"],
    ['custom/dashboard/callables.ts', "import { estimate } from '../value/callables.js';\nexport const dashboard = onCall(async () => {});"],
    ['custom/notes/callables.ts', "import { db } from '../../init.js';\nexport const addNote = onCall(async () => {});\nexport const listNotes = onCall(async () => {});"],
    ['custom/notes/triggers.ts', "export const onNoteWritten = onDocumentWritten('notes/{id}', async () => {});"],
]);
const app = ['addNote', 'dashboard', 'estimateValue', 'listNotes', 'listScans', 'onNoteWritten', 'saveScan', 'vaultItems'].map((n) => `custom.${n}`);
const deployable = [...app, 'search'];
const changed = ['functions/src/custom/scan/scans.ts', 'functions/src/custom/value/callables.ts'];
const reached = ['custom.dashboard', 'custom.estimateValue', 'custom.listScans', 'custom.saveScan', 'custom.vaultItems'];

describe("the app's own functions, one by one", () => {
    it('a change to app files reaches only the app functions that import them, directly or not', () => {
        const res = affectedFunctions({ graph, changed, deployable, previous: deployable });
        expect(res.all).toBe(false);
        // A full deploy sends 9 here and the whole app group 8: these are the 5 that use the changed files.
        expect(res.names).toEqual(reached);
        expect(res.why['custom.vaultItems']).toBe('functions/src/custom/scan/scans.ts');
        expect(res.why['custom.dashboard']).toBe('functions/src/custom/value/callables.ts');
        expect(functionsChange({ files: changed, graph, deployable, previous: deployable }).targets)
            .toEqual(reached.map((n) => `functions:arccms:arccms.${n}`));
    });

    it('finds a function by the build\'s map, even under another name, and the source when the map lacks it', () => {
        const renamed = ['custom.scanList', 'custom.addNote', 'search'];
        const map = { 'custom.scanList': ['custom/scan/callables.js', 'listScans'], 'custom.addNote': ['custom/notes/callables.js', 'addNote'] };
        expect(affectedFunctions({ graph, changed, deployable: renamed, previous: renamed, map }).names).toEqual(['custom.scanList']);
        // Without the map, a name the source does not define goes whenever the source changed.
        expect(affectedFunctions({ graph, changed, deployable: renamed, previous: renamed }).names).toEqual(['custom.scanList']);
        // With it, a change elsewhere in the app reaches neither.
        expect(affectedFunctions({ graph, changed: ['functions/src/custom/notes/triggers.ts'], deployable: renamed, previous: renamed, map }).names)
            .toEqual([]);
    });

    it("sends every app function, and no core one, when the app's entry file changes", () => {
        expect(affectedFunctions({ graph, changed: ['functions/src/custom/index.ts'], deployable, previous: deployable }).names).toEqual(app);
    });

    it('a core change reaches app functions that import it', () => {
        expect(affectedFunctions({ graph, changed: ['functions/src/init.ts'], deployable, previous: deployable }).names)
            .toEqual(['custom.addNote', 'custom.dashboard', 'custom.estimateValue', 'custom.listNotes', 'custom.listScans', 'custom.saveScan', 'custom.vaultItems', 'search']);
    });

    it('reads a record from before, which named the app group custom, without calling every app function new or the group removed', () => {
        const old = ['custom', 'search'];
        expect(affectedFunctions({ graph, changed: [], deployable, previous: old }).names).toEqual([]);
        expect(removedFunctions(old, deployable)).toEqual([]);
        expect(removedFunctions(old, ['search'])).toEqual(['custom']);
        expect(affectedFunctions({ graph, changed: [], deployable, previous: ['search'] }).why['custom.addNote']).toBe(NEW_FUNCTION);
    });

    it('lists the app functions of a build by their path in the group', () => {
        const fn = () => undefined;
        const cloud = Object.assign(fn, { __endpoint: {} });
        const made = () => Object.assign(() => undefined, { __endpoint: {} });
        expect(deployableNames({ search: cloud, custom: { hello: made(), admin: { tidy: made() }, helper: 1 }, notAFunction: 2 }))
            .toEqual(['custom.admin.tidy', 'custom.hello', 'search']);
        expect(deployableNames({ search: made(), custom: {} })).toEqual(['search']);
    });
});

describe('what git does not show, or shows another way', () => {
    it('follows imports in double quotes, bare ones and ones read later', () => {
        const styles = functionsGraph([
            ['custom/a.ts', 'import { x } from "./lib/x.js";\nexport const fa = onCall(async () => {});'],
            ['custom/b.ts', "import './lib/x.js';\nexport const fb = onCall(async () => {});"],
            ['custom/c.ts', 'export const fc = onCall(async () => { await import("./lib/x.js"); });'],
            ['custom/d.ts', "import { y } from './lib/y.js';\nexport const fd = onCall(async () => {});"],
            ['custom/lib/x.ts', 'export const x = 1;'], ['custom/lib/y.ts', 'export const y = 1;'],
        ]);
        const all = ['custom.fa', 'custom.fb', 'custom.fc', 'custom.fd'];
        expect(affectedFunctions({ graph: styles, changed: ['functions/src/custom/lib/x.ts'], deployable: all, previous: all }).names).toEqual(all.slice(0, 3));
    });

    it('the website list covers every script its build imports, and the files that set it up', () => {
        const root = resolve(__dirname, '../..');
        const covered = (path: string) => TARGET_PATHS.website.some((re) => re.test(path));
        const seen = new Set<string>();
        const walk = (path: string) => {
            for (const [, , name] of readFileSync(join(root, path), 'utf8').matchAll(/(?:from|import)\s*\(?(['"])(\.{1,2}\/[^'"]+)\1/g)) {
                const base = join(dirname(path), name);
                const file = [base, `${base}.ts`, `${base}.mjs`].find((p) => /\.\w+$/.test(p) && existsSync(join(root, p)));
                if (!file?.startsWith('scripts/') || seen.has(file)) continue;
                seen.add(file);
                walk(file);
            }
        };
        walk('vite.config.ts');
        expect(seen.size).toBeGreaterThan(8);
        expect([...seen].filter((path) => !covered(path))).toEqual([]);
        for (const path of ['firebase.json', 'tsconfig.app.json', 'arccms.config.json', 'scripts/arc-website-build.mjs']) expect(covered(path), path).toBe(true);
        // Every website build counts itself here: listing it would deploy the website every time.
        expect(covered('custom/package.json')).toBe(false);
        for (const part of ['rules', 'storage'] as const) expect(TARGET_PATHS[part].some((re) => re.test('scripts/arc-rules-build.mjs'))).toBe(true);
    });

    it('hashes the ignored files as they are now, and an absent one as nothing', () => {
        const root = mkdtempSync(join(tmpdir(), 'arc-local-'));
        try {
            mkdirSync(join(root, 'functions'));
            writeFileSync(join(root, 'functions/.env.acme-dev'), 'ARC_KEEP_WARM=1');
            const first = localHashes('acme-dev', root);
            expect(first.functions['functions/.env.acme-dev']).toMatch(/^[0-9a-f]{64}$/);
            expect(first.website).toEqual({ 'arccms.config.json': '', 'src/environments/firebase-web.acme-dev.ts': '' });
            writeFileSync(join(root, 'functions/.env.acme-dev'), 'ARC_KEEP_WARM=2');
            expect(localHashes('acme-dev', root).functions).not.toEqual(first.functions);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('npm run deploy -- --changed', () => {
    const logs: string[] = [];
    beforeEach(() => {
        logs.length = 0;
        vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });
        vi.spyOn(console, 'error').mockImplementation((...a) => { logs.push(a.join(' ')); });
    });
    afterEach(() => vi.restoreAllMocks());

    const files = [...changed, 'firestore.app.rules', 'src/app/page.ts', 'docs/index.html'];
    const recorded = (names = deployable) => ({
        deployed: {
            'acme-dev': {
                functions: { commit: 'base1', at: 't0', names }, rules: { commit: 'base1', at: 't0' },
                storage: { commit: 'base1', at: 't0' }, website: { commit: 'base1', at: 't0' },
            },
        },
    });
    const deps = (state: object, extra: Record<string, unknown> = {}) => {
        const deploy = vi.fn(async () => ({ status: 0, created: [] }));
        const writeState = vi.fn();
        const seed = vi.fn();
        return {
            deploy, writeState, seed,
            options: {
                seed,
                readFunctions: async () => ({ deployable, map: null }), graph, config: {}, uncommitted: new Set(['src/app/page.ts']), local: {},
                filesSince: (commit: string) => (commit === 'base1' || commit === 'abc123' ? files : null),
                readState: () => state, writeState, deploy, ...extra,
            },
        };
    };
    const onlyOf = (args: string[]) => args[args.indexOf('--only') + 1].split(',');

    it('with a recorded baseline deploys the same functions as the guided deploy\'s choice, and the other parts that changed', async () => {
        const { deploy, options } = deps(recorded());
        expect((await runChanged(['--changed', '--project', 'acme-dev'], options)).status).toBe(0);
        const only = onlyOf(deploy.mock.calls[0][0]);
        const menu = functionsChange({ files, graph, deployable, previous: deployable });
        const choice = deployChoices({ websiteOn: true, changed: { names: menu.names, targets: menu.targets } })[0];
        expect(choice.key).toBe('changed');
        expect(only.filter((t) => t.startsWith('functions'))).toEqual(choice.only);
        expect(only.filter((t) => !t.startsWith('functions'))).toEqual(['firestore', 'hosting']);
        // Before deploying: each target and the file that brought it in, uncommitted ones marked.
        const text = logs.join('\n');
        expect(text).toContain('functions:arccms:arccms.custom.vaultItems');
        expect(text).toMatch(/hosting\s+src\/app\/page\.ts \(not committed\)/);
        expect(text).toMatch(/firestore\s+firestore\.app\.rules/);
        expect(deploy.mock.calls[0][1]).toMatchObject({ built: true, record: false });
    });

    it('publishes the static pages again after deploying the website, and not without it', async () => {
        const withSite = deps(recorded());
        await runChanged(['--changed', '--project', 'acme-dev'], withSite.options);
        expect(withSite.seed).toHaveBeenCalledWith('acme-dev');
        const noSite = deps(recorded(), { filesSince: () => changed });
        await runChanged(['--changed', '--project', 'acme-dev'], noSite.options);
        expect(noSite.seed).not.toHaveBeenCalled();
    });

    it('after the deploy, records every part it compared at the current commit, the functions with their names', async () => {
        const { writeState, options } = deps(recorded());
        await runChanged(['--changed', '--project', 'acme-dev'], options);
        const saved = writeState.mock.calls[0][0].deployed['acme-dev'];
        expect(saved.functions).toMatchObject({ commit: gitHead(), names: deployable });
        for (const part of ['rules', 'storage', 'website']) expect(saved[part].commit).toBe(gitHead());
    });

    const ENV = 'functions/.env.acme-dev';
    const withEnv = (hash: string) => {
        const state = recorded() as any;
        state.deployed['acme-dev'].functions.local = { [ENV]: hash };
        return state;
    };

    it('deploys every function when the project\'s ignored .env file holds something else than at the last deploy', async () => {
        const extra = { filesSince: () => [], local: { functions: { [ENV]: 'new' } } };
        const { deploy, writeState, options } = deps(withEnv('old'), extra);
        await runChanged(['--changed', '--project', 'acme-dev'], options);
        expect(onlyOf(deploy.mock.calls[0][0])).toEqual(['functions:arccms']);
        expect(logs.join('\n')).toContain(`(${ENV})`);
        expect(writeState.mock.calls[0][0].deployed['acme-dev'].functions.local).toBeTruthy();

        const same = deps(withEnv('new'), extra);
        await runChanged(['--changed', '--project', 'acme-dev'], same.options);
        expect(same.deploy).not.toHaveBeenCalled();
        expect(logs.join('\n')).toContain('Nothing to deploy');
    });

    it('says when it cannot tell, as no deploy recorded what the file held', async () => {
        const { deploy, options } = deps(recorded(), { filesSince: () => [], local: { functions: { [ENV]: 'new' } } });
        await runChanged(['--changed', '--project', 'acme-dev'], options);
        expect(deploy).not.toHaveBeenCalled();
        expect(logs.join('\n')).toContain(`Not compared: ${ENV}.`);
    });

    it('looks again at files the last deploy sent uncommitted, which may have been put back', async () => {
        const state = recorded() as any;
        state.deployed['acme-dev'].website.dirty = ['src/app/tried.ts'];
        const { deploy, options } = deps(state, { filesSince: () => [] });
        await runChanged(['--changed', '--project', 'acme-dev'], options);
        expect(onlyOf(deploy.mock.calls[0][0])).toEqual(['hosting']);
    });

    it('--since never marks a part as up to date that was last recorded before it and not deployed whole', async () => {
        // The rules changed since abc123 and deploy whole; storage and the functions did not, or not all.
        const { writeState, options } = deps(recorded(), { filesSince: () => [...changed, 'firestore.rules'], isAncestor: () => false });
        await runChanged(['--changed', '--since', 'abc123', '--project', 'acme-dev'], options);
        const saved = writeState.mock.calls[0][0].deployed['acme-dev'];
        expect(saved.rules.commit).toBe(gitHead());
        for (const part of ['functions', 'storage', 'website']) expect(saved[part].commit, part).toBe('base1');
        expect(logs.join('\n')).toContain('Not recorded as up to date: functions.');
        // Recorded at that commit or later: everything in between was looked at.
        const later = deps(recorded(), { isAncestor: () => true });
        await runChanged(['--changed', '--since', 'abc123', '--project', 'acme-dev'], later.options);
        expect(later.writeState.mock.calls[0][0].deployed['acme-dev'].storage.commit).toBe(gitHead());
    });

    it('a dry run records nothing and publishes no page', async () => {
        const { deploy, writeState, seed, options } = deps(recorded());
        expect((await runChanged(['--changed', '--dry-run', '--project', 'acme-dev'], options)).status).toBe(0);
        expect(deploy.mock.calls[0][0]).toContain('--dry-run');
        expect(writeState).not.toHaveBeenCalled();
        expect(seed).not.toHaveBeenCalled();
    });

    it('records nothing when the deploy fails', async () => {
        const { deploy, writeState, seed, options } = deps(recorded());
        deploy.mockResolvedValueOnce({ status: 1, created: [] });
        expect((await runChanged(['--changed', '--project', 'acme-dev'], options)).status).toBe(1);
        expect(writeState).not.toHaveBeenCalled();
        expect(seed).not.toHaveBeenCalled();
    });

    it('stops on a function removed since the last deploy, naming it', async () => {
        const { deploy, options } = deps(recorded([...deployable, 'custom.oldReport', 'retiredCore']));
        expect((await runChanged(['--changed', '--project', 'acme-dev'], options)).status).toBe(1);
        expect(deploy).not.toHaveBeenCalled();
        const text = logs.join('\n');
        expect(text).toContain('custom.oldReport');
        expect(text).toContain('retiredCore');
        expect(text).toContain('--only functions:arccms --project <alias> --yes');
    });

    it('with no record and no --since, deploys nothing and says why', async () => {
        const { deploy, options } = deps({});
        expect((await runChanged(['--changed', '--project', 'acme-dev'], options)).status).toBe(1);
        expect(deploy).not.toHaveBeenCalled();
        expect(logs.join('\n')).toContain('no record of an earlier deploy');
        expect(logs.join('\n')).toContain('--since <commit>');
    });

    it('--since sets the baseline when there is no record; a commit git does not know deploys nothing', async () => {
        const { deploy, options } = deps({});
        expect((await runChanged(['--changed', '--since', 'abc123', '--project', 'acme-dev'], options)).status).toBe(0);
        expect(onlyOf(deploy.mock.calls[0][0])).toContain('functions:arccms:arccms.custom.listScans');
        expect(logs.join('\n')).toContain('since abc123');
        const again = deps({});
        expect((await runChanged(['--changed', '--since=nope', '--project', 'acme-dev'], again.options)).status).toBe(1);
        expect(again.deploy).not.toHaveBeenCalled();
    });

    it('--plan prints the targets and deploys nothing', async () => {
        const { deploy, writeState, options } = deps(recorded());
        expect((await runChanged(['--changed', '--plan', '--project', 'acme-dev'], options)).status).toBe(0);
        expect(deploy).not.toHaveBeenCalled();
        expect(writeState).not.toHaveBeenCalled();
        expect(logs.join('\n')).toContain('functions:arccms:arccms.custom.saveScan');
    });

    it('deploys every function, and says why, when a change reaches them all', async () => {
        const { deploy, options } = deps(recorded(), { filesSince: () => ['functions/package.json'] });
        await runChanged(['--changed', '--project', 'acme-dev', '--yes'], options);
        expect(onlyOf(deploy.mock.calls[0][0])).toEqual(['functions:arccms']);
        expect(deploy.mock.calls[0][0]).toContain('--yes');
        expect(logs.join('\n')).toContain('A change reaches every function, so all of them deploy (functions/package.json)');
    });

    it('deploys nothing when nothing changed', async () => {
        const { deploy, options } = deps(recorded(), { filesSince: () => ['docs/index.html'] });
        expect((await runChanged(['--changed', '--project', 'acme-dev'], options)).status).toBe(0);
        expect(deploy).not.toHaveBeenCalled();
        expect(logs.join('\n')).toContain('Nothing to deploy');
    });

    it('leaves out storage and the website when the project has neither', async () => {
        const { deploy, options } = deps(recorded(), { config: { hostingSite: 'none', databaseId: 'arccms' } });
        await runChanged(['--changed', '--project', 'acme-dev'], options);
        expect(onlyOf(deploy.mock.calls[0][0]).filter((t) => !t.startsWith('functions'))).toEqual(['firestore']);
    });

    it('reads its options and refuses ones that do not fit', () => {
        expect(splitChangedFlags(['--changed', '--since', 'abc', '--plan', '--project', 'x'])).toEqual({
            changed: true, plan: true, since: 'abc', rest: ['--project', 'x'],
        });
        expect(changedFlagsProblem(splitChangedFlags(['--changed', '--only', 'hosting']))).toContain('no --only');
        expect(changedFlagsProblem(splitChangedFlags(['--plan']))).toContain('go with --changed');
        expect(changedFlagsProblem(splitChangedFlags(['--changed', '--since']))).toContain('needs a commit');
        expect(changedFlagsProblem(splitChangedFlags(['--changed', '--project', 'x']))).toBe('');
    });

    it('says which parts it could not compare', () => {
        const plan = changedPlan({
            history: { functions: { commit: 'base1', names: deployable } }, filesSince: (c: string) => (c === 'base1' ? changed : null),
            functions: { graph, deployable, map: null },
        });
        expect(plan.parts).toEqual(['functions']);
        expect(plan.missing.map((m: { part: string }) => m.part)).toEqual(['rules', 'storage', 'website']);
        expect(planText(plan, { projectId: 'acme-dev' }).join('\n')).toContain('Not compared: rules.');
    });
});
