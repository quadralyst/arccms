/**
 * Source-level guards for the CO1 security baseline (specs/coexistence-spec.md).
 *
 * The behavioural tests run against the emulators (`npm run test:rules`,
 * tests/rules/). These run in the default `npm run test` so the two holes
 * CO1 closed cannot quietly come back in a rules edit:
 *   1. any signed-in user could write `role: 'admin'` into their own users doc,
 *      which onUserRoleChange turned into the admin claim, and could read every
 *      user's doc;
 *   2. any signed-in user could write content types, content, tags, media, the
 *      publish queue and storage.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../..');

/** Rules with `//` comments stripped, so prose about a rule never reads as the rule. */
function effective(file: string): string {
    return fs.readFileSync(path.resolve(REPO_ROOT, file), 'utf-8')
        .split('\n')
        .map((line) => line.replace(/\/\/.*$/, ''))
        .join('\n');
}

/** The body of the first `match <path> { ... }` block, braces balanced. */
function matchBlock(rules: string, matchPath: string): string {
    const start = rules.indexOf(`match ${matchPath} {`);
    expect(start, `match ${matchPath} not found`).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = start + `match ${matchPath} `.length; i < rules.length; i++) {
        if (rules[i] === '{') depth++;
        if (rules[i] === '}' && --depth === 0) return rules.slice(start, i + 1);
    }
    throw new Error(`unbalanced block for ${matchPath}`);
}

