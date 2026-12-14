/**
 * docs/app/app-kit.html#from-core-files: an app's unit test that mocks the site settings
 * module, as tests did when apps read the zone from core files, still sets the zone the
 * kit's siteTimeZone() answers. Only getLocalizationSettings is on the mock, as in such a
 * test, and the whole kit still loads.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../init.js', () => ({ db: {}, owner: {}, storage: {} }));
vi.mock('../shared/site-settings.js', () => ({ getLocalizationSettings: async () => ({ timeZone: 'America/New_York' }) }));

import { siteTimeZone } from '../app-kit/index.js';

describe('siteTimeZone with the site settings mocked', () => {
    it('answers the mocked zone', async () => {
        await expect(siteTimeZone()).resolves.toBe('America/New_York');
    });
});
