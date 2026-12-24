import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { FIELD_ROOM_PX, KEYBOARD_GAP_PX, KEYBOARD_SETTLE_MS, keyboardHeight, scrollNeeded, trackKeyboard } from './keyboard-viewport';

describe('keyboardHeight', () => {
    it('is what the visual viewport lost to the keyboard', () => {
        expect(keyboardHeight(852, 520)).toBe(332);
    });

    it('is 0 for a browser bar moving, which is not a keyboard', () => {
        expect(keyboardHeight(852, 800)).toBe(0);
        expect(keyboardHeight(852, 852)).toBe(0);
    });
});

describe('scrollNeeded', () => {
    it('is how far a button under the keyboard must move to sit just above it', () => {
        // Visual viewport 0..520, the button's bottom at 600: 80 past it, plus the gap.
        expect(scrollNeeded(600, 0, 520)).toBe(600 - (520 - KEYBOARD_GAP_PX));
    });

    it('is 0 when the button is in sight already', () => {
        expect(scrollNeeded(300, 0, 520)).toBe(0);
    });

    it('counts from the top of the visual viewport once it has panned', () => {
        expect(scrollNeeded(600, 100, 520)).toBe(0);
    });
});

describe('trackKeyboard', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function setup(visualHeight: number) {
        document.body.innerHTML = '<div id="host"><input id="field"><input id="other"><button type="submit">Continue</button></div>';
        const host = document.getElementById('host')!;
        const field = document.getElementById('field') as HTMLInputElement;
        const button = host.querySelector('button')!;
        button.getBoundingClientRect = () => ({ bottom: 700 }) as DOMRect;
        for (const input of host.querySelectorAll('input')) input.getBoundingClientRect = () => ({ top: 400 }) as DOMRect;
        const listeners = new Map<string, () => void>();
        const viewport = {
            height: visualHeight,
            pageTop: 0,
            addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
            removeEventListener: (type: string) => listeners.delete(type),
        };
        const scrollBy = vi.fn();
        const win = { innerHeight: 852, scrollY: 0, visualViewport: viewport, scrollBy } as unknown as Window;
        return { host, field, win: win as { scrollY: number }, viewport, listeners, scrollBy, stop: trackKeyboard(host, win) };
    }

    it('gives the page the keyboard\'s height and scrolls Continue above it while a field is focused', () => {
        const { host, field, viewport, listeners, scrollBy } = setup(520);
        field.focus();
        listeners.get('resize')!();
        expect(host.classList.contains('keyboard-open')).toBe(true);
        expect(host.style.getPropertyValue('--arc-keyboard-height')).toBe('332px');
        vi.advanceTimersByTime(KEYBOARD_SETTLE_MS);
        expect(scrollBy).toHaveBeenCalledWith({ top: 700 - (viewport.height - KEYBOARD_GAP_PX), behavior: 'smooth' });
    });

    it('does nothing when no field has the focus, or the keyboard is down', () => {
        const { host, field, viewport, listeners, scrollBy } = setup(852);
        field.focus();
        listeners.get('resize')!();
        expect(host.classList.contains('keyboard-open')).toBe(false);
        expect(scrollBy).not.toHaveBeenCalled();
        viewport.height = 520;
        field.blur();
        listeners.get('resize')!();
        expect(host.classList.contains('keyboard-open')).toBe(false);
    });

    it('never scrolls the field being typed in out of sight to show the button', () => {
        // The sign-up form on an iPhone: name, a PIN typed twice, then the button.
        const { field, listeners, scrollBy } = setup(520);
        field.getBoundingClientRect = () => ({ top: 150 }) as DOMRect;
        field.focus();
        listeners.get('resize')!();
        vi.advanceTimersByTime(KEYBOARD_SETTLE_MS);
        expect(scrollBy).toHaveBeenCalledWith({ top: 150 - FIELD_ROOM_PX, behavior: 'smooth' });
    });

    it('never scrolls again for the same field, though the keyboard changes height while they type', () => {
        // An iPhone's bar of saved passwords comes and goes above the keys.
        const { field, viewport, listeners, scrollBy } = setup(520);
        field.focus();
        for (const height of [520, 493, 520, 466]) {
            viewport.height = height;
            listeners.get('resize')!();
            field.dispatchEvent(new Event('focusin', { bubbles: true }));
            vi.advanceTimersByTime(KEYBOARD_SETTLE_MS);
        }
        expect(scrollBy).toHaveBeenCalledTimes(1);
    });

    it('waits for a keyboard that slides in by steps, and scrolls for where it stopped', () => {
        const { field, viewport, listeners, scrollBy } = setup(700);
        field.focus();
        for (const height of [700, 600, 520]) {
            viewport.height = height;
            listeners.get('resize')!();
        }
        vi.advanceTimersByTime(KEYBOARD_SETTLE_MS);
        expect(scrollBy.mock.calls).toEqual([[{ top: 700 - (520 - KEYBOARD_GAP_PX), behavior: 'smooth' }]]);
    });

    it('looks again for another field, and for the same one once the keyboard has closed', () => {
        const { host, field, viewport, listeners, scrollBy } = setup(520);
        const other = host.querySelector<HTMLElement>('#other')!;
        const resize = () => { listeners.get('resize')!(); vi.advanceTimersByTime(KEYBOARD_SETTLE_MS); };
        field.focus();
        resize();
        other.focus();
        // The look after the move, then the wait for a keyboard standing still.
        vi.advanceTimersByTime(2 * KEYBOARD_SETTLE_MS);
        expect(scrollBy).toHaveBeenCalledTimes(2);
        viewport.height = 852;
        resize();
        viewport.height = 520;
        resize();
        expect(scrollBy).toHaveBeenCalledTimes(3);
    });

    it('counts the page\'s own scroll, as an iPhone reports places once the keyboard has moved the view', () => {
        const { field, win, viewport, listeners, scrollBy } = setup(520);
        win.scrollY = 119;
        viewport.pageTop = 119;
        field.focus();
        listeners.get('resize')!();
        vi.advanceTimersByTime(KEYBOARD_SETTLE_MS);
        expect(scrollBy).toHaveBeenCalledWith({ top: 700 - (520 - KEYBOARD_GAP_PX), behavior: 'smooth' });
    });

    it('stops listening and cleans up', () => {
        const { host, field, listeners, stop } = setup(520);
        field.focus();
        listeners.get('resize')!();
        stop();
        expect(listeners.size).toBe(0);
        expect(host.classList.contains('keyboard-open')).toBe(false);
        expect(host.style.getPropertyValue('--arc-keyboard-height')).toBe('');
    });

    it('does nothing where there is no visual viewport', () => {
        document.body.innerHTML = '<div id="host"></div>';
        expect(() => trackKeyboard(document.getElementById('host')!, {} as Window)()).not.toThrow();
    });
});