describe('firestore.rules: users', () => {
    const rules = effective('firestore.rules');
    const users = matchBlock(rules, '/users/{userId}');

    it('does not allow every signed-in user to read or create', () => {
        expect(users).not.toMatch(/allow read:\s*if isAuthenticated\(\);/);
        expect(users).not.toMatch(/allow create:\s*if isAuthenticated\(\)\s*\|\|/);
    });

    // The two guards on update, in order: what an admin may not change, then what a person
    // may not change on their own record.
    const guards = [...users.matchAll(/affectedKeys\(\)\s*\.hasAny\(\[([^\]]+)\]\)/g)].map((m) => m[1]);
    const [adminBlocked = '', selfBlocked = ''] = guards;

    it('lets no browser create or delete a record: sign-ups and Add user run on the server (review F, RF4 4.7)', () => {
        expect(users).toMatch(/allow create: if false;/);
        expect(users).toMatch(/allow delete: if false;/);
        expect(rules).not.toMatch(/isSelfAssignableRole|selfSignupOpen/);
    });

    it('never accepts a password in a record (CO6.6)', () => {
        expect(users).toMatch(/allow update: if hasNoPassword\(request\.resource\.data\) && \(\(isAdmin\(\)/);
    });

    it('keeps role, block, sign-in and who holds the password away from an admin browser (RF4 4.7, 4.8, 4.16)', () => {
        for (const key of ['role', 'uid', 'isActive', 'status', 'phone', 'phoneVerified', 'by', 'authOwner', 'adminPasswordAt']) {
            expect(adminBlocked).toContain(`'${key}'`);
        }
    });

    it('blocks role, uid and the admin switches on self-update', () => {
        for (const key of ['role', 'uid', 'isActive', 'status', 'isPro', 'creditBalance', 'adminPasswordAt']) {
            expect(selfBlocked).toContain(`'${key}'`);
        }
    });

    it('keeps authOwner (CO-D16) for the Admin SDK only', () => {
        expect(adminBlocked).toContain(`'authOwner'`);
        expect(selfBlocked).toContain(`'authOwner'`);
    });

    it('limits reads to admins and the owner', () => {
        expect(users).toMatch(/allow read:\s*if isAdmin\(\) \|\| isOwnUserDoc\(\);/);
    });

    it('closes the first-admin sentinel to clients', () => {
        expect(matchBlock(rules, '/_system/{docId}')).toMatch(/allow read, write:\s*if false;/);
    });

    it('lets no merely signed-in user write Settings, so Settings/users (defaultRole) is admin only', () => {
        const settings = matchBlock(rules, '/Settings/{settingId}');
        expect(settings).not.toMatch(/allow[^;]*write[^;]*isAuthenticated\(\)/);
    });
});

describe('firestore.rules: content writes are staff only', () => {
    const rules = effective('firestore.rules');

    it.each(['/ContentTypes/{docId}'])('%s', (p) => {
        const block = matchBlock(rules, p);
        expect(block).toMatch(/allow (read, )?write:\s*if isEditor\(\);/);
        expect(block).not.toMatch(/allow (read, )?write:\s*if isAuthenticated\(\);/);
    });

    // Media details: staff only, and with Private media per user on, an editor's own items
    // (specs/private-media-spec.md, PM-D7; tests/rules/firestore.rules.spec.ts has the cases).
    it.each(['/media/{docId}', '/mediaFiles/{docId}'])('%s is written by staff only, each item keeping its owner', (p) => {
        const block = matchBlock(rules, p);
        expect(block).toMatch(/allow get, list, delete: if mayReachMedia\(\);/);
        expect(block).toMatch(/allow create: if namesOwnMediaOwner\(\);/);
        expect(block).toMatch(/allow update: if mayReachMedia\(\) && keepsMediaOwner\(\);/);
        expect(block).not.toMatch(/isAuthenticated\(\)/);
        expect(rules).toMatch(/function mayReachMedia\(\) \{\s*return isAdmin\(\)\s*\|\| \(isEditor\(\) && /);
        expect(rules).toMatch(/function namesOwnMediaOwner\(\) \{\s*return isEditor\(\) && /);
    });

    // Create only, never a coalesced item's fixed id (tests/rules/firestore.rules.spec.ts has the cases).
    it('/_publish_queue/{queueId}', () => {
        const block = matchBlock(rules, '/_publish_queue/{queueId}');
        expect(block).toMatch(/allow create: if isEditor\(\)/);
        expect(block).toMatch(/queueId != 'redeploy-all'/);
        expect(block).toMatch(/!queueId\.matches\('items-from--\.\*'\)/);
        expect(block).toMatch(/allow update, delete: if false;/);
        expect(block).not.toMatch(/allow (read, )?write:/);
    });

    // Staff notes live in media details (MF-D24): nobody else reads them.
    it.each(['/media/{docId}', '/mediaFiles/{docId}'])('%s is read by staff only', (p) => {
        expect(matchBlock(rules, p)).toMatch(/allow get, list, delete: if mayReachMedia\(\);/);
        expect(matchBlock(rules, p)).not.toMatch(/allow (read|get|list)[^;]*: if true/);
    });

    it('arc_* and Tags_* writes need isEditor()', () => {
        expect(rules).toMatch(/allow write: if \(isPublishedCollection\(\) \|\| collection\.matches\('Tags_\.\*'\)\)\s*&& isEditor\(\);/);
        // Drafts have a rule of their own (VE-D78): staff, one person at a time.
        for (const op of ['create', 'update', 'delete']) {
            expect(rules).toMatch(new RegExp(`allow ${op}: if isDraftCollection\\(\\) && isEditor\\(\\)`));
        }
        expect(rules).toMatch(/!heldByOther\(resource\.data\) \|\| !touchesHeld\(\) \|\| takesOver\(draftPath\(\)\)/);
        expect(rules).not.toMatch(/allow write: if[^;]*collection\.matches\('arc_\.\*'\)/);
    });

    it('isEditor() is built on the arccms_role claim only', () => {
        expect(rules).toMatch(/function isEditor\(\)\s*\{\s*return isAdmin\(\) \|\|\s*\(isAuthenticated\(\) && arcRole\(\) == 'editor'\);/);
        expect(rules).toMatch(/function arcRole\(\)\s*\{\s*return request\.auth\.token\.get\('arccms_role', ''\);/);
    });
});

describe('storage.rules', () => {
    const rules = effective('storage.rules');

    it('no path is writable by every signed-in user', () => {
        expect(rules).not.toMatch(/allow write:\s*if isAuthenticated\(\);/);
    });

    it('members may write only their own avatar folder', () => {
        const avatars = matchBlock(rules, '/avatars/{uid}/{fileName}');
        expect(avatars).toMatch(/request\.auth\.uid == uid/);
    });
});

describe('frontend never self-writes an elevated role', () => {
    const read = (p: string) => fs.readFileSync(path.resolve(REPO_ROOT, p), 'utf-8');

    it('the onboarding wizard creates a user doc and claims admin through the callable', () => {
        const page = read('src/app/pages/(onboarding)/onboarding.page.ts');
        expect(page).not.toMatch(/role:\s*this\.constantVariables\.ADMIN/);
        expect(read('src/app/pages/(onboarding)/onboarding-setup.service.ts')).toContain("'claimFirstAdmin'");
    });

    it('the sign-up page writes role user, not the configured default', () => {
        const page = read('src/app/pages/(auth)/(signup)/signup.page.ts');
        expect(page).not.toMatch(/role:\s*this\.defaultRole/);
        expect(page).toMatch(/role:\s*'user'/);
    });
});

describe('signedInByApp(): a helper for app rules (docs/app/rules-and-indexes.html)', () => {
    it.each(['firestore.rules', 'storage.rules'])('%s defines it on the custom-token sign-in only', (file) => {
        expect(effective(file)).toMatch(
            /function signedInByApp\(\)\s*\{\s*return isSignedIn\(\) && request\.auth\.token\.firebase\.sign_in_provider == 'custom';\s*\}/,
        );
    });

    it('is documented for apps', () => {
        const docs = fs.readFileSync(path.resolve(REPO_ROOT, 'docs/app/rules-and-indexes.html'), 'utf-8');
        expect(docs).toContain('<code>signedInByApp()</code>');
    });
});
