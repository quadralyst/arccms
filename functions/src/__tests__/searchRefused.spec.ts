/**
 * Search settings samples the text of any collection an admin may set up
 * (sampleCollectionFields). A collection firestore.rules closes to the browser
 * holds what no admin may read on the page (keys, codes, PINs), so each one must
 * be refused, or the sample would show it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusedReason } from '../search/refused.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Top-level collections whose rules let no browser read them. */
function closedCollections(rules: string): string[] {
    const found: string[] = [];
    // Four spaces: a collection at the top, not a subcollection such as DeploymentLogs.
    const re = /\n {4}match \/([A-Za-z0-9_-]+)\/\{[^}]+\}\s*\{((?:\s*\/\/[^\n]*)*)\s*allow read(?:\s*,\s*write)?\s*:\s*if false/g;
    for (let m = re.exec(rules); m; m = re.exec(rules)) found.push(m[1]);
    return found;
}

describe('collections the browser cannot read are never searchable', () => {
    const closed = closedCollections(readFileSync(resolve(ROOT, 'firestore.rules'), 'utf8'));

    it('finds the closed collections in firestore.rules', () => {
        expect(closed).toEqual(expect.arrayContaining(['AppKeys', 'AiKeys', 'MerchantAccountKeys', 'auth_pins', 'signup_otps']));
        expect(closed).not.toContain('DeploymentLogs');
    });

    it.each(closed)('%s is refused', (collection) => {
        expect(refusedReason(collection)).toBeTruthy();
    });

    it('refuses the app keys record too, though admins read it on the page', () => {
        expect(refusedReason('appKeyActivity')).toBeTruthy();
        expect(refusedReason('aiBudgetActivity')).toBeTruthy();
    });

    it('reads the closed form with comments and with read alone', () => {
        const rules = '\n    match /A/{id} {\n      // functions only\n      allow read: if false;\n    }'
            + '\n    match /B/{id} {\n      allow read, write: if false;\n    }'
            + '\n    match /C/{id} {\n      allow read: if isAdmin();\n    }'
            + '\n      match /D/{id} {\n        allow read, write: if false;\n      }';
        expect(closedCollections(rules)).toEqual(['A', 'B']);
    });
});
