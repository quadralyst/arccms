/**
 * Terms version (specs/usernames-terms-dark-spec.md, T-D1 to T-D4): which version of the
 * site's terms each member accepted.
 *
 * The admin sets the version in Settings, Sign-up and roles (`Settings/users.termsVersion`,
 * with a "What has changed" message, `termsMessage`, and whether to ask members who
 * accepted an earlier version, `termsAskExisting`). Every self sign-up whose form showed the
 * sign-up notice records it on the server: `users/{id}.termsAccepted = { version, at }`, and
 * an entry in `users/{id}/terms_acceptances`. A member asked again accepts with acceptTerms.
 * Only the server writes either; the browser never says which version it saw.
 */
import { onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { readSignInSettings, requireOwnRecord, canSignIn } from './accounts.js';
import { refuse } from './refusal.js';
import { isWarmUp, WARM } from './warmUp.js';

/** Where each acceptance is kept, under the record (deleted with the account). */
export const TERMS_ACCEPTANCES = 'terms_acceptances';

/** How a version was accepted: at sign-up, or asked again later. */
export type TermsHow = 'sign-up' | 'asked';

/** The longest version and message the admin may set. */
export const TERMS_VERSION_MAX = 40;
export const TERMS_MESSAGE_MAX = 600;

/** The version the admin set, trimmed and cut to its length; '' for none. */
export function readTermsVersion(raw: unknown): string {
    return typeof raw === 'string' ? raw.trim().slice(0, TERMS_VERSION_MAX) : '';
}

/** The record fields for accepting `version` now; none when the site sets no version. */
export function termsFields(version: string, now: Timestamp = Timestamp.now()): Record<string, unknown> {
    return version ? { termsAccepted: { version, at: now } } : {};
}

/** Keep the acceptance as an entry under the record. Never throws: the record already says it. */
export async function logTermsAcceptance(userDocId: string, version: string, how: TermsHow, now: Timestamp = Timestamp.now()): Promise<void> {
    if (!version) return;
    try {
        await db.collection('users').doc(userDocId).collection(TERMS_ACCEPTANCES).add({ version, at: now, how });
    } catch (err) {
        logger.error(`Could not log the terms acceptance of users/${userDocId}:`, err);
    }
}

/**
 * The signed-in member accepts the current terms: after a Google sign-up (the continue
 * step shows the notice), or when the admin asked members to accept a new version. The
 * page sends the version it showed; a version that changed meanwhile is refused with
 * `terms-changed`, so nobody accepts words they did not see.
 */
export const acceptTerms = onCall(async (request) => {
    if (isWarmUp(request)) return WARM;
    const [record, settings] = await Promise.all([requireOwnRecord(request), readSignInSettings()]);
    if (!canSignIn(record.data)) throw refuse('permission-denied', 'account-blocked', 'This account is blocked. Please contact the site administrator.');
    const version = settings.termsVersion;
    if (!version) return { accepted: false };
    if (readTermsVersion(request.data?.version) !== version) {
        throw refuse('failed-precondition', 'terms-changed', 'The terms changed while this page was open. Please read them again.');
    }
    const accepted = record.data['termsAccepted'] as { version?: unknown } | undefined;
    if (accepted?.version === version) return { accepted: true };
    const now = Timestamp.now();
    const how: TermsHow = accepted ? 'asked' : (Date.now() - toMillis(record.data['createdAt']) < 60 * 60 * 1000 ? 'sign-up' : 'asked');
    await record.ref.update({ ...termsFields(version, now), modifiedAt: now });
    await logTermsAcceptance(record.ref.id, version, how, now);
    return { accepted: true };
});

function toMillis(value: unknown): number {
    const t = value as { toMillis?: () => number } | undefined;
    return typeof t?.toMillis === 'function' ? t.toMillis() : 0;
}
