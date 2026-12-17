/**
 * Private media per user (specs/private-media-spec.md): the signed-in person and the
 * "Private media per user" setting, for the library's lists, its writes and its uploads.
 *
 * The browser's answer only picks which query to send and what to write; the rules decide
 * (PM-D12). Auth and Firestore are looked up when first used, so a page or spec that never
 * touches the library needs neither.
 */
import { Injectable, Injector, inject, runInInjectionContext } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore, doc, getDoc } from '@angular/fire/firestore';
import { LibraryScope, libraryScope, ownerUploadMetadata, privatePerUserOf } from '../utils/media-owner';

/** How long a read of the setting is used before it is read again (PM-D12). */
export const SETTING_KEEP_MS = 30_000;
/**
 * How long an upload trusts a read of the setting: short, so a file uploaded just after an
 * admin turns it on carries the mark (syncMediaOwnerMarks makes a late pass for the rest).
 */
export const UPLOAD_SETTING_KEEP_MS = 5_000;

@Injectable({ providedIn: 'root' })
export class MediaOwnerService {
    private injector = inject(Injector);
    private setting: { at: number; value: Promise<{ on: boolean; failed: boolean }> } | null = null;

    /** The signed-in person's Auth uid, or null. */
    uid(): string | null {
        return this.injector.get(Auth, null)?.currentUser?.uid ?? null;
    }

    /**
     * The setting, read from Settings/misc (anyone may read it) and kept for SETTING_KEEP_MS.
     * `failed` when it could not be read: then nothing is kept, and each caller picks its own
     * safe side.
     */
    private readSettingOnce(keepMs = SETTING_KEEP_MS): Promise<{ on: boolean; failed: boolean }> {
        const now = Date.now();
        if (!this.setting || now - this.setting.at > keepMs) {
            this.setting = { at: now, value: this.readSetting() };
        }
        return this.setting.value;
    }

    /**
     * Whether the setting is on. A read that fails counts as on here, so an editor's library
     * asks for their own items, which the rules always allow, rather than for every item.
     */
    async privatePerUser(): Promise<boolean> {
        const { on, failed } = await this.readSettingOnce();
        return on || failed;
    }

    /** Forget the kept setting: the next question reads it again (after a refused read, or a save in Settings). */
    forget(): void {
        this.setting = null;
    }

    /** Which items this person's library lists (PM-D5). */
    async scope(): Promise<LibraryScope> {
        const user = this.injector.get(Auth, null)?.currentUser;
        if (!user) return { all: true };
        const [privatePerUser, role] = await Promise.all([this.privatePerUser(), this.role(user)]);
        return libraryScope(role, user.uid, privatePerUser);
    }

    /**
     * The custom metadata for a library upload (PM-D10). A failed read of the setting leaves
     * the owner-only mark off: on a site with the setting off (every site until an admin
     * turns it on) a stray mark would stop other editors deleting the file. On a site with it
     * on, the library still hides the item from other editors, and the file is marked the
     * next time the setting is saved.
     */
    async uploadMetadata(): Promise<Record<string, string>> {
        const uid = this.uid();
        if (!uid) return {};
        const { on } = await this.readSettingOnce(UPLOAD_SETTING_KEEP_MS);
        return ownerUploadMetadata(uid, on);
    }

    /** The `arccms_role` claim, as the rules read it (PM-D4); '' when the token cannot be read. */
    private async role(user: { getIdTokenResult?: () => Promise<{ claims: Record<string, unknown> }> }): Promise<unknown> {
        try {
            return (await user.getIdTokenResult?.())?.claims?.['arccms_role'] ?? '';
        } catch {
            return '';
        }
    }

    private async readSetting(): Promise<{ on: boolean; failed: boolean }> {
        const firestore = this.injector.get(Firestore, null);
        if (!firestore) return { on: false, failed: false };
        try {
            const snap = await runInInjectionContext(this.injector, () => getDoc(doc(firestore, 'Settings', 'misc')));
            return { on: privatePerUserOf(snap.exists() ? snap.data() : undefined), failed: false };
        } catch (error) {
            console.warn('Could not read the media privacy setting:', error);
            this.setting = null;
            return { on: false, failed: true };
        }
    }
}
