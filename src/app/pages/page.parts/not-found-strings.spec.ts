import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NOT_FOUND_STRINGS, notFoundText } from './not-found-strings';

describe('not-found text on content pages', () => {
    it('is English when the site has no wording for the page\'s language', () => {
        expect(notFoundText({}, 'content_not_found_title')).toBe('We could not find this page');
        expect(notFoundText({ go_home: '  ' }, 'go_home')).toBe('Go Home');
    });

    it('is the site\'s wording when it has one, with the type filled in', () => {
        expect(notFoundText({ type_not_found_body: 'Den Typ "{{ type }}" gibt es nicht.' }, 'type_not_found_body', { type: 'news' }))
            .toBe('Den Typ "news" gibt es nicht.');
    });

    it('speaks to a visitor, never in the admin\'s words', () => {
        const hi = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/_site/strings/hi.json'), 'utf8')) as Record<string, string>;
        for (const key of Object.keys(NOT_FOUND_STRINGS) as (keyof typeof NOT_FOUND_STRINGS)[]) {
            expect(notFoundText({}, key, { type: 'news' }), key).not.toMatch(/content|type|news/i);
            expect(notFoundText(hi, key, { type: 'news' }), key).not.toMatch(/सामग्री|प्रकार|news/);
        }
    });

    it('is translated in the Hindi strings Arc CMS ships', () => {
        const hi = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/_site/strings/hi.json'), 'utf8'));
        expect(Object.keys(NOT_FOUND_STRINGS).filter((key) => !hi[key])).toEqual([]);
    });
});
