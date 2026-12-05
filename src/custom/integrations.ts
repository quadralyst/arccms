/**
 * The app's own third-party keys (app keys): each service the app calls, with the
 * fields an admin fills in on Settings > Integrations. Cloud Functions read them with
 * appKey() from the app kit, at call time, so a new key needs no deploy. How, with an
 * example: docs/app/app-keys.html. Arc CMS ships this empty and never edits it again.
 */
import type { AppIntegration } from '../app/core/settings/app-integrations';

export const CUSTOM_INTEGRATIONS: readonly AppIntegration[] = [];
