/**
 * Who an account may buy a plan for (docs/features/entitlements.html#member-plans).
 * Arc CMS ships this empty and never edits it again: until the app answers here, an account
 * can only buy a plan for itself.
 *
 *   export const PLAN_HOOKS: PlanHooks = {
 *       mayBuyFor: async ({ userId, planFor }) =>
 *           (await db.doc(`users/${userId}/children/${planFor}`).get()).exists,
 *   };
 */
import type { PlanHooks } from '../app-kit/index.js';

export const PLAN_HOOKS: PlanHooks = {};
