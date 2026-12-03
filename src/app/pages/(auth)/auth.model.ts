/**
 * Auth Model
 * 
 * Defines the structure for authenticated user data.
 */

import { IBaseModel } from '../../../shared/models/base-model';

export interface IAuth extends IBaseModel {
    id: string;
    email: string;
    name: string;
    password?: string;
    emailVerified: boolean;
    role?: string;
    photo?: string;
    status: string; // Active, Disable, Pending
    uid: string;
    isActive: boolean;
    /** Sign-in by phone (E.164). Set only by the server, after an SMS code. */
    phone?: string;
    phoneVerified?: boolean;
    /**
     * The admin UI language this person reads (M-D11). Independent of the
     * languages the site publishes in — see core/i18n/admin-language.service.ts.
     */
    preferredLanguage?: string;
    /** How the account was made: `email`, `phone`, `google`, or `app` (createAppAccount). Server only. */
    by?: string;
    /** An app account its app lets change itself (docs/app/app-accounts.html). Server only. */
    selfService?: boolean;
    /** The username, when the app has usernames (server only; specs/usernames-terms-dark-spec.md). */
    username?: string;
    /** The terms version accepted, and when (server only, functions/src/auth/terms.ts). */
    termsAccepted?: { version: string; at?: unknown } | null;
    /**
     * When the password was last set or changed through Arc CMS: sign-up, Change password,
     * Forgot password, an admin's Set a new password (docs/app/account-contract.html#password-changed).
     * A Firestore Timestamp; missing until the next change for anyone who signed up before it existed.
     */
    passwordChangedAt?: { toDate(): Date } | null;
    /** Light, dark or the device's, while the app has dark mode. */
    appearance?: 'system' | 'light' | 'dark';
}

export const COMPONENT_NAME: string = 'Auth';
