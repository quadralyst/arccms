/**
 * Where the pricing page's buttons lead (docs/app/payments.html#pricing-page). Arc CMS ships
 * this empty, opening the checkout from the page itself, and never edits it again. When the
 * app sells from a page of its own, such as one where the buyer first picks who the plan is
 * for, name it here: the page gets `?product=<id>`.
 *
 *   export const CUSTOM_PRICING: PricingChoices = { buyAt: '/my-app/buy' };
 */
import type { PricingChoices } from '../app/pages/pricing/pricing-choices';

export const CUSTOM_PRICING: PricingChoices = {};
