/**
 * The site's time zone for an app's own functions (docs/app/clock-and-zones.html#site-zone):
 * the zone an admin set on Settings, Languages, read the way core's publish functions and
 * scheduled tasks read it.
 */
import { getLocalizationSettings } from '../shared/site-settings.js';
import { siteTimeZone as zoneOf } from '../shared/time-zone.js';

/**
 * The site zone, an IANA name such as `Europe/Zurich`, or `UTC` when none is set or it
 * cannot be read. Kept for 5 minutes per instance, like the rest of the site's settings.
 * Never throws.
 */
export async function siteTimeZone(): Promise<string> {
    return zoneOf(await getLocalizationSettings());
}
