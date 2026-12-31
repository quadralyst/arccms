/**
 * The team: developers and testers who use the live site like anyone else, and are left out
 * of the emails about people and of an app's numbers (docs/features/team.html).
 *
 * Being on the team is not a role and gives no access: the person keeps the role they have,
 * and nothing in the rules or the functions lets a team member in anywhere because of it.
 *
 * `team_members/{id}` holds one person: their numbers, emails and every account they had.
 * Accounts stay listed after they are deleted, so what an old one paid stays left out, and a
 * new account with a listed number or email joins the list by itself, but only when a code
 * proved the contact is theirs: anyone could type a tester's address. Admins read the list;
 * only the server writes it (teamCallables.ts, and the triggers below).
 */
import { logger } from 'firebase-functions/v2';
import type { DocumentSnapshot, QuerySnapshot } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { normalizePhone, oldZeroReading } from '../auth/phoneNumber.js';
import { oneInbox } from '../shared/one-inbox.js';
import { readSmsSettings, type SmsSettings } from '../sms/smsSettings.js';

export const TEAM_MEMBERS = 'team_members';
/** The list is read whole, so it stays a team. */
export const MAX_TEAM = 200;

export type TeamKind = 'developer' | 'tester';

export interface TeamAccount {
    /** The `users` record's id. */
    userDocId: string;
    /** Its Auth uid, which payments carry. */
    uid: string;
    /** An admin picked this account itself, so it stays whatever its number is. */
    picked?: boolean;
}

/** One person, as `team_members/{id}` keeps them. */
export interface TeamDoc {
    name: string;
    kind: TeamKind;
    phones: string[];
    emails: string[];
    accounts: TeamAccount[];
    /** Off to get the emails about them and count them, such as to test those emails. */
    leaveOut: boolean;
    /** Off once they left: their accounts stay listed, and a new one with their number is not theirs. */
    active: boolean;
}

/** A team member, as an app gets them. */
export interface TeamMember {
    id: string;
    name: string;
    kind: TeamKind;
    /** Leave them out of emails and numbers. */
    leaveOut: boolean;
}

type Data = Record<string, unknown>;
type Listed = TeamDoc & { id: string };

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v) : []);

export function teamDoc(id: string, data: Data | undefined): Listed {
    return {
        id,
        name: typeof data?.['name'] === 'string' ? data['name'] : '',
        kind: data?.['kind'] === 'developer' ? 'developer' : 'tester',
        phones: texts(data?.['phones']),
        emails: texts(data?.['emails']),
        accounts: (Array.isArray(data?.['accounts']) ? data['accounts'] : []).filter((a): a is TeamAccount => typeof a?.userDocId === 'string'),
        leaveOut: data?.['leaveOut'] !== false,
        active: data?.['active'] !== false,
    };
}

export const listed = (snap: Pick<QuerySnapshot, 'docs'>): Listed[] => snap.docs.map((d) => teamDoc(d.id, d.data()));

const readTeam = async (): Promise<Listed[]> => listed(await db.collection(TEAM_MEMBERS).get());

const view = ({ id, name, kind, leaveOut }: Listed): TeamMember => ({ id, name, kind, leaveOut });

/** How the site reads a number: the country of one typed without a code, and the countries it allows. */
export type NumberRules = Pick<SmsSettings, 'defaultCountryCode' | 'allowedCountryCodes'>;

/**
 * One form for every way a number is written, `+919811111111`, or '' when it is not a number.
 * Every number of the team is kept in it, and a record's is put in it before the two are
 * compared. `+44 07700...`, as it was once stored, is read as `+44 7700...`.
 */
export function oneNumber(raw: unknown, rules: NumberRules): string {
    const e164 = normalizePhone(raw, rules.defaultCountryCode);
    if (!e164) return '';
    const without0 = rules.allowedCountryCodes
        .filter((code) => e164.startsWith(`+${code}0`))
        .map((code) => `+${code}${e164.slice(code.length + 2)}`)
        .find((number) => oldZeroReading(number, rules.allowedCountryCodes) === e164);
    return without0 ?? e164;
}

/** The ways a record may hold a number, for a lookup: only an exact value can be looked up. */
export function spellings(e164: string, rules: NumberRules): string[] {
    const digits = e164.slice(1);
    const code = [...rules.allowedCountryCodes, rules.defaultCountryCode].filter((c) => digits.startsWith(c)).sort((a, b) => b.length - a.length)[0];
    // Without a code a number is the default country's, and no other's.
    const national = code && code === rules.defaultCountryCode ? digits.slice(code.length) : '';
    return [...new Set([e164, digits, oldZeroReading(e164, rules.allowedCountryCodes), national, national && `0${national}`])].filter((s): s is string => !!s);
}

