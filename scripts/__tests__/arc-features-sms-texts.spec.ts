/** The app's own text messages, for the functions: src/custom/sms-texts.ts to functions/src/sms-texts.gen.ts. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error: plain ESM script without type declarations
import { renderSmsTextsFile, smsTexts } from '../arc-features.mjs';

const rulePath = resolve(__dirname, '../../src/shared/utils/sms-texts.ts');
let dir = '';
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

function file(list: unknown): string {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'arc-sms-texts-'));
    const path = join(dir, 'sms-texts.ts');
    writeFileSync(path, `export const CUSTOM_SMS_TEXTS = ${JSON.stringify(list)};\n`);
    return path;
}

describe("the app's text messages, for the functions", () => {
    it('are written as a typed constant', () => {
        expect(renderSmsTextsFile([])).toBe('// Generated from src/custom/sms-texts.ts by scripts/arc-features.mjs. Do not edit.\n'
            + "import type { AppSmsText } from './shared/sms-texts.js';\n\nexport const APP_SMS_TEXTS: readonly AppSmsText[] = [];\n");
        expect(renderSmsTextsFile([{ id: 'hi', name: 'Hi', text: 'It\'s "{name}"', samples: { name: 'A' } }])).toContain('"text": "It\'s \\"{name}\\""');
    });

    it('are read from the file, none without it, and a mistake stops the build', async () => {
        const hello = { id: 'hello', name: 'Hello', text: 'Hi {name}.', samples: { name: 'Asha' } };
        expect(await smsTexts({ rulePath, customPath: file([hello]) })).toEqual([hello]);
        expect(await smsTexts({ rulePath, customPath: join(tmpdir(), 'no-such-dir', 'sms-texts.ts') })).toEqual([]);
        await expect(smsTexts({ rulePath, customPath: file([{ ...hello, samples: {} }]) })).rejects.toThrow('needs a sample for {name}');
    });
});
