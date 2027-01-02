/**
 * Firestore rules: role self-promotion and staff-only content writes (CO1).
 * Runs against the emulator: `npm run test:rules`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment,
    RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
    addDoc, collection, deleteDoc, deleteField, doc, getDoc, getDocs, limit, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch,
    type Firestore,
} from 'firebase/firestore';

let env: RulesTestEnvironment;

const ALICE = 'alice-uid';
const BOB = 'bob-uid';

const alice = () => env.authenticatedContext(ALICE).firestore();
const admin = () => env.authenticatedContext('admin-uid', { arccms_role: 'admin' }).firestore();
const editor = () => env.authenticatedContext('editor-uid', { arccms_role: 'editor' }).firestore();
// A host app's own admin in a shared sign-in pool (CO-D7): not an ArcCMS admin.
const hostAdmin = () => env.authenticatedContext('host-uid', { role: 'admin' }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

beforeAll(async () => {
    env = await initializeTestEnvironment({
        projectId: 'demo-arccms-rules',
        firestore: { rules: readFileSync(resolve(__dirname, '../../.arc-build/firestore.rules'), 'utf8') },
    });
});

afterAll(async () => {
    await env?.cleanup();
});

beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'users', 'alice-doc'), { uid: ALICE, email: 'a@x.com', role: 'user', isActive: true, status: 'Active', emailVerified: false });
        await setDoc(doc(db, 'users', 'bob-doc'), { uid: BOB, email: 'b@x.com', role: 'user', isActive: true, status: 'Active' });
        await setDoc(doc(db, 'ContentTypes', 'articles'), { slug: 'articles' });
        await setDoc(doc(db, 'arc_articles', 'p1'), { title: 'Hello' });
        await setDoc(doc(db, 'arc_articles_drafts', 'd1'), { title: 'Draft' });
        await setDoc(doc(db, 'Tags_articles', 't1'), { name: 'news' });
    });
});

describe('users: create (review F: sign-ups create records on the server)', () => {
    const carol = () => env.authenticatedContext('carol-uid').firestore();

    it('refuses a record a person creates for themselves, even with role user', async () => {
        await assertFails(addDoc(collection(alice(), 'users'), { uid: ALICE, email: 'a2@x.com', role: 'user' }));
        await assertFails(addDoc(collection(carol(), 'users'), { uid: 'carol-uid', email: 'c@x.com' }));
    });

    it('refuses forged plans, credits and other people\'s emails', async () => {
        await assertFails(addDoc(collection(carol(), 'users'), { uid: 'carol-uid', email: 'victim@x.com', emailVerified: true }));
        await assertFails(addDoc(collection(carol(), 'users'), { uid: 'carol-uid', isPro: true, creditBalance: 1e9 }));
    });

    it('refuses unauthenticated creates', async () => {
        await assertFails(addDoc(collection(anon(), 'users'), { uid: ALICE, role: 'user' }));
    });

    it('refuses an admin too: Add user is a callable (adminCreateUser), and a record on someone\'s uid would replace their claims', async () => {
        await assertFails(addDoc(collection(admin(), 'users'), { uid: 'new', role: 'admin' }));
        await assertFails(setDoc(doc(admin(), 'users', 'twin-doc'), { uid: BOB, role: 'user', isActive: false }));
    });

    it('never accepts a password in a user record, from anyone', async () => {
        await assertFails(addDoc(collection(admin(), 'users'), { uid: 'new', role: 'user', password: 'hunter2' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { password: 'hunter2' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { password: 'hunter2' }));
    });
});

describe('users: update', () => {
    it('lets a user edit their own name and photo', async () => {
        await assertSucceeds(updateDoc(doc(alice(), 'users', 'alice-doc'), { name: 'Alice', photo: 'https://x/y.webp' }));
    });

    it('refuses a user changing their own role (the escalation)', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { role: 'admin' }));
    });

    it('refuses a user changing uid, isActive or status', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { uid: BOB }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { isActive: false }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { status: 'Disable' }));
    });

    it('lets emailVerified go to false but not to true', async () => {
        await env.withSecurityRulesDisabled((ctx) =>
            updateDoc(doc(ctx.firestore(), 'users', 'alice-doc'), { emailVerified: true }));
        await assertSucceeds(updateDoc(doc(alice(), 'users', 'alice-doc'), { emailVerified: false }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { emailVerified: true }));
    });

    it('leaves email and phone to the server, which changes them after a code', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { email: 'n@x.com' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { phone: '+15550100' }));
    });

    it('still refuses premium fields', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { isPro: true }));
        // What granted the access: a renewal or refund is matched against these.
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { premiumProductId: 'gold' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { premiumPaymentId: 'pay_1' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { premiumCancelAtEnd: true }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { premiumNextProductId: 'gold' }));
    });

    it("refuses editing someone else's doc", async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'bob-doc'), { name: 'pwned' }));
    });

    it('refuses an admin changing a role, a block or the sign-in: those go through the callables, which keep an active admin (RF4)', async () => {
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { role: 'admin' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { isActive: false }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { status: 'Disable' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { uid: BOB }));
    });

    it('keeps who holds the password server-only: by, authOwner and adminPasswordAt, from an admin or the person (RF4)', async () => {
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { by: 'admin' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { authOwner: 'arccms' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { adminPasswordAt: new Date() }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { adminPasswordAt: new Date() }));
    });

    it('keeps the username and the accepted terms server-only, and lets the person choose their appearance (specs/usernames-terms-dark-spec.md)', async () => {
        for (const field of [{ username: 'alice_a' }, { usernameLower: 'alice_a' }, { termsAccepted: { version: 'v2' } }]) {
            await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), field));
            await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), field));
        }
        await assertSucceeds(updateDoc(doc(alice(), 'users', 'alice-doc'), { appearance: 'dark' }));
    });

    it('keeps when an account was made out of its person\'s hands, as invitations go by it', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { createdAt: new Date('2001-01-01') }));
    });

    it('lets the person note when their password changed, as the server\'s time only, and never an admin from the browser', async () => {
        await assertSucceeds(updateDoc(doc(alice(), 'users', 'alice-doc'), { passwordChangedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { passwordChangedAt: new Date('2020-01-01') }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { passwordChangedAt: null }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { passwordChangedAt: deleteField() }));
        await assertFails(updateDoc(doc(alice(), 'users', 'bob-doc'), { passwordChangedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { passwordChangedAt: serverTimestamp() }));
    });

    it('lets the person read when their password changed', async () => {
        await env.withSecurityRulesDisabled((ctx) =>
            updateDoc(doc(ctx.firestore(), 'users', 'alice-doc'), { passwordChangedAt: new Date('2026-11-10') }));
        const snap = await assertSucceeds(getDoc(doc(alice(), 'users', 'alice-doc')));
        expect(snap.data()?.['passwordChangedAt']).toBeTruthy();
    });

    it('lets an admin edit the rest of a record, writing the same role and block back included', async () => {
        await assertSucceeds(updateDoc(doc(admin(), 'users', 'alice-doc'), { name: 'Alice A', role: 'user', isActive: true, status: 'Active' }));
    });
});

describe('users: read', () => {
    it('lets a user read their own doc, by id and by uid query', async () => {
        await assertSucceeds(getDoc(doc(alice(), 'users', 'alice-doc')));
        await assertSucceeds(getDocs(query(collection(alice(), 'users'), where('uid', '==', ALICE))));
    });

    it("refuses reading someone else's doc", async () => {
        await assertFails(getDoc(doc(alice(), 'users', 'bob-doc')));
    });

    it('refuses listing every user', async () => {
        await assertFails(getDocs(collection(alice(), 'users')));
    });

    it('lets an admin list users', async () => {
        await assertSucceeds(getDocs(collection(admin(), 'users')));
    });

    it('does not let a user delete any user doc', async () => {
        await assertFails(deleteDoc(doc(alice(), 'users', 'alice-doc')));
    });

    it('does not let an admin delete one either: Users deletes through adminDeleteUser (RF4)', async () => {
        await assertFails(deleteDoc(doc(admin(), 'users', 'bob-doc')));
    });
});

describe('users: visit details (specs/visit-details-spec.md, VD-D14)', () => {
    const seed = () => env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', 'alice-doc', 'visit_details', 'signup'), { utmSource: 'news', signupMethod: 'email' });
    });

    it('lets an admin read them', async () => {
        await seed();
        await assertSucceeds(getDoc(doc(admin(), 'users', 'alice-doc', 'visit_details', 'signup')));
    });

    it('keeps them from the owner, another member, an editor and a visitor', async () => {
        await seed();
        await assertFails(getDoc(doc(alice(), 'users', 'alice-doc', 'visit_details', 'signup')));
        await assertFails(getDoc(doc(env.authenticatedContext(BOB).firestore(), 'users', 'alice-doc', 'visit_details', 'signup')));
        await assertFails(getDoc(doc(editor(), 'users', 'alice-doc', 'visit_details', 'signup')));
        await assertFails(getDoc(doc(anon(), 'users', 'alice-doc', 'visit_details', 'signup')));
    });

    it('lets no browser write them, an admin or the owner included', async () => {
        await assertFails(setDoc(doc(alice(), 'users', 'alice-doc', 'visit_details', 'signup'), { signupMethod: 'google' }));
        await assertFails(setDoc(doc(admin(), 'users', 'alice-doc', 'visit_details', 'signup'), { signupMethod: 'google' }));
        await seed();
        await assertFails(deleteDoc(doc(admin(), 'users', 'alice-doc', 'visit_details', 'signup')));
    });
});

describe('users: plans held for other people (docs/features/entitlements.html#member-plans)', () => {
    // The account's own sign-in carries its record id (functions/src/users/claims.ts).
    const owner = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
    const plan = (db: ReturnType<typeof alice>) => doc(db, 'users', 'alice-doc', 'memberPlans', 'kid1');

    beforeEach(() => env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', 'alice-doc', 'memberPlans', 'kid1'), { isPro: false, premiumStatus: 'expired' });
    }));

    it('are read by the account they belong to and by admins, nobody else', async () => {
        await assertSucceeds(getDoc(plan(owner())));
        await assertSucceeds(getDoc(plan(admin())));
        await assertFails(getDoc(plan(env.authenticatedContext(BOB, { arccms_uid: 'bob-doc' }).firestore())));
        await assertFails(getDoc(plan(editor())));
        await assertFails(getDoc(plan(anon())));
    });

    it('are written by no browser, so nobody can give themselves one', async () => {
        for (const db of [owner(), admin()]) {
            await assertFails(setDoc(plan(db), { isPro: true, premiumStatus: 'active' }));
            await assertFails(updateDoc(plan(db), { isPro: true }));
            await assertFails(deleteDoc(plan(db)));
        }
    });
});

describe('users: free plans an admin gave (docs/features/entitlements.html#free-plans)', () => {
    const owner = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
    const kept = (db: ReturnType<typeof alice>, name: string) => doc(db, 'users', 'alice-doc', name, 'free1');

    beforeEach(() => env.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(kept(ctx.firestore() as never, 'freePlans'), { state: 'running', planFor: null });
        await setDoc(kept(ctx.firestore() as never, 'freePlanNotes'), { note: 'Early tester', givenBy: { uid: 'x', name: 'An admin' } });
    }));

    it('lets the account read its history, one by one and as a list, and nobody else but admins', async () => {
        await assertSucceeds(getDoc(kept(owner(), 'freePlans')));
        await assertSucceeds(getDocs(collection(owner(), 'users', 'alice-doc', 'freePlans')));
        await assertSucceeds(getDoc(kept(admin(), 'freePlans')));
        await assertFails(getDoc(kept(env.authenticatedContext(BOB, { arccms_uid: 'bob-doc' }).firestore(), 'freePlans')));
        await assertFails(getDoc(kept(editor(), 'freePlans')));
        await assertFails(getDoc(kept(anon(), 'freePlans')));
    });

    it('keeps the private note from the account it is about', async () => {
        await assertSucceeds(getDoc(kept(admin(), 'freePlanNotes')));
        for (const db of [owner(), editor(), anon()]) await assertFails(getDoc(kept(db, 'freePlanNotes')));
        await assertFails(getDocs(collection(owner(), 'users', 'alice-doc', 'freePlanNotes')));
    });

    it('are written by no browser, an admin\'s neither', async () => {
        for (const db of [owner(), admin()]) {
            for (const name of ['freePlans', 'freePlanNotes']) {
                await assertFails(setDoc(kept(db, name), { state: 'running' }));
                await assertFails(updateDoc(kept(db, name), { state: 'ended' }));
                await assertFails(deleteDoc(kept(db, name)));
            }
        }
    });

    it('nobody marks their own plan as given, or takes the mark away', async () => {
        await assertFails(updateDoc(doc(owner(), 'users', 'alice-doc'), { premiumFreePlan: 'free1' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { premiumFreePlan: 'free1' }));
    });
});

describe('visit details scope (Settings/site-usage.visitScope, docs/features/visit-details.html#scope)', () => {
    it('lets only an admin choose it, and every visitor read it, as published pages must', async () => {
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'site-usage'), { visitScope: 'support', visitGroups: ['device'] }, { merge: true }));
        await assertFails(setDoc(doc(alice(), 'Settings', 'site-usage'), { visitScope: 'consent' }, { merge: true }));
        await assertFails(setDoc(doc(editor(), 'Settings', 'site-usage'), { visitScope: 'consent' }, { merge: true }));
        await assertFails(setDoc(doc(anon(), 'Settings', 'site-usage'), { visitScope: 'consent' }, { merge: true }));
        await assertSucceeds(getDoc(doc(anon(), 'Settings', 'site-usage')));
    });

    it('keeps a support record as closed as any: admins read it, the owner cannot, no browser writes it', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'users', 'alice-doc', 'visit_details', 'signup'), { visitScope: 'support', deviceType: 'mobile', signupMethod: 'google' });
        });
        await assertSucceeds(getDoc(doc(admin(), 'users', 'alice-doc', 'visit_details', 'signup')));
        await assertFails(getDoc(doc(alice(), 'users', 'alice-doc', 'visit_details', 'signup')));
        await assertFails(setDoc(doc(alice(), 'users', 'alice-doc', 'visit_details', 'signup'), { visitScope: 'consent' }));
        await assertFails(setDoc(doc(admin(), 'users', 'alice-doc', 'visit_details', 'signup'), { visitScope: 'consent' }));
    });
});

describe('first-admin sentinel', () => {
    it('is closed to every client, admins included', async () => {
        await assertFails(getDoc(doc(admin(), '_system', 'first_admin')));
        await assertFails(deleteDoc(doc(admin(), '_system', 'first_admin')));
        await assertFails(setDoc(doc(alice(), '_system', 'first_admin'), { uid: ALICE }));
    });
});

describe('Settings/users (holds defaultRole)', () => {
    it('refuses writes from a signed-in non-admin', async () => {
        await assertFails(setDoc(doc(alice(), 'Settings', 'users'), { defaultRole: 'admin' }));
    });

    it('stays public read and admin write', async () => {
        await assertSucceeds(getDoc(doc(anon(), 'Settings', 'users')));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'users'), { defaultRole: 'user', isSignupEnabled: true }));
    });
});

describe('site settings and email_lookup are admin write only (review S5)', () => {
    const PUBLIC_READ = ['about', 'email_status', 'global-message', 'misc', 'site-usage', 'onboarding_status'];
    const ALL = [...PUBLIC_READ, 'site'];

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'email_lookup', 'hash-a'), { exists: true });
        });
    });

    it('refuses a signed-in member and a host app\'s admin', async () => {
        for (const db of [alice(), hostAdmin()]) {
            for (const id of ALL) {
                await assertFails(setDoc(doc(db, 'Settings', id), { x: 1 }, { merge: true }));
            }
            await assertFails(setDoc(doc(db, 'email_lookup', 'hash-b'), { exists: true }));
            await assertFails(deleteDoc(doc(db, 'email_lookup', 'hash-a')));
        }
    });

    it('lets an admin write them', async () => {
        for (const id of ALL) await assertSucceeds(setDoc(doc(admin(), 'Settings', id), { x: 1 }, { merge: true }));
        await assertSucceeds(deleteDoc(doc(admin(), 'email_lookup', 'hash-a')));
    });

    it('keeps the public reads, and Settings/site admin read', async () => {
        for (const id of PUBLIC_READ) await assertSucceeds(getDoc(doc(anon(), 'Settings', id)));
        await assertSucceeds(getDoc(doc(anon(), 'email_lookup', 'hash-a')));
        await assertFails(getDoc(doc(alice(), 'Settings', 'site')));
        await assertSucceeds(getDoc(doc(admin(), 'Settings', 'site')));
    });

    // A list handed anyone every hash, which a dictionary of addresses turns back into addresses.
    it('lets anyone check one address in email_lookup, and only admins list it once setup has started', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'Settings', 'onboarding_status'), { completed: true });
        });
        for (const db of [anon(), alice(), hostAdmin()]) {
            await assertFails(getDocs(collection(db, 'email_lookup')));
            await assertFails(getDocs(query(collection(db, 'email_lookup'), limit(1))));
        }
        await assertSucceeds(getDocs(collection(admin(), 'email_lookup')));
    });

    // A fresh install asks "is this the first run?" by listing (AuthService.isFirstRun).
    it('lets anyone list email_lookup on a fresh install, before setup has started', async () => {
        await assertSucceeds(getDocs(query(collection(anon(), 'email_lookup'), limit(1))));
    });

    // An app whose members sign up without the setup wizard never writes onboarding_status;
    // its first member's record writes _system/has_members (onUserCreated).
    it('closes the list once the install has members, even with no setup wizard', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), '_system', 'has_members'), { since: new Date() });
        });
        for (const db of [anon(), alice()]) {
            await assertFails(getDocs(query(collection(db, 'email_lookup'), limit(1))));
        }
        await assertSucceeds(getDoc(doc(anon(), 'email_lookup', 'hash-a')));
        await assertSucceeds(getDocs(collection(admin(), 'email_lookup')));
    });

    it('keeps Settings/analytics_status admin only', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'Settings', 'analytics_status'), { isConnected: true, propertyName: 'Site' });
        });
        await assertFails(getDoc(doc(anon(), 'Settings', 'analytics_status')));
        await assertFails(getDoc(doc(alice(), 'Settings', 'analytics_status')));
        await assertSucceeds(getDoc(doc(admin(), 'Settings', 'analytics_status')));
        await assertFails(setDoc(doc(alice(), 'Settings', 'analytics_status'), { isConnected: false }));
    });
});

describe('Entries approved for their time (docs/features/content.html#schedule)', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'ScheduledPublishes', 'articles~a'), { state: 'waiting' });
            await setDoc(doc(ctx.firestore(), 'Settings', 'publishing'), { times: ['09:00'] });
        });
    });

    it('lets no browser read or write the schedule, or put an approved item in the publish queue', async () => {
        for (const db of [anon(), alice(), editor(), admin()]) {
            await assertFails(getDoc(doc(db, 'ScheduledPublishes', 'articles~a')));
            await assertFails(setDoc(doc(db, 'ScheduledPublishes', 'articles~b'), { state: 'waiting' }));
        }
        const item = { action: 'publish', contentTypeSlug: 'articles', docId: 'a', timestamp: new Date() };
        await assertSucceeds(setDoc(doc(editor(), '_publish_queue', 'q1'), item));
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'q2'), { ...item, scheduled: 'words' }));
    });

    it('shows the publishing times to editors, and lets admins change them', async () => {
        for (const db of [editor(), admin()]) await assertSucceeds(getDoc(doc(db, 'Settings', 'publishing')));
        for (const db of [anon(), alice(), hostAdmin()]) await assertFails(getDoc(doc(db, 'Settings', 'publishing')));
        await assertFails(setDoc(doc(editor(), 'Settings', 'publishing'), { times: ['10:00'] }));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'publishing'), { times: ['10:00'], days: [1], paused: false }));
    });
});

describe('AI assistants (docs/features/mcp.html)', () => {
    const KINDS = ['AssistantKeys', 'AssistantCodes', 'AssistantConnections', 'AssistantChanges'];
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            for (const name of KINDS) await setDoc(doc(ctx.firestore(), name, 'one'), { uid: 'alice', canWrite: false });
        });
    });

    it('keeps keys and codes from every browser, admins included', async () => {
        for (const db of [admin(), anon(), alice(), editor(), hostAdmin()]) {
            for (const name of ['AssistantKeys', 'AssistantCodes']) {
                await assertFails(getDoc(doc(db, name, 'one')));
                await assertFails(getDocs(query(collection(db, name), limit(10))));
            }
        }
    });

    it('shows connections and what they changed to admins only, and lets nobody change one from a browser', async () => {
        for (const name of ['AssistantConnections', 'AssistantChanges']) {
            await assertSucceeds(getDocs(query(collection(admin(), name), limit(10))));
            for (const db of [anon(), alice(), editor(), hostAdmin()]) await assertFails(getDoc(doc(db, name, 'one')));
        }
        for (const db of [admin(), alice(), editor()]) {
            for (const name of KINDS) {
                await assertFails(setDoc(doc(db, name, 'one'), { canWrite: true }, { merge: true }));
                await assertFails(setDoc(doc(db, name, 'new'), { uid: 'alice' }));
                await assertFails(deleteDoc(doc(db, name, 'one')));
            }
        }
    });
});

describe('App keys: AppKeys, Settings/integrations and appKeyActivity (docs/app/app-keys.html)', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'AppKeys', 'catalog'), { 'api-key': 'secret' });
            await setDoc(doc(ctx.firestore(), 'Settings', 'integrations'), { unsplash: { accessKey: 'u' }, app: { catalog: { 'api-key': { preview: '••••cret', secret: true } } } });
            await setDoc(doc(ctx.firestore(), 'appKeyActivity', 'e1'), { integration: 'catalog', field: 'api-key', action: 'added' });
        });
    });

    it('keeps the keys from every browser, admins included: only the functions read and write AppKeys', async () => {
        for (const db of [admin(), anon(), alice(), editor(), hostAdmin()]) {
            await assertFails(getDoc(doc(db, 'AppKeys', 'catalog')));
            await assertFails(getDocs(query(collection(db, 'AppKeys'), limit(10))));
            await assertFails(setDoc(doc(db, 'AppKeys', 'catalog'), { 'api-key': 'mine' }));
            await assertFails(setDoc(doc(db, 'AppKeys', 'new'), { token: 'mine' }));
            await assertFails(deleteDoc(doc(db, 'AppKeys', 'catalog')));
        }
    });

    it('keeps Settings/integrations, with its previews, admin only', async () => {
        await assertSucceeds(getDoc(doc(admin(), 'Settings', 'integrations')));
        for (const db of [anon(), alice(), editor(), hostAdmin()]) {
            await assertFails(getDoc(doc(db, 'Settings', 'integrations')));
            await assertFails(setDoc(doc(db, 'Settings', 'integrations'), { app: { catalog: { 'api-key': { preview: 'x' } } } }, { merge: true }));
        }
    });

    it('lets admins read the record of changes, and nobody write it', async () => {
        await assertSucceeds(getDoc(doc(admin(), 'appKeyActivity', 'e1')));
        await assertSucceeds(getDocs(query(collection(admin(), 'appKeyActivity'), limit(10))));
        for (const db of [anon(), alice(), editor(), hostAdmin()]) {
            await assertFails(getDoc(doc(db, 'appKeyActivity', 'e1')));
        }
        for (const db of [admin(), editor(), alice()]) {
            await assertFails(setDoc(doc(db, 'appKeyActivity', 'e2'), { integration: 'catalog', field: 'api-key', action: 'cleared' }));
            await assertFails(updateDoc(doc(db, 'appKeyActivity', 'e1'), { action: 'cleared' }));
            await assertFails(deleteDoc(doc(db, 'appKeyActivity', 'e1')));
        }
    });
});

describe('content writes are staff only', () => {
    const writes = (db: ReturnType<typeof alice>) => [
        () => setDoc(doc(db, 'ContentTypes', 'articles'), { slug: 'articles', name: 'x' }),
        () => setDoc(doc(db, 'arc_articles', 'p1'), { title: 'x' }),
        () => setDoc(doc(db, 'arc_articles_drafts', 'd1'), { title: 'x' }),
        () => setDoc(doc(db, 'arc_articles_drafts', 'd1', 'translations', 'fr'), { title: 'x' }),
        () => setDoc(doc(db, 'Tags_articles', 't1'), { name: 'x' }),
        () => setDoc(doc(db, 'media', 'm1'), { downloadURL: 'x' }),
        () => setDoc(doc(db, 'mediaFiles', 'f1'), { downloadURL: 'x', title: 'Price list' }),
        () => addDoc(collection(db, '_publish_queue'), { action: 'publish', contentTypeSlug: 'articles', docId: 'p1', timestamp: new Date() }),
        () => setDoc(doc(db, '_search_queue', 'arc_articles_drafts~d1'), { collection: 'arc_articles_drafts', docId: 'd1', at: new Date() }),
    ];

    it('refuses a signed-in non-staff user', async () => {
        for (const write of writes(alice())) await assertFails(write());
    });

    it('allows an admin', async () => {
        for (const write of writes(admin())) await assertSucceeds(write());
    });

    it('allows an editor', async () => {
        for (const write of writes(editor())) await assertSucceeds(write());
    });

    it('refuses a plain `role` claim, which a host app may set (CO-D7)', async () => {
        for (const write of writes(hostAdmin())) await assertFails(write());
        await assertFails(getDoc(doc(hostAdmin(), 'arc_articles_drafts', 'd1')));
        await assertFails(getDocs(collection(hostAdmin(), 'users')));
        await assertFails(setDoc(doc(hostAdmin(), 'Settings', 'users'), { defaultRole: 'admin' }));
    });

    it('lets the search queue hold only a draft to index, and nobody read it', async () => {
        const queue = (fields: Record<string, unknown>) => setDoc(doc(admin(), '_search_queue', 'q1'), fields);
        await assertFails(queue({ collection: 'users', docId: 'u1' }));
        await assertFails(queue({ collection: 'arc_articles_drafts', docId: 'd1', note: 'x' }));
        await assertFails(getDoc(doc(admin(), '_search_queue', 'q1')));
    });

    it('keeps drafts away from non-staff readers', async () => {
        await assertFails(getDoc(doc(alice(), 'arc_articles_drafts', 'd1')));
        await assertSucceeds(getDoc(doc(admin(), 'arc_articles_drafts', 'd1')));
    });

    it('keeps published content, tags and content types public', async () => {
        await assertSucceeds(getDoc(doc(anon(), 'arc_articles', 'p1')));
        await assertSucceeds(getDoc(doc(anon(), 'Tags_articles', 't1')));
        await assertSucceeds(getDoc(doc(anon(), 'ContentTypes', 'articles')));
    });
});

describe('phone and email sign-in fields (item 1: Google and phone sign-in)', () => {
    it('refuses a self-created record that claims a phone number', async () => {
        await assertFails(addDoc(collection(alice(), 'users'), { uid: ALICE, email: 'a2@x.com', phone: '+919876543210' }));
        await assertFails(addDoc(collection(alice(), 'users'), { uid: ALICE, email: 'a2@x.com', phoneVerified: true }));
    });

    it('refuses changing your own email or phone directly (they go through a code)', async () => {
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { email: 'new@x.com' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { phone: '+919876543210' }));
        await assertFails(updateDoc(doc(alice(), 'users', 'alice-doc'), { phoneVerified: true }));
    });

    it('still lets you change your name', async () => {
        await assertSucceeds(updateDoc(doc(alice(), 'users', 'alice-doc'), { name: 'Alice B' }));
    });

    it('lets an admin set the email, but the number only through adminSetPhone, which checks it (RF4)', async () => {
        await assertSucceeds(updateDoc(doc(admin(), 'users', 'alice-doc'), { email: 'new@x.com' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { phone: '+919876543210' }));
        await assertFails(updateDoc(doc(admin(), 'users', 'alice-doc'), { phoneVerified: true }));
    });

    it('keeps codes, PINs, the number index and rate limits closed to everyone', async () => {
        for (const name of ['phone_otps', 'phone_index', 'usernames', 'auth_pins', 'app_pins', 'app_phone_pin_tries', 'auth_devices', 'auth_fresh_proofs', 'app_member_pin_tries', '_rate_limits']) {
            await assertFails(getDoc(doc(anon(), name, 'x')));
            await assertFails(getDoc(doc(alice(), name, 'x')));
            await assertFails(getDoc(doc(admin(), name, 'x')));
            await assertFails(setDoc(doc(admin(), name, 'x'), { a: 1 }));
        }
    });

    it('lets admins read SMS logs, account transfers and install counters, and nobody write them', async () => {
        for (const name of ['SmsLogs', 'account_transfers', 'PwaStats']) {
            await assertSucceeds(getDoc(doc(admin(), name, 'x')));
            await assertFails(getDoc(doc(alice(), name, 'x')));
            await assertFails(setDoc(doc(admin(), name, 'x'), { a: 1 }));
        }
    });

    it('keeps the private files record from every browser, admins included: they read it through the server (specs/private-files-spec.md, PF-D8)', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'privateFileActivity', 'e1'), { uid: 'admin-uid', action: 'view', path: 'private/a.pdf' });
        });
        // Admins read it through listPrivateFileActivity, which checks the role on the account.
        for (const db of [admin(), anon(), alice(), editor(), hostAdmin()]) {
            await assertFails(getDoc(doc(db, 'privateFileActivity', 'e1')));
            await assertFails(getDocs(query(collection(db, 'privateFileActivity'), limit(10))));
        }
        for (const db of [admin(), editor(), alice()]) {
            await assertFails(setDoc(doc(db, 'privateFileActivity', 'e2'), { uid: 'admin-uid', action: 'view', path: 'private/a.pdf' }));
            await assertFails(updateDoc(doc(db, 'privateFileActivity', 'e1'), { path: 'private/b.pdf' }));
            await assertFails(deleteDoc(doc(db, 'privateFileActivity', 'e1')));
        }
    });

    it('lets admins read AI records and totals, and nobody write them', async () => {
        for (const path of [['AiCalls', 'c1'], ['AiCalls', 'c1', 'content', 'main'], ['AiUsage', '2026-10'], ['AiUsage', '2026-10', 'keys', 'menu-scan__k'], ['AiUsage', '2026-10', 'days', '28__menu-scan__k']]) {
            await assertSucceeds(getDoc(doc(admin(), path.join('/'))));
            await assertFails(getDoc(doc(alice(), path.join('/'))));
            await assertFails(setDoc(doc(admin(), path.join('/')), { a: 1 }));
        }
    });

    it('lets admins read the AI budget\'s record of changes, and nobody write it (docs/app/ai.html#budget)', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'aiBudgetActivity', 'e1'), { beforeUsd: 20, afterUsd: 50, uid: 'admin-uid' });
        });
        await assertSucceeds(getDoc(doc(admin(), 'aiBudgetActivity', 'e1')));
        await assertSucceeds(getDocs(query(collection(admin(), 'aiBudgetActivity'), limit(10))));
        for (const db of [anon(), alice(), editor(), hostAdmin()]) {
            await assertFails(getDoc(doc(db, 'aiBudgetActivity', 'e1')));
        }
        for (const db of [admin(), editor(), alice()]) {
            await assertFails(setDoc(doc(db, 'aiBudgetActivity', 'e2'), { beforeUsd: 50, afterUsd: 500 }));
            await assertFails(updateDoc(doc(db, 'aiBudgetActivity', 'e1'), { afterUsd: 5 }));
            await assertFails(deleteDoc(doc(db, 'aiBudgetActivity', 'e1')));
        }
    });

    it('keeps AI keys from every browser, admins included', async () => {
        await assertFails(getDoc(doc(admin(), 'AiKeys', 'qwen')));
        await assertFails(setDoc(doc(admin(), 'AiKeys', 'qwen'), { key: 'sk-12345678' }));
        await assertFails(getDoc(doc(alice(), 'AiKeys', 'qwen')));
        await assertFails(getDoc(doc(anon(), 'AiKeys', 'qwen')));
    });

    it('keeps merchants\' provider keys, webhook addresses, events and the pretend records from every browser, admins included', async () => {
        for (const c of ['MerchantAccountKeys', 'MerchantWebhooks', 'MerchantPaymentEvents', 'MerchantPretendPayments']) {
            await assertFails(getDoc(doc(admin(), c, 'x')));
            await assertFails(setDoc(doc(admin(), c, 'x'), { a: 1 }));
            await assertFails(getDoc(doc(alice(), c, 'x')));
            await assertFails(getDoc(doc(anon(), c, 'x')));
        }
    });

    it('lets admins read a merchant\'s public account and payments; only the functions write them', async () => {
        for (const c of ['MerchantAccounts', 'MerchantPayments']) {
            await assertSucceeds(getDoc(doc(admin(), c, 'x')));
            await assertFails(setDoc(doc(admin(), c, 'x'), { status: 'paid' }));
            await assertFails(getDoc(doc(alice(), c, 'x')));
            await assertFails(setDoc(doc(alice(), c, 'x'), { status: 'paid' }));
            await assertFails(getDoc(doc(anon(), c, 'x')));
        }
    });

    it('lets a person read their own referral page and nobody else\'s, admins all; only the functions write them', async () => {
        const alice = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        await assertSucceeds(getDoc(doc(alice(), 'referral_people', 'alice-doc')));
        await assertFails(getDoc(doc(alice(), 'referral_people', 'bob-doc')));
        await assertFails(getDocs(collection(alice(), 'referral_people')));
        await assertFails(getDoc(doc(anon(), 'referral_people', 'alice-doc')));
        await assertSucceeds(getDocs(collection(admin(), 'referral_people')));
        await assertFails(setDoc(doc(alice(), 'referral_people', 'alice-doc'), { counted: 10 }));
        await assertFails(setDoc(doc(admin(), 'referral_people', 'alice-doc'), { counted: 10 }));
    });

    it('never tells a person who joined, or what a reward was for: only admins read those, and nobody writes them', async () => {
        const alice = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        for (const c of ['referrals', 'referral_rewards']) {
            await assertSucceeds(getDoc(doc(admin(), c, 'alice-doc')));
            await assertFails(setDoc(doc(admin(), c, 'alice-doc'), { status: 'counted' }));
            await assertFails(getDoc(doc(alice(), c, 'alice-doc')));
            await assertFails(setDoc(doc(alice(), c, 'alice-doc'), { inviter: 'bob-doc' }));
            await assertFails(getDoc(doc(anon(), c, 'alice-doc')));
        }
    });

    it('keeps whose a code is and the used numbers from every browser, admins included', async () => {
        const alice = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        for (const c of ['referral_codes', 'referral_seen']) {
            for (const db of [admin(), alice(), anon()]) {
                await assertFails(getDoc(doc(db, c, 'BCDFGH')));
                await assertFails(setDoc(doc(db, c, 'BCDFGH'), { userDocId: 'alice-doc' }));
            }
        }
    });

    it('shows the team to admins only, and takes it from nobody: a team member cannot read it, or put anyone on it', async () => {
        const member = { name: 'Dev', phones: ['+919811111111'], accounts: [{ userDocId: 'alice-doc', uid: ALICE }], active: true };
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'team_members', 'm1'), member));
        const alice = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc', arccms_role: 'user' }).firestore();
        await assertSucceeds(getDoc(doc(admin(), 'team_members', 'm1')));
        await assertSucceeds(getDocs(collection(admin(), 'team_members')));
        for (const db of [alice(), anon()]) {
            await assertFails(getDoc(doc(db, 'team_members', 'm1')));
            await assertFails(getDocs(collection(db, 'team_members')));
        }
        for (const db of [admin(), alice(), anon()]) {
            await assertFails(setDoc(doc(db, 'team_members', 'm2'), member));
            await assertFails(updateDoc(doc(db, 'team_members', 'm1'), { leaveOut: false }));
            await assertFails(deleteDoc(doc(db, 'team_members', 'm1')));
        }
        // Being on the team opens nothing: other people's records stay closed to them.
        for (const [name, id] of [['users', 'someone-else'], ['Transactions', 't-other'], ['EmailLogs', 'e1'], ['Settings', 'sms']]) {
            await assertFails(getDoc(doc(alice(), name, id)));
        }
        await assertFails(getDocs(collection(alice(), 'users')));
    });

    it('keeps who deleted an account from every browser: nobody can say an admin deleted theirs', async () => {
        const alice = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        for (const db of [admin(), alice(), anon()]) {
            await assertFails(getDoc(doc(db, 'admin_deletes', 'alice-doc')));
            await assertFails(setDoc(doc(db, 'admin_deletes', 'alice-doc'), { recordMadeAt: 1 }));
            await assertFails(deleteDoc(doc(db, 'admin_deletes', 'alice-doc')));
        }
    });

    it('shows the referral settings to anyone, and takes them from nobody: saveReferralSettings writes them', async () => {
        await assertSucceeds(getDoc(doc(anon(), 'Settings', 'referrals')));
        await assertFails(setDoc(doc(alice(), 'Settings', 'referrals'), { enabled: true }));
        await assertFails(setDoc(doc(admin(), 'Settings', 'referrals'), { enabled: true }));
        await assertFails(deleteDoc(doc(admin(), 'Settings', 'referrals')));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'cache'), { enabled: true }));
    });

    it('keeps the AI cache and pacing counters from every browser, admins included', async () => {
        for (const [c, id] of [['AiCache', 'abc'], ['AiPacing', 'sarvam']]) {
            await assertFails(getDoc(doc(admin(), c, id)));
            await assertFails(setDoc(doc(admin(), c, id), { a: 1 }));
            await assertFails(getDoc(doc(alice(), c, id)));
        }
    });

    it('lets admins and a job\'s readers read a long AI job, and nobody write one', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'AiJobs', 'j1'), { status: 'pending', readers: ['user-alice'] });
            await setDoc(doc(ctx.firestore(), 'AiJobs', 'j2'), { status: 'pending', readers: [] });
        });
        const reader = () => env.authenticatedContext('alice-auth', { arccms_uid: 'user-alice' }).firestore();
        const other = () => env.authenticatedContext('bob-auth', { arccms_uid: 'user-bob' }).firestore();
        await assertSucceeds(getDoc(doc(admin(), 'AiJobs', 'j1')));
        await assertSucceeds(getDoc(doc(reader(), 'AiJobs', 'j1')));
        await assertFails(getDoc(doc(reader(), 'AiJobs', 'j2')));
        await assertFails(getDoc(doc(other(), 'AiJobs', 'j1')));
        await assertFails(getDoc(doc(anon(), 'AiJobs', 'j1')));
        await assertFails(setDoc(doc(admin(), 'AiJobs', 'j1'), { status: 'done' }));
        await assertFails(setDoc(doc(reader(), 'AiJobs', 'j1'), { status: 'done' }));
    });

    it('keeps Settings/ai admin only', async () => {
        await assertFails(getDoc(doc(alice(), 'Settings', 'ai')));
        await assertFails(getDoc(doc(anon(), 'Settings', 'ai')));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'ai'), { mode: 'test' }));
    });

    it('keeps Settings/sms (the MSG91 key) admin only', async () => {
        await assertFails(getDoc(doc(alice(), 'Settings', 'sms')));
        await assertFails(getDoc(doc(anon(), 'Settings', 'sms')));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'sms'), { provider: 'log' }));
    });
});

describe('data under a users record (docs/app/account-contract.html)', () => {
    it('is closed until an app rule opens it, even to the owner', async () => {
        // A subcollection name no app would use, so an app that opens its own
        // subcollections (such as children) in firestore.app.rules still passes.
        const unopened = '_arccms_rules_test_unopened';
        const owner = env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        await assertFails(setDoc(doc(owner, 'users', 'alice-doc', unopened, 'x1'), { name: 'Kid' }));
        await assertFails(getDoc(doc(owner, 'users', 'alice-doc', unopened, 'x1')));
    });

    it('lets the owner read their record by id, as the claim points to it', async () => {
        const owner = env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
        await assertSucceeds(getDoc(doc(owner, 'users', 'alice-doc')));
    });
});

// SS5 (specs/site-sections-spec.md): only the function writes contact messages.
describe('claims leases (functions/src/users/claimLock.ts)', () => {
    it('keeps _claim_locks closed to everyone, admins included', async () => {
        await assertFails(getDoc(doc(anon(), '_claim_locks', 'x')));
        await assertFails(getDoc(doc(alice(), '_claim_locks', ALICE)));
        await assertFails(getDoc(doc(admin(), '_claim_locks', 'x')));
        await assertFails(setDoc(doc(alice(), '_claim_locks', ALICE), { token: 't', expiresAt: 0 }));
        await assertFails(setDoc(doc(admin(), '_claim_locks', 'x'), { token: 't', expiresAt: 0 }));
    });
});

// What the admin app writes (PublishQueueService), and nothing else: a coalesced
// item (functions/src/publishQueue/coalesced-items.ts) is the functions' own.
describe('publish queue (functions/src/publishQueue/processPublishQueue.ts)', () => {
    const item = (fields: Record<string, unknown> = {}) => ({ action: 'publish', contentTypeSlug: 'articles', docId: 'p1', timestamp: new Date(), ...fields });

    it('lets staff add each item the admin app sends', async () => {
        for (const action of ['publish', 'unpublish', 'update', 'delete', 'redeploy']) {
            await assertSucceeds(addDoc(collection(editor(), '_publish_queue'), item({ action })));
        }
        await assertSucceeds(addDoc(collection(editor(), '_publish_queue'), item({ action: 'redeploy-all', contentTypeSlug: '', docId: '' })));
        await assertSucceeds(addDoc(collection(admin(), '_publish_queue'), item({ action: 'order', docId: '' })));
        await assertSucceeds(addDoc(collection(admin(), '_publish_queue'), item({ action: 'purge-draft' })));
        await assertFails(addDoc(collection(alice(), '_publish_queue'), item({ action: 'purge-draft' })));
    });

    it('refuses a coalesced item\'s fixed id, such as a forged running republish', async () => {
        const forged = { ...item({ action: 'redeploy-all', contentTypeSlug: '', docId: '' }) };
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'redeploy-all'), forged));
        await assertFails(setDoc(doc(admin(), '_publish_queue', 'redeploy-all'), forged));
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'items-from--articles'), item({ action: 'publish' })));
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'list-articles'), item({ action: 'publish' })));
    });

    it('refuses other fields, missing fields, wrong types and actions the app never sends', async () => {
        const add = (fields: Record<string, unknown>) => addDoc(collection(editor(), '_publish_queue'), fields);
        await assertFails(add(item({ state: 'running', since: Date.now() + 1e12 })));
        await assertFails(add(item({ coalesced: true })));
        await assertFails(add({ action: 'publish', contentTypeSlug: 'articles', docId: 'p1' }));
        await assertFails(add(item({ action: 'items-from' })));
        await assertFails(add(item({ action: 'home' })));
        await assertFails(add(item({ action: 'list', docId: '' })));
        await assertFails(add(item({ docId: 7 })));
        await assertFails(add(item({ timestamp: 'now' })));
    });

    it('lets staff ask for a page\'s text to be published, naming only the page (VE-D57)', async () => {
        const add = (db: ReturnType<typeof editor>, fields: Record<string, unknown>) => addDoc(collection(db, '_publish_queue'), item(fields));
        await assertSucceeds(add(editor(), { action: 'page-text', contentTypeSlug: '', docId: 'home' }));
        await assertSucceeds(add(admin(), { action: 'page-text', contentTypeSlug: '', docId: 'p-about-us' }));
        await assertSucceeds(add(editor(), { action: 'page-text', contentTypeSlug: '', docId: 'list-articles' }));
        await assertFails(add(editor(), { action: 'page-text', contentTypeSlug: '', docId: 'list-' }));
        await assertFails(add(alice(), { action: 'page-text', contentTypeSlug: '', docId: 'list-articles' }));
        await assertFails(add(editor(), { action: 'page-text', contentTypeSlug: 'articles', docId: 'home' }));
        await assertFails(add(editor(), { action: 'page-text', contentTypeSlug: '', docId: '' }));
        await assertFails(add(editor(), { action: 'page-text', contentTypeSlug: '', docId: 'p-../x' }));
        await assertFails(add(alice(), { action: 'page-text', contentTypeSlug: '', docId: 'home' }));
        // The coalesced home page rebuild is the functions' own.
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'home-page'), item({ action: 'page-text', contentTypeSlug: '', docId: 'home' })));
    });

    it('lets nobody read, change or delete a queue item', async () => {
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), '_publish_queue', 'q1'), item()));
        await assertFails(getDoc(doc(admin(), '_publish_queue', 'q1')));
        await assertFails(getDocs(query(collection(editor(), '_publish_queue'), where('docId', '==', 'p1'))));
        await assertFails(updateDoc(doc(admin(), '_publish_queue', 'q1'), { action: 'delete' }));
        await assertFails(setDoc(doc(editor(), '_publish_queue', 'q1'), item({ action: 'delete' })));
        await assertFails(deleteDoc(doc(editor(), '_publish_queue', 'q1')));
    });
});

describe('Hosting release lock (functions/src/pages/hosting-release-lock.ts)', () => {
    it('keeps _hosting_releases closed to everyone, admins included', async () => {
        await assertFails(getDoc(doc(anon(), '_hosting_releases', 'site')));
        await assertFails(getDoc(doc(admin(), '_hosting_releases', 'site~lock')));
        await assertFails(setDoc(doc(alice(), '_hosting_releases', 'site~lock'), { holder: 'h', since: 0 }));
        await assertFails(setDoc(doc(admin(), '_hosting_releases', 'site'), { version: 'v', releaseTime: '' }));
    });
});

describe('contact messages', () => {
    const message = { name: 'Asha', email: 'asha@example.com', message: 'Hello', status: 'new', createdAt: serverTimestamp() };
    beforeEach(() => env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'ContactMessages', 'm1'), message)));

    it('cannot be written from a browser, signed in or not, admin or not', async () => {
        await assertFails(setDoc(doc(anon(), 'ContactMessages', 'm2'), message));
        await assertFails(addDoc(collection(alice(), 'ContactMessages'), message));
        await assertFails(setDoc(doc(admin(), 'ContactMessages', 'm2'), message));
    });

    it('is read, deleted and marked done or spam by admins only', async () => {
        await assertFails(getDoc(doc(anon(), 'ContactMessages', 'm1')));
        await assertFails(getDoc(doc(alice(), 'ContactMessages', 'm1')));
        await assertFails(getDoc(doc(editor(), 'ContactMessages', 'm1')));
        await assertSucceeds(getDoc(doc(admin(), 'ContactMessages', 'm1')));
        await assertSucceeds(updateDoc(doc(admin(), 'ContactMessages', 'm1'), { status: 'done' }));
        await assertSucceeds(updateDoc(doc(admin(), 'ContactMessages', 'm1'), { status: 'spam' }));
        await assertFails(updateDoc(doc(alice(), 'ContactMessages', 'm1'), { status: 'done' }));
        await assertSucceeds(deleteDoc(doc(admin(), 'ContactMessages', 'm1')));
    });

    it('lets an admin change the status only, to a known one', async () => {
        await assertFails(updateDoc(doc(admin(), 'ContactMessages', 'm1'), { message: 'Edited' }));
        await assertFails(updateDoc(doc(admin(), 'ContactMessages', 'm1'), { status: 'archived' }));
    });
});

describe('feedback (docs/features/feedback.html)', () => {
    const sender = () => env.authenticatedContext(ALICE, { arccms_uid: 'alice-doc' }).firestore();
    const noRecord = () => env.authenticatedContext(ALICE).firestore();
    const feedback = (extra: Record<string, unknown> = {}) => ({
        uid: ALICE, userDocId: 'alice-doc', message: 'The lesson froze',
        page: { path: '/learn', title: 'Learn' }, device: { platform: 'android' },
        status: 'new', createdAt: serverTimestamp(), ...extra,
    });
    beforeEach(() => env.withSecurityRulesDisabled((ctx) =>
        setDoc(doc(ctx.firestore(), 'Settings', 'feedback'), { enabled: true })));

    it('refuses feedback while the button is off, and odd page or device details (review F)', async () => {
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'Settings', 'feedback'), { enabled: false }));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback()));
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'Settings', 'feedback'), { enabled: true }));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ device: { userAgent: 1 } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ device: { platform: 'android', blob: 'x'.repeat(10) } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ page: { path: 'x'.repeat(600) } })));
        await assertSucceeds(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ device: { platform: 'android', installed: true, userAgent: 'UA' } })));
    });

    it('takes the build the person is on, and nothing else in it (specs/app-version-spec.md AV-D10)', async () => {
        await assertSucceeds(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ version: { text: 'v1.2.0.25 android', commit: '533b6d02+changes' } })));
        await assertSucceeds(setDoc(doc(sender(), 'Feedback', 'f2'), feedback({ version: { text: 'v1.2.0', commit: '' } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f3'), feedback({ version: 'v1.2.0' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f3'), feedback({ version: { text: 'x'.repeat(101) } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f3'), feedback({ version: { text: 'v1.2.0', commit: 'x'.repeat(25) } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f3'), feedback({ version: { text: 'v1.2.0', admin: true } })));
    });


    it('lets a signed-in person send their own, with files from their own folder', async () => {
        await assertSucceeds(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({
            screenshotPath: 'arccms/users/alice-doc/feedback/f1/screenshot.jpg',
            voicePath: 'users/alice-doc/feedback/f1/voice.mp4', voiceSeconds: 12,
        })));
        await assertSucceeds(setDoc(doc(sender(), 'Feedback', 'f2'), feedback({ message: '', voicePath: 'users/alice-doc/feedback/f2/voice.webm' })));
    });

    it('refuses someone else\'s, a record-less sign-in, an empty one, or another folder', async () => {
        await assertFails(setDoc(doc(anon(), 'Feedback', 'f1'), feedback()));
        await assertFails(setDoc(doc(noRecord(), 'Feedback', 'f1'), feedback()));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ userDocId: 'bob-doc' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ message: '' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ status: 'done' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ sender: { name: 'The admin' } })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ screenshotPath: 'users/bob-doc/feedback/f1/screenshot.jpg' })));
        // Review F: an id that is a pattern (`x|.*`) once matched any path, and the
        // admin's Delete then deleted that file.
        await assertFails(setDoc(doc(sender(), 'Feedback', 'x|.*'), feedback({ screenshotPath: 'arccms/mediaImages/logo.png' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ screenshotPath: 'arccms/users/alice-doc/feedback/f1/logo.svg' })));
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ voicePath: 'a/b/users/alice-doc/feedback/f1/voice.mp4' })));
    });

    it('is read, updated and deleted by admins only', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'Feedback', 'f1'), { uid: ALICE, userDocId: 'alice-doc', status: 'new' });
        });
        await assertFails(getDoc(doc(sender(), 'Feedback', 'f1')));
        await assertFails(updateDoc(doc(sender(), 'Feedback', 'f1'), { status: 'done' }));
        await assertSucceeds(getDoc(doc(admin(), 'Feedback', 'f1')));
        await assertSucceeds(updateDoc(doc(admin(), 'Feedback', 'f1'), { status: 'done' }));
        await assertSucceeds(deleteDoc(doc(admin(), 'Feedback', 'f1')));
    });

    it('lets anyone see whether the button is on, and only admins switch it', async () => {
        await assertSucceeds(getDoc(doc(anon(), 'Settings', 'feedback')));
        await assertFails(setDoc(doc(sender(), 'Settings', 'feedback'), { enabled: true }));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'feedback'), { enabled: true }));
    });

    it('lets only admins switch the button on admin pages and the emails to admins', async () => {
        for (const change of [{ adminPages: true }, { emailAdmins: true }]) {
            await assertFails(setDoc(doc(sender(), 'Settings', 'feedback'), change, { merge: true }));
            await assertFails(setDoc(doc(anon(), 'Settings', 'feedback'), change, { merge: true }));
            await assertSucceeds(setDoc(doc(admin(), 'Settings', 'feedback'), change, { merge: true }));
        }
    });

    it('never takes the summary mark from a browser: only the server asks for a summary email', async () => {
        await assertFails(setDoc(doc(sender(), 'Feedback', 'f1'), feedback({ summaryDue: serverTimestamp() })));
    });
});

describe('app accounts: no email, no phone (docs/app/app-accounts.html)', () => {
    const STAFF = 'staff-uid';
    const staff = () => env.authenticatedContext(STAFF, { arccms_uid: 'staff-doc', arccms_role: 'user', site: 's-1' }).firestore();

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'users', 'staff-doc'), {
                id: 'staff-doc', uid: STAFF, name: 'Anna', email: '', phone: '', emailVerified: false, phoneVerified: false,
                role: 'user', status: 'Active', isActive: true, by: 'app',
            });
        });
    });

    it('lets the person read their own record, and nobody else\'s', async () => {
        await assertSucceeds(getDoc(doc(staff(), 'users', 'staff-doc')));
        await assertFails(getDoc(doc(staff(), 'users', 'alice-doc')));
    });

    it('never lets them make themselves an admin, or add an email or phone from the browser', async () => {
        await assertFails(updateDoc(doc(staff(), 'users', 'staff-doc'), { role: 'admin' }));
        await assertFails(updateDoc(doc(staff(), 'users', 'staff-doc'), { email: 'anna@x.com' }));
        await assertFails(updateDoc(doc(staff(), 'users', 'staff-doc'), { phone: '+15550100' }));
    });

    it('cannot be created from the browser: only the server makes them', async () => {
        await assertFails(setDoc(doc(staff(), 'users', 'staff-2'), { uid: 'other', name: 'Ben', email: '', phone: '', role: 'user', by: 'app' }));
    });
});

describe('app accounts are locked (docs/app/app-accounts.html)', () => {
    const LOCKED = 'locked-uid';
    const OPEN = 'open-uid';
    const locked = () => env.authenticatedContext(LOCKED, { arccms_uid: 'locked-doc', arccms_role: 'user' }).firestore();
    const open = () => env.authenticatedContext(OPEN, { arccms_uid: 'open-doc', arccms_role: 'user' }).firestore();
    const record = (uid: string, extra: Record<string, unknown>) => ({
        uid, name: 'Anna', photo: '', email: '', phone: '', emailVerified: false, phoneVerified: false,
        role: 'user', status: 'Active', isActive: true, by: 'app', preferredLanguage: 'en', ...extra,
    });

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            // Made before the lock existed: no selfService field, so locked.
            await setDoc(doc(ctx.firestore(), 'users', 'locked-doc'), record(LOCKED, {}));
            await setDoc(doc(ctx.firestore(), 'users', 'open-doc'), record(OPEN, { selfService: true }));
        });
    });

    it('never lets a locked account change its name, photo or sign-in fields', async () => {
        const mine = doc(locked(), 'users', 'locked-doc');
        await assertFails(updateDoc(mine, { name: 'Someone else' }));
        await assertFails(updateDoc(mine, { photo: 'https://example.com/me.png' }));
        await assertFails(updateDoc(mine, { emailVerified: false, name: 'X' }));
        await assertFails(updateDoc(mine, { email: 'anna@x.com' }));
        await assertFails(updateDoc(mine, { phone: '+15550100', phoneVerified: true }));
    });

    it('never lets a locked account unlock itself, or change who made it', async () => {
        const mine = doc(locked(), 'users', 'locked-doc');
        await assertFails(updateDoc(mine, { selfService: true }));
        await assertFails(updateDoc(mine, { by: 'email' }));
        await assertFails(updateDoc(mine, { by: 'email', name: 'Anna B' }));
    });

    it('still lets a locked account change what is not its identity', async () => {
        await assertSucceeds(updateDoc(doc(locked(), 'users', 'locked-doc'), { preferredLanguage: 'hi' }));
    });

    it('lets an account made with selfService: true change itself like any member', async () => {
        const mine = doc(open(), 'users', 'open-doc');
        await assertSucceeds(updateDoc(mine, { name: 'Anna B' }));
        await assertSucceeds(updateDoc(mine, { photo: 'https://example.com/me.png' }));
        // The lock flag and `by` stay out of reach for it too.
        await assertFails(updateDoc(mine, { selfService: false }));
        await assertFails(updateDoc(mine, { by: 'email' }));
    });

    it('leaves ordinary accounts as they were, except that `by` and `selfService` are the server\'s', async () => {
        const mine = doc(alice(), 'users', 'alice-doc');
        await assertSucceeds(updateDoc(mine, { name: 'Alice B' }));
        await assertSucceeds(updateDoc(mine, { photo: 'https://example.com/a.png' }));
        await assertFails(updateDoc(mine, { by: 'app' }));
        await assertFails(updateDoc(mine, { selfService: true }));
    });

    it('lets an admin change a locked account', async () => {
        await assertSucceeds(updateDoc(doc(admin(), 'users', 'locked-doc'), { name: 'Anna B', selfService: true }));
    });
});

describe('media library details are staff only (MF-D24)', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'media', 'm1'), { downloadURL: 'x', notes: 'staff note' });
            await setDoc(doc(ctx.firestore(), 'mediaFiles', 'f1'), { downloadURL: 'x', notes: 'staff note' });
        });
    });

    it('refuses a visitor and a member', async () => {
        await assertFails(getDoc(doc(anon(), 'media', 'm1')));
        await assertFails(getDoc(doc(anon(), 'mediaFiles', 'f1')));
        await assertFails(getDoc(doc(alice(), 'media', 'm1')));
        await assertFails(getDoc(doc(alice(), 'mediaFiles', 'f1')));
    });

    it('lets staff read', async () => {
        await assertSucceeds(getDoc(doc(admin(), 'media', 'm1')));
        await assertSucceeds(getDoc(doc(admin(), 'mediaFiles', 'f1')));
    });
});

// specs/private-media-spec.md, PM-D2, PM-D6, PM-D7 (section 2, Firestore).
describe('media library owners (PM)', () => {
    const EDITOR = 'editor-uid';
    const OTHER = 'other-editor-uid';
    const other = () => env.authenticatedContext(OTHER, { arccms_role: 'editor' }).firestore();
    const setting = async (value: boolean | null) => env.withSecurityRulesDisabled(async (ctx) => {
        if (value === null) await deleteDoc(doc(ctx.firestore(), 'Settings', 'misc'));
        else await setDoc(doc(ctx.firestore(), 'Settings', 'misc'), { mediaMaxSize: 1200, mediaPrivatePerUser: value });
    });

    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            for (const name of ['media', 'mediaFiles']) {
                await setDoc(doc(db, name, 'mine'), { downloadURL: 'x', ownerUid: EDITOR, uploadTime: new Date() });
                await setDoc(doc(db, name, 'theirs'), { downloadURL: 'x', ownerUid: OTHER, uploadTime: new Date() });
                await setDoc(doc(db, name, 'admins'), { downloadURL: 'x', ownerUid: 'admin-uid', uploadTime: new Date() });
                await setDoc(doc(db, name, 'old'), { downloadURL: 'x', uploadTime: new Date() });
            }
        });
    });

    for (const name of ['media', 'mediaFiles']) {
        describe(name, () => {
            for (const state of [null, false] as const) {
                it(`with the setting ${state === null ? 'absent' : 'off'}, an editor reaches every item, as before`, async () => {
                    await setting(state);
                    for (const id of ['mine', 'theirs', 'admins', 'old']) {
                        await assertSucceeds(getDoc(doc(editor(), name, id)));
                        await assertSucceeds(updateDoc(doc(editor(), name, id), { title: 'x' }));
                    }
                    await assertSucceeds(getDocs(collection(editor(), name)));
                    await assertSucceeds(deleteDoc(doc(editor(), name, 'theirs')));
                    await assertSucceeds(deleteDoc(doc(editor(), name, 'old')));
                });

                it(`with the setting ${state === null ? 'absent' : 'off'}, an editor creates with no owner (an old tab) or as the owner, never for another`, async () => {
                    await setting(state);
                    await assertSucceeds(setDoc(doc(editor(), name, 'n1'), { downloadURL: 'x' }));
                    await assertSucceeds(addDoc(collection(editor(), name), { downloadURL: 'x', ownerUid: EDITOR }));
                    await assertFails(addDoc(collection(editor(), name), { downloadURL: 'x', ownerUid: OTHER }));
                    await assertFails(addDoc(collection(editor(), name), { downloadURL: 'x', ownerUid: null }));
                });
            }

            it('with the setting on, an editor reaches only their own items', async () => {
                await setting(true);
                await assertSucceeds(getDoc(doc(editor(), name, 'mine')));
                await assertSucceeds(updateDoc(doc(editor(), name, 'mine'), { title: 'x', notes: 'y' }));
                for (const id of ['theirs', 'admins', 'old']) {
                    await assertFails(getDoc(doc(editor(), name, id)));
                    await assertFails(updateDoc(doc(editor(), name, id), { title: 'x' }));
                    await assertFails(deleteDoc(doc(editor(), name, id)));
                }
                await assertSucceeds(deleteDoc(doc(editor(), name, 'mine')));
                // An item already gone: a plain not-found, and a delete that does nothing, as before.
                const gone = await assertSucceeds(getDoc(doc(editor(), name, 'mine')));
                expect(gone.exists()).toBe(false);
                await assertSucceeds(deleteDoc(doc(editor(), name, 'mine')));
            });

            it('with the setting on, an editor lists only with the owner filter, and gets their own items', async () => {
                await setting(true);
                await assertFails(getDocs(collection(editor(), name)));
                await assertFails(getDocs(query(collection(editor(), name), where('ownerUid', '==', OTHER))));
                const own = await assertSucceeds(getDocs(query(collection(editor(), name), where('ownerUid', '==', EDITOR))));
                expect(own.docs.map((d) => d.id)).toEqual(['mine']);
                const theirs = await assertSucceeds(getDocs(query(collection(other(), name), where('ownerUid', '==', OTHER))));
                expect(theirs.docs.map((d) => d.id)).toEqual(['theirs']);
            });

            it('with the setting on, an editor creates only as the owner', async () => {
                await setting(true);
                await assertSucceeds(addDoc(collection(editor(), name), { downloadURL: 'x', ownerUid: EDITOR }));
                await assertFails(addDoc(collection(editor(), name), { downloadURL: 'x' }));
                await assertFails(addDoc(collection(editor(), name), { downloadURL: 'x', ownerUid: OTHER }));
                // Writing over another's item is an update of it, and refused.
                await assertFails(setDoc(doc(editor(), name, 'theirs'), { downloadURL: 'x', ownerUid: EDITOR }));
            });

            for (const state of [false, true]) {
                it(`with the setting ${state ? 'on' : 'off'}, an admin reaches everything and creates with or without an owner`, async () => {
                    await setting(state);
                    for (const id of ['mine', 'theirs', 'admins', 'old']) {
                        await assertSucceeds(getDoc(doc(admin(), name, id)));
                        await assertSucceeds(updateDoc(doc(admin(), name, id), { title: 'x' }));
                    }
                    await assertSucceeds(getDocs(collection(admin(), name)));
                    await assertSucceeds(addDoc(collection(admin(), name), { downloadURL: 'x', ownerUid: 'admin-uid' }));
                    await assertSucceeds(addDoc(collection(admin(), name), { downloadURL: 'x' }));
                    await assertFails(addDoc(collection(admin(), name), { downloadURL: 'x', ownerUid: EDITOR }));
                    await assertSucceeds(deleteDoc(doc(admin(), name, 'theirs')));
                    await assertSucceeds(deleteDoc(doc(admin(), name, 'old')));
                });

                it(`with the setting ${state ? 'on' : 'off'}, nobody adds, changes or removes an owner, admins included`, async () => {
                    await setting(state);
                    for (const db of [editor(), admin()]) {
                        await assertFails(updateDoc(doc(db, name, 'mine'), { ownerUid: OTHER }));
                        await assertFails(updateDoc(doc(db, name, 'mine'), { ownerUid: deleteField() }));
                        await assertFails(setDoc(doc(db, name, 'mine'), { downloadURL: 'x' }));
                    }
                    await assertFails(updateDoc(doc(admin(), name, 'old'), { ownerUid: 'admin-uid' }));
                    if (!state) await assertFails(updateDoc(doc(editor(), name, 'old'), { ownerUid: EDITOR }));
                });
            }

            it('stays closed to visitors, members and a host app admin, whatever the setting', async () => {
                for (const state of [false, true]) {
                    await setting(state);
                    for (const db of [anon(), alice(), hostAdmin()]) {
                        await assertFails(getDoc(doc(db, name, 'old')));
                        await assertFails(getDocs(query(collection(db, name), where('ownerUid', '==', ALICE))));
                        await assertFails(addDoc(collection(db, name), { downloadURL: 'x', ownerUid: ALICE }));
                    }
                }
            });

            it('counts a site with no misc document as off', async () => {
                await setting(null);
                await assertSucceeds(getDoc(doc(editor(), name, 'old')));
            });
        });
    }

    // A batch reads the setting once per write; Firestore caps a request's document reads
    // (20 in a batch), and reads of the same document count once.
    it('takes a batch of 40 writes by an editor, with the setting on or off, an old tab\'s included', async () => {
        for (const state of [false, true]) {
            await setting(state);
            const db = editor();
            const owned = writeBatch(db);
            for (let i = 0; i < 40; i++) owned.set(doc(db, 'media', `b${state}${i}`), { downloadURL: 'x', ownerUid: EDITOR });
            await assertSucceeds(owned.commit());
            const updates = writeBatch(db);
            for (let i = 0; i < 40; i++) updates.update(doc(db, 'media', `b${state}${i}`), { title: 't' });
            await assertSucceeds(updates.commit());
        }
        await setting(false);
        const db = editor();
        const oldTab = writeBatch(db);
        for (let i = 0; i < 40; i++) oldTab.set(doc(db, 'mediaFiles', `old${i}`), { downloadURL: 'x' });
        await assertSucceeds(oldTab.commit());
    });

    it('keeps the switch for admins: an editor cannot turn it off', async () => {
        await setting(true);
        await assertFails(setDoc(doc(editor(), 'Settings', 'misc'), { mediaPrivatePerUser: false }, { merge: true }));
        await assertSucceeds(setDoc(doc(admin(), 'Settings', 'misc'), { mediaPrivatePerUser: false }, { merge: true }));
    });
});

// specs/form-gamification-spec.md: signup forms are plain, joined through Cloud Functions.
describe('signup forms', () => {
    const member = 'Waitlists/launch/users/m1';
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            await setDoc(doc(db, 'Waitlists', 'launch'), { name: 'Launch', totalSignups: 3, isActive: true });
            await setDoc(doc(db, member), { email: 'm@x.com', waitlistId: 'launch', firstName: 'M', isSubscribed: true });
            await setDoc(doc(db, member, 'referrals', 'r1'), { referredEmail: 'friend@x.com', status: 'completed' });
        });
    });

    it('keeps the form public to read, and admin only to write, its signup count included', async () => {
        await assertSucceeds(getDoc(doc(anon(), 'Waitlists', 'launch')));
        await assertFails(updateDoc(doc(anon(), 'Waitlists', 'launch'), { totalSignups: 9999 }));
        await assertFails(updateDoc(doc(alice(), 'Waitlists', 'launch'), { totalSignups: 9999 }));
        await assertSucceeds(updateDoc(doc(admin(), 'Waitlists', 'launch'), { totalSignups: 4 }));
    });

    it('never lets a visitor read a member, or write a referral field onto one', async () => {
        await assertFails(getDoc(doc(anon(), member)));
        await assertFails(updateDoc(doc(anon(), member), { leaderboardLink: 'https://evil.example' }));
        await assertFails(updateDoc(doc(anon(), member), { referredBy: 'CODE1' }));
        await assertFails(updateDoc(doc(anon(), member), { queuePosition: 1 }));
    });

    // Joining, confirming and unsubscribing all run in Cloud Functions.
    it('lets only admins add, change or remove a member', async () => {
        for (const db of [anon(), alice(), hostAdmin()]) {
            await assertFails(updateDoc(doc(db, member), { isSubscribed: false }));
            await assertFails(updateDoc(doc(db, member), { firstName: 'X', tags: ['vip'] }));
            await assertFails(setDoc(doc(db, 'Waitlists/launch/users/m2'), { email: 'n@x.com', waitlistId: 'launch' }));
            await assertFails(addDoc(collection(db, 'Waitlists/launch/users'), { email: 'n@x.com', waitlistId: 'launch' }));
            await assertFails(deleteDoc(doc(db, member)));
        }
        await assertSucceeds(updateDoc(doc(admin(), member), { isSubscribed: false, tags: ['vip'] }));
        await assertSucceeds(setDoc(doc(admin(), 'Waitlists/launch/users/m2'), { email: 'n@x.com', waitlistId: 'launch' }));
        await assertSucceeds(deleteDoc(doc(admin(), member)));
    });

    it("keeps a form's member tags admin only, their use count included", async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'WaitlistUserTags_launch', 'vip'), { label: 'VIP', usageCount: 2 });
        });
        for (const db of [anon(), alice()]) {
            await assertFails(updateDoc(doc(db, 'WaitlistUserTags_launch', 'vip'), { usageCount: 3 }));
            await assertFails(getDoc(doc(db, 'WaitlistUserTags_launch', 'vip')));
            await assertFails(setDoc(doc(db, 'WaitlistUserTags_launch', 'new'), { label: 'New', usageCount: 0 }));
        }
        await assertSucceeds(updateDoc(doc(admin(), 'WaitlistUserTags_launch', 'vip'), { usageCount: 3 }));
        await assertSucceeds(getDoc(doc(admin(), 'WaitlistUserTags_launch', 'vip')));
    });

    it('closes the old referrals records to every client, admins included', async () => {
        const referrals = collection(anon(), member, 'referrals');
        await assertFails(addDoc(referrals, { referredEmail: 'x@y.com' }));
        await assertFails(getDoc(doc(admin(), member, 'referrals', 'r1')));
        await assertFails(updateDoc(doc(anon(), member, 'referrals', 'r1'), { status: 'pending' }));
        await assertFails(deleteDoc(doc(admin(), member, 'referrals', 'r1')));
        // The retired registry's records too.
        await assertFails(addDoc(collection(anon(), 'WaitlistedUsers', 'w1', 'referrals'), { referredEmail: 'x@y.com' }));
        await assertFails(getDoc(doc(admin(), 'WaitlistedUsers', 'w1', 'referrals', 'r1')));
    });
});

describe('products and their discount codes', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            await setDoc(doc(db, 'Products', 'on'), { name: 'Gold', active: true, tiers: [{ label: 'Early', maxCount: 10 }] });
            await setDoc(doc(db, 'Products', 'off'), { name: 'Old', active: false });
            await setDoc(doc(db, 'Products', 'unset'), { name: 'Draft' });
            await setDoc(doc(db, 'ProductCodes', 'on'), { discountCodes: ['EARLY'] });
        });
    });

    it('shows a visitor and a member active products only, and lists them only when asked for active ones', async () => {
        for (const db of [anon(), alice()]) {
            await assertSucceeds(getDoc(doc(db, 'Products', 'on')));
            await assertFails(getDoc(doc(db, 'Products', 'off')));
            await assertFails(getDoc(doc(db, 'Products', 'unset')));
            await assertSucceeds(getDocs(query(collection(db, 'Products'), where('active', '==', true))));
            await assertFails(getDocs(collection(db, 'Products')));
        }
    });

    it('lets an admin read and list every product, and nobody else write one', async () => {
        await assertSucceeds(getDoc(doc(admin(), 'Products', 'off')));
        await assertSucceeds(getDocs(collection(admin(), 'Products')));
        await assertSucceeds(updateDoc(doc(admin(), 'Products', 'on'), { name: 'Gold+' }));
        for (const db of [anon(), alice(), hostAdmin()]) {
            await assertFails(updateDoc(doc(db, 'Products', 'on'), { purchaseCount: 0 }));
            await assertFails(setDoc(doc(db, 'Products', 'new'), { name: 'Free', active: true }));
        }
    });

    it('keeps the tier codes admin only', async () => {
        for (const db of [anon(), alice(), hostAdmin(), editor()]) {
            await assertFails(getDoc(doc(db, 'ProductCodes', 'on')));
            await assertFails(getDocs(collection(db, 'ProductCodes')));
            await assertFails(setDoc(doc(db, 'ProductCodes', 'on'), { discountCodes: ['FREE'] }));
        }
        await assertSucceeds(getDocs(collection(admin(), 'ProductCodes')));
        await assertSucceeds(setDoc(doc(admin(), 'ProductCodes', 'on'), { discountCodes: ['EARLY2'] }));
        await assertSucceeds(deleteDoc(doc(admin(), 'ProductCodes', 'on')));
    });

    it('keeps admin test checkout tokens from every browser, admins included', async () => {
        for (const db of [anon(), alice(), admin()]) {
            await assertFails(getDoc(doc(db, 'TestCheckouts', 't_x')));
            await assertFails(setDoc(doc(db, 'TestCheckouts', 't_x'), { productId: 'on' }));
        }
    });
});

describe('payments, credits and notifications belong to their owner', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            await setDoc(doc(db, 'Transactions', 'tA'), { userId: ALICE, amount: 10 });
            await setDoc(doc(db, 'Transactions', 'tB'), { userId: BOB, amount: 20 });
            await setDoc(doc(db, 'CreditLedger', 'cA'), { userId: ALICE, delta: 5 });
            await setDoc(doc(db, 'CreditLedger', 'cB'), { userId: BOB, delta: 5 });
            await setDoc(doc(db, 'Notifications', 'nA'), { userId: ALICE, title: 'Hi', read: false });
            await setDoc(doc(db, 'Notifications', 'nB'), { userId: BOB, title: 'Hi', read: false });
        });
    });

    it('lets a member read their own transactions and credit entries, and nobody write them', async () => {
        for (const name of ['Transactions', 'CreditLedger']) {
            const [mine, theirs] = name === 'Transactions' ? ['tA', 'tB'] : ['cA', 'cB'];
            await assertSucceeds(getDoc(doc(alice(), name, mine)));
            await assertSucceeds(getDocs(query(collection(alice(), name), where('userId', '==', ALICE))));
            await assertFails(getDoc(doc(alice(), name, theirs)));
            await assertFails(getDocs(collection(alice(), name)));
            await assertFails(getDoc(doc(anon(), name, mine)));
            await assertSucceeds(getDocs(collection(admin(), name)));
            for (const db of [alice(), admin()]) {
                await assertFails(setDoc(doc(db, name, 'forged'), { userId: ALICE, amount: 1e6, delta: 1e6 }));
                await assertFails(updateDoc(doc(db, name, mine), { amount: 0, delta: 1e6 }));
            }
        }
    });

    it('lets a member mark their own notification read, and nothing else', async () => {
        await assertSucceeds(getDoc(doc(alice(), 'Notifications', 'nA')));
        await assertSucceeds(updateDoc(doc(alice(), 'Notifications', 'nA'), { read: true, readAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(alice(), 'Notifications', 'nA'), { title: 'Changed' }));
        await assertFails(getDoc(doc(alice(), 'Notifications', 'nB')));
        await assertFails(updateDoc(doc(alice(), 'Notifications', 'nB'), { read: true }));
        await assertFails(addDoc(collection(alice(), 'Notifications'), { userId: ALICE, title: 'Self' }));
        await assertFails(deleteDoc(doc(alice(), 'Notifications', 'nA')));
        await assertFails(getDoc(doc(anon(), 'Notifications', 'nA')));
        await assertSucceeds(getDoc(doc(admin(), 'Notifications', 'nB')));
    });
});

describe('audience and email records are admin only', () => {
    beforeEach(async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            const db = ctx.firestore();
            await setDoc(doc(db, 'Contacts', 'h1'), { email: 'c@x.com' });
            await setDoc(doc(db, 'Suppression', 'h1'), { reason: 'bounce' });
            await setDoc(doc(db, 'EmailLogs', 'l1'), { to: 'c@x.com' });
            await setDoc(doc(db, 'Lists', 'all'), { name: 'All', memberCount: 1 });
        });
    });

    it('refuses visitors, members and a host app\'s admin', async () => {
        for (const db of [anon(), alice(), hostAdmin()]) {
            for (const [name, id] of [['Contacts', 'h1'], ['Suppression', 'h1'], ['EmailLogs', 'l1'], ['Lists', 'all']]) {
                await assertFails(getDoc(doc(db, name, id)));
                await assertFails(getDocs(collection(db, name)));
                await assertFails(setDoc(doc(db, name, 'x'), { email: 'x@x.com' }));
            }
        }
    });

    it('lets admins read them all, and write only lists and email logs', async () => {
        for (const [name, id] of [['Contacts', 'h1'], ['Suppression', 'h1'], ['EmailLogs', 'l1'], ['Lists', 'all']]) {
            await assertSucceeds(getDoc(doc(admin(), name, id)));
        }
        await assertFails(setDoc(doc(admin(), 'Contacts', 'h2'), { email: 'x@x.com' }));
        await assertFails(deleteDoc(doc(admin(), 'Suppression', 'h1')));
        await assertSucceeds(setDoc(doc(admin(), 'Lists', 'vip'), { name: 'VIP' }));
        await assertSucceeds(updateDoc(doc(admin(), 'EmailLogs', 'l1'), { note: 'checked' }));
    });
});

// Page text (specs/visual-editing-spec.md, VE-D39): editors keep a draft, anyone
// reads what is published, only the publish function writes it and its history.
describe('page text (SitePageTextDrafts, SitePageText)', () => {
    const draft = (fields: Record<string, unknown> = {}) => ({
        text: { en: { hero: { value: 'Hi' } } }, updatedAt: serverTimestamp(), updatedBy: 'editor-uid', ...fields,
    });

    it('lets editors read and write the draft, a field at a time', async () => {
        await assertSucceeds(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft()));
        await assertSucceeds(getDoc(doc(editor(), 'SitePageTextDrafts', 'home')));
        await assertSucceeds(updateDoc(doc(editor(), 'SitePageTextDrafts', 'home'), {
            'text.hi.hero': { value: 'नमस्ते' }, 'urls.photo': { value: '/a.jpg' }, updatedAt: serverTimestamp(), updatedBy: 'editor-uid',
        }));
        await assertSucceeds(setDoc(doc(admin(), 'SitePageTextDrafts', 'p-about-us'), draft({ updatedBy: 'admin-uid', seo: { en: {} }, shareImage: { value: '/s.jpg' } })));
        await assertSucceeds(deleteDoc(doc(admin(), 'SitePageTextDrafts', 'p-about-us')));
        // A type's list page (VE-D59).
        await assertSucceeds(setDoc(doc(editor(), 'SitePageTextDrafts', 'list-articles'), draft()));
        await assertSucceeds(getDoc(doc(editor(), 'SitePageTextDrafts', 'list-articles')));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'list-'), draft()));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'listarticles'), draft()));
        await assertFails(setDoc(doc(alice(), 'SitePageTextDrafts', 'list-articles'), draft({ updatedBy: ALICE })));
        await assertFails(setDoc(doc(admin(), 'SitePageText', 'list-articles'), { text: {} }));
    });

    it('answers "not found" to the first save of a page, which the app then creates, never "denied"', async () => {
        const first = updateDoc(doc(editor(), 'SitePageTextDrafts', 'home'), {
            'text.en.hero': { value: 'Hi' }, updatedAt: serverTimestamp(), updatedBy: 'editor-uid',
            editing: { by: 'editor-uid', name: 'Ed', since: serverTimestamp(), at: serverTimestamp() },
        });
        await expect(first).rejects.toMatchObject({ code: 'not-found' });
        await assertSucceeds(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft({
            editing: { by: 'editor-uid', name: 'Ed', since: serverTimestamp(), at: serverTimestamp() },
        }), { merge: true }));
        await assertFails(updateDoc(doc(alice(), 'SitePageTextDrafts', 'p-none'), { updatedAt: serverTimestamp(), updatedBy: ALICE }));
    });

    it('keeps the draft from everyone else', async () => {
        await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'SitePageTextDrafts', 'home'), { text: {} }));
        await assertFails(getDoc(doc(anon(), 'SitePageTextDrafts', 'home')));
        await assertFails(getDoc(doc(alice(), 'SitePageTextDrafts', 'home')));
        await assertFails(setDoc(doc(alice(), 'SitePageTextDrafts', 'home'), draft({ updatedBy: ALICE })));
        await assertFails(updateDoc(doc(alice(), 'SitePageTextDrafts', 'home'), { 'text.en.hero': { value: 'x' } }));
        await assertFails(deleteDoc(doc(alice(), 'SitePageTextDrafts', 'home')));
    });

    it('refuses a draft with other fields, a page id that is not one, or another person\'s name on it', async () => {
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft({ status: 'publish' })));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'about'), draft()));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft({ updatedBy: 'admin-uid' })));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft({ updatedAt: new Date(0) })));
        await assertFails(setDoc(doc(editor(), 'SitePageTextDrafts', 'home'), draft({ text: 'x' })));
    });

    it('lets anyone read the published copy, and nobody write it or its history', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(doc(ctx.firestore(), 'SitePageText', 'home'), { text: {} });
            await setDoc(doc(ctx.firestore(), 'SitePageText', 'home', 'History', 'h1'), { text: {} });
        });
        await assertSucceeds(getDoc(doc(anon(), 'SitePageText', 'home')));
        await assertFails(setDoc(doc(admin(), 'SitePageText', 'home'), { text: {} }));
        await assertFails(updateDoc(doc(editor(), 'SitePageText', 'home'), { 'text.en.hero': { value: 'x' } }));
        await assertFails(deleteDoc(doc(admin(), 'SitePageText', 'home')));
        await assertSucceeds(getDoc(doc(editor(), 'SitePageText', 'home', 'History', 'h1')));
        await assertFails(getDoc(doc(alice(), 'SitePageText', 'home', 'History', 'h1')));
        await assertFails(getDoc(doc(anon(), 'SitePageText', 'home', 'History', 'h1')));
        await assertFails(setDoc(doc(admin(), 'SitePageText', 'home', 'History', 'h2'), { text: {} }));
    });
});

// One person holds a draft (specs/visual-editing-spec.md, VE-D76 to VE-D84): the admin
// holds, the editor is the other person.
describe('drafts held by one person', () => {
    const DRAFT = ['arc_articles_drafts', 'd1'] as const;
    const theirs = (fields: Record<string, unknown> = {}) => ({ by: 'admin-uid', name: 'Admin', since: new Date(), at: new Date(), ...fields });
    const mine = (fields: Record<string, unknown> = {}) => ({ by: 'editor-uid', name: 'Editor', since: serverTimestamp(), at: serverTimestamp(), ...fields });
    const kept = (fields: Record<string, unknown> = {}) => ({
        by: 'admin-uid', name: 'Admin', why: 'takeover', keptBy: 'editor-uid', keptByName: 'Editor', keptAt: serverTimestamp(), data: { title: 'Held' }, ...fields,
    });
    const seed = (data: Record<string, unknown>, path: readonly [string, string] = DRAFT) =>
        env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), ...path), data));
    const held = { title: 'Held', status: 'draft', modifiedAt: new Date(1000), editing: theirs() };
    const at = (db: unknown, path: readonly [string, string] = DRAFT) => doc(db as Firestore, ...path);
    /** Takes over in one write, as the app does. */
    const takeOver = (db: unknown, path: readonly [string, string] = DRAFT, keep: Record<string, unknown> | null = kept(), hold: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
        runTransaction(db as Firestore, async (tx) => {
            await tx.get(at(db, path));
            const ref = doc(collection(at(db, path), 'Kept'));
            if (keep) tx.set(ref, keep);
            tx.update(at(db, path), { editing: mine({ kept: ref.id, ...hold }), ...extra });
        });

    describe('the words', () => {
        it('are the holder\'s: they save, keep the hold or let go of it, and nobody else writes them', async () => {
            await seed(held);
            await assertSucceeds(updateDoc(at(admin()), { title: 'Mine', editing: { by: 'admin-uid', name: 'Admin', at: serverTimestamp() } }));
            for (const fields of [
                { title: 'x' }, { content: 'x' }, { summary: 'x' }, { coverImage: 'x' }, { urlSlug: 'x' }, { seoTitle: 'x' }, { metaDescription: 'x' },
                { canonicalUrl: 'x' }, { tags: ['x'] }, { authorId: 'x' }, { layout: 'x' }, { references: [] }, { updatedOn: 'x' }, { changedOnPage: 'home' },
            ]) await assertFails(updateDoc(at(editor()), fields));
            await assertFails(setDoc(at(editor()), { title: 'x' }));
            await assertSucceeds(updateDoc(at(admin()), { editing: deleteField() }));
            await assertSucceeds(updateDoc(at(editor()), { title: 'Now mine', editing: mine() }));
        });

        it('an ordinary save never takes a hold, whoever it names', async () => {
            await seed(held);
            await assertFails(updateDoc(at(editor()), { title: 'x', editing: mine() }));
            await assertFails(updateDoc(at(editor()), { modifiedAt: new Date(), editing: mine() }));
            await assertFails(updateDoc(at(editor()), { editing: mine() }));
            await assertFails(updateDoc(at(editor()), { editing: deleteField() }));
            await assertFails(updateDoc(at(editor()), { editing: theirs({ name: 'Other' }) }));
        });

        it('what is not held stays open to others: where it stands, its order, featured, the series and the references', async () => {
            await seed(held);
            await assertSucceeds(updateDoc(at(editor()), { status: 'publish', publishedStatus: true, publishedOn: new Date() }));
            await assertSucceeds(updateDoc(at(editor()), { sortOrder: 3 }));
            await assertSucceeds(updateDoc(at(editor()), { isFeatured: true }));
            await assertSucceeds(updateDoc(at(editor()), { nextContent: { id: 'p2' }, previousContent: null, modifiedAt: new Date() }));
            await assertSucceeds(updateDoc(at(editor()), { 'customFields._ref_author': { id: 'a' }, modifiedAt: new Date() }));
            await assertSucceeds(deleteDoc(at(editor())));
        });

        it('a long batch of references or of an order goes through, held drafts among them', async () => {
            await env.withSecurityRulesDisabled(async (ctx) => {
                const seedBatch = writeBatch(ctx.firestore());
                for (let i = 0; i < 400; i++) seedBatch.set(doc(ctx.firestore(), 'arc_articles_drafts', `n${i}`), i % 2 ? held : { title: 'Free' });
                await seedBatch.commit();
            });
            const db = editor();
            const refs = writeBatch(db);
            for (let i = 0; i < 400; i++) refs.update(doc(db, 'arc_articles_drafts', `n${i}`), { 'customFields._ref_x': { id: 'y' }, modifiedAt: new Date() });
            await assertSucceeds(refs.commit());
            const order = writeBatch(db);
            for (let i = 0; i < 400; i++) order.update(doc(db, 'arc_articles_drafts', `n${i}`), { sortOrder: i });
            await assertSucceeds(order.commit());
        });

        it('a draft nobody holds is anyone\'s who may edit, with or without a hold, and never put on someone else', async () => {
            await assertSucceeds(updateDoc(at(editor()), { title: 'x' }));
            await assertFails(updateDoc(at(editor()), { title: 'x', editing: theirs() }));
            await assertFails(updateDoc(at(editor()), { title: 'x', editing: 'editor-uid' }));
            await assertSucceeds(updateDoc(at(editor()), { title: 'x', editing: mine() }));
            await assertSucceeds(setDoc(at(editor(), ['arc_articles_drafts', 'new']), { title: 'New', editing: mine() }));
            await assertSucceeds(setDoc(at(editor(), ['arc_articles_drafts', 'imported']), { title: 'New' }));
            await assertFails(setDoc(at(editor(), ['arc_articles_drafts', 'forged']), { title: 'New', editing: theirs() }));
        });

        it('a hold that is not one holds nobody out', async () => {
            for (const editing of ['admin-uid', null, {}, { by: '' }, { by: 7 }]) {
                await seed({ title: 'Held', editing });
                await assertSucceeds(updateDoc(at(editor()), { title: `x${String(editing)}`, editing: mine() }));
            }
        });

        it('members and visitors write nothing, held or not', async () => {
            await assertFails(updateDoc(at(alice()), { title: 'x' }));
            await assertFails(updateDoc(at(anon()), { title: 'x' }));
            await assertFails(updateDoc(at(hostAdmin()), { sortOrder: 1 }));
            await assertFails(setDoc(at(alice(), ['arc_articles_drafts', 'new']), { title: 'x', editing: { by: ALICE } }));
            await assertFails(deleteDoc(at(alice())));
        });

        it('what is published keeps its own rule', async () => {
            await assertSucceeds(updateDoc(doc(editor(), 'arc_articles', 'p1'), { title: 'x' }));
            await assertFails(updateDoc(doc(alice(), 'arc_articles', 'p1'), { title: 'x' }));
            await assertSucceeds(updateDoc(doc(editor(), 'Tags_articles', 't1'), { name: 'x' }));
        });
    });

    describe('a take over', () => {
        it('changes the hold alone, and keeps the other person\'s draft in the same write', async () => {
            await seed(held);
            await assertSucceeds(takeOver(editor()));
            await assertSucceeds(updateDoc(at(editor()), { title: 'Mine now', editing: mine() }));
            await assertFails(updateDoc(at(admin()), { title: 'Theirs', editing: { by: 'admin-uid' } }));
        });

        it('is refused without the kept draft, with one kept earlier, or with words in the same write', async () => {
            await seed(held);
            await assertFails(takeOver(editor(), DRAFT, null));
            await assertFails(takeOver(editor(), DRAFT, kept(), {}, { title: 'x' }));
            await assertFails(takeOver(editor(), DRAFT, kept(), {}, { modifiedAt: new Date() }));
            await assertFails(takeOver(editor(), DRAFT, kept(), { by: 'admin-uid' }));
            await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), ...DRAFT, 'Kept', 'old'), { by: 'admin-uid' }));
            await assertFails(updateDoc(at(editor()), { editing: mine({ kept: 'old' }) }));
            await assertFails(takeOver(alice()));
            await assertFails(takeOver(anon()));
        });

        it('is kept only with the take over itself, and once', async () => {
            await seed(held);
            // Kept alone, with no take over; or beside a take over that names another kept draft.
            await assertFails(addDoc(collection(at(editor()), 'Kept'), kept()));
            const db = editor();
            await assertFails(runTransaction(db, async (tx) => {
                await tx.get(at(db));
                const [one, two] = [doc(collection(at(db), 'Kept')), doc(collection(at(db), 'Kept'))];
                tx.set(one, kept());
                tx.set(two, kept());
                tx.update(at(db), { editing: mine({ kept: one.id }) });
            }));
            await assertSucceeds(takeOver(editor()));
            await assertFails(addDoc(collection(at(editor()), 'Kept'), kept()));
        });

        it('with its other languages, however many, in the same write', async () => {
            await seed(held);
            const db = editor();
            await assertSucceeds(runTransaction(db, async (tx) => {
                await tx.get(at(db));
                const ref = doc(collection(at(db), 'Kept'));
                tx.set(ref, kept());
                for (let i = 0; i < 40; i++) tx.set(doc(ref, 'translations', `l${i}`), { lang: `l${i}`, title: 'x' });
                tx.update(at(db), { editing: mine({ kept: ref.id }) });
            }));
        });

        it('keeps it under the name of whoever holds it', async () => {
            await seed(held);
            await assertFails(takeOver(editor(), DRAFT, kept({ by: 'bob-uid' })));
            await assertFails(takeOver(editor(), DRAFT, kept({ keptBy: 'admin-uid' })));
        });
    });

    describe('the kept drafts', () => {
        const keep = (db: unknown, fields: Record<string, unknown> = {}) => addDoc(collection(at(db), 'Kept'), kept({ why: 'discard', by: 'editor-uid', ...fields }));

        it('are kept and read by staff, and changed by nobody', async () => {
            const ref = await assertSucceeds(keep(editor()));
            await assertSucceeds(getDocs(collection(at(admin()), 'Kept')));
            await assertFails(updateDoc(ref as any, { name: 'x' }));
            await assertFails(deleteDoc(ref as any));
            await assertFails(getDocs(collection(at(alice()), 'Kept')));
            await assertFails(keep(alice(), { keptBy: ALICE }));
            await assertFails(keep(anon()));
        });

        it('say who kept them, when and why, and nothing else', async () => {
            await assertFails(keep(editor(), { keptBy: 'admin-uid' }));
            await assertFails(keep(editor(), { keptAt: new Date(0) }));
            await assertFails(keep(editor(), { why: 'because' }));
            await assertFails(keep(editor(), { data: 'x' }));
            await assertFails(keep(editor(), { more: 1 }));
            await assertFails(keep(editor(), { translations: {} }));
            await assertFails(keep(editor(), { keptByName: 7 }));
            await assertFails(keep(editor(), { keptByName: 'x'.repeat(201) }));
            await assertSucceeds(keep(editor(), { keptByName: 'x'.repeat(200) }));
            // A take over of a draft nobody holds keeps nothing.
            await assertFails(keep(editor(), { why: 'takeover', by: 'admin-uid' }));
            await assertFails(addDoc(collection(doc(editor(), 'arc_articles', 'p1'), 'Kept'), kept({ why: 'discard' })));
        });
    });

    describe('a kept draft\'s languages', () => {
        const lang = (db: unknown, keptId: string) => doc(db as Firestore, ...DRAFT, 'Kept', keptId, 'translations', 'hi');

        it('are written with it and never after, by staff, and changed by nobody', async () => {
            const db = editor();
            const batch = writeBatch(db);
            const ref = doc(collection(at(db), 'Kept'));
            batch.set(ref, kept({ why: 'discard', by: 'editor-uid' }));
            batch.set(lang(db, ref.id), { lang: 'hi', title: 'x' });
            await assertSucceeds(batch.commit());
            await assertSucceeds(getDoc(lang(admin(), ref.id)));
            await assertFails(getDoc(lang(alice(), ref.id)));
            await assertFails(setDoc(doc(admin(), ...DRAFT, 'Kept', ref.id, 'translations', 'fr'), { lang: 'fr' }));
            await assertFails(updateDoc(lang(editor(), ref.id), { title: 'y' }));
            await assertFails(deleteDoc(lang(editor(), ref.id)));
            // Under no kept draft at all.
            await assertFails(setDoc(lang(editor(), 'none'), { lang: 'hi' }));
        });
    });

    describe('translations', () => {
        const hi = (db: unknown) => doc(db as Firestore, ...DRAFT, 'translations', 'hi');

        it('follow their entry\'s hold', async () => {
            await seed(held);
            await assertFails(setDoc(hi(editor()), { lang: 'hi', title: 'x' }));
            await assertSucceeds(setDoc(hi(admin()), { lang: 'hi', title: 'x' }));
            await assertFails(deleteDoc(hi(editor())));
            await assertSucceeds(getDoc(hi(editor())));
            await assertFails(setDoc(hi(alice()), { lang: 'hi' }));
            await seed({ title: 'Free' });
            await assertSucceeds(deleteDoc(hi(editor())));
        });

        it('of many languages go in one write with their entry, and after it is deleted', async () => {
            const languages = Array.from({ length: 30 }, (_, i) => `l${i}`);
            await seed({ title: 'Mine', editing: { by: 'editor-uid' } });
            const db = editor();
            await assertSucceeds(runTransaction(db, async (tx) => {
                await tx.get(at(db));
                tx.update(at(db), { title: 'Again', editing: mine() });
                for (const lang of languages) tx.set(doc(db, ...DRAFT, 'translations', lang), { lang });
            }));
            await deleteDoc(at(db));
            await assertSucceeds(deleteDoc(doc(db, ...DRAFT, 'translations', 'l0')));
            // A new entry, written with its translation.
            await assertSucceeds(runTransaction(db, async (tx) => {
                tx.set(doc(db, 'arc_articles_drafts', 'fresh'), { title: 'x', editing: mine() });
                tx.set(doc(db, 'arc_articles_drafts', 'fresh', 'translations', 'hi'), { lang: 'hi' });
            }));
        });
    });

    describe('a page (SitePageTextDrafts)', () => {
        const PAGE = ['SitePageTextDrafts', 'home'] as const;
        const save = (fields: Record<string, unknown> = {}, uid = 'editor-uid') => ({ 'text.en.hero': { value: 'x' }, updatedAt: serverTimestamp(), updatedBy: uid, ...fields });
        const heldPage = { text: { en: { hero: { value: 'Hi' } } }, updatedAt: new Date(5000), updatedBy: 'admin-uid', editing: theirs() };
        const published = (draftUpdatedAt: Date | null) => seed({ text: {}, draftUpdatedAt }, ['SitePageText', 'home']);

        it('is the holder\'s while what they saved is not published', async () => {
            await seed(heldPage, PAGE);
            await assertFails(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
            await assertFails(updateDoc(at(editor(), PAGE), save()));
            await assertFails(deleteDoc(at(editor(), PAGE)));
            await assertSucceeds(updateDoc(at(admin(), PAGE), save({ editing: theirs({ at: serverTimestamp() }) }, 'admin-uid')));
            await published(new Date(1000));
            await assertFails(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
            // Copied, but its page did not go live: still theirs.
            await published(null);
            await assertFails(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
        });

        it('is anyone\'s once it is published, or its holder let go', async () => {
            await seed(heldPage, PAGE);
            await published(new Date(5000));
            await assertFails(updateDoc(at(editor(), PAGE), save({ editing: theirs({ name: 'Forged' }) })));
            await assertSucceeds(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
            await seed({ ...heldPage, editing: theirs() }, PAGE);
            await assertSucceeds(updateDoc(at(admin(), PAGE), save({ editing: deleteField() }, 'admin-uid')));
            await assertSucceeds(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
            await assertSucceeds(deleteDoc(at(editor(), PAGE)));
        });

        it('is taken over as an entry is: the hold alone, the draft kept, nothing saved', async () => {
            await seed(heldPage, PAGE);
            await assertFails(takeOver(editor(), PAGE, null));
            await assertFails(takeOver(editor(), PAGE, kept(), {}, { 'text.en.hero': { value: 'x' } }));
            await assertFails(takeOver(alice(), PAGE));
            await assertSucceeds(takeOver(editor(), PAGE));
            await assertFails(updateDoc(at(admin(), PAGE), save({ editing: theirs() }, 'admin-uid')));
            await assertSucceeds(updateDoc(at(editor(), PAGE), save({ editing: mine() })));
            await assertSucceeds(getDocs(collection(at(admin(), PAGE), 'Kept')));
            await assertFails(getDocs(collection(at(alice(), PAGE), 'Kept')));
        });

        it('starts with its writer\'s own hold, and no other', async () => {
            const page = { text: {}, updatedAt: serverTimestamp(), updatedBy: 'editor-uid' };
            await assertFails(setDoc(at(editor(), PAGE), { ...page, editing: theirs() }));
            await assertSucceeds(setDoc(at(editor(), PAGE), { ...page, editing: mine() }));
            await assertFails(addDoc(collection(doc(editor(), 'SitePageTextDrafts', 'about'), 'Kept'), kept({ why: 'discard' })));
        });
    });
});
