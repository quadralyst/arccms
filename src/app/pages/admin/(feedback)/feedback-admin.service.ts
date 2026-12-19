import { inject, Injectable, Injector, runInInjectionContext, signal } from '@angular/core';
import {
    DocumentSnapshot, Firestore, QueryConstraint, QueryDocumentSnapshot, Timestamp, collection, deleteDoc, doc, getDoc, getDocs,
    limit, orderBy, query, setDoc, startAfter, updateDoc, where,
} from '@angular/fire/firestore';
import { deleteObject, getDownloadURL, ref } from '@angular/fire/storage';
import { ArcStorage } from '../../../core/config/arc-storage';
import { withStoragePrefix } from '../../../core/config/arc-config';
import { hasValidProviderConfig, type IEmailSettings } from '../(settings)/email-setting/email-setting.model';
import { FEEDBACK_COLLECTION, FEEDBACK_SETTINGS, FeedbackService } from '../../../core/feedback/feedback.service';

export type FeedbackStatus = 'new' | 'done';
export type FeedbackFilter = FeedbackStatus | 'all';

export interface FeedbackItem {
    id: string;
    userDocId: string;
    message: string;
    screenshotPath?: string;
    voicePath?: string;
    voiceSeconds?: number;
    page?: { path?: string; title?: string };
    device?: { platform?: string; userAgent?: string; screen?: string; viewport?: string; installed?: boolean; language?: string };
    /** The build they were on (docs/app/version.html); missing from a build with no version. */
    version?: { text?: string; commit?: string };
    sender?: { name?: string; email?: string; phone?: string };
    status: FeedbackStatus;
    createdAt: Date | null;
    /** Download links, filled in after loading. */
    screenshotUrl?: string;
    voiceUrl?: string;
}

export const PAGE_SIZE = 25;

/** Why the emails about new feedback do not reach anyone, or null when they go out. */
export type FeedbackEmailProblem = 'off' | 'simulated' | 'alerts_off' | 'notifications_off';

/** The same switches the server checks before it sends one (functions/src/email-core). */
export function feedbackEmailProblem(settings: Partial<IEmailSettings> | undefined): FeedbackEmailProblem | null {
    if (settings?.features?.adminAlerts === false) return 'alerts_off';
    if (!settings?.isEnabled || !hasValidProviderConfig(settings)) return 'off';
    if (settings.features?.notificationEmails === false) return 'notifications_off';
    return settings.activeProvider === 'debug_log' ? 'simulated' : null;
}

/** "Chrome on Android", from the browser's own description. */
export function describeBrowser(raw: unknown = ''): string {
    const userAgent = typeof raw === 'string' ? raw : '';
    const browser = /Edg\//.test(userAgent) ? 'Edge'
        : /CriOS|Chrome\//.test(userAgent) ? 'Chrome'
            : /FxiOS|Firefox\//.test(userAgent) ? 'Firefox'
                : /Safari\//.test(userAgent) ? 'Safari' : '';
    const system = /Android/.test(userAgent) ? 'Android'
        : /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
            : /Windows/.test(userAgent) ? 'Windows'
                : /Mac OS X|Macintosh/.test(userAgent) ? 'macOS'
                    : /Linux/.test(userAgent) ? 'Linux' : '';
    return [browser, system].filter(Boolean).join(' on ') || userAgent.slice(0, 60);
}

/** The files a feedback item may have, in the sender's own folder. */
const FEEDBACK_FILES = {
    screenshotPath: ['screenshot.jpg'],
    voicePath: ['voice.mp4', 'voice.webm', 'voice.ogg'],
};

/**
 * The path when it is this item's own file, else undefined. The admin opens and
 * deletes these files, so a path naming anything else (another person's file,
 * the site's media) is never used (review F).
 */
export function ownFeedbackFile(
    item: { id: string; userDocId?: string }, kind: keyof typeof FEEDBACK_FILES, path: unknown, prefix?: string,
): string | undefined {
    if (typeof path !== 'string' || !item.userDocId) return undefined;
    const folder = withStoragePrefix(`users/${item.userDocId}/feedback/${item.id}/`, prefix);
    return FEEDBACK_FILES[kind].some((name) => path === folder + name) ? path : undefined;
}

