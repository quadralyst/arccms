/**
 * What referrals keep about a person: their own page (`referral_people`), and whether their
 * phone number and email are still new (`referral_seen`).
 */
import { createHmac } from 'node:crypto';
import { Timestamp, type DocumentReference, type DocumentSnapshot, type Query, type Transaction } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { pinPepper } from '../auth/accounts.js';
import { isBlank } from '../shared/blank.js';
import { MAX_PERSON_REWARDS, REFERRAL_PEOPLE, REFERRAL_SEEN, REFERRALS, type PersonDoc, type PersonReward, type ReferralDoc, type RewardDoc, type SeenDoc } from './types.js';

export const personRef = (userDocId: string) => db.collection(REFERRAL_PEOPLE).doc(userDocId);

/** Saves these fields whole: a map is replaced, so an entry can be taken out of it. */
export function savePerson(tx: Transaction, snap: DocumentSnapshot, fields: Partial<PersonDoc>): void {
    if (snap.exists) tx.update(snap.ref, fields as Record<string, unknown>);
    else tx.set(snap.ref, fields as Record<string, unknown>);
}

export const personOf = (snap: DocumentSnapshot): PersonDoc => (snap.data() ?? {}) as PersonDoc;

/** A reward as its person sees it; nothing in it says which friend it is for. */
export function personReward(id: string, reward: RewardDoc): PersonReward {
    return {
        id, kind: reward.kind, label: reward.label, unit: reward.unit, amount: reward.amount, side: reward.side,
        status: reward.status === 'given' ? 'given' : 'on-its-way',
        at: reward.givenAt ?? reward.createdAt,
    };
}

/** The list with this reward put in, or changed where it already is. */
export function withReward(rewards: readonly PersonReward[] | undefined, reward: PersonReward): PersonReward[] {
    const list = rewards ?? [];
    return list.some((r) => r.id === reward.id)
        ? list.map((r) => (r.id === reward.id ? reward : r))
        : [reward, ...list].slice(0, MAX_PERSON_REWARDS);
}

/**
 * When an account was made, which its person cannot change: Firestore's own time for the
 * record, or its `createdAt` when that is older (a record copied from another database).
 */
export function accountSince(snap: DocumentSnapshot): number {
    const made = snap.createTime?.toMillis();
    const said = (snap.data()?.['createdAt'] as { toMillis?: () => number } | undefined)?.toMillis?.();
    const times = [made, said].filter((ms): ms is number => typeof ms === 'number' && ms > 0);
    return times.length ? Math.min(...times) : 0;
}

/** One address for every spelling that reaches the same inbox: capitals, a +tag, and Gmail's dots. */
export function oneInbox(email: string): string {
    const clean = email.trim().toLowerCase();
    const at = clean.lastIndexOf('@');
    if (at < 1) return '';
    const domain = clean.slice(at + 1) === 'googlemail.com' ? 'gmail.com' : clean.slice(at + 1);
    const name = clean.slice(0, at).split('+')[0];
    return `${domain === 'gmail.com' ? name.replace(/\./g, '') : name}@${domain}`;
}

/**
 * The documents that say a record's phone number and email were used before. The ids are
 * scrambled with this install's own secret: neither can be read back from them, even by
 * trying every number. They stay after the account is deleted, unless an admin deleted it.
 */
export async function seenRefs(user: Record<string, unknown>): Promise<DocumentReference[]> {
    return (await seenContacts(user)).map(({ ref }) => ref);
}

type Contact = 'phone' | 'email';

async function seenContacts(user: Record<string, unknown>): Promise<Array<{ key: Contact; ref: DocumentReference }>> {
    const phone = typeof user['phone'] === 'string' ? user['phone'].trim() : '';
    const email = typeof user['email'] === 'string' ? oneInbox(user['email']) : '';
    const values = [...(phone ? [['phone', phone] as const] : []), ...(email ? [['email', email] as const] : [])];
    if (!values.length) return [];
    const pepper = await pinPepper();
    return values.map(([key, value]) => ({ key, ref: db.collection(REFERRAL_SEEN).doc(createHmac('sha256', pepper).update(`referral:${key}:${value}`).digest('hex')) }));
}

/**
 * Whether a live account that is not theirs has this email, as it was typed or as the inbox it
 * reaches. For accounts from before referrals were on, which nothing has marked as seen. A
 * phone number needs no look here: it is on one account at a time, and marked when it moves.
 */
export async function heldByAnother(userDocId: string, user: Record<string, unknown>): Promise<boolean> {
    const query = accountsWith('email', user);
    return !!query && (await query.get()).docs.some((doc) => doc.id !== userDocId);
}

