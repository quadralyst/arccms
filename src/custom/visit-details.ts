/**
 * How much Arc CMS records about the visit behind a sign-up or a form join
 * (docs/features/visit-details.html#scope). Arc CMS ships this empty and never edits it
 * again. Empty means the admin chooses on Settings, Cookie notice, and the default is the
 * whole visit, as analytics consent allows.
 *
 * Each key set here is fixed, and the Cookie notice page shows it as set by the app:
 *
 *   export const CUSTOM_VISIT_DETAILS: CustomVisitDetails = {
 *       scope: 'support',                  // no tracking; device, time and place at sign-up only
 *       groups: ['device', 'time', 'place', 'app'],   // leave out 'connection'
 *       placePrecision: 'region',          // country and region, no city
 *   };
 *
 * A value Arc CMS does not know stops `npm run dev` and `npm run build`.
 */
import type { CustomVisitDetails } from '../app/core/visit/visit-scope';

export const CUSTOM_VISIT_DETAILS: CustomVisitDetails = {};