const isMap = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max = 500): string | undefined => (typeof value === 'string' ? value.slice(0, max) : undefined);

/** A path on this site (`/about`), never another site's address, for the item's link. */
export function sitePath(value: unknown): string | undefined {
    const path = text(value);
    return path && path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/\\') ? path : undefined;
}

/**
 * The item as the inbox shows it. Everything the browser wrote is read as the
 * type the page expects, so one malformed item (review F: a `userAgent` that
 * was a number stopped the list at that item) cannot break the inbox.
 */
export function toFeedbackItem(id: string, data: Record<string, any>): FeedbackItem {
    const created = data['createdAt'];
    const page = isMap(data['page']) ? data['page'] : null;
    const device = isMap(data['device']) ? data['device'] : null;
    const sender = isMap(data['sender']) ? data['sender'] : null;
    return {
        id,
        userDocId: text(data['userDocId']) ?? '',
        voiceSeconds: typeof data['voiceSeconds'] === 'number' ? data['voiceSeconds'] : undefined,
        page: page ? { path: sitePath(page['path']), title: text(page['title']) } : undefined,
        device: device ? {
            platform: text(device['platform']), userAgent: text(device['userAgent']), screen: text(device['screen']),
            viewport: text(device['viewport']), installed: device['installed'] === true, language: text(device['language']),
        } : undefined,
        sender: sender ? { name: text(sender['name']), email: text(sender['email']), phone: text(sender['phone']) } : undefined,
        message: typeof data['message'] === 'string' ? data['message'] : '',
        screenshotPath: ownFeedbackFile({ id, userDocId: text(data['userDocId']) }, 'screenshotPath', data['screenshotPath']),
        voicePath: ownFeedbackFile({ id, userDocId: text(data['userDocId']) }, 'voicePath', data['voicePath']),
        status: data['status'] === 'done' ? 'done' : 'new',
        createdAt: created instanceof Timestamp ? created.toDate() : null,
    };
}

function toItem(snap: DocumentSnapshot): FeedbackItem {
    return toFeedbackItem(snap.id, snap.data() as Record<string, any>);
}

/** The admin Feedback inbox (docs/features/feedback.html). */
@Injectable({ providedIn: 'root' })
export class FeedbackAdminService {
    private firestore = inject(Firestore);
    private arcStorage = inject(ArcStorage);
    private injector = inject(Injector);
    private button = inject(FeedbackService);

    readonly items = signal<FeedbackItem[]>([]);
    readonly loading = signal(false);
    readonly hasMore = signal(false);
    readonly enabled = signal(false);
    /** The button shows on admin pages too, while it is on. */
    readonly adminPages = signal(false);
    /** Admins get an email about each new item. */
    readonly emailAdmins = signal(false);
    /** Why those emails do not go out, read while they are on. */
    readonly emailProblem = signal<FeedbackEmailProblem | null>(null);
    private last: QueryDocumentSnapshot | null = null;
    /** The latest read of the list: a slower, earlier one never replaces what it put there. */
    private reading = 0;

    private run<T>(fn: () => T): T {
        return runInInjectionContext(this.injector, fn);
    }

    /** The first page for a filter, or the next page with `more`. */
    async load(filter: FeedbackFilter, more = false): Promise<void> {
        const turn = ++this.reading;
        this.loading.set(true);
        try {
            const constraints: QueryConstraint[] = [
                ...(filter === 'all' ? [] : [where('status', '==', filter)]),
                orderBy('createdAt', 'desc'),
                ...(more && this.last ? [startAfter(this.last)] : []),
                limit(PAGE_SIZE),
            ];
            const snap = await this.run(() => getDocs(query(collection(this.firestore, FEEDBACK_COLLECTION), ...constraints)));
            const page = await Promise.all(snap.docs.map((d) => this.withLinks(toItem(d))));
            if (turn !== this.reading) return;
            this.last = snap.docs[snap.docs.length - 1] ?? this.last;
            this.hasMore.set(snap.docs.length === PAGE_SIZE);
            this.items.set(more ? [...this.items(), ...page] : page);
        } catch (err) {
            if (turn === this.reading) throw err; // a read that was replaced has nothing left to say
        } finally {
            if (turn === this.reading) this.loading.set(false);
        }
    }

