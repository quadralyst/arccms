# Free plans

**Status: agreed by Gunjan (2026-12-30) and built on `dev`.** How it works today is in `docs/features/entitlements.html#free-plans`; this paper holds the decisions.

## The problem

An admin could not give anyone a plan without a payment. Writing the plan fields by hand gave a plan that never ended (the daily check skipped a plan with no subscription), blocked the person from buying, and could not be told apart from a paid one.

## Agreed

| Rule | Value |
|---|---|
| End date | Always, at most 2 years ahead (`MAX_FREE_YEARS`). An admin can extend, shorten or end it |
| Who gets it | The account itself or someone it looks after, with a tick for each, so one step covers several |
| End date in the form | Filled in from the plan: monthly one month, yearly one year; editable before saving |
| What the person sees | That it is free, when it ends, and a history of what was given, changed and ended. Never the private note |
| A real payment | Always replaces it. Unused free days are not kept or added |
| Not in it | Many accounts at once, codes, people without an account |

## Decided while building

| Question | Answer | Why |
|---|---|---|
| Marker | `premiumFreePlan`, the id of its record, on the plan document | One field says "free", links to the history, and stays after the end so an app can tell what ended |
| Given over a subscription that renews, is past due, or is on hold | Refused until it is stopped | The subscription id would be gone from the record and the person charged with no way to stop it |
| Given over paid days left | Allowed once stopped, never ending before those days, then or by a later change | Nobody loses what they paid for |
| Given over a plan bought once, or over a free plan | Refused | The first has no end; the second is changed instead |
| Several people, one refused | Each is given apart; the answer names who was not and why | One refusal must not cost the others |
| Subscription payment dated before the gift, told after it | Gives no plan; the subscription is stopped and the admins are told to refund | It would otherwise be a late event winning over a newer decision |
| A lower-ranked product bought once that brings credits | Credits only, the free plan stays | A top-up is not a plan bought |
| End | The end of the day in the site's zone; closed by the next daily check, with no grace | The 3 days of grace are for a missed webhook, and there is none here |
| Status after the end | `expired`, never `cancelled` | An app may honour the days a payer who cancelled had left |
| Private note and which admin | A document of its own, `freePlanNotes`, admins only | A rule cannot hide one field of a document |
| The people an account looks after | `PLAN_HOOKS.peopleOf`, asked again on the server before a plan is given | Core does not know them |
| An app that sells only for those people | `PLAN_HOOKS.noOwnFreePlan`, the reason the account itself gets none; refused on the server too (`not-needed`), its row left out when it never had a plan | A plan on the account would open nothing there |
| Customers list | Someone with a free plan is not counted as a customer by `backfillContacts` | They bought nothing |

## Files

- Server: `functions/src/dodo-payments/freePlans.ts`, `freePlanDates.ts`, `adminFreePlans.ts`; changed `entitlements.ts`, `handlePaymentEvent.ts`, `createCheckoutSession.ts`, `scanExpiredEntitlements.ts`, `stopRenewal.ts`, `memberPlans.ts`.
- Admin: `src/app/pages/admin/users/(user-plans)`, `src/app/pages/admin/(free-plans)`.
- Member: `/account`, `/user/payments`, `src/app/pages/payments-ui/free-plan-history.component.ts`.
- Rules: `freePlans`, `freePlanNotes`. Indexes: two on the collection group `freePlans`.

## Left out

- The person is not emailed when a plan is given or about to end.
- A free plan can show as running for some hours after its last day, until the daily check.
