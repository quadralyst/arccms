import { describe, it, expect, vi } from 'vitest';
import { resolveConfig } from 'vitest/node';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
// @ts-expect-error: plain ESM script without type declarations
import { onlyServerSpecs } from '../vitest-only-server.mjs';

// Loaded for its settings only: the plugins do not need to start.
vi.mock('@analogjs/vite-plugin-angular', () => ({ default: () => ({ name: 'angular-stub' }) }));
vi.mock('../vite-arc-site', () => ({ arcSite: () => ({ name: 'arc-site-stub' }) }));

const argv = (...args: string[]) => ['node', 'vitest.mjs', ...args];

async function projects() {
    const saved = process.argv;
    process.argv = argv('run');
    vi.resetModules();
    try {
        const { default: config } = await import('../../vitest.config');
        return config.test!.projects as { plugins?: unknown[]; test: Record<string, any> }[];
    } finally {
        process.argv = saved;
    }
}

describe('the test settings', () => {
    it('caps the memory of a worker where Vitest reads it, or a long run dies with "Worker exited unexpectedly"', async () => {
        // What Vitest itself resolves for the whole run. Its pool takes the limit from here and
        // ignores one set in a project, so none may be there looking as if it worked.
        const { vitestConfig } = await resolveConfig({ root: resolve(__dirname, '../..'), config: 'vitest.config.ts' });
        expect(vitestConfig.vmMemoryLimit).toBe('1500MB');
        const all = await projects();
        expect(all.filter((project) => 'vmMemoryLimit' in project.test)).toEqual([]);
        // The limit covers only the vm pools, and the Angular plugin picks one when none is named.
        expect(all.find((project) => project.test.name === 'app')!.test.pool).toBe('vmThreads');
    }, 30_000);

    it('keeps Angular out of the server project, or one functions spec costs 35 seconds again', async () => {
        const server = (await projects()).find((project) => project.test.name === 'server')!;
        expect(server.plugins ?? []).toEqual([]);
        expect(server.test.environment).toBe('node');
        expect(server.test.setupFiles).toEqual(['functions/src/__tests__/setup.ts']);
    });

    it('runs every spec in the repo in exactly one project', async () => {
        const all = await projects();
        const specs = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.spec.ts'], { encoding: 'utf8' }).split('\n').filter(Boolean)
            .filter((file) => !file.startsWith('tests/rules/'));
        expect(specs.length).toBeGreaterThan(500);
        const wrong = specs.filter((file) => all.filter((project) => project.test.include.some((glob: string) => file.startsWith(glob.split('**')[0]))).length !== 1);
        expect(wrong).toEqual([]);
    });
});

describe('leaving the Angular compiler out of a run', () => {
    it('happens when a run names only functions or scripts specs', () => {
        expect(onlyServerSpecs(argv('run', 'functions/src/__tests__/x.spec.ts'))).toBe(true);
        expect(onlyServerSpecs(argv('run', './scripts/__tests__/docs'))).toBe(true);
        expect(onlyServerSpecs(argv('run', 'functions', 'scripts'))).toBe(true);
        expect(onlyServerSpecs(argv('run', 'functions/src/a.spec.ts', '--silent=passed-only'))).toBe(true);
        expect(onlyServerSpecs(argv('run', 'functions/src/a.spec.ts', '-t', 'some name'))).toBe(true);
    });

    it('never happens when a spec of the app could be meant', () => {
        expect(onlyServerSpecs(argv())).toBe(false);
        expect(onlyServerSpecs(argv('run'))).toBe(false);
        expect(onlyServerSpecs(argv('run', 'src/app/a.spec.ts'))).toBe(false);
        expect(onlyServerSpecs(argv('run', 'functions/src/a.spec.ts', 'src/app/a.spec.ts'))).toBe(false);
        expect(onlyServerSpecs(argv('run', 'interpolate'))).toBe(false);
        expect(onlyServerSpecs(argv('run', 'custom/tool.spec.ts'))).toBe(false);
        expect(onlyServerSpecs(argv('run', 'functions/src/a.spec.ts', '--maxWorkers', '5'))).toBe(false);
        expect(onlyServerSpecs(argv('run', '--project', 'app', 'functions/src/a.spec.ts'))).toBe(false);
        expect(onlyServerSpecs(argv('run', '--project=app', 'functions/src/a.spec.ts'))).toBe(false);
    });
});
