/**
 * How hard new passwords and PINs must be (specs/sign-in-strength-spec.md), chosen
 * by the app in src/custom/sign-in.ts at build time:
 *
 * - `strict`, the default: passwords of 8 characters or more that are not
 *   repeated, a run, common or personal (password-rule.ts), and PINs that are not
 *   repeated digits, a run or a common pattern;
 * - `simple`, for casual apps: passwords of 6 characters or more, any 6-digit PIN.
 *
 * Only new passwords and PINs are checked, in both modes. Lockouts, rate limits and
 * PIN hashing never change.
 *
 * Source of truth; functions/src/shared/sign-in-strength.ts is a mirror for the
 * Cloud Functions build, which cannot import from src/. sign-in-strength.spec.ts
 * checks the two agree.
 */

export const SIGN_IN_STRENGTHS = ['strict', 'simple'] as const;

export type SignInStrength = (typeof SIGN_IN_STRENGTHS)[number];

/** How email accounts sign in (docs/app/sign-in.html): a password, or a code the first time and then a 6-digit PIN. */
export const EMAIL_SIGN_INS = ['password', 'pin'] as const;

export type EmailSignIn = (typeof EMAIL_SIGN_INS)[number];

/** What an app puts in src/custom/sign-in.ts. */
export interface SignInChoice {
    /** `simple` for casual apps; nothing (or `strict`) for the full rule. */
    strength?: SignInStrength;
    /**
     * How email accounts sign in, fixed by the app: `pin` or `password`. Leave it out
     * and the admin chooses in Settings, User Settings (Password unless they change it).
     */
    emailSignIn?: EmailSignIn;
    /**
     * A code by email or SMS the first time a PIN is used on a device, fixed by the app.
     * Leave it out and the admin chooses in Settings, User Settings (off unless they change it).
     */
    newDeviceCode?: boolean;
    /**
     * `refuse`: every new PIN that is easy to guess is refused, whatever `strength`
     * says, so passwords can stay simple while a PIN that opens the app in front of
     * others cannot be 123456. Leave it out and `strength` decides for PINs too.
     */
    weakPins?: 'refuse';
    /**
     * `light`: PINs are scrambled with less work before they are kept, for a casual app with
     * nothing sensitive behind a PIN: about 1 MB of server memory a time, not 16. The server
     * secret and the wrong-try lock stay. Leave it out for the full work.
     */
    pinHash?: 'light';
    /**
     * Usernames (docs/app/sign-in.html#usernames): `off` (or left out), `optional` (a
     * username may be chosen at sign-up or later, and signs in instead of the email), or
     * `required` (everyone has one; people without one choose it before a member page opens).
     */
    usernames?: UsernameMode;
    /** Usernames nobody may take, beside Arc CMS's own list; any case. */
    reservedUsernames?: readonly string[];
    /**
     * Who may make a new account (docs/app/sign-in.html#new-accounts): `any` (or left out),
     * every method the site has on; `phone`, a mobile number only: no new account by email
     * or Google. Accounts there are already sign in as before.
     */
    newAccounts?: NewAccounts;
}

/** How people may make a new account themselves: any method the site has on, or a mobile number only. */
export const NEW_ACCOUNTS = ['any', 'phone'] as const;

export type NewAccounts = (typeof NEW_ACCOUNTS)[number];

/** Whether people have usernames, and sign in with them. */
export const USERNAME_MODES = ['off', 'optional', 'required'] as const;

export type UsernameMode = (typeof USERNAME_MODES)[number];

/** The app's username choice: the mode, and the reserved names it added, in lower case. */
export interface UsernameChoice {
    mode: UsernameMode;
    reserved: string[];
}

/** The sign-in choices an app fixed; `null` where it left the choice to the admin. */
export interface FixedSignIn {
    emailSignIn: EmailSignIn | null;
    newDeviceCode: boolean | null;
}

/** The strength an app chose; a value that is not one stops the build with what to write. */
export function resolveSignInStrength(choice: SignInChoice | undefined): SignInStrength {
    const strength = choice?.strength;
    if (strength === undefined) return 'strict';
    if ((SIGN_IN_STRENGTHS as readonly unknown[]).includes(strength)) return strength;
    throw new Error(
        `src/custom/sign-in.ts: strength is ${JSON.stringify(strength)}. Write strength: 'simple' for casual apps, ` +
            `or leave it out (or write 'strict') for the full password and PIN rule.`,
    );
}

/**
 * The rule for new PINs: `strict` (easy ones refused) under the strict rule or with
 * `weakPins: 'refuse'`, `simple` otherwise. A value that is not one stops the build.
 */
