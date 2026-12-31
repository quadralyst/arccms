/**
 * Admin, Users, Team: who is on the team (team.ts, docs/features/team.html).
 *
 *   adminAddToTeam        put accounts on the team, one person each, from the list of users or
 *                         from a link in an email about them
 *   adminSaveTeamMember   add someone by number or email, before they sign up, or change them
 *   adminRemoveTeamMember take someone off whose place on the list was a mistake
 *
 * None of them changes a `users` record, a role or a claim.
 */
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { refuse } from '../auth/refusal.js';
import { requireAdmin } from '../search/auth.js';
import { readSmsSettings } from '../sms/smsSettings.js';
import { isBlank } from '../shared/blank.js';
import { oneInbox } from '../shared/one-inbox.js';
import { hasContactOf, listed, MAX_TEAM, oneNumber, provenContacts, spellings, TEAM_MEMBERS, teamDoc, type NumberRules, type TeamAccount, type TeamDoc, type TeamKind } from './team.js';

/** The most accounts added in one go: a page of the picker. */
export const MAX_ADDED = 100;
export const MAX_CONTACTS = 10;
const MAX_NAME = 100;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Data = Record<string, unknown>;

const readKind = (value: unknown): TeamKind => (value === 'developer' ? 'developer' : 'tester');
const unique = (values: string[]): string[] => [...new Set(values)];
const by = (request: CallableRequest) => ({ modifiedAt: Timestamp.now(), modifiedBy: request.auth!.uid });

function readIdOf(value: unknown): string {
    const id = typeof value === 'string' ? value.trim() : '';
    if (!id || id.includes('/')) throw new HttpsError('invalid-argument', 'Which one? The id is missing.');
    return id;
}

function readList(value: unknown): string[] {
    const list = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map((v) => v.trim()).filter(Boolean) : [];
    if (list.length > MAX_CONTACTS) throw refuse('invalid-argument', 'too-many-contacts', `At most ${MAX_CONTACTS} for one person.`, { max: MAX_CONTACTS });
    return list;
}

const readTeam = async (tx: Transaction) => listed(await tx.get(db.collection(TEAM_MEMBERS)));
const teamIsFull = () => refuse('failed-precondition', 'team-full', `At most ${MAX_TEAM} people can be on the team.`, { max: MAX_TEAM });

export const adminAddToTeam = onCall(async (request) => {
    await requireAdmin(request);
    const asked: unknown[] = Array.isArray(request.data?.userDocIds) ? request.data.userDocIds : [];
    const ids = unique(asked.map(readIdOf));
    if (!ids.length || ids.length > MAX_ADDED) throw new HttpsError('invalid-argument', `Choose 1 to ${MAX_ADDED} people.`);
    const kind = readKind(request.data?.kind);

    const rules = await readSmsSettings();
    const added = await db.runTransaction(async (tx) => {
        const team = await readTeam(tx);
        const records = [];
        for (const id of ids) records.push(await tx.get(db.collection('users').doc(id)));
        const changed = new Map<string, TeamDoc>();
        const fresh: TeamDoc[] = [];
        let count = 0;
        for (const snap of records) {
            const data = snap.data();
            // Deleted meanwhile, or on the team already.
            if (!data || [...team, ...fresh].some((m) => m.accounts.some((a) => a.userDocId === snap.id))) continue;
            const account: TeamAccount = { userDocId: snap.id, uid: typeof data['uid'] === 'string' ? data['uid'] : '', picked: true };
            count++;
            // Someone listed already, with another account.
            const known = team.find((m) => hasContactOf(m, data, rules));
            const again = fresh.find((m) => hasContactOf(m, data, rules));
            if (known) {
                known.accounts.push(account);
                known.active = true;
                changed.set(known.id, known);
            } else if (again) {
                again.accounts.push(account);
            } else {
                const { phone: stored, email } = provenContacts(data);
                const phone = stored && oneNumber(stored, rules);
                const name = [data['name'], data['email'], data['phone']].find((v): v is string => typeof v === 'string' && !!v.trim()) ?? '';
                fresh.push({ name: name.trim().slice(0, MAX_NAME), kind, phones: phone ? [phone] : [], emails: email ? [email] : [], accounts: [account], leaveOut: true, active: true });
            }
        }
        if (team.length + fresh.length > MAX_TEAM) throw teamIsFull();
        for (const [id, m] of changed) tx.update(db.collection(TEAM_MEMBERS).doc(id), { accounts: m.accounts, active: m.active, ...by(request) });
        for (const m of fresh) tx.set(db.collection(TEAM_MEMBERS).doc(), { ...m, addedAt: Timestamp.now(), addedBy: request.auth!.uid, ...by(request) });
        return count;
    });
    logger.info(`adminAddToTeam: ${added} account(s) added by ${request.auth!.uid}.`);
    return { added };
});

