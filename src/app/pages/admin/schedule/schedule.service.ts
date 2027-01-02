import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import { collection, doc, Firestore, getCountFromServer, getDoc, query, setDoc, where } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../../../core/config/arc-functions';
import { TO_REVIEW } from './entry-review';

export interface EntryRef {
    type: string;
    id: string;
    /** The entry as it was read (versionOf): saved since, it is not approved. */
    version?: string;
}

export type Approved = EntryRef & ({ at: number } | { why: string; name?: string });
export type LinkState = 'opens' | 'gone' | 'unsure' | 'silent' | 'not_public';

/** When approved entries go live, in the site's time zone (Settings/publishing). */
export interface PublishingTimes {
    times: string[];
    /** 0 (Sunday) to 6. */
    days: number[];
    paused: boolean;
}

export const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
export const MOST_TIMES = 12;

/** The same defaults the server reads (functions/src/publishQueue/schedule/slots.ts). */
export function readPublishingTimes(data: Record<string, unknown> | undefined): PublishingTimes {
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
    const times = [...new Set(list(data?.['times']).filter((time): time is string => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)))].sort().slice(0, MOST_TIMES);
    const days = EVERY_DAY.filter((day) => list(data?.['days']).includes(day));
    return { times: times.length ? times : ['09:00'], days: days.length ? days : [...EVERY_DAY], paused: data?.['paused'] === true };
}

/** Why the server refused, '' when it gave no reason. */
export function refusalOf(error: unknown): string {
    const reason = (error as { details?: { reason?: unknown } } | null)?.details?.reason;
    return typeof reason === 'string' ? reason : '';
}

/** Approving entries and giving them their time (functions/src/publishQueue/schedule). The server checks everything again. */
@Injectable({ providedIn: 'root' })
export class ScheduleService {
    private firestore = inject(Firestore);
    private functions = inject(Functions);
    private injector = inject(Injector);

    private async ask<T>(data: Record<string, unknown>): Promise<T> {
        const callable = runInInjectionContext(this.injector, () => arcCallable<Record<string, unknown>, T>(this.functions, 'approveEntries'));
        return (await callable(data)).data;
    }

    /** The next free times, before anything is approved. */
    plan(count = 1): Promise<{ times: number[]; zone: string; paused: boolean }> {
        return this.ask({ do: 'plan', count });
    }

    /** Approves entries for their next free times, or one for `at`, `yyyy-mm-ddThh:mm` on the site's clock. */
    async approve(entries: readonly EntryRef[], at?: string): Promise<Approved[]> {
        return (await this.ask<{ entries: Approved[] }>({ do: 'approve', entries, ...(at ? { at } : {}) })).entries;
    }

    async sendBack(entry: EntryRef, note: string): Promise<void> {
        await this.ask({ do: 'back', entries: [entry], note });
    }

    async cancel(entry: EntryRef): Promise<void> {
        await this.ask({ do: 'cancel', entries: [entry] });
    }

    /** Whether an approved entry still says what was approved. */
    async changedSince(entry: EntryRef): Promise<boolean> {
        return !!(await this.ask<{ why: string | null }>({ do: 'check', entries: [entry] })).why;
    }

    async checkLinks({ type, id }: EntryRef): Promise<Record<string, LinkState>> {
        const callable = runInInjectionContext(this.injector, () => arcCallable<EntryRef, { links: { url: string; state: LinkState }[] }>(this.functions, 'checkEntryLinks'));
        return Object.fromEntries((await callable({ type, id })).data.links.map(({ url, state }) => [url, state]));
    }

    /** How many of a type's entries wait for a person (TO_REVIEW), and how many for their time. */
    async counts(type: string): Promise<{ toReview: number; scheduled: number }> {
        const [toReview, scheduled] = await Promise.all([TO_REVIEW, ['approved']].map((states) => runInInjectionContext(this.injector, () =>
            getCountFromServer(query(collection(this.firestore, `arc_${type}_drafts`), where('review.state', 'in', [...states])))).then((snapshot) => snapshot.data().count)));
        return { toReview, scheduled };
    }

    async times(): Promise<PublishingTimes> {
        return readPublishingTimes((await runInInjectionContext(this.injector, () => getDoc(doc(this.firestore, 'Settings', 'publishing')))).data());
    }

    /** For admins (firestore.rules). */
    async saveTimes(times: PublishingTimes): Promise<void> {
        await runInInjectionContext(this.injector, () => setDoc(doc(this.firestore, 'Settings', 'publishing'), { ...times }));
    }
}
