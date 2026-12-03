import { describe, expect, it } from 'vitest';
import { emailLink, notificationsPage } from '../email-core/emailLinks.js';

const BASE = 'https://site.example.com/';

describe('emailLink', () => {
  it('joins a path to the base, keeping its query and fragment, with one slash', () => {
    expect(emailLink('/admin/users', BASE)).toBe('https://site.example.com/admin/users');
    expect(emailLink('/a/b?c=1#d', 'https://site.example.com/shop/')).toBe('https://site.example.com/shop/a/b?c=1#d');
  });

  it('keeps a full address exactly as written', () => {
    for (const link of ['https://x.example.com/p', 'http://localhost:4200/a', 'mailto:help@example.com', 'tel:+15550100']) {
      expect(emailLink(link, BASE, '/notifications')).toBe(link);
    }
  });

  it('gives the fallback for an empty, unsafe or unreadable link', () => {
    for (const link of [undefined, null, '', '   ', 'javascript:alert(1)', 'data:text/html,x', 'admin/users', '//evil.example.com/x', 42]) {
      expect(emailLink(link, BASE, '/notifications'), String(link)).toBe('https://site.example.com/notifications');
    }
  });

  it('is empty when nothing can be made a full address', () => {
    expect(emailLink('', BASE)).toBe('');
    expect(emailLink('/admin/users', '/')).toBe('');
    expect(emailLink('', '/', '/notifications')).toBe('');
    expect(emailLink('https://x.example.com/p', '/')).toBe('https://x.example.com/p');
  });
});

describe('notificationsPage', () => {
  it('is the admin list for an admin and the member list for anyone else', () => {
    expect(notificationsPage('admin')).toBe('/admin/notifications');
    expect(notificationsPage('user')).toBe('/notifications');
    expect(notificationsPage(undefined)).toBe('/notifications');
  });
});