/** The accounts that have this record's number or email now; null when it has none. */
function accountsWith(key: Contact, user: Record<string, unknown>): Query | null {
    if (isBlank(user[key])) return null;
    const value = String(user[key]).trim();
    const users = db.collection('users');
    if (key === 'phone') return users.where('phone', '==', value).limit(3);
    const email = value.toLowerCase();
    return oneInbox(email) ? users.where('email', 'in', [...new Set([email, oneInbox(email)])]).limit(3) : null;
}

/**
 * Whether a deleted record's number or email is another account's now, one that was there
 * before the delete: it moved to that person. An account made since is the same person again.
 */
export async function heldSinceBefore(userDocId: string, key: Contact, user: Record<string, unknown>, deletedAt: number): Promise<boolean> {
    const found = await accountsWith(key, user)?.get();
    return !!found && found.docs.some((doc) => doc.id !== userDocId && accountSince(doc) < deletedAt);
}

/**
 * After a `users` record is written (users/syncUserRole.ts): a new number or email on it is
 * taken from now on, and so is the one it replaced. A new account with either is not a new person.
 */
export async function markContactChange(userDocId: string, before: Record<string, unknown> | undefined, after: Record<string, unknown>): Promise<void> {
    for (const key of ['phone', 'email']) {
        if ((before?.[key] || '') === (after[key] || '')) continue;
        if (before?.[key]) await markSeen(userDocId, { [key]: before[key] });
        if (after[key]) await markSeen(userDocId, { [key]: after[key] });
    }
}

/** This person's number and email are no longer new. The first person to use one keeps it. */
export async function markSeen(userDocId: string, user: Record<string, unknown>): Promise<void> {
    await Promise.all((await seenRefs(user)).map(async (ref) => {
        try {
            await ref.create({ by: userDocId, at: Timestamp.now() });
        } catch (err) {
            const code = (err as { code?: unknown })?.code;
            if (code !== 6 && code !== 'already-exists') throw err;
            // Used before, or new again since an admin deleted that account: then it is theirs now.
            if (!isNew((await ref.get()).data() as SeenDoc | undefined)) return;
            await db.runTransaction(async (tx) => {
                const seen = (await tx.get(ref)).data() as SeenDoc | undefined;
                if (isNew(seen)) tx.set(ref, seenBy(userDocId, seen));
            });
        }
    }));
}

/** Nobody used it, or an admin deleted the account that did. */
export const isNew = (seen: SeenDoc | undefined): boolean => !seen?.by;

/** The entry once this person uses it. Who was credited for them before stays. */
export function seenBy(userDocId: string, seen: SeenDoc | undefined, at = Timestamp.now()): Record<string, unknown> {
    return { by: userDocId, at, ...(seen?.creditedTo?.length ? { creditedTo: seen.creditedTo } : {}) };
}

/** Who invited this person and had it counted, also when an admin cancelled it since: given rewards were kept. */
function creditedInviter(referral: ReferralDoc | undefined): string {
    return referral && (referral.status !== 'joined' || referral.again) ? referral.inviter : '';
}

/**
 * An admin deleted this account: its number and email are new again. Not one that another
 * account has now, nor one whose first user still has an account, and nothing written after
 * the delete, which is the person's new account. Whoever invited them and had it counted, for
 * this account or the one that used the entry before, is kept on the entry: signing up again
 * earns that inviter nothing more. Safe to repeat.
 */
export async function makeNewAgain(userDocId: string, user: Record<string, unknown>, deletedAt: number): Promise<void> {
    await Promise.all((await seenContacts(user)).map(({ key, ref }) => db.runTransaction(async (tx) => {
        const seen = (await tx.get(ref)).data() as SeenDoc | undefined;
        const holders = (await tx.get(accountsWith(key, user)!)).docs.filter((doc) => doc.id !== userDocId);
        if (holders.some((doc) => accountSince(doc) < deletedAt)) return;
        if (seen?.by && seen.by !== userDocId) {
            if (seen.at.toMillis() >= deletedAt || (await tx.get(db.collection('users').doc(seen.by))).exists) return;
        }
        const accounts = [...new Set([userDocId, ...(seen?.by ? [seen.by] : [])])];
        const referrals = await Promise.all(accounts.map((id) => tx.get(db.collection(REFERRALS).doc(id))));
        const credited = [...new Set([...(seen?.creditedTo ?? []), ...referrals.map((snap) => creditedInviter(snap.data() as ReferralDoc | undefined)).filter(Boolean)])];
        // Signed up again before this ran: it is that account's from now on.
        const by = holders[0]?.id ?? '';
        if (by || credited.length) tx.set(ref, seenBy(by, { by, at: Timestamp.now(), creditedTo: credited }));
        else if (seen) tx.delete(ref);
    })));
}
