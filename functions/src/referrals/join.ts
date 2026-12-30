/** A person's own code, and a new person saying whose code they came with. */
import { randomInt } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { canSignIn, type UserRecord } from '../auth/accounts.js';
import { refuse } from '../auth/refusal.js';
import { accountSince, heldByAnother, isNew, markSeen, personOf, personRef, savePerson, seenBy, seenRefs } from './people.js';
import { readReferralSettings } from './settings.js';
import { REFERRAL_CODES, REFERRALS, type ReferralDoc, type SeenDoc } from './types.js';

/**
 * No letter or digit that is read as another (0 O, 1 I L, 2 Z, 5 S, 6 G, 8 B keep the letter
 * only), and no vowels, so a code never spells a word.
 */
export const CODE_LETTERS = 'BCDFGHJKMNPQRSTVWXYZ3479';
export const CODE_LENGTH = 6;
const CODE = new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`);
const CODE_TRIES = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A code as it was typed or pasted, or null when it cannot be one. */
export function cleanCode(value: unknown): string | null {
    const code = typeof value === 'string' ? value.slice(0, 40).replace(/[\s-]/g, '').toUpperCase() : '';
    return CODE.test(code) ? code : null;
}

export function newCode(): string {
    return Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
}

const codeRef = (code: string) => db.collection(REFERRAL_CODES).doc(code);

/** The person's code, made the first time they ask and the same ever after. */
export async function codeFor(record: UserRecord, makeCode: () => string = newCode): Promise<string> {
    const person = personRef(record.ref.id);
    const saved = personOf(await person.get()).code;
    if (saved) return saved;
    // Their own number and email are not new to the site, so they cannot invite themselves with them later.
    await markSeen(record.ref.id, record.data);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(person);
        const mine = personOf(snap).code;
        if (mine) return mine;
        for (let i = 0; i < CODE_TRIES; i++) {
            const code = makeCode();
            if ((await tx.get(codeRef(code))).exists) continue;
            tx.create(codeRef(code), { userDocId: record.ref.id, createdAt: Timestamp.now() });
            savePerson(tx, snap, { code });
            return code;
        }
        throw new Error('referrals: no free code found');
    });
}

/** Whether a code is someone's, for the box on the sign-up page. Never says whose. */
export async function codeWorks(value: unknown): Promise<boolean> {
    const code = cleanCode(value);
    if (!code) return false;
    const inviter = (await codeRef(code).get()).data()?.['userDocId'];
    if (!inviter) return false;
    const user = await db.collection('users').doc(String(inviter)).get();
    return user.exists && canSignIn(user.data() ?? {});
}

const unknownCode = () => refuse('not-found', 'referral-unknown', "We can't find this code. Please check it.");

/**
 * Records who invited this person. Once: the document is named after them. The same code
 * again is not a mistake (the first answer was lost), so it is answered the same way.
 * Throws a refusal the page can show. `countNow`: they count at sign-up, so now. `ask`: they
 * count when the project says so, which it may have done before the code was here.
 */
export async function joinWithCode(record: UserRecord, value: unknown, now = Date.now()): Promise<{ countNow: boolean; ask: boolean }> {
    const settings = await readReferralSettings();
    if (!settings.enabled) throw refuse('failed-precondition', 'referral-off', 'Codes are not used here at the moment.');
    const code = cleanCode(value);
    if (!code) throw unknownCode();
    const me = record.ref.id;
    const seen = await seenRefs(record.data);
    if (!seen.length) throw refuse('failed-precondition', 'referral-no-contact', 'Add a phone number or an email to your account first.');

    const taken = await heldByAnother(me, record.data);

    return db.runTransaction(async (tx) => {
        const referral = db.collection(REFERRALS).doc(me);
        const [mine, codeSnap, mySnap, myPerson, ...seenSnaps] = await Promise.all([
            tx.get(referral), tx.get(codeRef(code)), tx.get(record.ref), tx.get(personRef(me)), ...seen.map((ref) => tx.get(ref)),
        ]);
        const before = mine.data() as ReferralDoc | undefined;
        if (before) {
            if (before.code === code && before.status !== 'cancelled') return { countNow: before.countNow === true, ask: before.status === 'joined' && !before.countNow };
            throw refuse('already-exists', 'referral-already', 'A code was already used for your account.');
        }
        const inviter = String(codeSnap.data()?.['userDocId'] ?? '');
        if (!inviter) throw unknownCode();
        if (inviter === me) throw refuse('failed-precondition', 'referral-own-code', 'This is your own code. Share it with a friend.');
        const [inviterSnap, inviterPerson, theirs] = await Promise.all([
            tx.get(db.collection('users').doc(inviter)), tx.get(personRef(inviter)), tx.get(db.collection(REFERRALS).doc(inviter)),
        ]);
        if (!inviterSnap.exists || !canSignIn(inviterSnap.data() ?? {})) throw unknownCode();
        const used = seenSnaps.map((snap) => ({ ref: snap.ref, seen: snap.data() as SeenDoc | undefined }));
        if (taken || used.some(({ seen }) => !isNew(seen) && seen!.by !== me)) {
            throw refuse('failed-precondition', 'referral-not-new', 'A code works only for people who are new here.');
        }
        const since = accountSince(mySnap);
        // A link used at sign-up is sent a moment later, so there is always a day, even when late codes are off.
        if (now - since > Math.max(1, settings.lateDays) * DAY_MS) {
            throw refuse('failed-precondition', 'referral-too-late', 'It is too late to add a code to this account.');
        }
        // Nobody can have been invited by a person who joined after them, or whom they invited themselves.
        if (accountSince(inviterSnap) > since || theirs.data()?.['inviter'] === me) {
            throw refuse('failed-precondition', 'referral-newer', 'This code belongs to someone who joined after you.');
        }
        const countNow = settings.countsAt === 'sign-up';
        const at = Timestamp.fromMillis(now);
        // An admin deleted their earlier account, which this inviter had counted: one person is one friend.
        const again = used.some(({ seen }) => seen?.creditedTo?.includes(inviter));
        tx.create(referral, { inviter, code, status: 'joined', joinedAt: at, ...(countNow ? { countNow } : {}), ...(again ? { again } : {}) });
        savePerson(tx, myPerson, { invited: true });
        if (!again) savePerson(tx, inviterPerson, { joined: (personOf(inviterPerson).joined ?? 0) + 1 });
        used.forEach(({ ref, seen }) => { if (isNew(seen)) tx.set(ref, seenBy(me, seen, at)); });
        return { countNow, ask: !countNow };
    });
}
