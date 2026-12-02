/**
 * The sign-in page on a phone (F19): it fits the visible screen. jsdom cannot lay
 * a page out, so this checks the rules that make it fit, compiled from the
 * page's SCSS. Measured in a browser at 375 by 667 and 393 by 852: no scroll.
 */
import { describe, it, expect } from 'vitest';
import { compile } from 'sass';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const css = compile(resolve(__dirname, 'signup.page.scss')).css;

/** The declarations of the first rule whose selector is exactly `selector`, outside any @media. */
function rule(selector: string, source = css): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = source.match(new RegExp(`(^|\\n)${escaped} \\{([^}]*)\\}`));
    return match?.[2] ?? '';
}

describe('the sign-in page fits a phone screen (F19)', () => {
    it('fills the visible screen, not the room behind the browser bars, less the Built with Arc CMS line', () => {
        const column = rule('.auth-form-column');
        expect(column).toContain('display: flex');
        expect(column).toContain('flex-direction: column');
        // The last one a browser understands wins: dvh, else svh, else vh.
        const heights = [...column.matchAll(/min-height: ([^;]+);/g)].map((m) => m[1]);
        expect(heights).toEqual([
            'calc(100vh - var(--arc-powered-by-height, 0px))',
            'calc(100svh - var(--arc-powered-by-height, 0px))',
            'calc(100dvh - var(--arc-powered-by-height, 0px))',
        ]);
    });

    it('centres the logo and the card together, with the footer at the foot', () => {
        expect(rule('.auth-form-column .auth-form-container')).toContain('margin-top: auto');
        expect(rule('.auth-form-column .copyright')).toContain('margin-top: auto');
        expect(rule('.auth-form-column > form,\n.auth-form-column > .auth-opening')).toContain('flex: 1 0 auto');
    });

    it('gives the card no height of its own, which pushed the footer off the screen', () => {
        expect(css).not.toMatch(/min-height:\s*6\dvh/);
        expect(rule('.verification-container,\n.signup-container,\n.request-container')).not.toContain('min-height');
    });
});

describe('the icon and the show-password eye inside the field', () => {
    // src/sign-in-fields.css, shared with the username box. Checked in a browser on a phone,
    // light and dark: one border round the icon, the box and the eye.
    const fields = readFileSync(resolve(__dirname, '../../../../sign-in-fields.css'), 'utf8');
    const html = readFileSync(resolve(__dirname, 'signup.page.html'), 'utf8');
    const block = (selector: string) => rule(selector, fields.replace(/\/\*[\s\S]*?\*\//g, ''));

    it('draws the field round all three, from the field variables', () => {
        const field = block('.auth-field');
        expect(field).toContain('border: var(--arc-sign-in-field-border');
        expect(field).toContain('border-radius: var(--arc-sign-in-field-radius, 8px)');
        expect(field).toContain('background-color: var(--arc-sign-in-field-background');
        expect(block('.auth-field:focus-within')).toContain('border-color: var(--arc-sign-in-field-focus-border');
    });

    it('gives the box inside no border, background or shadow of its own', () => {
        const box = block('.auth-field > .form-control');
        expect(box).toContain('border: 0 !important');
        expect(box).toContain('background-color: transparent !important');
        expect(box).toContain('box-shadow: none !important');
    });

    it('takes the error colour on a field in error, and hides the icon with --arc-sign-in-field-icons: none', () => {
        expect(block('.auth-field:has(> .is-invalid)')).toContain('var(--arc-sign-in-error-color');
        expect(block('.auth-field-icon')).toContain('display: var(--arc-sign-in-field-icons, flex)');
    });

    it('rounds the eye with the field\'s end corners, the right ones in a right-to-left language too', () => {
        const eye = block('.auth-field-eye');
        expect(eye).toContain('border-start-end-radius: inherit');
        expect(eye).not.toMatch(/border-(top|bottom)-(left|right)-radius/);
    });

    it('uses it for every name and password field, with a label anyone can see', () => {
        expect(html).not.toContain('input-group-text');
        expect(html).not.toContain('btn-outline-secondary');
        expect(html).not.toContain('visually-hidden');
        expect(html.match(/class="auth-field"/g)?.length).toBe(6);
        expect(html.match(/class="auth-field-eye"/g)?.length).toBe(5);
    });
});

describe('the page above a phone\'s keyboard (F26)', () => {
    it('takes the keyboard\'s height as room below the column while a field is focused, on a phone', () => {
        const phone = css.slice(css.indexOf('@media (max-width: 767.98px)'));
        expect(phone).toMatch(/:host\(\.keyboard-open\) \.auth-form-column \{\s*margin-bottom: var\(--arc-keyboard-height, 0px\);/);
    });
});

describe('the PIN error under Show PIN (F29)', () => {
    // Measured in a browser after a wrong PIN, at 320, 375 and 1200px wide and at 150% text:
    // the error starts 8px under the link, and the link is what a tap at its middle hits.
    const field = rule('.pin-field');
    const link = rule('.pin-field .pin-toggle');
    const error = rule('.pin-error');

    it('stacks the boxes, the link and the error in one column with a gap, so none can reach over the next', () => {
        expect(field).toContain('display: flex');
        expect(field).toContain('flex-direction: column');
        expect(field).toContain('gap: 8px');
        expect(link).toContain('margin: 0');
        expect(error).toContain('margin: 0');
        expect(`${field}${link}${error}`).not.toMatch(/margin[^:]*:\s*-|position: absolute|transform/);
    });

    it('draws the link above its neighbours, so it stays visible and tappable', () => {
        expect(link).toContain('position: relative');
        expect(link).toContain('z-index: 1');
    });

    it('opens the error downwards rather than at once, and not at all for someone who asks for less motion', () => {
        expect(error).toContain('animation: pin-error-reveal');
        expect(css).toMatch(/@keyframes pin-error-reveal \{\s*from \{[^}]*max-height: 0/);
        expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.pin-error \{\s*animation: none;/);
    });
});

describe('the number box beside the country chip (F49)', () => {
    // Measured in a browser on a desk and a phone: at rest, hovered, focused, invalid and
    // busy, the chip and the box keep one unbroken outline.
    const box = rule('.input-group > arc-phone-country + .form-control');

    it('keeps the box square where it meets the chip, in either direction, over the focus and error rounding', () => {
        expect(box).toContain('border-start-start-radius: 0 !important');
        expect(box).toContain('border-end-start-radius: 0 !important');
        // The rules it must win against round a focused or invalid field all round.
        expect(rule('input:valid:focus')).toContain('border-radius: var(--arc-sign-in-field-radius, 3px) !important');
        expect(rule('.form-control.is-invalid,\n.was-validated .form-control:invalid')).toContain('!important');
    });
});
