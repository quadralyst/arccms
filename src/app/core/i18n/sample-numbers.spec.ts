import { describe, expect, it } from 'vitest';
import en from '../../../assets/i18n/en.json';
import hi from '../../../assets/i18n/hi.json';

/** Every text whose key says it is a placeholder, as `path: text`. */
function placeholders(node: unknown, path = ''): string[] {
    if (typeof node === 'string') return path.includes('placeholder') ? [`${path}: ${node}`] : [];
    return Object.entries((node ?? {}) as Record<string, unknown>).flatMap(([key, value]) => placeholders(value, path ? `${path}.${key}` : key));
}

/** A number that could be someone's own confuses people: they take it for one already typed. */
describe('sample phone numbers', () => {
    it.each([['English', en], ['Hindi', hi]])('are all zeros in %s', (_name, texts) => {
        const all = placeholders(texts);
        expect(all.some((t) => t.includes('0000000000'))).toBe(true);
        expect(all.filter((t) => /\d{5} ?\d{5}/.test(t.replaceAll('0000000000', '')))).toEqual([]);
    });
});
