import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CodeInputComponent, PEEK_MS } from './code-input.component';
import { translocoTestingModule } from '../../../test/transloco-test-providers';

function setup(inputs: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(CodeInputComponent);
    for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    const completed = vi.fn();
    component.completed.subscribe(completed);
    const field = () => fixture.nativeElement.querySelector('input') as HTMLInputElement;
    /** What the drawn boxes show. */
    const drawn = () => {
        fixture.detectChanges();
        return [...fixture.nativeElement.querySelectorAll('.code-box')].map((box) => (box as HTMLElement).textContent!.trim());
    };
    return { fixture, component, completed, field, drawn };
}

function type(box: HTMLInputElement, value: string): void {
    box.value = value;
    box.dispatchEvent(new Event('input'));
}

function paste(box: HTMLInputElement, text: string): void {
    const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
    box.dispatchEvent(event);
}

describe('CodeInputComponent', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

    it('names the field in the person\'s language when the page gives no label (RF6 6.9)', () => {
        TestBed.configureTestingModule({ imports: [CodeInputComponent, translocoTestingModule({ lang: 'hi' })] });
        expect(setup().field().getAttribute('aria-label')).toBe('कोड');
        TestBed.resetTestingModule();
    });

    it('draws six boxes over one real field, so the cursor never moves between fields', () => {
        const { fixture, drawn, field } = setup();
        expect(drawn()).toHaveLength(6);
        expect(fixture.nativeElement.querySelectorAll('input')).toHaveLength(1);
        expect(field().getAttribute('autocomplete')).toBe('one-time-code');
        const focus = vi.spyOn(HTMLElement.prototype, 'focus');
        ['4', '48', '482'].forEach((text) => type(field(), text));
        expect(focus).not.toHaveBeenCalled();
        focus.mockRestore();
        expect(drawn()).toEqual(['4', '8', '2', '', '', '']);
    });

    it('fires completed as soon as the last digit is typed', () => {
        const { field, completed } = setup();
        type(field(), '48291');
        expect(completed).not.toHaveBeenCalled();
        type(field(), '482913');
        expect(completed).toHaveBeenCalledWith('482913');
    });

    it('sends nothing again for a digit too many', () => {
        const { field, completed } = setup();
        type(field(), '482913');
        type(field(), '4829137');
        expect(completed).toHaveBeenCalledTimes(1);
        expect(field().value).toBe('482913');
    });

    it('ignores letters', () => {
        const { field, component } = setup();
        type(field(), 'a');
        expect(component.value()).toBe('');
        expect(field().value).toBe('');
    });

    it('fills every box from a pasted message and completes', () => {
        const { field, completed, drawn } = setup();
        paste(field(), 'Your code is 482 913.');
        expect(drawn().join('')).toBe('482913');
        expect(completed).toHaveBeenCalledWith('482913');
    });

    it('fills every box when the phone puts in the whole code, or the message it came in', () => {
        const { field, completed, component } = setup();
        type(field(), '482913');
        expect(completed).toHaveBeenLastCalledWith('482913');
        component.reset();
        type(field(), 'Your code is 771204');
        expect(completed).toHaveBeenLastCalledWith('771204');
    });

    it('draws a PIN as dots in a field that is no password field, and offers no SMS code for it', () => {
        // An iPhone puts "Use Strong Password?" over the number keys for a password field.
        const { field, drawn } = setup({ masked: true, oneTimeCode: false });
        type(field(), '48');
        expect(drawn()).toEqual(['●', '●', '', '', '', '']);
        expect(field().type).toBe('text');
        expect(field().getAttribute('autocomplete')).toBe('off');
    });

    it('shows the PIN digit just typed for a moment on a phone, never on a computer', () => {
        vi.useFakeTimers();
        let phone = true;
        vi.stubGlobal('matchMedia', () => ({ matches: phone }));
        const { field, drawn } = setup({ masked: true });
        type(field(), '4');
        type(field(), '48');
        expect(drawn().slice(0, 2)).toEqual(['●', '8']);
        vi.advanceTimersByTime(PEEK_MS);
        expect(drawn().slice(0, 2)).toEqual(['●', '●']);
        phone = false;
        type(field(), '482');
        expect(drawn().slice(0, 3)).toEqual(['●', '●', '●']);
    });

    it('takes a digit back', () => {
        const { field, component, drawn } = setup();
        type(field(), '48');
        type(field(), '4');
        expect(component.value()).toBe('4');
        expect(drawn()).toEqual(['4', '', '', '', '', '']);
    });

    it('fill puts a whole code in and completes (the test-mode code)', () => {
        const { completed, component, drawn } = setup();
        component.fill('482913');
        expect(drawn().join('')).toBe('482913');
        expect(completed).toHaveBeenCalledWith('482913');
    });

    it('reset empties the boxes', () => {
        const { field, component, drawn } = setup();
        paste(field(), '482913');
        component.reset();
        expect(component.value()).toBe('');
        expect(field().value).toBe('');
        expect(drawn().join('')).toBe('');
    });

    describe('the cursor (SS1)', () => {
        afterEach(() => document.body.replaceChildren());

        /** Boxes in the page, so they can take focus; `before` is put in the page first. */
        function inPage(inputs: Record<string, unknown> = {}, before?: HTMLElement) {
            if (before) document.body.append(before);
            const fixture = TestBed.createComponent(CodeInputComponent);
            document.body.append(fixture.nativeElement);
            for (const [key, value] of Object.entries(inputs)) fixture.componentRef.setInput(key, value);
            fixture.detectChanges();
            const field = () => fixture.nativeElement.querySelector('input') as HTMLInputElement;
            return { fixture, field };
        }

        it('goes to the field when the boxes open, and lights the first box', () => {
            const { fixture, field } = inPage();
            expect(document.activeElement).toBe(field());
            fixture.detectChanges();
            const lit = () => [...fixture.nativeElement.querySelectorAll('.code-box')].findIndex((box) => (box as HTMLElement).classList.contains('is-active'));
            expect(lit()).toBe(0);
            type(field(), '48');
            fixture.detectChanges();
            expect(lit()).toBe(2);
        });

        it('goes to the field when boxes that opened disabled turn usable', () => {
            const { fixture, field } = inPage({ disabled: true });
            expect(document.activeElement).not.toBe(field());
            fixture.componentRef.setInput('disabled', false);
            fixture.detectChanges();
            expect(document.activeElement).toBe(field());
        });

        it('leaves the page where it is when the boxes are in sight, and lets it scroll to boxes under the keyboard', () => {
            const { fixture, field } = inPage();
            const focus = vi.spyOn(field(), 'focus');
            const row = fixture.nativeElement as HTMLElement;
            vi.stubGlobal('visualViewport', { pageTop: 100, height: 400 });
            vi.stubGlobal('scrollY', 100);
            row.getBoundingClientRect = () => ({ top: 300, bottom: 352 }) as DOMRect;
            fixture.componentInstance.focus();
            row.getBoundingClientRect = () => ({ top: 380, bottom: 432 }) as DOMRect;
            fixture.componentInstance.focus();
            expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: false }]]);
            vi.unstubAllGlobals();
        });

        it('stays out when the page turns autofocus off', () => {
            const { field } = inPage({ autofocus: false });
            expect(document.activeElement).not.toBe(field());
        });

        it('never takes the cursor from a field someone is typing in', () => {
            const name = document.createElement('input');
            const { fixture, field } = inPage({ disabled: true }, name);
            name.focus();
            fixture.componentRef.setInput('disabled', false);
            fixture.detectChanges();
            expect(document.activeElement).toBe(name);
            expect(document.activeElement).not.toBe(field());
        });

        it('takes it from a button, such as the Continue that was just tapped', () => {
            const button = document.createElement('button');
            const { fixture, field } = inPage({ disabled: true }, button);
            button.focus();
            fixture.componentRef.setInput('disabled', false);
            fixture.detectChanges();
            expect(document.activeElement).toBe(field());
        });

        it('leaves boxes that already hold digits alone when they turn usable again', () => {
            const { fixture, field } = inPage();
            type(field(), '48');
            (document.activeElement as HTMLElement).blur();
            fixture.componentRef.setInput('disabled', true);
            fixture.detectChanges();
            fixture.componentRef.setInput('disabled', false);
            fixture.detectChanges();
            expect(document.activeElement).not.toBe(field());
        });
    });
});

describe('CodeInputComponent on an iPhone', () => {
    // Seen on iOS 26: the style alone brings "Use Strong Password?" over the number keys.
    it('never styles its field as a secret one, and keeps its text clear and at 16px', () => {
        const source = readFileSync(resolve(__dirname, 'code-input.component.ts'), 'utf8');
        const styles = source.slice(source.indexOf('styles: ['));
        expect(styles).not.toContain('text-security');
        expect(styles).toMatch(/\.code-field \{[^}]*font-size: 16px;[^}]*-webkit-text-fill-color: transparent;/);
    });
});

describe('CodeInputComponent on a narrow phone (F29)', () => {
    // Measured at 320px wide: six 40px boxes ran 21px past the sign-in card's padding.
    it('lets the boxes narrow to fit the row, below their 44px', () => {
        const source = readFileSync(resolve(__dirname, 'code-input.component.ts'), 'utf8');
        expect(source).toMatch(/\.code-box \{[^}]*width: 44px; min-width: 0;/);
    });
});
