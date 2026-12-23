import { interpolate } from '../../core/i18n/interpolate';

/**
 * What a content page or a list page says when there is nothing to show. These are
 * pages of the published site, so their text is the site's (`/_site/strings/{lang}.json`,
 * in the page's own language), like the rest of the page around it. They speak to a visitor who
 * followed a wrong address: no word of the admin's, such as "content type". A site's own wording
 * for `type_not_found_body` may name the address's first part with `{{ type }}`.
 */
export const NOT_FOUND_STRINGS = {
    content_not_found_title: 'We could not find this page',
    content_not_found_body: 'It may have moved or been removed, or the address may have a mistake in it.',
    type_not_found_title: 'We could not find this page',
    type_not_found_body: 'It may have moved or been removed, or the address may have a mistake in it.',
    go_home: 'Go Home',
} as const;

export type NotFoundStringKey = keyof typeof NOT_FOUND_STRINGS;

/** The site's wording for a key in the page's language, else the English default. */
export function notFoundText(strings: Record<string, string>, key: NotFoundStringKey, params: Record<string, unknown> = {}): string {
    return interpolate(strings[key]?.trim() || NOT_FOUND_STRINGS[key], params);
}
