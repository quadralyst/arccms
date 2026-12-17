import type { AppKeyStubs } from '../../../../core/settings/app-integrations';

/**
 * Unsplash Integration Configuration
 */
export interface IUnsplashConfig {
    accessKey: string;
    secretKey: string;
}

/**
 * The old Geolocation switch, from before visit details. Never written any more: the
 * place lookup is set on the Cookie notice page (Settings/site-usage.location), and the
 * admin area copies `geoEnabled` there once on an install that had it
 * (core/visit/location-lookup-copy.ts).
 */
export interface IGeoConfig {
    geoEnabled: boolean;
    geoApiProvider: 'ipapi' | 'ipinfo' | 'custom';
    geoApiKey: string;
    geoApiEndpoint: string;
}

/**
 * Integrations Settings Model
 * Stored in Firestore at Settings/integrations
 */
export interface IIntegrationsSettings {
    id?: string;
    unsplash: IUnsplashConfig;
    /** Old installs only: see IGeoConfig. */
    geo?: IGeoConfig;
    /**
     * What the page shows of the app's own keys (src/custom/integrations.ts,
     * docs/app/app-keys.html): a preview per field, never a secret. Written only by the
     * saveAppKeys callable; the values themselves are in AppKeys, out of every browser's reach.
     */
    app?: AppKeyStubs;
    createdAt?: Date;
    updatedAt?: Date;
}

/**
 * Default integrations settings values
 */
export const DEFAULT_INTEGRATIONS_SETTINGS: IIntegrationsSettings = {
    unsplash: {
        accessKey: '',
        secretKey: '',
    },
};