/** The accounts there are now with one of these numbers or emails, proven. */
async function accountsWith(member: Pick<TeamDoc, 'phones' | 'emails'>, rules: NumberRules): Promise<TeamAccount[]> {
    const users = db.collection('users');
    const reads = [
        ...member.phones.flatMap((phone) => spellings(phone, rules)).filter((phone) => !isBlank(phone)).map((phone) => users.where('phone', '==', phone).limit(5).get()),
        ...member.emails.filter((email) => !isBlank(email)).map((email) => users.where('email', '==', email).limit(5).get()),
    ];
    const found = new Map<string, TeamAccount>();
    for (const snap of await Promise.all(reads)) {
        for (const doc of snap.docs) {
            const data = doc.data() as Data;
            if (hasContactOf(member, data, rules)) found.set(doc.id, { userDocId: doc.id, uid: typeof data['uid'] === 'string' ? data['uid'] : '' });
        }
    }
    return [...found.values()];
}

/** The accounts to keep when a number or email was taken off: not a live one that was only there through it. */
async function stillTheirs(accounts: TeamAccount[], member: Pick<TeamDoc, 'phones' | 'emails'>, rules: NumberRules): Promise<TeamAccount[]> {
    const kept = await Promise.all(accounts.map(async (account) => {
        if (account.picked) return true;
        const data = (await db.collection('users').doc(account.userDocId).get()).data();
        return !data || hasContactOf(member, data, rules);
    }));
    return accounts.filter((_, i) => kept[i]);
}

export const adminSaveTeamMember = onCall(async (request) => {
    await requireAdmin(request);
    const id = request.data?.id ? readIdOf(request.data.id) : '';
    const name = typeof request.data?.name === 'string' ? request.data.name.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME) : '';
    if (!name) throw refuse('invalid-argument', 'name-required', 'Enter a name.');

    const rules = await readSmsSettings();
    const phones = unique(readList(request.data?.phones).map((typed) => {
        const phone = oneNumber(typed, rules);
        if (!phone) throw refuse('invalid-argument', 'bad-number', `${typed} is not a valid phone number.`, { value: typed });
        return phone;
    }));
    const emails = unique(readList(request.data?.emails).map((typed) => {
        if (!EMAIL_PATTERN.test(typed)) throw refuse('invalid-argument', 'bad-email', `${typed} is not a valid email.`, { value: typed });
        return typed.toLowerCase();
    }));
    const wanted = {
        name, kind: readKind(request.data?.kind), phones, emails,
        leaveOut: request.data?.leaveOut !== false,
        active: request.data?.active !== false,
    };

    const ref = id ? db.collection(TEAM_MEMBERS).doc(id) : db.collection(TEAM_MEMBERS).doc();
    const before = id ? teamDoc(id, (await ref.get()).data()) : null;
    const dropped = !!before && (before.phones.some((p) => !phones.includes(p)) || before.emails.some((e) => !emails.includes(e)));
    const [found, kept] = await Promise.all([
        wanted.active ? accountsWith(wanted, rules) : Promise.resolve([]),
        dropped ? stillTheirs(before.accounts, wanted, rules) : Promise.resolve(null),
    ]);

    const accounts = await db.runTransaction(async (tx) => {
        const team = await readTeam(tx);
        const now = team.find((m) => m.id === ref.id);
        if (id && !now) throw refuse('not-found', 'not-on-team', 'They are no longer on the list.');
        const other = team.find((m) => m.id !== ref.id && (m.phones.some((p) => phones.includes(p)) || m.emails.some((e) => emails.some((mine) => oneInbox(mine) === oneInbox(e)))));
        if (other) throw refuse('already-exists', 'already-on-team', `${other.name} already has that number or email.`, { name: other.name });
        if (!id && team.length >= MAX_TEAM) throw teamIsFull();

        // An account that joined the list while this was read stays on it.
        const read = new Set(before?.accounts.map((a) => a.userDocId));
        const list = (now?.accounts ?? []).filter((a) => !kept || !read.has(a.userDocId) || kept.some((k) => k.userDocId === a.userDocId));
        // One picked for someone else stays theirs.
        const taken = new Set([...list, ...team.filter((m) => m.id !== ref.id).flatMap((m) => m.accounts)].map((a) => a.userDocId));
        list.push(...found.filter((a) => !taken.has(a.userDocId)));
        if (!phones.length && !emails.length && !list.length) throw refuse('invalid-argument', 'contact-required', 'Add a phone number or an email.');

        const fields = { ...wanted, accounts: list, ...by(request) };
        if (id) tx.update(ref, fields);
        else tx.set(ref, { ...fields, addedAt: Timestamp.now(), addedBy: request.auth!.uid });
        return list.length;
    });
    logger.info(`adminSaveTeamMember: ${TEAM_MEMBERS}/${ref.id} saved by ${request.auth!.uid}, ${accounts} account(s).`);
    return { id: ref.id, accounts };
});

export const adminRemoveTeamMember = onCall(async (request) => {
    await requireAdmin(request);
    const id = readIdOf(request.data?.id);
    await db.collection(TEAM_MEMBERS).doc(id).delete();
    logger.info(`adminRemoveTeamMember: ${TEAM_MEMBERS}/${id} removed by ${request.auth!.uid}.`);
    return { removed: true };
});