    /** Only the item with this id, done or not and however old; none when it was deleted. */
    async loadOne(id: string): Promise<void> {
        const turn = ++this.reading;
        this.loading.set(true);
        try {
            // An id with a slash is no id, and doc() would throw on it.
            const snap = id.includes('/') ? null : await this.run(() => getDoc(doc(this.firestore, FEEDBACK_COLLECTION, id)));
            const found = snap?.exists() ? [await this.withLinks(toItem(snap))] : [];
            if (turn !== this.reading) return;
            this.hasMore.set(false);
            this.items.set(found);
        } catch (err) {
            if (turn === this.reading) throw err; // a read that was replaced has nothing left to say
        } finally {
            if (turn === this.reading) this.loading.set(false);
        }
    }

    async setStatus(item: FeedbackItem, status: FeedbackStatus): Promise<void> {
        await this.run(() => updateDoc(doc(this.firestore, FEEDBACK_COLLECTION, item.id), { status }));
        this.items.set(this.items().map((i) => (i.id === item.id ? { ...i, status } : i)));
    }

    /** Deletes the files, then the feedback. */
    async remove(item: FeedbackItem): Promise<void> {
        const storage = item.screenshotPath || item.voicePath ? await this.arcStorage.get() : null;
        for (const path of [item.screenshotPath, item.voicePath]) {
            if (!path || !storage) continue;
            await this.run(() => deleteObject(ref(storage, path))).catch(() => undefined); // already gone
        }
        await this.run(() => deleteDoc(doc(this.firestore, FEEDBACK_COLLECTION, item.id)));
        this.items.set(this.items().filter((i) => i.id !== item.id));
    }

    async loadSetting(): Promise<void> {
        const snap = await this.run(() => getDoc(doc(this.firestore, 'Settings', FEEDBACK_SETTINGS)));
        this.enabled.set(snap.data()?.['enabled'] === true);
        this.adminPages.set(snap.data()?.['adminPages'] === true);
        this.emailAdmins.set(snap.data()?.['emailAdmins'] === true);
        if (this.emailAdmins()) await this.checkEmail();
    }

    async setEnabled(enabled: boolean): Promise<void> {
        await this.save({ enabled });
        this.enabled.set(enabled);
        // This tab's own button follows at once; everyone else's on their next page load.
        this.button.enabled.set(enabled);
    }

    async setAdminPages(adminPages: boolean): Promise<void> {
        await this.save({ adminPages });
        this.adminPages.set(adminPages);
        this.button.adminPages.set(adminPages);
    }

    async setEmailAdmins(emailAdmins: boolean): Promise<void> {
        await this.save({ emailAdmins });
        this.emailAdmins.set(emailAdmins);
        if (emailAdmins) await this.checkEmail();
    }

    /** Whether the emails can go out now. A read that fails says nothing: the switch itself is saved. */
    private async checkEmail(): Promise<void> {
        try {
            const snap = await this.run(() => getDoc(doc(this.firestore, 'Settings', 'email')));
            this.emailProblem.set(feedbackEmailProblem(snap.data() as Partial<IEmailSettings> | undefined));
        } catch (err) {
            console.error('Reading the email settings failed:', err);
            this.emailProblem.set(null);
        }
    }

    /** Writes only the fields given, so one switch never changes another. */
    private async save(fields: Record<string, boolean>): Promise<void> {
        await this.run(() => setDoc(doc(this.firestore, 'Settings', FEEDBACK_SETTINGS), fields, { merge: true }));
    }

    private async withLinks(item: FeedbackItem): Promise<FeedbackItem> {
        const storage = item.screenshotPath || item.voicePath ? await this.arcStorage.get().catch(() => null) : null;
        const link = (path?: string) =>
            path && storage ? this.run(() => getDownloadURL(ref(storage, path))).catch(() => undefined) : Promise.resolve(undefined);
        const [screenshotUrl, voiceUrl] = await Promise.all([link(item.screenshotPath), link(item.voicePath)]);
        return { ...item, screenshotUrl, voiceUrl };
    }
}
