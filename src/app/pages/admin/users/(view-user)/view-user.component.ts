/**
 * View User Component
 *
 * A person's details, read-only, in the Users list's side panel. It is a part of the
 * list, not a page: a link opens it with /admin/users?view=<id> (docs/features/users-and-roles.html).
 * With payments on, a person with a subscription has a Plan row, where an admin can stop
 * it renewing or let it renew again (adminSetPlanRenewal).
 */

import { SIGN_IN_USERNAMES } from '../../../../core/sign-in/sign-in-strength';
import { SiteBrandService } from '../../../../core/brand/site-brand';
import { ChangeDetectionStrategy, Component, EventEmitter, inject, Injector, Input, input, Output, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTime } from '../../../../core/time/arc-time.service';
import { BaseComponent } from '../../../../../shared/components/base/base.component';
import { UserStore } from '../user.store';
import { IUser, roleLabel, signInOffByApp } from '../user.model';
import type { TranslationKey } from '../../../../core/i18n/translation-keys';
import { VisitDetailsComponent } from '../../../../core/visit/visit-details.component';
import { readSignupVisit } from '../../../../core/visit/signup-visit';
import type { VisitDetails } from '../../../../../shared/utils/visit-details';
import { isOn } from '../../../../core/features/features';
import { ConfirmService } from '../../../../../shared/components/confirmation-popup/confirm.service';
import { escapeHtml } from '../../../../../shared/utils/escape-html';
import { UserService } from '../user.service';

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
    imports: [ReactiveFormsModule, TranslocoPipe, VisitDetailsComponent],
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

    userStore = inject(UserStore);
    private arcTime = inject(ArcTime);
    private injector = inject(Injector);

    private userService = inject(UserService);
    private confirm = inject(ConfirmService);

    /** Payments is on in this app: subscriptions show, with a way to stop one renewing. */
    readonly paymentsOn = isOn('payments');
    /** Renewal as just changed here, before the record says so; by record id. */
    private readonly renewalSet = signal<{ id: string; ending: boolean } | null>(null);
    readonly planBusy = signal(false);
    readonly planError = signal('');

    /** The person has a subscription: their plan's row shows. */
    hasSubscription(): boolean {
        return this.paymentsOn && !!this.currentItem?.providerSubscriptionId;
    }

    /** It is set to end at its billing date instead of renewing. */
    planEnding(): boolean {
        const set = this.renewalSet();
        if (set && set.id === this.id) return set.ending;
        return this.currentItem?.premiumCancelAtEnd === true;
    }

    /** Renewing again needs a plan still running; stopping needs only the subscription. */
    canRenewAgain(): boolean {
        return this.currentItem?.isPro === true;
    }

    /** The plan's end or next billing date, as a date. */
    planDate(): string {
        const at = this.currentItem?.premiumExpiresAt as unknown as { toDate?: () => Date; seconds?: number } | Date | undefined;
        const date = at instanceof Date ? at : typeof at?.toDate === 'function' ? at.toDate() : typeof at?.seconds === 'number' ? new Date(at.seconds * 1000) : null;
        return date ? this.arcTime.format(date, { year: 'numeric', month: 'short', day: 'numeric' }) : this.t('admin.users.view.none');
    }

    /** Stop the renewal (asked first) or let it renew again. */
    async setRenews(renews: boolean): Promise<void> {
        const person = this.currentItem;
        if (!person || this.planBusy()) return;
        if (!renews && !(await this.confirm.ask({
            titleKey: 'admin.users.view.plan_stop_title',
            dialogMessage: this.t('admin.users.view.plan_stop_message', { name: escapeHtml(person.name || person.email || ''), date: this.planDate() }),
            btnText: this.t('admin.users.view.plan_stop'),
            panelType: 'warn',
        }))) return;
        this.planBusy.set(true);
        this.planError.set('');
        try {
            await this.userService.setPlanRenewal(person.id, renews);
            this.renewalSet.set({ id: person.id, ending: !renews });
        } catch {
            this.planError.set(this.t('admin.users.view.plan_failed'));
        } finally {
            this.planBusy.set(false);
        }
    }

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
        this.planError.set('');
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
