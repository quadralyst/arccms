/** What an app may choose about the pricing page, in src/custom/pricing.ts. */
export interface PricingChoices {
    /**
     * The app's own page to buy on, a path on this site. The pricing page's buttons go there
     * with `?product=<Products document id>`, signed in or not: that page asks for a sign-in
     * itself when it needs one. Without it, the buttons open the checkout.
     */
    buyAt?: string;
}

/** The app's page when it is a path on this site, else null. */
export function buyPage(choices: PricingChoices): string | null {
    const path = choices.buyAt;
    return typeof path === 'string' && /^\/(?![/\\])/.test(path) ? path : null;
}