export function resolvePinStrength(choice: SignInChoice | undefined): SignInStrength {
    const weakPins = choice?.weakPins;
    if (weakPins !== undefined && weakPins !== 'refuse') {
        throw new Error(
            `src/custom/sign-in.ts: weakPins is ${JSON.stringify(weakPins)}. Write weakPins: 'refuse' to refuse PINs that are easy to guess, ` +
                `or leave it out for the strength to decide.`,
        );
    }
    return weakPins === 'refuse' ? 'strict' : resolveSignInStrength(choice);
}

/** How much work goes into scrambling a PIN before it is kept. */
export type PinHash = 'full' | 'light';

/** The app's choice for scrambling PINs: `light` with `pinHash: 'light'`, else `full`. A value that is not one stops the build. */
export function resolvePinHash(choice: SignInChoice | undefined): PinHash {
    const pinHash = choice?.pinHash;
    if (pinHash === undefined) return 'full';
    if (pinHash === 'light') return pinHash;
    throw new Error(
        `src/custom/sign-in.ts: pinHash is ${JSON.stringify(pinHash)}. Write pinHash: 'light' for a casual app, ` +
            `or leave it out for the full work.`,
    );
}

/** How people may make a new account; a value that is not one stops the build with what to write. */
export function resolveNewAccounts(choice: SignInChoice | undefined): NewAccounts {
    const newAccounts = choice?.newAccounts;
    if (newAccounts === undefined) return 'any';
    if ((NEW_ACCOUNTS as readonly unknown[]).includes(newAccounts)) return newAccounts;
    throw new Error(
        `src/custom/sign-in.ts: newAccounts is ${JSON.stringify(newAccounts)}. Write newAccounts: 'phone' for new accounts ` +
            `by mobile number only, or leave it out (or write 'any') for every sign-in method the site has on.`,
    );
}

/** The sign-in choices an app fixed; a value that is not one stops the build with what to write. */
export function resolveFixedSignIn(choice: SignInChoice | undefined): FixedSignIn {
    const emailSignIn = choice?.emailSignIn;
    if (emailSignIn !== undefined && !(EMAIL_SIGN_INS as readonly unknown[]).includes(emailSignIn)) {
        throw new Error(
            `src/custom/sign-in.ts: emailSignIn is ${JSON.stringify(emailSignIn)}. Write emailSignIn: 'pin' or 'password', ` +
                `or leave it out for the admin to choose.`,
        );
    }
    const newDeviceCode = choice?.newDeviceCode;
    if (newDeviceCode !== undefined && typeof newDeviceCode !== 'boolean') {
        throw new Error(
            `src/custom/sign-in.ts: newDeviceCode is ${JSON.stringify(newDeviceCode)}. Write newDeviceCode: true or false, ` +
                `or leave it out for the admin to choose.`,
        );
    }
    // Usernames sign in with a password, so an app with usernames keeps email accounts on passwords.
    const usernames = choice?.usernames !== undefined && choice.usernames !== 'off';
    return { emailSignIn: emailSignIn ?? (usernames ? 'password' : null), newDeviceCode: newDeviceCode ?? null };
}

/**
 * The app's username choice; a value that is not one stops the build with what to write.
 * Usernames sign in with a password, so they cannot be on while email accounts sign in with a PIN.
 */
export function resolveUsernames(choice: SignInChoice | undefined): UsernameChoice {
    const mode = choice?.usernames ?? 'off';
    if (!(USERNAME_MODES as readonly unknown[]).includes(mode)) {
        throw new Error(
            `src/custom/sign-in.ts: usernames is ${JSON.stringify(mode)}. Write usernames: 'optional' or 'required', ` +
                `or leave it out (or write 'off') for no usernames.`,
        );
    }
    const reserved = choice?.reservedUsernames ?? [];
    if (!Array.isArray(reserved) || reserved.some((name) => typeof name !== 'string' || !name.trim())) {
        throw new Error(
            `src/custom/sign-in.ts: reservedUsernames is ${JSON.stringify(reserved)}. Write a list of names, ` +
                `such as reservedUsernames: ['support', 'team'], or leave it out.`,
        );
    }
    if (mode !== 'off' && choice?.emailSignIn === 'pin') {
        throw new Error(
            `src/custom/sign-in.ts: usernames sign in with a password, and emailSignIn: 'pin' takes passwords away. ` +
                `Leave out usernames, or write emailSignIn: 'password'.`,
        );
    }
    return { mode, reserved: [...new Set(reserved.map((name) => name.trim().toLowerCase()))] };
}
