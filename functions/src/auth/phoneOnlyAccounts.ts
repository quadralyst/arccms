/**
 * New accounts by mobile number only (`newAccounts: 'phone'` in src/custom/sign-in.ts,
 * docs/app/sign-in.html#new-accounts). Every callable that makes an account for the
 * person calling it by email or Google, or emails a sign-up code, refuses with
 * `signup-phone-only`, whatever the browser sends:
 *
 *   requestSignupOtp, and checkEmailAccount's `sendCode`   no sign-up code by email
 *   createAccountRecord                                    email and a password (the setup
 *                                                          wizard's first admin still passes)
 *   completeEmailSignup                                    email and a PIN
 *   ensureGoogleAccount                                    a first Google sign-in
 *
 * A sign-in account made straight through Firebase gets no `users` record this way, so it
 * has no access here. Accounts there are already, the ones an admin adds (adminCreateUser)
 * and an app's own (createAppAccount) are not affected.
 */
import type { HttpsError } from 'firebase-functions/v2/https';
import { newAccounts } from '../sign-in-choice.js';
import { refuse } from './refusal.js';

export function phoneOnlyAccounts(): boolean {
    return newAccounts() === 'phone';
}

export function phoneOnlyRefusal(): HttpsError {
    return refuse('failed-precondition', 'signup-phone-only', 'New accounts use a mobile number. Please enter yours.');
}
