/**
 * Fresh and new-device codes went as signup_otp_email before fresh_code_email existed.
 * An app that worded only signup_otp_email in its languages keeps those words for them,
 * rather than its members getting the English template after an update.
 */
import { describe, expect, it, vi } from 'vitest';

const words = vi.hoisted(() => ({ languages: {} as Record<string, unknown> }));
vi.mock('../custom/email-templates', () => ({
    APP_EMAIL_TEMPLATES: [],
    get ACCOUNT_EMAIL_LANGUAGES() { return words.languages; },
}));
vi.mock('../shared/site-settings', () => ({ getLocalizationSettings: vi.fn(async () => ({ defaultLanguage: 'en' })) }));
vi.mock('../email-core/emailLayout', () => ({
    readEmailBrand: vi.fn(async () => ({})),
    wrapInEmailLayout: vi.fn((body: string) => `<layout>${body}</layout>`),
}));

import { accountEmailInLanguage } from '../email-core/appEmailTemplates.js';

const de = (subject: string) => ({ subject, body: '<p>##OTP##</p>' });

describe('the code email in a member\'s language', () => {
    it('uses the app\'s signup_otp_email words for fresh_code_email when it words only that one', async () => {
        words.languages = { signup_otp_email: { de: de('Ihr Code') } };
        await expect(accountEmailInLanguage('fresh_code_email', 'de')).resolves.toMatchObject({ language: 'de', subject: 'Ihr Code' });
    });

    it('uses the app\'s fresh_code_email words once it has them', async () => {
        words.languages = { signup_otp_email: { de: de('Ihr Code') }, fresh_code_email: { de: de('Ihr Code für ##CODE_FOR##') } };
        await expect(accountEmailInLanguage('fresh_code_email', 'de')).resolves.toMatchObject({ subject: 'Ihr Code für ##CODE_FOR##' });
    });

    it('is the template in Settings for an app that words neither, and for other emails', async () => {
        words.languages = {};
        await expect(accountEmailInLanguage('fresh_code_email', 'de')).resolves.toBeNull();
        words.languages = { signup_otp_email: { de: de('Ihr Code') } };
        await expect(accountEmailInLanguage('password_reset_otp_email', 'de')).resolves.toBeNull();
    });
});
