/**
 * The strength this app chose for new passwords and PINs (src/custom/sign-in.ts,
 * specs/sign-in-strength-spec.md), and the sign-in choices it fixed (email PIN
 * sign-in, the new-device code; specs/sign-in-pin-spec.md). SIGN_IN_STRENGTH and
 * SIGN_IN_FIXED are generated from that file by scripts/arc-features.mjs before
 * every build and test run.
 */
import { SIGN_IN_FIXED, SIGN_IN_NEW_ACCOUNTS, SIGN_IN_PIN_HASH, SIGN_IN_PIN_STRENGTH, SIGN_IN_STRENGTH, SIGN_IN_USERNAMES } from './sign-in.gen.js';
import type { FixedSignIn, NewAccounts, PinHash, SignInStrength, UsernameChoice } from './shared/sign-in-strength.js';

export function signInStrength(): SignInStrength {
    return SIGN_IN_STRENGTH;
}

/** The rule for new PINs: the strength, or strict when the app wrote weakPins: 'refuse'. */
export function pinStrength(): SignInStrength {
    return SIGN_IN_PIN_STRENGTH;
}

/** How much work goes into scrambling a PIN before it is kept: full, or light when the app wrote pinHash: 'light'. */
export function pinHash(): PinHash {
    return SIGN_IN_PIN_HASH;
}

/** The sign-in choices the app fixed; `null` where the admin's setting decides. */
export function fixedSignIn(): FixedSignIn {
    return SIGN_IN_FIXED;
}

/** Whether this app has usernames, and the reserved names it added (specs/usernames-terms-dark-spec.md). */
export function usernameChoice(): UsernameChoice {
    return SIGN_IN_USERNAMES;
}

/** How people may make a new account themselves: any method the site has on, or a mobile number only. */
export function newAccounts(): NewAccounts {
    return SIGN_IN_NEW_ACCOUNTS;
}
