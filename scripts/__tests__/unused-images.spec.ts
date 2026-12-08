/**
 * Every image Arc CMS ships is used by something. Unused pictures used to pile up
 * in public/assets/images (7.7 MB of them by December 2026), and each one went out
 * with every new install and every deploy. An image is used when some code, page,
 * stylesheet or doc names its file.
 *
 * The pictures of the example home page live beside it in docs/examples/assets/, not
 * in public/, so an install never carries them.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const ROOT = join(__dirname, '../..');
const IMAGE_FOLDERS = ['public/assets/images', 'src/assets/images', 'docs/examples/assets'];
const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|ico)$/i;
const TEXT = /\.(ts|mts|mjs|js|html|css|scss|json|md)$/i;
/** Where an image can be named: the app, the functions, the scripts, the site files and the docs. */
const SEARCHED = ['src', 'functions/src', 'scripts', 'public', 'docs', 'index.html', 'vite.config.ts'];
const SKIPPED = new Set(['node_modules', 'dist', 'flags']);

function files(path: string, keep: RegExp): string[] {
    const full = join(ROOT, path);
    if (!existsSync(full)) return [];
    if (!statSync(full).isDirectory()) return keep.test(path) ? [path] : [];
    return readdirSync(full).flatMap((name) => SKIPPED.has(name) ? [] : files(join(path, name), keep));
}

const images = IMAGE_FOLDERS.flatMap((folder) => files(folder, IMAGE));
const texts = SEARCHED.flatMap((path) => files(path, TEXT))
    .filter((path) => !path.endsWith('unused-images.spec.ts'))
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), 'utf8') }));

describe('the images Arc CMS ships', () => {
    it('finds the images and the files that use them', () => {
        expect(images.length).toBeGreaterThan(2);
        expect(texts.length).toBeGreaterThan(100);
    });

    it('has no image that nothing uses', () => {
        const unused = images.filter((image) => {
            const name = basename(image);
            return !texts.some(({ text }) => text.includes(name));
        });
        expect(unused, 'Delete these, or link them from what uses them').toEqual([]);
    });

    it('keeps the example home page pictures out of public/', () => {
        const examplePictures = files('docs/examples/assets', IMAGE).map((path) => basename(path));
        const shipped = files('public', IMAGE).map((path) => basename(path));
        expect(examplePictures.filter((name) => shipped.includes(name))).toEqual([]);
        for (const page of ['docs/examples/arc-cms-home.html', 'docs/examples/arc-cms-home.hi.html']) {
            const html = readFileSync(join(ROOT, page), 'utf8');
            expect(html, relative(ROOT, page)).not.toContain('/assets/images/');
        }
    });
});
