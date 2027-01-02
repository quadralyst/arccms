/**
 * What an AI assistant writes (functions/src/mcp/content/text.ts), opened and saved in the
 * editor: nothing may go missing, so a person's first save never loses a part of it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Editor } from '@tiptap/core';
import { REPEATER_SCHEMAS } from '../../models/repeater.model';
import { ROWS } from '../../../../functions/src/mcp/content/fields';
import { lostInMarkdown, markdownToHtml, strangers, withTakeaways } from '../../../../functions/src/mcp/content/text';
import { editorExtensions } from './editor-extensions';

const MARKDOWN = `# A title by mistake

The opening *paragraph* with **bold**, ~~struck~~, \`code\`, a [link](https://example.com/a "Title"), one [on this site](/articles/one), one [to a part](#part) and a [mail](mailto:a@example.com).

## Is this a question?

- One
- Two
  1. Inner
  2. Inner two

5. Five
6. Six

> A quote

| Plant | Month |
|---|:-:|
| Rose | **March** |

\`\`\`js
const a = 1 < 2;
\`\`\`

![A rose](https://storage.example.com/rose.jpg)

### Below

---

Last line.`;

describe('an assistant\'s text in the editor', () => {
    let editor: Editor;
    beforeEach(() => TestBed.configureTestingModule({}));
    afterEach(() => editor?.destroy());
    const saved = (content: string): Document => {
        editor = new Editor({ element: document.createElement('div'), extensions: editorExtensions({ injector: TestBed.inject(Injector), translate: (key) => key }), content });
        return new DOMParser().parseFromString(editor.getHTML(), 'text/html');
    };
    /** Tags in order with what matters of each, apart from the column widths the editor adds to a table. */
    const shape = (doc: Document) => [...doc.body.querySelectorAll('*')].filter((one) => !['COLGROUP', 'COL'].includes(one.tagName))
        .map((one) => [one.tagName, ...['href', 'src', 'alt', 'start', 'data-arc-block'].map((name) => one.getAttribute(name))].join('|'));
    const textOf = (doc: Document) => (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();

    it('keeps every word, tag, link and picture', () => {
        const html = withTakeaways(markdownToHtml(MARKDOWN), ['First & foremost', 'Second']);
        const before = new DOMParser().parseFromString(html, 'text/html');
        const after = saved(html);
        expect(textOf(after)).toBe(textOf(before));
        expect(shape(after)).toEqual(shape(before));
    });

    it('may be written anew once the editor has saved it: what the editor adds is not a loss', () => {
        const html = markdownToHtml(MARKDOWN);
        saved(html);
        expect(lostInMarkdown(html)).toEqual([]);
        expect(lostInMarkdown(editor.getHTML())).toEqual([]);
    });

    it('lets through nothing that runs, whoever wrote the HTML', () => {
        const bad = ['<p onmouseover="x()">a</p>', '<a href="javascript:x()">a</a>', '<a href="data:text/html,x">a</a>', '<a href="//evil.test">a</a>', '<iframe src="https://evil.test"></iframe>', '<style>*{}</style>', '<p style="position:fixed">a</p>', '<svg onload="x()"></svg>', '<form></form>', '<img src="/x" onerror="x()">'];
        for (const html of bad) expect(strangers(html), html).not.toEqual([]);
        for (const html of bad) expect(strangers(html, html), html).toEqual([]);
    });
});

describe('repeating fields, as an assistant fills them', () => {
    it('have the rows, limits and needs of the editor', () => {
        const LOCATIONS = ['maplocation'];
        expect(Object.keys(ROWS).sort()).toEqual(Object.keys(REPEATER_SCHEMAS).filter((type) => !LOCATIONS.includes(type)).sort());
        for (const [type, { texts, needs, empty, heading }] of Object.entries(ROWS)) {
            const { subFields, heading: title } = REPEATER_SCHEMAS[type] as any;
            const written = subFields.filter((one: any) => one.type === 'text' || one.type === 'textarea');
            expect(texts, type).toEqual(Object.fromEntries(written.map((one: any) => [one.key, one.maxLength])));
            expect(needs, type).toEqual(written.filter((one: any) => one.required).map((one: any) => one.key));
            const media = subFields.find((one: any) => one.type === 'media');
            expect(Object.keys(empty).sort(), type).toEqual([media?.key, media?.iconKey, media?.videoKey].filter(Boolean).sort());
            expect(!!heading, type).toBe(!!title);
        }
    });
});
