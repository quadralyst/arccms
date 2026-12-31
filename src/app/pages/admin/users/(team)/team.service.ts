/**
 * The team in the admin: developers and testers left out of emails and numbers
 * (docs/features/team.html). Admins read the list; every change is a callable that checks it
 * (functions/src/users/teamCallables.ts), and none of them changes anyone's role.
 */
import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import { collection, doc, Firestore, getDoc, getDocs, limit, orderBy, query } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../../../core/config/arc-functions';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { isAppAccount, type IUser } from '../user.model';

export type TeamKind = 'developer' | 'tester';

export interface TeamMember {
    id: string;
    name: string;
    kind: TeamKind;
    phones: string[];
    emails: string[];
    /** The ids of every account they had, deleted ones too. */
    accountIds: string[];
    leaveOut: boolean;
    active: boolean;
}

/** An account someone on the team has now. */
export interface TeamAccountNow {
    id: string;
    name: string;
    admin: boolean;
}

/** Someone who can be put on the team. */
export interface Candidate {
    id: string;
    name: string;
    contact: string;
    joined: number | null;
}

export type TeamForm = Pick<TeamMember, 'name' | 'kind' | 'phones' | 'emails' | 'leaveOut' | 'active'> & { id?: string };

/** The newest accounts to choose from, as many as one call adds (MAX_ADDED). */
export const MAX_CANDIDATES = 100;

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function toTeamMember(id: string, data: Record<string, unknown>): TeamMember {
    const accounts = Array.isArray(data['accounts']) ? data['accounts'] : [];
    return {
        id,
        name: text(data['name']),
        kind: data['kind'] === 'developer' ? 'developer' : 'tester',
        phones: texts(data['phones']),
        emails: texts(data['emails']),
        accountIds: texts(accounts.map((a) => a?.userDocId)),
        leaveOut: data['leaveOut'] !== false,
        active: data['active'] !== false,
    };
}

/** Who can still be added: not an admin, an app's own account, a detached one or someone listed. */
export function toCandidates(users: Array<Partial<IUser> & { id: string }>, team: readonly TeamMember[]): Candidate[] {
    const onTeam = new Set(team.flatMap((m) => m.accountIds));
    return users
        .filter((u) => u.role !== 'admin' && !isAppAccount(u) && String(u.status) !== 'Detached' && !onTeam.has(u.id))
        .map((u) => {
            const contact = text(u.phone) || text(u.email);
            const at = u.createdAt as { toMillis?: () => number } | undefined;
            return { id: u.id, name: text(u.name) || contact, contact, joined: at?.toMillis?.() ?? null };
        });
}

/** Why the server refused, in the admin's language. */
const REFUSALS: Record<string, TranslationKey> = {
    'name-required': 'admin.team.errors.name',
    'contact-required': 'admin.team.errors.contact',
    'bad-number': 'admin.team.errors.number',
    'bad-email': 'admin.team.errors.email',
    'already-on-team': 'admin.team.errors.listed',
    'too-many-contacts': 'admin.team.errors.too_many',
    'team-full': 'admin.team.errors.full',
    'not-on-team': 'admin.team.errors.gone',
};

/** The refusal's text and the values in it. */
export function teamRefusal(error: unknown): { key: TranslationKey; params: Record<string, unknown> } {
    const details = (error as { details?: Record<string, unknown> } | null)?.details ?? {};
    return { key: REFUSALS[String(details['reason'])] ?? 'admin.team.errors.failed', params: details };
}

@Injectable({ providedIn: 'root' })
export class TeamService {
    private readonly functions = inject(Functions);
    private readonly firestore = inject(Firestore);
    private readonly injector = inject(Injector);

    private run<T>(fn: () => T): T {
        return runInInjectionContext(this.injector, fn);
    }

    private async call<In, Out>(name: string, data: In): Promise<Out> {
        return (await arcCallable<In, Out>(this.functions, name)(data)).data;
    }

    /** Everyone listed, by name; those who left come last. */
    async list(): Promise<TeamMember[]> {
        const snap = await this.run(() => getDocs(collection(this.firestore, 'team_members')));
        return snap.docs.map((d) => toTeamMember(d.id, d.data()))
            .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    }

    /** The accounts they have now: a deleted one is left out. */
    async accountsNow(member: TeamMember): Promise<TeamAccountNow[]> {
        // The newest are last: an old tester may have deleted many.
        const snaps = await Promise.all(member.accountIds.slice(-10).map((id) => this.run(() => getDoc(doc(this.firestore, 'users', id)))));
        return snaps.filter((s) => s.exists()).map((s) => {
            const data = s.data() as Partial<IUser>;
            return { id: s.id, name: text(data.name) || text(data.phone) || text(data.email), admin: data.role === 'admin' };
        });
    }

    /** The newest accounts that are not on the team. */
    async candidates(team: readonly TeamMember[]): Promise<Candidate[]> {
        const snap = await this.run(() => getDocs(query(collection(this.firestore, 'users'), orderBy('createdAt', 'desc'), limit(MAX_CANDIDATES))));
        return toCandidates(snap.docs.map((d) => ({ ...(d.data() as Partial<IUser>), id: d.id })), team);
    }

    /** One account, from a link in an email about it; null when it is gone. */
    async account(id: string): Promise<{ id: string; name: string } | null> {
        const snap = await this.run(() => getDoc(doc(this.firestore, 'users', id)));
        const data = snap.data() as Partial<IUser> | undefined;
        return snap.exists() && data ? { id, name: text(data.name) || text(data.phone) || text(data.email) } : null;
    }

    add(userDocIds: string[], kind: TeamKind): Promise<{ added: number }> {
        return this.call('adminAddToTeam', { userDocIds, kind });
    }

    save(form: TeamForm): Promise<{ id: string; accounts: number }> {
        return this.call('adminSaveTeamMember', form);
    }

    remove(id: string): Promise<unknown> {
        return this.call('adminRemoveTeamMember', { id });
    }
}
