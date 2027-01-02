/**
 * The text an assistant writes (specs/mcp-server-spec.md, MC-D15 to MC-D17): Markdown in,
 * the HTML the editor itself would store out. Raw HTML in the Markdown is shown as text, and
 * whatever comes out is held to a short list of tags and attributes, which
 * src/shared/components/tiptap-editor/assistant-text.spec.ts checks against the editor.
 *
 * A change to a stored text is never cleaned, which could take out something a person put
 * there. It is refused when it adds anything the list does not have.
 */
import { Marked } from 'marked';
import { loadHtml } from '../../shared/lazy-cheerio.js';
import { McpRefusal } from '../types.js';

type Dom = ReturnType<typeof loadHtml>;

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const marked = new Marked({ gfm: true, async: false, renderer: { html: (token) => ('block' in token && token.block ? `<p>${escapeText(token.text.trim())}</p>` : escapeText(token.text)) } });

const parse = (html: string): Dom => loadHtml(`<body>${html}</body>`, { xmlMode: false });
const written = ($: Dom): string => ($('body').html() ?? '').trim();

const LINK = /^(?:https?:\/\/|mailto:|tel:|\/(?!\/)|#)/i;
const PICTURE = /^https?:\/\//i;
const NUMBER = /^\d{1,4}$/;
const any = () => true;
const is = (wanted: RegExp) => (value: string) => wanted.test(value.trim());

/** The tags an assistant may add, each with its attributes and what they may hold. */
const ALLOWED: Record<string, Record<string, (value: string) => boolean>> = {
    ...Object.fromEntries(['p', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 's', 'u', 'sub', 'sup', 'mark', 'blockquote', 'pre', 'ul', 'li', 'hr', 'br', 'table', 'tbody', 'tr'].map((tag) => [tag, {}])),
    ol: { start: is(NUMBER) },
    code: { class: is(/^language-[\w+#-]{1,30}$/) },
    a: { href: is(LINK), title: any, target: is(/^_(?:blank|self)$/), rel: any },
    img: { src: is(PICTURE), alt: any, title: any },
    th: { colspan: is(NUMBER), rowspan: is(NUMBER) },
    td: { colspan: is(NUMBER), rowspan: is(NUMBER) },
    section: { 'data-arc-block': is(/^(?:takeaways|howto|definition)$/), class: is(/^arc-block$/) },
};

/** Every tag and every attribute with its value, each as one text. */
function parts(html: string): { tag: string; name?: string; value?: string }[] {
    const $ = parse(html);
    // `html` and `body` are found too: written inside a text, their attributes land on the page's own.
    return [...$('html, body').toArray().filter((one) => Object.keys((one as unknown as { attribs: object }).attribs).length), ...$('body').find('*').toArray()].flatMap((element) => {
        const { tagName: tag, attribs } = element as unknown as { tagName: string; attribs: Record<string, string> };
        return [{ tag }, ...Object.entries(attribs).map(([name, value]) => ({ tag, name, value }))];
    });
}
const keyOf = (part: { tag: string; name?: string; value?: string }): string => JSON.stringify([part.tag, part.name ?? '', part.value ?? '']);

/** What a text holds that an assistant may not add, in words. What was in `stored` already may stay. */
export function strangers(html: string, stored = ''): string[] {
    const known = new Set(parts(stored).map(keyOf));
    const found = parts(html).filter((part) => !known.has(keyOf(part))).flatMap((part) => {
        const tag = ALLOWED[part.tag];
        if (!tag) return [`<${part.tag}>`];
        if (part.name === undefined) return [];
        return tag[part.name]?.(part.value ?? '') ? [] : [`${part.name}="${(part.value ?? '').slice(0, 60)}" on <${part.tag}>`];
    });
    return [...new Set(found)];
}

function refuseStrangers(html: string, stored = ''): string {
    const found = strangers(html, stored);
    if (found.length) throw new McpRefusal(`The text may not hold ${found.slice(0, 5).join(', ')}. Use headings, paragraphs, lists, tables, quotes, code, links to web addresses and pictures from find_images.`);
    return html;
}

/** Loose text in a list item or a table cell goes in a paragraph, as the editor stores it. */
function wrapText($: Dom): void {
    const BLOCKS = new Set(['p', 'ul', 'ol', 'pre', 'blockquote', 'table', 'hr', 'img', 'h2', 'h3', 'h4', 'h5', 'h6']);
    $('li, th, td').each((_, cell) => {
        let open: ReturnType<Dom> | null = null;
        for (const node of $(cell).contents().toArray()) {
            const block = node.type === 'tag' && BLOCKS.has((node as unknown as { tagName: string }).tagName);
            if (block) { open = null; continue; }
            if (!open) {
                if (node.type === 'text' && !$(node).text().trim()) { $(node).remove(); continue; }
                open = $('<p></p>').insertBefore(node);
            }
            open.append(node);
        }
        if (!$(cell).children().length) $(cell).append('<p></p>');
    });
}

/** Markdown as the editor would store it. */
export function markdownToHtml(markdown: string): string {
    const $ = parse(marked.parse(markdown.replace(/\r\n?/g, '\n')) as string);
    // The entry's title is the page's one h1.
    $('h1').each((_, heading) => void $(heading).replaceWith($('<h2></h2>').append($(heading).contents())));
    $('del').each((_, struck) => void $(struck).replaceWith($('<s></s>').append($(struck).contents())));
    $('input').remove();
    $('thead').each((_, head) => void $(head).replaceWith($('<tbody></tbody>').append($(head).contents())));
    $('table').each((_, table) => {
        const [first, ...rest] = $(table).children('tbody').toArray();
        for (const body of rest) { $(first).append($(body).contents()); $(body).remove(); }
    });
    $('th, td').removeAttr('align');
    // A picture is a block of its own in the editor.
    $('p img').each((_, picture) => {
        const paragraph = $(picture).closest('p');
        paragraph.after($(picture));
        if (!paragraph.text().trim() && !paragraph.children().length) paragraph.remove();
    });
    wrapText($);
    $('table, tbody, tr, ul, ol, blockquote').contents().filter((_, node) => node.type === 'text' && !$(node).text().trim()).remove();
    const html = written($).replace(/>\n+</g, '><');
    return refuseStrangers(html);
}

const TAKEAWAYS = 'section[data-arc-block="takeaways"]';

/** Key takeaways in a body: in place of the ones it has, else after the opening paragraph, so the page still opens with the answer. An empty list takes them out. */
export function withTakeaways(html: string, points: readonly string[], heading = 'Key takeaways'): string {
    const $ = parse(html);
    const items = points.map((point) => `<li><p>${escapeText(point.trim())}</p></li>`).join('');
    const block = points.length ? `<section data-arc-block="takeaways" class="arc-block"><h3>${escapeText(heading)}</h3><ul>${items}</ul></section>` : '';
    const now = $(TAKEAWAYS).first();
    if (now.length) now.replaceWith(block);
    else {
        const opening = $('body').children('p').first();
        if (opening.length) opening.after(block);
        else $('body').prepend(block);
    }
    return written($);
}

/** The takeaways section a body has, as stored, or ''. */
export function takeawaysOf(html: string): string {
    const $ = parse(html);
    const section = $(TAKEAWAYS).first();
    return section.length ? $.html(section) : '';
}

/** Puts a stored takeaways section into a new body, after its opening paragraph. */
export function keepTakeaways(html: string, section: string): string {
    if (!section) return html;
    const $ = parse(html);
    const opening = $('body').children('p').first();
    if (opening.length) opening.after(section);
    else $('body').prepend(section);
    return written($);
}

/** What a stored text holds that Markdown cannot say, in words: writing it anew would lose it (MC-D16). */
export function lostInMarkdown(html: string): string[] {
    const $ = parse(html);
    const has = (selector: string) => $('body').find(selector).length > 0;
    const styled = $('body').find('[style]').toArray().some((element) => !['table', 'colgroup', 'col', 'tr', 'th', 'td'].includes((element as unknown as { tagName: string }).tagName));
    const lost = [
        has('iframe, video, audio') ? 'a video' : '',
        has('a[class*="arc-file"]') ? 'a file card' : '',
        has('[data-arc-place]') ? 'a field placed in the text' : '',
        has('img[width], img[height], img[style], img[class]') ? 'a picture with its own size or place' : '',
        has('section[data-arc-block="howto"], section[data-arc-block="definition"]') ? 'a how-to or definition block' : '',
        styled || has('mark, u, sub, sup') ? 'coloured, aligned or underlined text' : '',
        has('ul[data-type="taskList"]') ? 'a task list' : '',
    ].filter(Boolean);
    if (lost.length) return lost;
    const own = strangers(html).filter((found) => !/^(?:class|style|colspan|rowspan|data-type|data-checked)=|^<(?:colgroup|col|thead|h1)>$| on <(?:a|table|colgroup|col|th|td|tr)>$/.test(found));
    return own.length ? ['formatting of its own'] : [];
}

const AROUND = ['main', 'article', 'section', 'div'];

/**
 * Whether a text stands by itself: every tag, comment and quote it opens it closes, and it
 * closes nothing it did not open. One left open would take in whatever follows on the page,
 * and could turn that into something this check never saw.
 */
export function isWhole(html: string): boolean {
    const $ = parse(`${AROUND.map((tag) => `<${tag}>`).join('')}${html}${[...AROUND].reverse().map((tag) => `</${tag}>`).join('')}<span data-after></span>`);
    const only = (selector: string, count: number) => $(selector).contents().length === count;
    return only('body', 2) && $('body > main + span[data-after]').length === 1 && only('body > main', 1) && only('body > main > article', 1)
        && only('body > main > article > section', 1) && $('body > main > article > section > div').length === 1;
}

/** One change to a stored text: `find`, which it holds exactly once, becomes `replace`. */
export interface TextEdit {
    find: string;
    replace: string;
}

/** Makes the changes in order. Nothing that was in the text is touched but what was found. */
export function applyEdits(html: string, edits: readonly TextEdit[]): string {
    let text = html;
    edits.forEach(({ find, replace }, index) => {
        const at = edits.length > 1 ? `Edit ${index + 1}: the` : 'The';
        const first = text.indexOf(find);
        if (first < 0) throw new McpRefusal(`${at} text to find is not in the body. Copy it from get_entry exactly, tags included.`);
        if (text.indexOf(find, first + 1) >= 0) throw new McpRefusal(`${at} text to find is in the body more than once. Include more of what is around it.`);
        text = text.slice(0, first) + replace + text.slice(first + find.length);
    });
    if (!isWhole(text)) throw new McpRefusal('With that change the body would have a tag that is not closed, or closed twice. Nothing was saved. Send whole elements, each with its end tag.');
    return refuseStrangers(text, html);
}

/** The pictures a text shows. */
export const picturesIn = (html: string): string[] => parts(html).filter(({ tag, name }) => tag === 'img' && name === 'src').map(({ value }) => value ?? '');
