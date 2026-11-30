/**
 * The first admin of a fresh install (claimFirstAdmin in syncUserRole.ts). Kept apart from
 * the role triggers so sign-up code can ask "does this site have an admin yet?" without
 * loading them.
 */
import { db } from '../init.js';

/** Sentinel written once, by `claimFirstAdmin`, when the first admin is created. Admin SDK only. */
export const FIRST_ADMIN_SENTINEL = { collection: '_system', doc: 'first_admin' } as const;

/**
 * Whether this site has, or once had, an admin: the `_system/first_admin` sentinel, or a
 * record with `role: 'admin'` (installs that predate the sentinel). The same test
 * claimFirstAdmin makes, outside its transaction.
 */
export async function siteHasAdmin(): Promise<boolean> {
    const [sentinel, admins] = await Promise.all([
        db.collection(FIRST_ADMIN_SENTINEL.collection).doc(FIRST_ADMIN_SENTINEL.doc).get(),
        db.collection('users').where('role', '==', 'admin').limit(1).get(),
    ]);
    return sentinel.exists || !admins.empty;
}
