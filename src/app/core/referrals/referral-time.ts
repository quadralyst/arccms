/** A time as Firestore gives it, or as a copy of it kept elsewhere has it. */
export type FirebaseTime = { toDate(): Date } | { seconds: number } | Date | null | undefined;

export function toDate(value: FirebaseTime): Date | null {
    if (!value) return null;
    if (value instanceof Date) return value;
    if ('toDate' in value && typeof value.toDate === 'function') return value.toDate();
    return 'seconds' in value && typeof value.seconds === 'number' ? new Date(value.seconds * 1000) : null;
}