/** The number and email of a record that are proven to be the person's; '' for one that is not. */
export function provenContacts(record: Data): { phone: string; email: string } {
    const phone = typeof record['phone'] === 'string' && record['phoneVerified'] === true ? record['phone'].trim() : '';
    const email = typeof record['email'] === 'string' && record['emailVerified'] === true ? record['email'].trim().toLowerCase() : '';
    return { phone, email };
}

/** Whether a record's proven number or email is one of theirs, however it is written. An email with a +tag is the same inbox. */
export function hasContactOf(member: Pick<TeamDoc, 'phones' | 'emails'>, record: Data, rules: NumberRules): boolean {
    const { phone: stored, email } = provenContacts(record);
    const phone = stored && oneNumber(stored, rules);
    return (!!phone && member.phones.includes(phone)) || (!!email && member.emails.some((e) => oneInbox(e) === oneInbox(email)));
}

const holds = (member: TeamDoc, who: { userDocId?: string; uid?: string }): boolean =>
    member.accounts.some((a) => (!!who.userDocId && a.userDocId === who.userDocId) || (!!who.uid && a.uid === who.uid));

/**
 * The team member an account belongs to, by the id of its `users` record or its Auth uid, or
 * null for everyone else. An account deleted since is still known. Throws when the list cannot be read.
 */
export async function findTeamMember(who: { userDocId?: string; uid?: string }, record?: Data): Promise<TeamMember | null> {
    const team = await readTeam();
    if (!team.length) return null;
    const known = team.find((m) => holds(m, who));
    if (known) return view(known);
    // A new account's own trigger may run before the list has it.
    const data = record ?? (await recordOf(who));
    if (!data) return null;
    const rules = await readSmsSettings();
    const member = team.find((m) => m.active && hasContactOf(m, data, rules));
    return member ? view(member) : null;
}

async function recordOf({ userDocId, uid }: { userDocId?: string; uid?: string }): Promise<Data | undefined> {
    if (userDocId) return (await db.collection('users').doc(userDocId).get()).data();
    return uid ? (await db.collection('users').where('uid', '==', uid).limit(1).get()).docs[0]?.data() : undefined;
}

/**
 * For an app's emails: as findTeamMember, but null when the list cannot be read. An email too
 * many about a tester is better than none about a real person.
 */
export async function teamMember(who: { userDocId?: string; uid?: string }): Promise<TeamMember | null> {
    try {
        return await findTeamMember(who);
    } catch (err) {
        logger.error('The team list could not be read: this account is taken for a real one', err);
        return null;
    }
}

/** The accounts to leave out of a count, deleted ones too. */
export interface TeamAccounts {
    has(who: { userDocId?: string; uid?: string }): boolean;
}

/** For an app's numbers: every account of the people to leave out, read once. Throws when it cannot be read. */
export async function teamAccounts(): Promise<TeamAccounts> {
    const accounts = (await readTeam()).filter((m) => m.leaveOut).flatMap((m) => m.accounts);
    const ids = new Set(accounts.map((a) => a.userDocId).filter(Boolean));
    const uids = new Set(accounts.map((a) => a.uid).filter(Boolean));
    return { has: ({ userDocId, uid }) => (!!userDocId && ids.has(userDocId)) || (!!uid && uids.has(uid)) };
}

/**
 * Puts an account on its team member's list, when it has a proven number or email of theirs.
 * Run for each new account (onUserCreate.ts) and each changed number or email (syncUserRole.ts).
 */
export async function rememberTeamAccount(userDocId: string, record: Data): Promise<TeamMember | null> {
    const found = await findTeamMember({ userDocId }, record);
    if (!found) return null;
    const ref = db.collection(TEAM_MEMBERS).doc(found.id);
    await db.runTransaction(async (tx) => {
        const snap: DocumentSnapshot = await tx.get(ref);
        const member = teamDoc(snap.id, snap.data());
        const uid = typeof record['uid'] === 'string' ? record['uid'] : '';
        if (!snap.exists || holds(member, { userDocId })) return;
        tx.update(ref, { accounts: [...member.accounts, { userDocId, uid }] });
    });
    return found;
}

/** Whether a changed record has a number or email it did not have, or one newly proven. */
export function contactsChanged(before: Data, after: Data): boolean {
    const [was, is] = [provenContacts(before), provenContacts(after)];
    return (!!is.phone && is.phone !== was.phone) || (!!is.email && is.email !== was.email);
}
