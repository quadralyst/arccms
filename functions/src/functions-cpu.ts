/**
 * Less CPU for the light functions, on a project that sets it (docs/app/functions.html#cpu):
 *
 *     # functions/.env.YOUR_PROJECT
 *     ARC_FUNCTIONS_CPU=light
 *
 * Every function gets 1 whole vCPU and takes 80 calls at once unless told otherwise. A new
 * Google Cloud project may run only 20 vCPU of them per region, and Google refuses a raise
 * until the project has some history, so opening the app (10 to 15 functions starting at
 * once) can go over it: Cloud Run then answers 503, which a browser reports as a CORS error.
 * `light` gives each function on the default memory (256 MiB) the CPU that goes with its
 * memory (`gcf_gen1`, about 0.167 vCPU) and one call at a time, as Cloud Run requires below
 * 1 vCPU. A function that asks for more memory, or names its own CPU or concurrency, keeps
 * its own. So does one whose endpoint Firebase computes when read (every first generation
 * function, and second generation Storage triggers): it is never read.
 *
 * Unset, or `standard`, writes `cpu: 1` on the same functions, which is what they get anyway.
 * It has to be written: the Firebase CLI keeps a deployed function's CPU when the build
 * names none, so a project that used `light` would otherwise stay on it.
 *
 * Read when the functions are deployed, like ARC_KEEP_WARM (keep-warm.ts).
 */
import { RESET_VALUE } from 'firebase-functions/v2/options';
import { deploySetting } from './keep-warm.js';

export const FUNCTIONS_CPU_KEY = 'ARC_FUNCTIONS_CPU';
/** The memory a function gets when it names none, in MB. */
export const DEFAULT_MEMORY_MB = 256;

export type FunctionsCpu = 'standard' | 'light';

/** The setting's value; a mistake throws, which stops the deploy. */
export function parseFunctionsCpu(value: string | undefined): FunctionsCpu {
    const word = (value ?? '').trim().toLowerCase();
    if (word === '' || word === 'standard') return 'standard';
    if (word === 'light') return 'light';
    throw new Error(
        `${FUNCTIONS_CPU_KEY}: "${value}" is not a choice. Write light for less CPU on the light functions ` +
            `(a new project held to 20 vCPU), or leave it out for 1 vCPU each.`,
    );
}

/** The setting for this deploy. */
export function functionsCpuSetting(
    env: Record<string, string | undefined> = process.env,
    read?: (file: string) => string | null,
): FunctionsCpu {
    return parseFunctionsCpu(read ? deploySetting(FUNCTIONS_CPU_KEY, env, read) : deploySetting(FUNCTIONS_CPU_KEY, env));
}

type Endpoint = { platform?: string; availableMemoryMb?: unknown; cpu?: unknown; concurrency?: unknown };

/** An option the function did not give: absent, or Firebase's marker for the platform's default. */
function unset(value: unknown): boolean {
    return value === undefined || value === null || value instanceof (RESET_VALUE.constructor as new () => unknown);
}

/** A function on the default memory: none given, or 256 MiB at most. */
function onDefaultMemory(endpoint: Endpoint): boolean {
    const memory = endpoint.availableMemoryMb;
    return unset(memory) || (typeof memory === 'number' && memory <= DEFAULT_MEMORY_MB);
}

/**
 * On every second generation function of a build group that runs on the default memory and
 * names no CPU or concurrency of its own: with `light`, sets `cpu: 'gcf_gen1'` and
 * `concurrency: 1`; with `standard`, `cpu: 1`, and the CLI then gives it 80 calls at once.
 * Returns the names it set (nested groups joined with `-`), for the deploy to say.
 */
export function applyFunctionsCpu(group: Record<string, unknown>, cpu: FunctionsCpu): string[] {
    const changed: string[] = [];
    const visit = (node: Record<string, unknown>, prefix: string) => {
        for (const [key, value] of Object.entries(node)) {
            const name = prefix + key;
            // A first generation function's endpoint is a getter that throws outside Firebase: never read it.
            const own = typeof value === 'function' ? Object.getOwnPropertyDescriptor(value, '__endpoint') : undefined;
            if (own && 'value' in own) {
                const endpoint = own.value as Endpoint | undefined;
                if (endpoint?.platform === 'gcfv2' && onDefaultMemory(endpoint) && unset(endpoint.cpu) && unset(endpoint.concurrency)) {
                    if (cpu === 'light') {
                        endpoint.cpu = 'gcf_gen1';
                        endpoint.concurrency = 1;
                    } else {
                        endpoint.cpu = 1;
                    }
                    changed.push(name);
                }
            } else if (value && typeof value === 'object' && !Array.isArray(value)) {
                visit(value as Record<string, unknown>, `${name}-`);
            }
        }
    };
    visit(group, '');
    return changed;
}

/** What a deploy says about the setting, or null for the default, which a deploy does not mention. */
export function functionsCpuNotice(cpu: FunctionsCpu, changed: readonly string[]): string | null {
    if (cpu !== 'light') return null;
    return `${FUNCTIONS_CPU_KEY}=light: ${changed.length} function(s) on the default memory run with about 0.167 vCPU and one call at a time; `
        + 'the ones that ask for more memory keep 1 vCPU.';
}
