/**
 * View User Component
 *
 * A person's details, read-only, in the Users list's side panel. It is a part of the
 * list, not a page: a link opens it with /admin/users?view=<id> (docs/features/users-and-roles.html).
 * With payments on, it shows their plans, where an admin gives a free one or stops a paid one
 * renewing ((user-plans)/user-plans.component.ts).
 */

import { SIGN_IN_USERNAMES } from '../../../../core/sign-in/sign-in-strength';
import { SiteBrandService } from '../../../../core/brand/site-brand';
import { ChangeDetectionStrategy, Component, EventEmitter, inject, Injector, Input, input, Output, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTime } from '../../../../core/time/arc-time.service';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { UserStore } from '../user.store';
import { IUser, isAppAccount, roleLabel, signInOffByApp } from '../user.model';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { VisitDetailsComponent } from '../../../../core/visit/visit-details.component';
import { readSignupVisit } from '../../../../core/visit/signup-visit';
import type { VisitDetails } from '../../../../../shared/utils/visit-details';
import { isOn } from '../../../../core/features/features';
import { UserPlansComponent } from '../(user-plans)/user-plans.component';

/** The statuses a user record can have (UserStatus, Detached, and Off from setAppSignIn), by their stored value in lower case. */
const VIEW_STATUSES: Record<string, TranslationKey> = {
    active: 'admin.users.status_active',
    pending: 'admin.users.status_pending',
    disable: 'admin.users.status_blocked',
    disabled: 'admin.users.status_blocked',
    detached: 'admin.users.status_detached',
    off: 'admin.users.status_sign_in_off',
};

@Component({
    selector: 'arc-view-user',
    standalone: true,
    imports: [ReactiveFormsModule, TranslocoPipe, UserPlansComponent, VisitDetailsComponent],
    templateUrl: './view-user.html',
    styleUrl: './view-user.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class ViewUserComponent extends BaseComponent {
    /** Usernames are on (src/custom/sign-in.ts): the record's is shown. */
    readonly usernamesOn = SIGN_IN_USERNAMES.mode !== 'off';

    /** When the terms version shown was accepted, as a date. */
    termsAcceptedOn(): string {
        const at = (this as unknown as { currentItem?: { termsAccepted?: { at?: { toDate?: () => Date; seconds?: number } } } }).currentItem?.termsAccepted?.at;
        const date = typeof at?.toDate === 'function' ? at.toDate() : typeof at?.seconds === 'number' ? new Date(at.seconds * 1000) : null;
        return date ? date.toLocaleDateString() : '';
    }
    /** The site's name for the footer (core/brand/site-brand.ts). */
    readonly siteName = inject(SiteBrandService).name;
    @Output() close = new EventEmitter<void>();
    action = input('view');
    /** Whether the person is on the team (docs/features/team.html); null when that is not known. */
    readonly onTeam = input<boolean | null>(null);

    openTeam(): void {
        void this.router.navigate(['/admin/users/team'], this.onTeam() ? {} : { queryParams: { add: this.id } });
    }


    userStore = inject(UserStore);
    private arcTime = inject(ArcTime);
    private injector = inject(Injector);

    /** Payments is on in this app: the person's plans show, with what an admin can do. */
    readonly paymentsOn = isOn('payments');

    /** The visit that led to this account's sign-up, if it recorded one. */
    readonly visit = signal<VisitDetails | null>(null);
    // private variable for id
    #id = '';
    @Input()
    get id(): string {
        return this.#id;
    }
    set id(newValue: string) {
        this.#id = newValue;
        this.visit.set(null);
        if (this.id) {
            this.userStore.getById(this.id);
            const id = this.id;
            void readSignupVisit(this.injector, id).then((details) => {
                if (this.#id === id) this.visit.set(details);
            });
        }
    }

    /** This person's record: never another's that the store still holds while this one loads. */
    get currentItem(): IUser | null {
        const item = this.userStore.currentItem();
        return item && item.id === this.id ? item : null;
    }

    /** No record has this id, as from a link to someone deleted. */
    notFound(): boolean {
        return !this.currentItem && !!this.id && this.userStore.missingId() === this.id;
    }

    /** An app's own account belongs to nobody, so it is on no team. */
    readonly canBeOnTeam = () => this.onTeam() !== null && !isAppAccount(this.currentItem);

    readonly roleName = (role: string) => roleLabel(role, (key) => this.t(key));

    /** The record's status in the admin's language; one the page does not know shows as stored. */
    statusText(): string {
        const status = String(this.currentItem?.status ?? '').toLowerCase();
        const key = VIEW_STATUSES[status];
        return key ? this.t(key) : (this.currentItem?.status || this.t('admin.users.view.none'));
    }

    /** Its app turned this account's sign-in off (setAppSignIn): the reason shows, if the app gave one. */
    readonly signInOff = () => signInOffByApp(this.currentItem);

    closeView(): void {
        this.close.emit();
    }

    formatDisplayDate(date: any): string {
        const none = this.t('admin.users.view.none');
        if (!date) return none;
        const newDate = date.seconds ? new Date(date.seconds * 1000) : new Date(date);
        return this.arcTime.format(newDate, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) || none;
    }

    getStatusBadgeClass(): string {
        if (!this.currentItem) return 'bg-secondary';
        switch (this.currentItem.status?.toLowerCase()) {
            case 'active':
                return 'bg-success';
            case 'pending':
                return 'bg-warning text-dark';
            case 'disable':
            case 'disabled':
                return 'bg-danger';
            case 'off':
                return 'bg-warning text-dark';
            default:
                return 'bg-secondary';
        }
    }
}
