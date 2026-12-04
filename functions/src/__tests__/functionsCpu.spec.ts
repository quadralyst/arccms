/**
 * Less CPU for the light functions (functions-cpu.ts): ARC_FUNCTIONS_CPU=light, read when
 * the functions are deployed, gives the functions on the default memory the CPU that goes
 * with it and one call at a time. A new project held to 20 vCPU then fits about a hundred
 * instances. Unset changes nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import { RESET_VALUE } from 'firebase-functions/v2/options';
import { applyFunctionsCpu, functionsCpuNotice, functionsCpuSetting, parseFunctionsCpu } from '../functions-cpu.js';

type Endpoint = { platform: string; availableMemoryMb?: unknown; cpu?: unknown; concurrency?: unknown };

/** A second generation function as firebase-functions makes one: its endpoint is a plain value. */
function v2(endpoint: Partial<Endpoint> = {}): { (): void; __endpoint: Endpoint } {
    const fn = (() => undefined) as unknown as { (): void; __endpoint: Endpoint };
    fn.__endpoint = { platform: 'gcfv2', ...endpoint };
    return fn;
}

/** A first generation function: its endpoint is a getter, which throws outside Firebase. */
function v1(): () => void {
    const fn = () => undefined;
    Object.defineProperty(fn, '__endpoint', { get: () => { throw new Error('GCLOUD_PROJECT is not set'); } });
    return fn;
}

describe('parseFunctionsCpu', () => {
    it('takes light, standard or nothing', () => {
        expect(parseFunctionsCpu('light')).toBe('light');
        expect(parseFunctionsCpu(' Light ')).toBe('light');
        expect(parseFunctionsCpu('standard')).toBe('standard');
        expect(parseFunctionsCpu('')).toBe('standard');
        expect(parseFunctionsCpu(undefined)).toBe('standard');
    });

    it('stops the deploy on anything else, saying what to write', () => {
        for (const value of ['0.5', 'gcf_gen1', 'low', '1']) {
            expect(() => parseFunctionsCpu(value)).toThrow(/ARC_FUNCTIONS_CPU: .* Write light/);
        }
    });
});

describe('functionsCpuSetting', () => {
    const files = (map: Record<string, string>) => (file: string) => map[file] ?? null;

    it('takes the environment first, then the project file, then functions/.env', () => {
        const read = files({ '.env.staging': 'ARC_FUNCTIONS_CPU=light\n', '.env': 'ARC_FUNCTIONS_CPU=standard\n' });
        expect(functionsCpuSetting({ ARC_FUNCTIONS_CPU: 'standard', GCLOUD_PROJECT: 'staging' }, read)).toBe('standard');
        expect(functionsCpuSetting({ GCLOUD_PROJECT: 'staging' }, read)).toBe('light');
        expect(functionsCpuSetting({ GCLOUD_PROJECT: 'production' }, read)).toBe('standard');
        expect(functionsCpuSetting({}, files({}))).toBe('standard');
    });
});

describe('applyFunctionsCpu', () => {
    it('with light, gives the default-memory functions gcf_gen1 and one call at a time', () => {
        // Firebase marks a memory nobody gave with its reset value (shown as null).
        const group = { checkEmailAccount: v2({ availableMemoryMb: RESET_VALUE }), webhook: v2({ availableMemoryMb: 256 }), custom: { pinSignIn: v2() } };
        expect(applyFunctionsCpu(group, 'light')).toEqual(['checkEmailAccount', 'webhook', 'custom-pinSignIn']);
        for (const fn of [group.checkEmailAccount, group.webhook, group.custom.pinSignIn]) {
            expect(fn.__endpoint).toMatchObject({ cpu: 'gcf_gen1', concurrency: 1 });
        }
    });

    it('leaves a function that asks for more memory or its own CPU, and never reads a first generation one', () => {
        const group = {
            reindexSearch: v2({ availableMemoryMb: 512 }), scheduledTasks: v2({ availableMemoryMb: 1024 }), own: v2({ cpu: 2 }),
            busy: v2({ concurrency: 40 }), legacy: v1(),
        };
        expect(applyFunctionsCpu(group, 'light')).toEqual([]);
        expect(applyFunctionsCpu(group, 'standard')).toEqual([]);
        expect(group.busy.__endpoint).toMatchObject({ concurrency: 40 });
        expect(group.busy.__endpoint).not.toHaveProperty('cpu');
        expect(group.reindexSearch.__endpoint).not.toHaveProperty('cpu');
        expect(group.scheduledTasks.__endpoint).not.toHaveProperty('cpu');
        expect(group.own.__endpoint).toMatchObject({ cpu: 2 });
        expect(group.own.__endpoint).not.toHaveProperty('concurrency');
    });

    it('without light, names 1 vCPU, so a project that used light goes back to it', () => {
        // The Firebase CLI keeps a deployed function's CPU when the build names none (found in review 2026-12-04).
        const group = { checkEmailAccount: v2({ availableMemoryMb: RESET_VALUE, concurrency: RESET_VALUE }), big: v2({ availableMemoryMb: 512 }) };
        expect(applyFunctionsCpu(group, 'standard')).toEqual(['checkEmailAccount']);
        expect(group.checkEmailAccount.__endpoint).toMatchObject({ cpu: 1 });
        // Concurrency stays unset: the CLI gives a function of 1 vCPU its 80 calls at once.
        expect(group.checkEmailAccount.__endpoint.concurrency).toBe(RESET_VALUE);
        expect(group.big.__endpoint).not.toHaveProperty('cpu');
        expect(functionsCpuNotice('standard', ['checkEmailAccount'])).toBeNull();
        expect(functionsCpuNotice('light', ['a', 'b'])).toMatch(/ARC_FUNCTIONS_CPU=light: 2 function\(s\)/);
    });
});

describe('the shipped functions', () => {
    it('keep 1 vCPU by default, and with light the heavy ones keep theirs', async () => {
        // As a deploy reads it, but never from this checkout's own .env files.
        expect(functionsCpuSetting({}, () => null)).toBe('standard');
        vi.stubEnv('GCLOUD_PROJECT', 'demo-test');
        try {
            const arccms = (await (await import('../load-functions.js')).loadFunctions(undefined)) as Record<string, unknown>;
            const light = applyFunctionsCpu(arccms, 'light');
            expect(light.length).toBeGreaterThan(50);
            expect(light).toContain('checkEmailAccount');
            for (const heavy of ['scheduledTasks', 'reindexSearch', 'generateMediaImages', 'processPublishQueue', 'regenerateSeoFiles']) {
                expect(light).not.toContain(heavy);
            }
            // A fresh build, as a deploy without light reads it: the same functions, named 1 vCPU.
            vi.resetModules();
            const standard = (await (await import('../load-functions.js')).loadFunctions(undefined)) as Record<string, unknown>;
            expect(applyFunctionsCpu(standard, 'standard')).toEqual(light);
        } finally {
            vi.unstubAllEnvs();
        }
    }, 60_000);
});
