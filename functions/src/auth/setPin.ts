/**
 * Signed in: choose or change the sign-in PIN (specs/sign-in-pin-spec.md). Phone
 * accounts, and email accounts, whose password is then taken off when the site signs
 * email accounts in with a PIN (dropPasswordForPin). This device is remembered.
 *
 * Changing a PIN the account already has needs that PIN (`currentPin`), checked like a
 * sign-in: a wrong one counts towards the same lock, so a session left open on someone
 * else's device cannot quietly take over the PIN. A first PIN needs none, and Forgot
 * PIN is resetPin / resetEmailPin, with a code. A new PIN the same as the current one
 * is refused (`same-pin`). `{ status: true }` only answers whether
 * the account has a PIN (`hasPin`), so the profile knows to ask for it, and whether
 * wrong tries locked it (`locked`).
 *
 * Forgot or locked, on the profile: a fresh code for `reset-pin` (freshCode.ts) stands
 * in for the current PIN. The proof is used up, and the new PIN clears the lock, as
 * Forgot PIN on the sign-in page does. As there, every other session ends and every
 * other device is forgotten: whoever used the old PIN is signed out within the hour.
 * The answer carries a `token` that signs this device back in at once.
 *
 * Deployed whatever the app's features: an email account has a PIN without the `sms`
 * feature, which only phone sign-in needs.
 */
import { onCall } from 'firebase-functions/v2/https';
import { checkPin, isValidPin, issueSignInToken, pinRefusal, pinStatus, requireOwnRecord, setPin as storePin } from './accounts.js';
import { PIN_FUNCTION } from './pinFunction.js';
import { owner } from '../init.js';
import { SESSION_CLAIM } from '../users/claims.js';
import { readNewPin } from './phoneAuth.js';
import { forgetDevices, readDeviceKey, rememberDevice } from './devices.js';
import { dropPasswordForPin } from './emailPinRules.js';
import { refuse } from './refusal.js';
import { RESET_PIN_PURPOSE, useFreshCodeProof } from './freshCode.js';
import { isWarmUp, WARM } from './warmUp.js';

/** The session claims this session's token carries, if any. */
function sessionClaimsOf(token: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    const claims = token?.[SESSION_CLAIM];
    return claims && typeof claims === 'object' && !Array.isArray(claims) ? (claims as Record<string, unknown>) : undefined;
}

export const setPin = onCall(PIN_FUNCTION, async (request) => {
    if (isWarmUp(request)) return WARM;
    const record = await requireOwnRecord(request);
    const uid = String(record.data['uid']);
    const status = await pinStatus(uid);
    if (request.data?.status === true) return status;
    if (!record.data['phone'] && !record.data['email']) throw refuse('failed-precondition', 'add-phone-first', 'Add a phone number or an email first.');
    const pin = readNewPin(request.data?.pin);
    const reset = status.hasPin && request.data?.proof !== undefined;
    if (reset) {
        // Forgot or locked: a code to the person's own address or number, in place of the PIN.
        await useFreshCodeProof(request, request.data.proof, RESET_PIN_PURPOSE);
    } else if (status.hasPin) {
        const current = request.data?.currentPin;
        if (!isValidPin(current)) throw refuse('failed-precondition', 'current-pin-required', 'Enter your current PIN.');
        const result = await checkPin(uid, current);
        if (!result.ok) throw pinRefusal(result);
        // Checked once the current PIN is right, so the reason gives nothing away (F49).
        if (pin === current) throw refuse('invalid-argument', 'same-pin', 'Choose a PIN different from your current one.');
    }
    // A reset signs this device back in with a token made before anything changes: if it
    // cannot be made, the PIN stays as it was. It keeps this session's own claims, so an
    // app's session claims survive the reset.
    const token = reset ? await issueSignInToken(uid, sessionClaimsOf(request.auth?.token)) : undefined;
    await storePin(uid, pin);
    // A reset ends every other session, so the device remembered next is the only one.
    if (reset) await Promise.all([owner.revokeRefreshTokens(uid), forgetDevices(uid)]);
    const [dropped] = await Promise.all([dropPasswordForPin(record), rememberDevice(uid, readDeviceKey(request.data?.deviceKey))]);
    return { saved: true, ...(dropped ? { passwordRemoved: true } : {}), ...(token ? { token } : {}) };
});
