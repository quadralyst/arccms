/**
 * Keeping a form's button in sight above a phone's on-screen keyboard.
 *
 * Safari on an iPhone leaves the page its full height when the keyboard opens and shrinks
 * only the visual viewport, so the focused field is scrolled into view but the button
 * under it is not. `trackKeyboard` measures the visual viewport, tells the page how much
 * room the keyboard takes (`--arc-keyboard-height`, and a `keyboard-open` class) so the
 * page can give itself that much room at the foot, and scrolls the form's submit button
 * to just above the keyboard.
 *
 * It scrolls once for each field, when the keyboard has opened or the person has moved to
 * another field: never while they type. A phone also changes the keyboard's height during
 * typing (its bar of saved passwords comes and goes), and scrolling then moved the page
 * under the person's fingers. And it never scrolls the field itself out of sight: a long form,
 * such as the sign-up with its PIN typed twice, may show its button only once they scroll.
 */

/** Less than this is a browser bar moving, not a keyboard. */
export const KEYBOARD_MIN_PX = 120;
/** The room kept between the button and the keyboard. */
export const KEYBOARD_GAP_PX = 12;
/** The room kept above the field being typed in: its label. */
export const FIELD_ROOM_PX = 44;
/** A keyboard slides in over several steps on some phones: scroll once it has stood still this long. */
export const KEYBOARD_SETTLE_MS = 100;

/** What the keyboard takes of the page: the layout viewport less the visual one, or 0 for a browser bar. */
export function keyboardHeight(layoutHeight: number, visualHeight: number): number {
    const taken = layoutHeight - visualHeight;
    return taken >= KEYBOARD_MIN_PX ? Math.round(taken) : 0;
}

/**
 * How far to scroll so a button's bottom clears the keyboard; 0 when it already does. Both are
 * places on the page, not on the screen: Safari and Chrome count from different tops once the
 * keyboard has moved the view, and only the place on the page is the same in both.
 */
export function scrollNeeded(buttonBottom: number, visualTop: number, visualHeight: number): number {
    return Math.max(0, Math.ceil(buttonBottom - (visualTop + visualHeight - KEYBOARD_GAP_PX)));
}

const FIELD = 'input, textarea, select, [contenteditable="true"]';

/** Starts tracking inside `host`; returns the function that stops it. Does nothing without a visual viewport. */
export function trackKeyboard(host: HTMLElement, win: Window = window): () => void {
    const viewport = win.visualViewport;
    if (!viewport) return () => undefined;
    const doc = host.ownerDocument;

    const isField = (el: Element | null): el is HTMLElement => !!el && host.contains(el) && el.matches(FIELD);
    /** The field the page was already scrolled for, until the keyboard closes. */
    let scrolledFor: Element | null = null;
    let still: ReturnType<typeof setTimeout> | undefined;

    const showButton = () => {
        const field = doc.activeElement;
        if (!isField(field) || field === scrolledFor || !host.classList.contains('keyboard-open')) return;
        scrolledFor = field;
        const button = host.querySelector<HTMLElement>('button[type="submit"]:not([disabled])');
        if (!button) return;
        const room = field.getBoundingClientRect().top + win.scrollY - viewport.pageTop - FIELD_ROOM_PX;
        const delta = Math.min(room, scrollNeeded(button.getBoundingClientRect().bottom + win.scrollY, viewport.pageTop, viewport.height));
        if (delta > 0) win.scrollBy({ top: delta, behavior: 'smooth' });
    };

    const update = () => {
        const height = isField(doc.activeElement) ? keyboardHeight(win.innerHeight, viewport.height) : 0;
        host.style.setProperty('--arc-keyboard-height', `${height}px`);
        host.classList.toggle('keyboard-open', height > 0);
        clearTimeout(still);
        if (height === 0) scrolledFor = null;
        else still = setTimeout(showButton, KEYBOARD_SETTLE_MS);
    };

    // Moving from one field to the next blurs before it focuses: look after the move, so the page does not drop its room and take it back.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const afterBlur = () => {
        clearTimeout(settle);
        settle = setTimeout(update, 50);
    };

    viewport.addEventListener('resize', update);
    host.addEventListener('focusin', update);
    host.addEventListener('focusout', afterBlur);
    return () => {
        clearTimeout(settle);
        clearTimeout(still);
        viewport.removeEventListener('resize', update);
        host.removeEventListener('focusin', update);
        host.removeEventListener('focusout', afterBlur);
        host.style.removeProperty('--arc-keyboard-height');
        host.classList.remove('keyboard-open');
    };
}
