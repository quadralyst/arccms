/**
 * Where the sign-in page is now, for the app's own companion on it
 * (`companion` in src/custom/sign-in-page.ts, docs/app/sign-in.html#companion):
 *
 *   private readonly page = inject(SignInPageNow);
 *   ...
 *   effect(() => say(this.page.step(), this.page.problem()));
 *
 * It never holds what a person types: no number, email, name, code, password or PIN.
 */
import { Injectable, type Signal, signal } from '@angular/core';

/** The steps of the sign-in page (docs/app/sign-in.html#companion says when each shows). */
export type SignInStep = 'request' | 'login' | 'pin' | 'verify' | 'signup' | 'newPin' | 'newPassword' | 'choosePin' | 'continue' | 'disabled';

@Injectable()
export class SignInPageNow {
    /** The step on screen. */
    step: Signal<SignInStep> = signal<SignInStep>('request').asReadonly();
    /** Email or phone, once the page knows. */
    channel: Signal<'email' | 'phone' | undefined> = signal(undefined).asReadonly();
    /** What the step says is wrong, word for word as shown, in the page's language; '' when nothing is. */
    problem: Signal<string> = signal('').asReadonly();
    /** How many times the step was sent: goes up also when the same problem is still there. */
    sent: Signal<number> = signal(0).asReadonly();
    /** The page waits on the server, or is moving on to the next page. */
    busy: Signal<boolean> = signal(false).asReadonly();
}
