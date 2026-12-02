/**
 * Dark mode stays complete (docs/features/dark-mode.html, specs/usernames-terms-dark-spec.md):
 * core's stylesheets write each neutral colour (white, black, a grey) as
 * light-dark(light, dark), so a new screen cannot ship light-only; and src/dark-theme.css
 * keeps Angular Material's neutral dark colours in step with the installed version.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../..');
const SRC = join(ROOT, 'src');

/** Styles that are not dark mode's: the app's own, emails and their editors, the live site's look, previews. */
const EXCLUDED = [
    'src/custom/', 'admin-theme.css', 'dark-theme.css', 'vendor-styles', '.spec.', '/test/', 'email-block-editor', 'broadcast-email-editor',
    'email-template-editor', 'new-email-dialog', 'test-email', 'test-send-dialog', 'tiptap', 'html-code-editor', 'image-cropper',
    '/preview', 'email-composer', 'email-brand', 'email_composer', 'site-styles', 'site-look',
];
const SKIP_PROPS = new Set(['box-shadow', 'text-shadow', '-webkit-box-shadow', 'filter', 'backdrop-filter', '-webkit-tap-highlight-color', 'mask', '-webkit-mask']);
const COLOR = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*[\d.]+\s*)?\)|(?<![\w-])(?:white|black)(?![\w-])/g;

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : [path];
    });
}

/** The CSS of a file: all of a stylesheet, a component's `styles`. */
function cssOf(path: string): string {
    const text = readFileSync(path, 'utf8');
    if (!path.endsWith('.ts')) return text;
    return [...text.matchAll(/styles\s*:\s*\[?\s*`([\s\S]*?)`/g)].map((m) => m[1]).join('\n');
}

/** Red, green, blue and alpha of a colour literal. */
function parse(c: string): [number, number, number, number] {
    const v = c.toLowerCase();
    if (v === 'white') return [255, 255, 255, 1];
    if (v === 'black') return [0, 0, 0, 1];
    if (v.startsWith('#')) {
        let h = v.slice(1);
        if (h.length <= 4) h = [...h].map((x) => x + x).join('');
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
    }
    const n = (v.match(/[\d.]+/g) ?? []).map(Number);
    return [n[0], n[1], n[2], n[3] ?? 1];
}

/**
 * An opaque white, black or grey that dark mode must turn around. White text stays (it
 * sits on a colour, a button or a badge), and so does a near-black background.
 */
function lightNeutral(c: string, prop: string): boolean {
    const [r, g, b, a] = parse(c);
    if (a < 0.999 || Math.max(r, g, b) - Math.min(r, g, b) >= 24) return false;
    const l = (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
    if (['color', 'fill', 'stroke', 'caret-color'].includes(prop) && l > 0.9) return false;
    if (prop.startsWith('background') && l < 0.15) return false;
    return true;
}

/** The value with every light-dark(...) taken out. */
function outsideLightDark(value: string): string {
    let out = '';
    let i = 0;
    while (i < value.length) {
        const at = value.indexOf('light-dark(', i);
        if (at === -1) return out + value.slice(i);
        out += value.slice(i, at);
        let depth = 0;
        let j = at + 'light-dark'.length;
        for (; j < value.length; j++) {
            if (value[j] === '(') depth++;
            else if (value[j] === ')' && --depth === 0) break;
        }
        i = j + 1;
    }
    return out;
}

describe('dark mode', () => {
    it('core writes every light neutral colour with light-dark()', () => {
        const found: string[] = [];
        for (const path of files(SRC).filter((p) => /\.(css|scss|ts)$/.test(p))) {
            const rel = relative(ROOT, path).split('\\').join('/');
            if (EXCLUDED.some((part) => rel.includes(part))) continue;
            for (const m of cssOf(path).matchAll(/(?<=^|[\s;{(])(--[\w-]+|[a-zA-Z-]+)\s*:\s*([^;{}]+)/gm)) {
                const prop = m[1].toLowerCase();
                const value = m[2];
                if (SKIP_PROPS.has(prop) || prop.startsWith('$')) continue;
                if (prop.startsWith('--') && !/colou?r|bg|background|border|text|muted|surface/.test(prop)) continue;
                if (/^\s*(hover|focus|active|not|first|last|nth|before|after|checked|disabled|root|host|is|where|has|visited|placeholder|focus-visible|focus-within|empty|invalid|valid|deep)\b/.test(value)) continue;
                // The app's branded panels (--arc-member-*, --arc-admin-*) look the same in both modes, and Bootstrap's
                // variables (--bs-*) turn dark by themselves: their fallbacks stay plain.
                const rest = outsideLightDark(value).replace(/var\(--(arc-member|arc-admin|bs)-[a-z-]+,\s*(#[0-9a-f]{3,8}|white|black)\)/gi, '').replace(/url\([^)]*\)/g, '').replace(/'[^']*'|"[^"]*"/g, '');
                for (const c of rest.match(COLOR) ?? []) if (lightNeutral(c, prop)) found.push(`${rel}: ${prop}: ${value.trim()}`);
            }
        }
        expect(found, 'write these as light-dark(light, dark): docs/features/dark-mode.html').toEqual([]);
    });

    it("uses none of Bootstrap's fixed colours, which stay the same in dark mode", () => {
        // --bs-dark stayed near black on a dark page: the sign-in page's Change email went unseen.
        const found: string[] = [];
        for (const path of files(SRC).filter((p) => /\.(css|scss|ts)$/.test(p))) {
            const rel = relative(ROOT, path).split('\\').join('/');
            if (EXCLUDED.some((part) => rel.includes(part)) || rel.endsWith('.spec.ts')) continue;
            for (const m of cssOf(path).matchAll(/var\(--bs-(dark|light|black|white)(?:-rgb)?\)/g)) found.push(`${rel}: ${m[0]}`);
        }
        expect(found, 'use light-dark() or a Bootstrap variable that turns dark, such as --bs-body-color').toEqual([]);
    });

    it("keeps Angular Material's neutral dark colours in step with the installed version", () => {
        const tokens = (file: string) => {
            const css = readFileSync(join(ROOT, 'node_modules/@angular/material/prebuilt-themes', file), 'utf8');
            const out = new Map<string, string>();
            for (const block of css.matchAll(/html \{([^}]*)\}/g)) for (const m of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
            return out;
        };
        const light = tokens('indigo-pink.css');
        const dark = tokens('pink-bluegrey.css');
        const palette = /#3f51b5|#ff4081|#e91e63|#607d8b|63, 81, 181|255, 64, 129|233, 30, 99|96, 125, 139/i;
        const wanted = [...dark].filter(([k, v]) => light.get(k) !== v && !palette.test(light.get(k) ?? '') && !palette.test(v)).map(([k, v]) => `${k}: ${v};`);
        const css = readFileSync(join(SRC, 'dark-theme.css'), 'utf8');
        const block = css.match(/html\[data-arc-theme="dark"\] \{([^}]*)\}/)?.[1] ?? '';
        const have = [...block.matchAll(/(--[\w-]+:[^;]+;)/g)].map((m) => m[1].trim());
        expect(have).toEqual(wanted);
    });
});
