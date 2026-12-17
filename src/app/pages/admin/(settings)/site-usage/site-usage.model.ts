/**
 * Site Usage Settings Model
 * Configuration for GDPR-compliant site usage banners
 */

import { GRADIENT_PRESETS, IGradientPreset } from '../message/global-message.model';
import { PLACE_PRECISIONS, type PlacePrecision, type SupportGroup, type VisitScope } from '../../../../../shared/utils/visit-details';

// Re-export gradient presets for use in site usage
export { GRADIENT_PRESETS };
export type { IGradientPreset };

/**
 * Get gradient by ID helper function
 */
export function getGradientById(id: string): IGradientPreset {
    return GRADIENT_PRESETS.find((g) => g.id === id) || GRADIENT_PRESETS[0];
}

/** The keyless services that give an approximate place from the visitor's IP address. */
export type LocationProvider = 'ipapi' | 'ipinfo';

/**
 * Looking up the visitor's country and city for visit details (specs/visit-details-spec.md,
 * VD-D5). Kept on this public document so published pages and signed-out visitors can read it.
 */
export interface ILocationLookup {
    /** Look up the place at all. */
    on: boolean;
    provider: LocationProvider;
    /** Also for visitors who have not allowed visit details: each site decides (VD-D19). */
    withoutConsent: boolean;
    /** How exact the place is kept; missing is the city (docs/features/visit-details.html#scope). */
    precision?: PlacePrecision;
}

/** New installs look up the place, only with consent. */
export const DEFAULT_LOCATION_LOOKUP: ILocationLookup = { on: true, provider: 'ipapi', withoutConsent: false };

/** What a stored value means: missing or broken is off (an old install until an admin opens the admin area). */
export function readLocationLookup(value: unknown): ILocationLookup {
    if (!value || typeof value !== 'object') return { on: false, provider: 'ipapi', withoutConsent: false };
    const v = value as Partial<ILocationLookup>;
    return {
        on: v.on === true,
        provider: v.provider === 'ipinfo' ? 'ipinfo' : 'ipapi',
        withoutConsent: v.withoutConsent === true,
        // Only once chosen, so a site that never chose saves the setting as before.
        ...(PLACE_PRECISIONS.includes(v.precision as PlacePrecision) ? { precision: v.precision } : {}),
    };
}

/**
 * Site Usage Settings Interface
 */
export interface ISiteUsageSettings {
    id?: string;
    /** Whether the site usage banner is enabled */
    isEnabled: boolean;
    /** Main consent message text */
    bannerText: string;
    /** Accept button text */
    acceptButtonText: string;
    /** Reject button text */
    rejectButtonText: string;
    /** Link to privacy/cookie policy page */
    privacyPolicyLink: string;
    /** Selected gradient preset ID */
    gradientId: string;
    /** Looking up the visitor's place; missing on installs from before visit details. */
    location?: ILocationLookup;
    /** How much visit details record; missing is 'consent', today's (docs/features/visit-details.html#scope). */
    visitScope?: VisitScope;
    /** The support groups kept in the support scope; missing is every group. */
    visitGroups?: SupportGroup[];
    /** Timestamp when settings were created */
    createdAt?: Date;
    /** Timestamp when settings were last updated */
    updatedAt?: Date;
}

/**
 * Default site usage settings
 */
export const DEFAULT_SITE_USAGE_SETTINGS: ISiteUsageSettings = {
    isEnabled: false,
    bannerText: 'We use cookies to enhance your browsing experience and analyze site traffic. By clicking "Accept All", you consent to our use of cookies.',
    acceptButtonText: 'Accept All',
    rejectButtonText: 'Reject All',
    privacyPolicyLink: '/p/cookie-policy',
    gradientId: 'info-blue',
};

/**
 * LocalStorage key for storing user consent choice
 */
export const SITE_USAGE_STORAGE_KEY = 'arc_site_usage';

/**
 * Possible consent states
 */
export type SiteUsageState = 'pending' | 'accepted' | 'rejected';
