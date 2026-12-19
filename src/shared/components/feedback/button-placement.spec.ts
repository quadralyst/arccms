/** Where the feedback button goes on an admin page: clear of panels, dialogs and bottom bars. */
import { afterEach, describe, expect, it } from 'vitest';
import { elementAt, placeButton } from './button-placement';

const HEIGHT = 800;
const BOX = { left: 1150, right: 1264, top: 747, bottom: 784 };
const never = () => false;

type Rect = { top: number; bottom: number };
const boxes = new Map<Element, Rect>();

/** An element drawn from `top` to `bottom`, across the window. jsdom lays nothing out, so the test says where things are. */
function part(top: number, bottom: number, style: string, into: ParentNode & Node = document.body, attrs: Record<string, string> = {}): HTMLElement {
    const el = document.createElement('div');
    el.setAttribute('style', style);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top, left: 0, right: 1280, width: 1280, x: 0, y: top, toJSON: () => '' });
    boxes.set(el, { top, bottom });
    into.appendChild(el);
    return el;
}

/** Topmost first: the last one added is drawn on top. */
function hits(root: ParentNode & Node, y: number): Element[] {
    return [...boxes.keys()].reverse().filter((el) => el.getRootNode() === root && y >= boxes.get(el)!.top && y <= boxes.get(el)!.bottom);
}
document.elementsFromPoint = (_x, y) => hits(document, y);

function shadowOn(host: HTMLElement): ShadowRoot {
    const root = host.attachShadow({ mode: 'open' });
    // As browsers answer: the root's own elements, then those of the page around it.
    root.elementsFromPoint = (_x, y) => [...hits(root, y), ...hits(document, y)];
    return root;
}

describe('placeButton', () => {
    afterEach(() => {
        boxes.clear();
        document.body.replaceChildren();
    });

    const place = (ignore: (el: Element) => boolean = never) => placeButton(document, BOX, HEIGHT, ignore);

    it('stays in place over an ordinary page', () => {
        part(0, 3000, '');
        expect(place()).toEqual({ covered: false, lift: 0 });
    });

    it('hides while a side panel or its backdrop is there', () => {
        part(0, 3000, '');
        part(0, 800, 'position: fixed');
        expect(place()).toEqual({ covered: true, lift: 0 });
    });

    it('hides for a small dialog too', () => {
        part(650, 790, 'position: absolute', document.body, { role: 'dialog' });
        expect(place().covered).toBe(true);
    });

    it('goes above a bar at the bottom, fixed or sticky, and above two of them', () => {
        part(740, 800, 'position: fixed');
        expect(place()).toEqual({ covered: false, lift: 784 - 740 + 12 });
        part(690, 740, 'position: sticky; bottom: 0');
        expect(place()).toEqual({ covered: false, lift: 784 - 690 + 12 });
    });

    it('keeps its place over a sticky header, a sticky side column and a bar inside a panel hides it', () => {
        part(740, 800, 'position: sticky; top: 0');
        expect(place()).toEqual({ covered: false, lift: 0 });
        const panel = part(0, 800, 'position: fixed');
        part(740, 800, 'position: sticky; bottom: 0', panel);
        expect(place().covered).toBe(true);
    });

    it('sees a panel and a Save bar drawn in Shadow DOM', () => {
        const host = part(0, 3000, '');
        const root = shadowOn(host);
        part(740, 800, 'position: fixed', root);
        expect(place()).toEqual({ covered: false, lift: 56 });
        part(0, 800, 'position: fixed', root);
        expect(place().covered).toBe(true);
    });

    it('looks past what it is told to ignore, such as the dialog layer, which is drawn above it anyway', () => {
        part(0, 3000, '');
        const layer = part(0, 800, 'position: fixed', document.body, { class: 'cdk-overlay-container' });
        expect(place((el) => !!el.closest('.cdk-overlay-container'))).toEqual({ covered: false, lift: 0 });
        layer.remove();
    });

    it('finds nothing where nothing is drawn', () => {
        expect(elementAt(document, 10, 10, never)).toBeNull();
        expect(place()).toEqual({ covered: false, lift: 0 });
    });
});
