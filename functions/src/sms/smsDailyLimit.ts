/**
 * A daily limit on text messages for the whole site (Settings, SMS, "Texts a day"; 300
 * unless an admin changes it), so a flood of sign-in requests cannot run up the SMS bill.
 *
 * Texts are counted in one document per day, `_sms_daily/{YYYY-MM-DD}`, in a
 * transaction. A day is the site's (Settings, Localization's time zone, else UTC). Once
 * the day's count reaches the limit nothing more is sent until the next day, and the
 * admins are told once that day (notifyAdmins, `admin_sms_limit`). Only a provider that
 * really sends counts: the Test provider sends nothing.
 *
 * Sign-in codes come first: an app's own texts (sendAppSms) stop for the day once
 * APP_SMS_SHARE of the limit is used, by any text, so reminders never stop people signing in.
 *
 * A text the app declared with `perNumberPerDay` (src/custom/sms-texts.ts) goes to one
 * number at most that many times a day, so a loop in the app's code cannot flood one
 * person. Those are counted in `_sms_daily_numbers`, one document per text, number and
 * day (the number hashed), deleted after two days (purgeSmsDailyNumbers, a scheduled
 * task). A text without it has no such limit.
 */
import { logger } from 'firebase-functions/v2';
import { Timestamp } from 'firebase-admin/firestore';
import { db } from '../init.js';
import { getLocalizationSettings } from '../shared/site-settings.js';
import { siteTimeZone } from '../shared/time-zone.js';
import { notifyAdmins } from '../email-core/adminAlerts.js';
import { phoneHash } from '../auth/phoneNumber.js';

export const SMS_DAILY = '_sms_daily';
export const SMS_DAILY_NUMBERS = '_sms_daily_numbers';
/** Days a number's count is kept, so a day just past in another time zone is still there. */
const KEEP_NUMBER_DAYS = 2;
const PURGE_BATCH = 400;
export const DEFAULT_SMS_DAILY_LIMIT = 300;
/** The highest limit the settings take. */
export const MAX_SMS_DAILY_LIMIT = 100_000;

/** The part of the day's limit after which an app's own texts stop; codes may use all of it. */
export const APP_SMS_SHARE = 0.8;

/** How many texts the site may have sent today for an app's own text still to go. */
export function appSmsLimit(limit: number): number {
    return Math.floor(limit * APP_SMS_SHARE);
}

/** The site's date at `now`, `YYYY-MM-DD`, in its time zone. */
export function siteDate(now: Date, timeZone: string): string {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now).map((p) => [p.type, p.value]));
    return `${parts['year']}-${parts['month']}-${parts['day']}`;
}

async function today(now: Date): Promise<string> {
    let zone = 'UTC';
    try {
        zone = siteTimeZone(await getLocalizationSettings());
    } catch {
        // UTC, as a site without a zone has.
    }
    return siteDate(now, zone);
}

/**
 * One text counted (`release` gives it back), or a limit reached: the day's (`site`), or
 * the text's `perNumberPerDay` for this number (`number`).
 */
export type DailySms = { ok: true; release: () => Promise<void> } | { ok: false; reached: 'site' | 'number' };

/**
 * Count one text against today's limit. The first refusal of the day tells the admins.
 * An app's own text (`appText`) stops at its share, quietly: codes still go out then.
 * With `perNumber` (an app's text that has a `perNumberPerDay`; an admin's test is not
 * counted) it also stops at `max` of that text for that number.
 */
export async function countDailySms(limit: number, now = new Date(), appText = false, perNumber?: { to: string; textId: string; max: number }): Promise<DailySms> {
    const day = await today(now);
    const ref = db.collection(SMS_DAILY).doc(day);
    const numberRef = perNumber ? db.collection(SMS_DAILY_NUMBERS).doc(`${day}_${perNumber.textId}_${phoneHash(perNumber.to)}`) : null;
    const at = Timestamp.fromMillis(now.getTime());
    const outcome = await db.runTransaction(async (tx) => {
        const [data, numberCount] = await Promise.all([
            tx.get(ref).then((snap) => snap.data() ?? {}),
            numberRef ? tx.get(numberRef).then((snap) => Number(snap.data()?.['count'] ?? 0)) : Promise.resolve(0),
        ]);
        const count = Number(data['count'] ?? 0);
        if (appText && count >= appSmsLimit(limit)) return 'over';
        if (perNumber && numberCount >= perNumber.max) return 'number-over';
        if (count >= limit) {
            if (data['alerted'] === true) return 'over';
            tx.set(ref, { alerted: true }, { merge: true });
            return 'first-over';
        }
        tx.set(ref, { day, count: count + 1, updatedAt: at }, { merge: true });
        if (numberRef) tx.set(numberRef, { day, count: numberCount + 1, updatedAt: at }, { merge: true });
        return 'ok';
    });
    if (outcome === 'first-over') await alertAdmins(limit);
    if (outcome === 'number-over') return { ok: false, reached: 'number' };
    if (outcome !== 'ok') return { ok: false, reached: 'site' };
    return {
        ok: true,
        release: async () => {
            try {
                await db.runTransaction(async (tx) => {
                    const [count, numberCount] = await Promise.all([
                        tx.get(ref).then((snap) => Number(snap.data()?.['count'] ?? 0)),
                        numberRef ? tx.get(numberRef).then((snap) => Number(snap.data()?.['count'] ?? 0)) : Promise.resolve(0),
                    ]);
                    if (count > 0) tx.update(ref, { count: count - 1 });
                    if (numberRef && numberCount > 0) tx.update(numberRef, { count: numberCount - 1 });
                });
            } catch (err) {
                logger.warn('sendSms: a text that was not sent was not given back to the daily count.', err);
            }
        },
    };
}

async function alertAdmins(limit: number): Promise<void> {
    logger.warn(`sendSms: the daily limit of ${limit} texts is reached; no more are sent today.`);
    await notifyAdmins('admin_sms_limit', {
        title: 'Text messages stopped for today',
        body: `The site sent ${limit} text messages today, its daily limit. No more go out until tomorrow, so signing in by text waits until then. To send more today, raise the limit in Settings, SMS.`,
        link: '/admin/settings/sms',
    });
}

/** Scheduled: deletes the per-number counts of app texts older than KEEP_NUMBER_DAYS. */
export async function purgeSmsDailyNumbers(now = new Date()): Promise<string> {
    const oldest = siteDate(new Date(now.getTime() - KEEP_NUMBER_DAYS * 86_400_000), 'UTC');
    let deleted = 0;
    for (;;) {
        const snap = await db.collection(SMS_DAILY_NUMBERS).where('day', '<', oldest).limit(PURGE_BATCH).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        deleted += snap.size;
        if (snap.size < PURGE_BATCH) break;
    }
    return `${deleted} counts of app texts per number deleted`;
}
