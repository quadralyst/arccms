/**
 * Where an entry stands between written and live (docs/features/content.html#review): an AI
 * assistant asked for a review of it, or a person approved it for a time. The server writes
 * it on the draft as `review`; here it is only shown.
 */
import { toMoment, type MomentInput } from '../../../core/time/arc-time';
import type { TranslationKey } from '../../../core/i18n/translation-keys';

export type ReviewState = 'pending' | 'back' | 'approved' | 'held' | 'failed';
export type HeldWhy = 'changed' | 'unfinished' | 'failed';

export interface EntryReview {
    state: ReviewState;
    /** The AI assistant that asked, and whose connection it used. Absent on an entry a person scheduled. */
    assistant?: string;
    byName?: string;
    note?: string;
    claims?: { claim: string; source: string }[];
    knownGaps?: { check: string; why: string }[];
    similar?: { id: string; title: string }[];
    suggestedAt?: MomentInput;
    sensitive?: boolean;
    checks?: { score: number | null; failed: string[] };
    /** When it goes live, once approved. */
    approvedAt?: unknown;
    publishAt?: MomentInput;
    approvedByName?: string;
    heldWhy?: HeldWhy;
    /** What the reviewer wrote when sending it back. */
    answer?: string;
}

const STATES: readonly ReviewState[] = ['pending', 'back', 'approved', 'held', 'failed'];

/** The review a stored draft carries, or null. */
export function reviewOf(draft: { review?: unknown } | null | undefined): EntryReview | null {
    const review = draft?.review as EntryReview | null | undefined;
    return review && typeof review === 'object' && STATES.includes(review.state) ? review : null;
}

/** What waits for a person: asked for, or approved and then held back. */
export const TO_REVIEW: readonly ReviewState[] = ['pending', 'held', 'failed'];

/** An AI assistant wrote this and asked: it can be sent back. */
export const wasAsked = (review: EntryReview | null): boolean => !!review && (!!review.assistant || !!review.claims);

/**
 * A draft's own mark, which approving compares: what was saved since was seen by nobody.
 * '' for a time kept as text or a number, as in old imports: the server has no mark for those either.
 */
export function versionOf(draft: { modifiedAt?: unknown } | null | undefined): string {
    const stored = draft?.modifiedAt;
    const at = typeof stored === 'object' ? toMoment(stored as MomentInput) : null;
    return at === null ? '' : String(at);
}

const REVIEW_BADGE: Record<ReviewState, { key: TranslationKey; tone: string }> = {
    pending: { key: 'admin.schedule.badge.pending', tone: 'pending' },
    back: { key: 'admin.schedule.badge.back', tone: 'pending' },
    approved: { key: 'admin.schedule.badge.approved', tone: 'is-info' },
    held: { key: 'admin.schedule.badge.held', tone: 'inactive' },
    failed: { key: 'admin.schedule.badge.held', tone: 'inactive' },
};

/** The list's badge for an entry that stands somewhere in between; null for any other. */
export function reviewBadge(draft: { review?: unknown } | null | undefined): { key: TranslationKey; tone: string } | null {
    const review = reviewOf(draft);
    return review && REVIEW_BADGE[review.state];
}

/** Why an entry was not approved, as the server names it. */
const REASONS = ['gone', 'held', 'changed', 'unfinished', 'sensitive', 'publishing', 'no_time', 'past', 'too_far', 'no_such_time', 'not-a-publisher'] as const;

export function reasonKey(why: string | undefined): TranslationKey {
    const known = REASONS.find((reason) => reason === why);
    return known ? (`admin.schedule.why.${known.replace(/-/g, '_')}` as TranslationKey) : 'admin.schedule.why.unknown';
}
