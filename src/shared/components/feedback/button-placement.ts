/**
 * Where the feedback button goes on an admin page (docs/features/feedback.html#admin-pages).
 *
 * The admin shell is a layer of its own, so a side panel inside it can never be drawn over
 * a button that is outside it, whatever its z-index. So the button looks at what is under
 * it and steps aside: gone while a side panel, dialog or full-screen layer is there, and
 * above a bar that stays at the bottom of the screen (a Save bar, the cookie notice).
 *
 * It reads the page as drawn rather than a list of Arc CMS's own panels, so it is right on
 * an app's pages too, with their content in Shadow DOM or not.
 */

/** Space kept between the button and a bar under it. */
const GAP = 12;
/** A fixed layer at least this share of the window's height is a panel, not a bar. */
const PANEL_SHARE = 0.5;
const DIALOG = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

export interface Placement {
    /** A panel or dialog is where the button would be: hide it. */
    covered: boolean;
    /** How far above its usual place the button goes, in pixels, to clear a bar. */
    lift: number;
}

export interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

/** What is drawn at a point, going into open shadow roots, leaving out what `ignore` accepts. */
export function elementAt(doc: Document, x: number, y: number, ignore: (el: Element) => boolean): Element | null {
    let found = doc.elementsFromPoint(x, y).find((el) => !ignore(el)) ?? null;
    for (let root = found?.shadowRoot; root; root = found?.shadowRoot) {
        // The root's own elements only: the list also has those of the page around it.
        const own = root;
        const inner = own.elementsFromPoint(x, y).find((el) => el.getRootNode() === own);
        if (!inner) break;
        found = inner;
    }
    return found;
}

/** The element around this one as drawn: its slot, its parent, or the host of its shadow root. */
function outer(el: Element): Element | null {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
}

/** What is under one point: a panel, or how high a bar at the bottom reaches (Infinity for none). */
function layerAt(doc: Document, x: number, y: number, height: number, ignore: (el: Element) => boolean): { panel: boolean; barTop: number } {
    let barTop = Infinity;
    for (let el = elementAt(doc, x, y, ignore); el; el = outer(el)) {
        if (el.matches(DIALOG)) return { panel: true, barTop };
        const style = getComputedStyle(el);
        // A sticky part counts only when it sticks to the bottom: a header or side column does not.
        if (style.position !== 'fixed' && !(style.position === 'sticky' && /\d/.test(style.bottom))) continue;
        const box = el.getBoundingClientRect();
        if (box.height >= height * PANEL_SHARE) {
            if (style.position === 'fixed') return { panel: true, barTop };
            continue;
        }
        barTop = Math.min(barTop, box.top);
    }
    return { panel: false, barTop };
}

/**
 * Where the button goes, given the box it has with no lift. `ignore` says which elements
 * are the feedback button's own, or drawn above it anyway (the dialog layer).
 */
export function placeButton(doc: Document, box: Box, height: number, ignore: (el: Element) => boolean): Placement {
    const x = [box.left + 2, (box.left + box.right) / 2, box.right - 2];
    let lift = 0;
    // Again from the new place: a bar can sit on top of another.
    for (let turn = 0; turn < 4; turn++) {
        const y = [box.top + 2 - lift, box.bottom - 2 - lift];
        let barTop = Infinity;
        for (const px of x) for (const py of y) {
            const layer = layerAt(doc, px, py, height, ignore);
            if (layer.panel) return { covered: true, lift: 0 };
            barTop = Math.min(barTop, layer.barTop);
        }
        if (barTop === Infinity) return { covered: false, lift };
        lift = Math.ceil(box.bottom - barTop + GAP);
        if (box.top - lift < height * (1 - PANEL_SHARE) - 1) break; // No room left near the bottom.
    }
    return { covered: true, lift: 0 };
}
