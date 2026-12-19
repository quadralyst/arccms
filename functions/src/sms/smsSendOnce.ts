/**
 * Sends an app's text at most once for a key (sendAppSms's `dedupeKey`).
 *
 * `_sms_sends/{hash of the key}` is claimed in a transaction before the send, so of two
 * runs at the same time one sends and the other finds the claim. The claim stays once
 * the text went, or may have: a function that died half way leaves it too, since nobody
 * can say whether that text arrived. Only a text that surely did not go gives it back.
 */
import { createHash } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';

export const SMS_SENDS = '_sms_sends';

export interface SmsSendClaim {
    /** The text went, or may have: the key is used for good. */
    keep(logId: string): Promise<void>;
    /** Nothing went: the key may be tried again. */
    giveBack(): Promise<void>;
}

/** The right to send for this key, or null when it was sent or is being sent. */
export async function claimSmsSend(key: string, textId: string): Promise<SmsSendClaim | null> {
    const ref = db.collection(SMS_SENDS).doc(createHash('sha256').update(key).digest('hex'));
    const claimed = await db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return false;
        tx.set(ref, { textId, state: 'sending', at: Timestamp.now() });
        return true;
    });
    if (!claimed) return null;
    // Either write failing leaves the claim, so the worst is a text not sent, never one sent twice.
    const settle = (write: Promise<unknown>) => write.then(() => undefined, (err) => logger.error('sendAppSms: a key was not updated after the send', err));
    return {
        keep: (logId) => settle(ref.set({ state: 'done', logId, at: Timestamp.now() }, { merge: true })),
        giveBack: () => settle(ref.delete()),
    };
}
