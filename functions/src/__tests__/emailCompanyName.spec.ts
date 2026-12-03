/**
 * ##COMPANY_NAME## falls back to the site's name (Settings, About, then the site
 * settings) when Settings, Email has no company name, so a footer never reads
 * "© 2026 . All rights reserved."; and ##CODE_FOR## says what a code is for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const site = vi.hoisted(() => ({ name: 'Green Valley Clinic', reads: 0 }));

vi.mock('firebase-functions/v2/https', () => ({ onCall: vi.fn((_opts, handler) => handler) }));
vi.mock('../init', () => ({ db: { collection: vi.fn().mockReturnThis(), doc: vi.fn().mockReturnThis(), get: vi.fn() } }));
vi.mock('../shared/site-settings', async (actual) => ({
    ...(await actual<typeof import('../shared/site-settings.js')>()),
    getSiteConfig: vi.fn(async () => {
        site.reads += 1;
        return { siteName: site.name, baseUrl: 'https://example.com', cssUrls: [] };
    }),
}));

const { processEmailTemplate } = await import('../mail-config/mailConfig.js');
const { DEFAULT_TEMPLATES } = await import('../email-core/defaultTemplates.js');

const log = (template: string, extra: Record<string, unknown> = {}) =>
    ({ toEmail: 'asha@example.com', toName: 'Asha', subject: 'Hello', template, ...extra }) as never;

describe('##COMPANY_NAME## in an email', () => {
    beforeEach(() => {
        site.reads = 0;
        site.name = 'Green Valley Clinic';
    });

    it('is the company name from Settings, Email, with no read of the site', async () => {
        const result = await processEmailTemplate(log('<p>© 2026 ##COMPANY_NAME##. All rights reserved.</p>'), { companyName: 'Acme Ltd' } as never);
        expect(result.template).toContain('© 2026 Acme Ltd. All rights reserved.');
        expect(site.reads).toBe(0);
    });

    it("falls back to the site's name when Settings, Email has none", async () => {
        for (const settings of [undefined, { companyName: '' }, { companyName: '   ' }]) {
            const result = await processEmailTemplate(log('<p>© 2026 ##COMPANY_NAME##. All rights reserved.</p>'), settings as never);
            expect(result.template).toContain('© 2026 Green Valley Clinic. All rights reserved.');
        }
    });

    it('reads the site only for an email that uses the tag', async () => {
        await processEmailTemplate(log('<p>Your code is ##OTP##</p>', { otp: '123456' }), { companyName: '' } as never);
        expect(site.reads).toBe(0);
    });

    it("names the site in the footer of Arc CMS's own templates", async () => {
        const code = DEFAULT_TEMPLATES.find((t) => t.type === 'signup_otp_email')!;
        const result = await processEmailTemplate(log(code.body, { otp: '123456' }), {} as never);
        expect(result.template).toMatch(/© \d{4} Green Valley Clinic\. All rights reserved\./);
        expect(result.template).not.toMatch(/© \d{4} \./);
    });
});

describe('##CODE_FOR## in the code email (fresh_code_email)', () => {
    const fresh = DEFAULT_TEMPLATES.find((t) => t.type === 'fresh_code_email')!;

    it('says what the code is for, in the subject and the body', async () => {
        const result = await processEmailTemplate(log(fresh.body, { subject: fresh.subject, otp: '123456', codeFor: 'delete your account' }), { companyName: 'Acme' } as never);
        expect(result.subject).toBe('Your code to delete your account');
        expect(result.template).toContain('Use this code to delete your account. It is valid for 10 minutes.');
        expect(result.template).not.toContain('Verify your email');
    });

    it('says "confirm it\'s you" for a purpose nobody worded', async () => {
        const result = await processEmailTemplate(log(fresh.body, { subject: fresh.subject, otp: '123456' }), { companyName: 'Acme' } as never);
        expect(result.subject).toBe("Your code to confirm it's you");
        expect(result.template).toContain('Use this code to confirm it');
    });
});
