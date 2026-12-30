import { describe, it, expect } from 'vitest';
import { DEFAULT_EMAIL_SETTINGS, siteAddress, suggestedSender } from './email-setting.model';

describe('the site address links in emails open on', () => {
    it('is saved as a full https address with no slash at the end', () => {
        expect(siteAddress(' example.com/ ')).toBe('https://example.com');
        expect(siteAddress('https://Example.com')).toBe('https://example.com');
        expect(siteAddress('https://example.com/app/')).toBe('https://example.com/app');
        expect(siteAddress('localhost:5173')).toBe('https://localhost:5173');
        expect(siteAddress('http://localhost:5173/')).toBe('http://localhost:5173');
    });

    it('may be left empty', () => {
        expect(siteAddress('')).toBe('');
        expect(siteAddress('  ')).toBe('');
        expect(siteAddress(undefined)).toBe('');
    });

    it('refuses what would open nothing, or something else', () => {
        for (const wrong of ['http://example.com', 'my site', 'example', 'javascript:alert(1)', 'mailto:a@example.com', 'https://a:b@example.com', 'https://example.com/?x=1', 'https://example.com/#top']) {
            expect(siteAddress(wrong), wrong).toBeNull();
        }
    });
});

describe('the name emails come from', () => {
    const site = { name: 'Acme Studio', arc: false };
    const arc = { name: 'Arc CMS', arc: true };

    it('is not Arc CMS by default: an app is not', () => {
        expect(DEFAULT_EMAIL_SETTINGS.senderName).toBe('');
    });

    it('offers the site\'s own name for a blank field', () => {
        expect(suggestedSender('', site)).toBe('Acme Studio');
        expect(suggestedSender(undefined, site)).toBe('Acme Studio');
    });

    it('offers it for the old default too, on a site with a name of its own', () => {
        expect(suggestedSender('Arc CMS', site)).toBe('Acme Studio');
    });

    it('offers nothing beside a name someone chose', () => {
        expect(suggestedSender('Team Acme', site)).toBe('');
    });

    it('offers nothing on a site with no name of its own, or before the name is in', () => {
        expect(suggestedSender('', arc)).toBe('');
        expect(suggestedSender('Arc CMS', arc)).toBe('');
        expect(suggestedSender('', null)).toBe('');
    });
});
