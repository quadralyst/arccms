/**
 * The edit-on-page screen (specs/visual-editing-spec.md, VE-D14, VE-D26): the frame's
 * address, the strip's status, Form and back saving first, Escape and the panel, and
 * the panel opening on a line the editor must act on. The form editor it hosts in page
 * mode has its own spec; here it is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { editState } from './edit-state';
import EntryEditPage, { editFrameKey, editFrameUrl, inSentence, textPos } from './entry-edit.page';
import { EditableReveal, readShowEditable } from './editable-reveal';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { previewSessionKey } from '../../../core/preview/preview-channel';
import { MatDialog } from '@angular/material/dialog';
import { ContentTypesStore } from '../contents/content-types/content-types.store';
import { translocoTestingModule } from '../../../../test/transloco-test-providers';

function fakeEditor() {
    const session = {
        isSavingDraft: false,
        isAutoSaving: false,
        creating: signal(false),
        saveFailed: signal(false),
        entryChanged: signal(false),
        entryGone: signal(false),
        publishProblem: signal(''),
        showLanguageBar: signal(false),
        enabledLanguages: signal([{ code: 'en', label: 'English' }, { code: 'hi', label: 'Hindi' }]),
        defaultLang: signal('en'),
        activeLang: signal('en'),
        isTranslating: signal(false),
        deployStatus: signal<string | null>(null),
        publishedSlug: signal(''),
        unsaved: false,
        publishedState: signal('published'),
        entryRead: signal(true),
        heldBy: signal<any>(null),
        lostWords: signal(false),
        review: signal<any>(null),
        storedVersion: signal(''),
        nothing: false,
        nothingToPublish() { return this.nothing; },
        editState() {
            const failed = this.saveFailed() || this.entryChanged() || this.entryGone();
            return editState({
                saving: this.isSavingDraft || this.isAutoSaving || (this.unsaved && !failed), failed,
                publishing: this.deployStatus() === 'pending', changed: this.publishedState() === 'edited', live: true,
            });
        },
        hasUnsavedChanges() { return this.unsaved; },
    };
    const summary = { value: 'Short', setValue: vi.fn(function (this: { value: string }, v: string) { summary.value = v; }) };
    const content = { value: '<p>Body</p>' };
    return {
        session: Object.assign(session, { holdPreview: vi.fn(), connectFrame: vi.fn() }),
        hasUnsavedChanges: () => session.hasUnsavedChanges(),
        saveAsDraft: vi.fn(async () => { session.unsaved = false; }),
        directPublishContent: vi.fn(async () => undefined),
        pageTitle: 'Concert',
        coverImage: '' as string | null,
        customFieldValues: { 'events-venue': 'Hall' } as Record<string, unknown>,
        publishForm: { get: (name: string) => (name === 'summary' ? summary : name === 'content' ? content : null) },
        currentFields: [{ key: 'events-price', label: 'Price', type: 'number' }],
        activeTab: 'seo',
        cdr: { detectChanges: vi.fn() },
        fieldLabel: (f: { label: string }) => f.label,
        createSlag: vi.fn(),
        triggerAutoSave: vi.fn(),
        onCustomFieldChange: vi.fn(),
        passEditorContentToParent: vi.fn(),
        openMediaManager: vi.fn(),
        openMediaManagerForField: vi.fn(),
        removeCoverImage: vi.fn(),
        removeCustomFieldImage: vi.fn(),
        focusField: vi.fn(),
        currentContentType: () => null,
        switchLanguage: vi.fn(async (code: string) => { session.activeLang.set(code); session.isTranslating.set(code !== 'en'); }),
    };
}

describe('EntryEditPage', () => {
    const router = { navigate: vi.fn(async () => true) };
    let page: EntryEditPage;
    let editor: ReturnType<typeof fakeEditor>;
    let fixture: ReturnType<typeof TestBed.createComponent<EntryEditPage>>;

    beforeEach(() => {
        router.navigate.mockClear();
        TestBed.configureTestingModule({
            imports: [translocoTestingModule()],
            providers: [
                { provide: MatDialog, useValue: { open: vi.fn() } },
                { provide: ContentTypesStore, useValue: { items: signal([]), getAll: vi.fn() } },
                { provide: Router, useValue: router },
                { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ type: 'articles', id: 'doc1' }) } } },
            ],
        });
        TestBed.overrideComponent(EntryEditPage, { set: { template: '<div></div>', imports: [] } });
        fixture = TestBed.createComponent(EntryEditPage);
        page = fixture.componentInstance;
        editor = fakeEditor();
        page.editor = editor as never;
    });

    afterEach(() => TestBed.resetTestingModule());

    it('frames the preview route in edit mode, on a channel of this screen\'s own (review H2)', () => {
        const key = editFrameKey('articles', 'doc1', () => 'r1');
        expect(key).toBe(`${previewSessionKey('articles', 'doc1')}.edit.r1`);
        expect(editFrameKey('articles', 'doc1')).not.toBe(editFrameKey('articles', 'doc1'));
        expect(editFrameUrl('articles', 'doc1', key)).toBe(`/admin/preview/articles/doc1?edit=1#s=${encodeURIComponent(key)}`);
        expect(editFrameUrl('a b', 'x/y', 'k')).toMatch(/^\/admin\/preview\/a%20b\/x%2Fy\?edit=1#s=k$/);
        // An entry not saved yet: the frame draws `new` from the screen's draft (review H3).
        expect(editFrameUrl('articles', '', 'k')).toBe('/admin/preview/articles/new?edit=1#s=k');
        expect(editFrameKey('articles', 'new', () => 'r1')).toMatch(/^articles\.new\.[0-9a-f]+\.edit\.r1$/);
        expect(page.type).toBe('articles');
        expect(page.id).toBe('doc1');
        expect(page.entryId).toBe('doc1');
    });

    it('says where the entry stands against the site, and names the entry (VE-D70)', () => {
        page.readStatus();
        expect(page.status()).toBe('published');
        expect(page.entryTitle()).toBe('Concert');
        editor.session.unsaved = true;
        page.readStatus();
        expect(page.status()).toBe('saving');
        editor.session.unsaved = false;
        editor.session.publishedState.set('edited');
        page.readStatus();
        expect(page.status()).toBe('changes');
        editor.session.saveFailed.set(true);
        page.readStatus();
        expect(page.status()).toBe('not_saved');
    });

    it('is only looked at while someone else holds the entry, and opens for editing when they let go (VE-D79)', () => {
        const drawn = vi.spyOn(page as any, 'pageDrawn').mockImplementation(() => undefined);
        vi.spyOn(page as any, 'frameDocument').mockReturnValue(document);
        page.drawn.set(true);
        page.readStatus();
        expect(drawn).not.toHaveBeenCalled();
        editor.session.heldBy.set({ by: 'priya', name: 'Priya' });
        page.readStatus();
        expect(page.heldBy()?.name).toBe('Priya');
        expect(drawn).toHaveBeenCalledTimes(1);
        // Another change of theirs is the same hold.
        editor.session.heldBy.set({ by: 'priya', name: 'Priya' });
        page.readStatus();
        expect(drawn).toHaveBeenCalledTimes(1);
        editor.session.heldBy.set(null);
        page.readStatus();
        expect(drawn).toHaveBeenCalledTimes(2);
    });

    it('turns Publish off only when there is nothing to publish (VE-D73)', () => {
        page.readStatus();
        expect(page.nothingToPublish()).toBe(false);
        editor.session.nothing = true;
        page.readStatus();
        expect(page.nothingToPublish()).toBe(true);
    });

    it('says Publishing until the page is live, then Published until the next change', () => {
        editor.session.deployStatus.set('pending');
        page.readStatus();
        expect(page.status()).toBe('publishing');
        editor.session.deployStatus.set('deployed');
        page.readStatus();
        expect(page.status()).toBe('published');
        editor.session.unsaved = true;
        page.readStatus();
        expect(page.status()).toBe('saving');
        editor.session.unsaved = false;
    });

    it('opens the panel when a line the editor must act on appears, once', () => {
        page.readStatus();
        expect(page.panel.open()).toBe(false);
        editor.session.entryChanged.set(true);
        page.readStatus();
        expect(page.panel.open()).toBe(true);
        page.panel.setOpen(false);
        page.readStatus();
        expect(page.panel.open()).toBe(false);
        editor.session.entryChanged.set(false);
        page.readStatus();
        editor.session.publishProblem.set('build');
        page.readStatus();
        expect(page.panel.open()).toBe(true);
    });

    it('goes to the form editor for the same entry, saving first', async () => {
        editor.session.unsaved = true;
        await page.toForm();
        expect(editor.saveAsDraft).toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledWith(['/admin/contents', 'articles', 'edit', 'doc1']);
    });

    it('stays, with the panel open on why, when the save did not land', async () => {
        editor.session.unsaved = true;
        editor.saveAsDraft.mockImplementation(async () => { editor.session.saveFailed.set(true); });
        await page.toForm();
        expect(router.navigate).not.toHaveBeenCalled();
        expect(page.panel.open()).toBe(true);
    });

    it('drops work that finishes after the screen closed: no move to the form, no refresh (VE3.11)', async () => {
        page.ngAfterViewInit();
        editor.session.unsaved = true;
        let saved!: () => void;
        editor.saveAsDraft.mockImplementation(() => new Promise<void>((resolve) => { saved = () => { editor.session.unsaved = false; resolve(); }; }));
        let switched!: () => void;
        editor.switchLanguage.mockImplementation(() => new Promise<void>((resolve) => { switched = resolve; }));
        const toForm = page.toForm();
        const toHindi = page.switchLanguage('hi');
        const read = vi.spyOn(page, 'readStatus');
        fixture.destroy();
        saved();
        switched();
        await toForm;
        await toHindi;
        expect(router.navigate).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
    });

    it('Live Preview opens the entry\'s preview window, as the classic editor does', () => {
        const open = vi.fn();
        Object.assign(editor, { openPreview: open });
        page.openPreview();
        expect(open).toHaveBeenCalled();
    });

    it('publishes through the editor\'s own checks, with Publish off while the publish is on its way (VE-D88)', () => {
        page.readStatus();
        expect(page.publishOff()).toBe(false);
        page.publish();
        expect(editor.directPublishContent).toHaveBeenCalled();
        editor.session.deployStatus.set('pending');
        page.readStatus();
        expect(page.status()).toBe('publishing');
        expect(page.publishOff()).toBe(true);
        editor.session.deployStatus.set('deployed');
        page.readStatus();
        expect(page.publishOff()).toBe(false);
    });

    it('closes on the entry\'s own page on the site, in the language on screen, saving first (VE-D86)', async () => {
        const leave = vi.spyOn(page as any, 'leaveFor').mockImplementation(() => undefined);
        editor.session.publishedSlug.set('first-post');
        editor.session.unsaved = true;
        await page.close();
        expect(editor.saveAsDraft).toHaveBeenCalled();
        expect(leave).toHaveBeenLastCalledWith('/articles/first-post');
        editor.session.activeLang.set('hi');
        await page.close();
        expect(leave).toHaveBeenLastCalledWith('/hi/articles/first-post');
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('closes back to the site page it was opened from, and to the entries while the entry has no page', async () => {
        const leave = vi.spyOn(page as any, 'leaveFor').mockImplementation(() => undefined);
        await page.close();
        expect(leave).not.toHaveBeenCalled();
        expect(router.navigate).toHaveBeenCalledWith(['/admin/contents', 'articles']);
        (page as any).openedFrom = '/articles';
        await page.close();
        expect(leave).toHaveBeenCalledWith('/articles');
    });

    it('stays on Close, with the panel open on why, when the save did not land', async () => {
        const leave = vi.spyOn(page as any, 'leaveFor').mockImplementation(() => undefined);
        editor.session.publishedSlug.set('first-post');
        editor.session.unsaved = true;
        editor.saveAsDraft.mockImplementation(async () => { editor.session.saveFailed.set(true); });
        await page.close();
        expect(leave).not.toHaveBeenCalled();
        expect(page.panel.open()).toBe(true);
    });

    it('closes the panel on Escape, but leaves Escape to a dialog over the screen', () => {
        page.panel.setOpen(true);
        const dialog = document.createElement('div');
        dialog.className = 'cdk-overlay-container';
        dialog.innerHTML = '<div class="mat-mdc-dialog-container"></div>';
        document.body.appendChild(dialog);
        page.onKey(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(page.panel.open()).toBe(true);
        dialog.remove();
        const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        page.onKey(event);
        expect(page.panel.open()).toBe(false);
        expect(event.defaultPrevented).toBe(true);
    });

    it('asks before leaving with work not stored, as the form editor does', () => {
        expect(page.hasUnsavedChanges()).toBe(false);
        editor.session.unsaved = true;
        expect(page.hasUnsavedChanges()).toBe(true);
    });

    describe('editing in place (VE-D16)', () => {
        const spot = (field: string, el: HTMLElement = document.createElement('span')) =>
            ({ el, key: field, field, builtin: !field.includes('-'), kind: 'popover', attr: '', row: null }) as never;

        it('writes typed values through the form editor, as its own boxes do', () => {
            page.setText('title', 'Concert night');
            expect(editor.pageTitle).toBe('Concert night');
            expect(editor.createSlag).toHaveBeenCalled();
            expect(editor.triggerAutoSave).toHaveBeenCalled();
            page.setText('summary', 'Longer');
            expect(editor.publishForm.get('summary')!.setValue).toHaveBeenCalledWith('Longer');
            page.setText('events-venue', 'Big hall');
            expect(editor.onCustomFieldChange).toHaveBeenCalledWith('events-venue', 'Big hall');
            editor.triggerAutoSave.mockClear();
            page.setText('title', 'Concert night');
            expect(editor.triggerAutoSave).not.toHaveBeenCalled();
            page.setRich('content', '<p>New</p>');
            expect(editor.passEditorContentToParent).toHaveBeenCalledWith('<p>New</p>');
            page.setRich('events-notes', '<p>N</p>');
            expect(editor.onCustomFieldChange).toHaveBeenCalledWith('events-notes', '<p>N</p>');
        });

        it('shows what can be changed when the page is drawn, once, and the switch outlines it until turned off', () => {
            const frame = document.createElement('iframe');
            document.body.appendChild(frame);
            const doc = frame.contentDocument!;
            doc.body.innerHTML = '<h1 data-arc-edit-kind="text">T</h1><p id="fixed">Fixed words</p>';
            const flash = vi.spyOn(EditableReveal.prototype, 'flash').mockReturnValue(true);
            try {
                (page as any).pageDrawn(doc);
                (page as any).pageDrawn(doc);
                expect(flash).toHaveBeenCalledTimes(1);
                expect(page.showEditable()).toBe(false);
                page.toggleShowEditable();
                expect(doc.documentElement.hasAttribute('data-arc-show-edit')).toBe(true);
                expect(readShowEditable()).toBe(true);
                page.toggleShowEditable();
                expect(doc.documentElement.hasAttribute('data-arc-show-edit')).toBe(false);
                // A click on fixed words: the note, with a hint's words when the value has one.
                const explain = vi.spyOn(page.reveal!, 'explainFixed').mockReturnValue(true);
                page.inPlaceHost.fixedClick!(doc.getElementById('fixed')!, 5, 5);
                expect(explain).toHaveBeenCalledWith(doc.getElementById('fixed'), 5, 5,
                    expect.objectContaining({ lead: (page as any).transloco.translate('admin.edit_page.fixed_text') }));
            } finally {
                flash.mockRestore();
                localStorage.clear();
                frame.remove();
            }
        });

        it('holds the page in the session while a spot is typed in', () => {
            page.inPlaceHost.hold(true);
            expect(editor.session.holdPreview).toHaveBeenCalledWith(true);
        });

        it('picks an image at once for an empty image spot, else offers Replace and Remove', () => {
            page.openImage(spot('coverImage'));
            expect(editor.openMediaManager).toHaveBeenCalled();
            expect(page.pop()).toBeNull();
            editor.coverImage = '/c.jpg';
            page.openImage(spot('coverImage'));
            expect(page.pop()?.image).toBe(true);
            page.removeImage();
            expect(editor.removeCoverImage).toHaveBeenCalled();
            expect(page.pop()).toBeNull();
            editor.customFieldValues['events-poster'] = '/p.jpg';
            page.openImage(spot('events-poster'));
            page.replaceImage();
            expect(editor.openMediaManagerForField).toHaveBeenCalledWith('events-poster', 'events-poster');
        });

        it('puts the form editor\'s own control for a field in the box, and back in the panel after', () => {
            const panel = document.createElement('div');
            panel.innerHTML = '<div id="req-events-price"><label for="p">Price</label><input id="p" type="number"></div>';
            document.body.appendChild(panel);
            const body = document.createElement('div');
            page.popBody = { nativeElement: body } as never;
            page.openPopover(spot('events-price'));
            expect(editor.activeTab).toBe('basic');
            expect(body.querySelector('#req-events-price')).not.toBeNull();
            expect(page.pop()?.image).toBe(false);
            page.closePopover();
            expect(panel.querySelector('#req-events-price')).not.toBeNull();
            expect(body.children).toHaveLength(0);
            expect(page.pop()).toBeNull();
            // The panel is back on the tab it was on before the box (review L3).
            expect(editor.activeTab).toBe('seo');
            panel.remove();
        });

        it('leaves the panel on its tab when the box closes because work starts in the panel', () => {
            const panel = document.createElement('div');
            panel.innerHTML = '<div id="req-events-price"><input type="number"></div>';
            document.body.appendChild(panel);
            page.popBody = { nativeElement: document.createElement('div') } as never;
            page.openPopover(spot('events-price'));
            expect(editor.activeTab).toBe('basic');
            page.panelInUse();
            expect(page.pop()).toBeNull();
            expect(editor.activeTab).toBe('basic');
            panel.remove();
        });

        it('finds its value again after a change in the box draws the page again (review L1)', () => {
            const panel = document.createElement('div');
            panel.innerHTML = '<div id="req-events-price"><input type="number"></div>';
            document.body.appendChild(panel);
            page.popBody = { nativeElement: document.createElement('div') } as never;
            const box = (top: number) => () => ({ top, bottom: top + 20, left: 100, right: 200, width: 100, height: 20, x: 100, y: top, toJSON: () => ({}) });
            const old = document.createElement('span');
            old.getBoundingClientRect = box(200);
            document.body.appendChild(old);
            page.openPopover(spot('events-price', old));
            // The page is drawn again: the value is a new element now.
            old.remove();
            const drawn = document.createElement('span');
            drawn.getBoundingClientRect = box(300);
            document.body.appendChild(drawn);
            const find = vi.fn(() => ({ ...(spot('events-price', drawn) as object), label: null }));
            page.inPlace = { find } as never;
            page.placePopover();
            expect(page.pop()!.spot.el).toBe(drawn);
            expect(page.pop()!.top).toBe(326);
            page.inPlace = null;
            page.closePopover();
            drawn.remove();
            panel.remove();
        });

        it('keeps the field\'s box on its value as the page scrolls (VE3.11)', () => {
            const panel = document.createElement('div');
            panel.innerHTML = '<div id="req-events-price"><input type="number"></div>';
            document.body.appendChild(panel);
            page.popBody = { nativeElement: document.createElement('div') } as never;
            const el = document.createElement('span');
            document.body.appendChild(el);
            let top = 200;
            el.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 100, right: 200, width: 100, height: 20, x: 100, y: top, toJSON: () => ({}) });
            page.openPopover(spot('events-price', el));
            expect(page.pop()!.top).toBe(226);
            top = 150;
            page.placePopover();
            expect(page.pop()!.top).toBe(176);
            expect(page.pop()!.left).toBe(100);
            page.closePopover();
            el.remove();
            panel.remove();
        });

        it('opens the panel on a field with no control to move', () => {
            vi.useFakeTimers();
            page.openPopover(spot('tags'));
            expect(page.panel.open()).toBe(true);
            vi.advanceTimersByTime(300);
            expect(editor.focusField).toHaveBeenCalledWith('tags', undefined);
            vi.useRealTimers();
        });

        it('closes a box before the panel on Escape', () => {
            page.panel.setOpen(true);
            editor.coverImage = '/c.jpg';
            page.openImage(spot('coverImage'));
            page.onKey(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
            expect(page.pop()).toBeNull();
            expect(page.panel.open()).toBe(true);
        });
    });

    it('offers the site\'s languages on a multilingual site, edits a translation, and locks what every language shares', async () => {
        page.readStatus();
        expect(page.langs()).toEqual([]);
        editor.session.showLanguageBar.set(true);
        page.readStatus();
        expect(page.langs().map((l) => l.code)).toEqual(['en', 'hi']);
        expect(page.sharedField('events-price', false)).toBe(false);
        await page.switchLanguage('hi');
        expect(editor.switchLanguage).toHaveBeenCalledWith('hi');
        expect(page.lang()).toBe('hi');
        // A number is the same in every language; the title and body are translated.
        expect(page.sharedField('events-price', false)).toBe(true);
        expect(page.sharedField('coverImage', true)).toBe(true);
        expect(page.sharedField('title', true)).toBe(false);
        expect(page.sharedField('content', true)).toBe(false);
    });

    describe('rows of a repeating field (VE-D30 to VE-D35)', () => {
        const faqDef = { key: 'events-faq', label: 'FAQ', type: 'faq' };
        let rows: Record<string, unknown>[];
        let heading: string;

        beforeEach(() => {
            vi.useFakeTimers();
            rows = [
                { id: 'a', position: 1, question: 'One?', answer: 'Yes.' },
                { id: 'b', position: 2, question: 'Two?', answer: 'No.' },
            ];
            heading = '';
            Object.assign(editor, {
                currentFields: [faqDef],
                repeaterRows: vi.fn(() => rows),
                repeaterHeading: vi.fn(() => heading),
                onRepeaterRowsChange: vi.fn((_key: string, next: Record<string, unknown>[]) => { rows = next; }),
                onRepeaterHeadingChange: vi.fn((_def: unknown, value: string) => { heading = value; }),
                baseRepeaterPlaceholders: vi.fn(() => ({ a: { question: 'One?' } })),
                baseRepeaterHeading: vi.fn(() => 'Questions'),
            });
            page.bar.set({ field: 'events-faq', id: 'a', top: 0, left: 0, across: false, locked: false, label: 'Question', first: true, last: false });
        });

        afterEach(() => vi.useRealTimers());

        const info = (extra: object) => ({ key: 'faq', field: 'events-faq', builtin: false, attr: '', row: null, kind: 'text' as const, ...extra });

        it('reads and writes a row\'s words by the row\'s id, as the form\'s row editor does', () => {
            expect(page.partText(info({ rowId: 'b', sub: 'question' }))).toBe('Two?');
            page.setPartText(info({ rowId: 'b', sub: 'question' }), 'Three?');
            expect(editor['onRepeaterRowsChange']).toHaveBeenCalledWith('events-faq', expect.any(Array));
            expect(rows.map((r) => r['question'])).toEqual(['One?', 'Three?']);
            expect(rows.map((r) => r['id'])).toEqual(['a', 'b']);
        });

        it('writes a section heading through the field\'s heading', () => {
            page.setPartText(info({ heading: true }), 'Asked often');
            expect(editor['onRepeaterHeadingChange']).toHaveBeenCalledWith(faqDef, 'Asked often');
            expect(page.partText(info({ heading: true }))).toBe('Asked often');
        });

        it('Add after puts a blank row after this one and opens it once drawn', () => {
            const openWhenDrawn = vi.fn();
            page.inPlace = { leave: vi.fn(), openWhenDrawn } as never;
            page.rowAddAfter();
            expect(rows.map((r) => r['position'])).toEqual([1, 2, 3]);
            expect(rows[0]['id']).toBe('a');
            expect(rows[1]['question']).toBe('');
            expect(openWhenDrawn).toHaveBeenCalledWith(rows[1]['id']);
        });

        it('moves a row and keeps every id', () => {
            page.rowMove(1);
            expect(rows.map((r) => `${r['id']}${r['position']}`)).toEqual(['b1', 'a2']);
        });

        it('removes at once, and Undo puts the row back in its place', () => {
            page.rowRemove();
            expect(rows.map((r) => r['id'])).toEqual(['b']);
            expect(page.undo()?.text).toContain('removed');
            page.undoRemove();
            expect(rows.map((r) => `${r['id']}${r['position']}`)).toEqual(['a1', 'b2']);
            expect(page.undo()).toBeNull();
        });

        it('Remove closes a box open on that row, and the next row\'s bar waits for the pointer to move (review L)', () => {
            const holdRowsUntilMoved = vi.fn();
            page.inPlace = { leave: vi.fn(), holdRowsUntilMoved } as never;
            page.pop.set({ title: 'Photo', top: 0, left: 0, image: true, spot: { ...(info({ rowId: 'a', sub: 'question' }) as object), el: document.createElement('img'), label: null } as never });
            page.rowRemove();
            expect(page.pop()).toBeNull();
            expect(page.bar()).toBeNull();
            expect(holdRowsUntilMoved).toHaveBeenCalled();
            page.inPlace = null;
        });

        it('names a row value for a screen reader by its own name and its row, a heading as the field\'s (review L)', () => {
            const translate = vi.spyOn((page as any).transloco, 'translate');
            page.spotName(info({ rowId: 'b', sub: 'answer' }) as never);
            expect(translate).toHaveBeenCalledWith('admin.edit_page.row_part_name', expect.objectContaining({ n: 2 }));
            // The value that is the row itself (an FAQ's question) is named by the row alone.
            page.spotName(info({ rowId: 'b', sub: 'question' }) as never);
            expect(translate).toHaveBeenCalledWith('admin.edit_page.row_number', expect.objectContaining({ n: 2 }));
            page.spotName(info({ heading: true }) as never);
            expect(translate).toHaveBeenCalledWith('admin.edit_page.heading_name', expect.anything());
            // A value of its own field is named for the field.
            expect(page.spotName(info({}) as never)).toBe('FAQ');
        });

        it('the Undo note goes by itself; a blank row goes with no note', () => {
            page.rowRemove();
            vi.advanceTimersByTime(8100);
            expect(page.undo()).toBeNull();
            rows = [{ id: 'a', position: 1, question: '', answer: '' }];
            page.bar.set({ field: 'events-faq', id: 'a', top: 0, left: 0, across: false, locked: false, label: 'Question', first: true, last: true });
            page.rowRemove();
            expect(rows).toEqual([]);
            expect(page.undo()).toBeNull();
        });

        it('changes nothing in a translation: rows are arranged in the default language', () => {
            editor.session.isTranslating.set(true);
            page.bar.update((b) => (b ? { ...b, locked: true } : b));
            page.rowMove(1);
            page.rowRemove();
            page.rowAdd('events-faq', 'a');
            expect(editor['onRepeaterRowsChange']).not.toHaveBeenCalled();
            expect(page.emptyList('events-faq')).toEqual({ text: expect.any(String), add: false });
        });

        it('Cancel on a row just added and still blank takes the row away; on a row with words it does not (VE-D37)', () => {
            page.inPlace = { leave: vi.fn(), openWhenDrawn: vi.fn() } as never;
            page.rowAddAfter();
            const added = rows[1]['id'] as string;
            const spot = { key: 'faq', field: 'events-faq', builtin: false, attr: '', row: null, kind: 'text' as const, rowId: added, sub: 'question', el: document.createElement('span'), label: null };
            page.spotCancelled(spot);
            expect(rows.map((r) => r['id'])).toEqual(['a', 'b']);
            page.spotCancelled({ ...spot, rowId: 'a' });
            expect(rows.map((r) => r['id'])).toEqual(['a', 'b']);
        });

        it('places Done and Cancel at the value\'s bottom right, inside the window, hidden when out of sight', () => {
            const el = document.createElement('h3');
            document.body.appendChild(el);
            let box = { left: 20, top: 100, right: 60, bottom: 120, width: 40, height: 20 };
            el.getBoundingClientRect = () => box as DOMRect;
            page.frame = { nativeElement: { getBoundingClientRect: () => ({ left: 0, top: 40, right: 1000, bottom: 740, width: 1000, height: 700 }) } } as never;
            page.inPlace = { current: () => ({ kind: 'text', el }) } as never;
            Object.defineProperty(document.documentElement, 'clientWidth', { value: 1000, configurable: true });
            page.syncSpotActions();
            // A short value near the left edge: the pair stays inside the window.
            expect(page.spotActions()).toEqual({ top: 40 + 120 + 6, left: 170 + 8 });
            box = { left: 300, top: 100, right: 700, bottom: 1200, width: 400, height: 1100 };
            page.syncSpotActions();
            // Taller than the window: held at the window's bottom.
            expect(page.spotActions()).toEqual({ top: 40 + 700 - 28 - 8, left: 700 });
            box = { left: 300, top: -300, right: 700, bottom: -10, width: 400, height: 290 };
            page.syncSpotActions();
            expect(page.spotActions()).toBeNull();
            delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
            el.remove();
        });

        it('moves Done and Cancel beside the value when below it they would cover words (review M10)', () => {
            const el = document.createElement('h3');
            const next = document.createElement('p');
            next.textContent = 'Ready in a minute';
            document.body.append(el, next);
            el.getBoundingClientRect = () => ({ left: 20, top: 100, right: 300, bottom: 120, width: 280, height: 20 }) as DOMRect;
            page.frame = { nativeElement: { getBoundingClientRect: () => ({ left: 0, top: 40, right: 1000, bottom: 740, width: 1000, height: 700 }) } } as never;
            page.inPlace = { current: () => ({ kind: 'text', el }) } as never;
            Object.defineProperty(document.documentElement, 'clientWidth', { value: 1000, configurable: true });
            const doc = document as Document & { elementFromPoint?: unknown };
            const realRange = document.createRange.bind(document);
            // The next line's words sit just under the value.
            doc.elementFromPoint = (_x: number, y: number) => (y > 120 && y < 150 ? next : null);
            (document as Document & { createRange: () => Range }).createRange = () => {
                const range = realRange();
                (range as Range & { getClientRects: () => DOMRect[] }).getClientRects = () => [{ left: 20, top: 128, right: 300, bottom: 146, width: 280, height: 18 } as DOMRect];
                return range;
            };
            try {
                page.syncSpotActions();
                // Beside the value's last line, not over the next line.
                expect(page.spotActions()).toEqual({ top: 40 + 120 - 28, left: 300 + 8 + 150 });
            } finally {
                (document as Document & { createRange: () => Range }).createRange = realRange;
                delete doc.elementFromPoint;
                delete (document.documentElement as unknown as { clientWidth?: number }).clientWidth;
                el.remove();
                next.remove();
            }
        });

        it('Done leaves the value and Cancel cancels it', () => {
            const inPlace = { leave: vi.fn(), cancel: vi.fn(), current: vi.fn(() => null) };
            page.inPlace = inPlace as never;
            page.spotDone();
            page.spotCancel();
            expect(inPlace.leave).toHaveBeenCalled();
            expect(inPlace.cancel).toHaveBeenCalled();
            page.syncSpotActions();
            expect(page.spotActions()).toBeNull();
        });

        it('a language switch ends Undo, so a row is never put back into a translation', async () => {
            page.rowRemove();
            expect(page.undo()).not.toBeNull();
            page.inPlace = { leave: vi.fn(), mark: vi.fn() } as never;
            await page.switchLanguage('hi');
            expect(page.undo()).toBeNull();
            page.undoRemove();
            expect(rows.map((r) => r['id'])).toEqual(['b']);
        });

        it('a blank row going leaves an earlier row\'s Undo in place', () => {
            page.rowRemove();
            rows = [...rows, { id: 'z', position: 2, question: '', answer: '' }];
            page.bar.set({ field: 'events-faq', id: 'z', top: 0, left: 0, across: false, locked: false, label: 'Question', first: false, last: true });
            page.rowRemove();
            expect(page.undo()?.row['id']).toBe('a');
        });

        it('after a move the bar stays with its row, but still goes when the pointer leaves', () => {
            page.inPlace = { leave: vi.fn() } as never;
            page.rowMove(1);
            const other = document.createElement('div');
            page.rowHover(other);
            expect(page.bar()?.id).toBe('a');
            page.rowHover(null);
            vi.advanceTimersByTime(500);
            expect(page.bar()).toBeNull();
        });

        it('an empty video box takes a video away, never the photo', () => {
            const gallery = { key: 'events-media', label: 'Media', type: 'gallery' };
            let media: Record<string, unknown>[] = [{ id: 'g', position: 1, image: 'p.jpg', video: '', caption: '' }];
            Object.assign(editor, {
                currentFields: [faqDef, gallery],
                repeaterRows: vi.fn((def: { key: string }) => (def.key === 'events-media' ? media : rows)),
                onRepeaterRowsChange: vi.fn((key: string, next: Record<string, unknown>[]) => { if (key === 'events-media') media = next; else rows = next; }),
            });
            const spot = { key: 'media', field: 'events-media', builtin: false, attr: 'src', row: null, kind: 'image' as const, rowId: 'g', sub: 'image', el: document.createElement('img'), label: null };
            const open = () => page.pop.set({ title: '', top: 0, left: 0, image: true, spot, video: '' });
            open();
            page.setRowVideo('');
            expect(media[0]['image']).toBe('p.jpg');
            open();
            page.setRowVideo('not a link');
            expect(page.videoError()).toBe(true);
            expect(media[0]['image']).toBe('p.jpg');
            page.setRowVideo('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
            expect(media[0]).toMatchObject({ image: '', video: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
            open();
            page.setRowVideo('');
            expect(media[0]['video']).toBe('');
        });

        it('the map box writes a map row\'s address and point, and clears them (VE-D34)', () => {
            const where = { key: 'events-where', label: 'Where', type: 'maplocation' };
            let places: Record<string, unknown>[] = [{ id: 'm', position: 1, label: 'Shop', address: '', lat: null, lng: null, zoom: null }];
            Object.assign(editor, {
                currentFields: [faqDef, where],
                repeaterRows: vi.fn((def: { key: string }) => (def.key === 'events-where' ? places : rows)),
                onRepeaterRowsChange: vi.fn((key: string, next: Record<string, unknown>[]) => { if (key === 'events-where') places = next; else rows = next; }),
            });
            const el = document.createElement('p');
            document.body.appendChild(el);
            page.openPopover({ key: 'where', field: 'events-where', builtin: false, attr: '', row: null, kind: 'popover', rowId: 'm', sub: 'address', el, label: null });
            expect(page.pop()?.location).toEqual({ address: '', lat: null, lng: null, zoom: null });
            page.rowLocationPicked({ address: '1 High St', lat: 51.5, lng: -0.1, zoom: 16 });
            expect(places[0]).toMatchObject({ label: 'Shop', address: '1 High St', lat: 51.5, lng: -0.1, zoom: 16 });
            expect(page.pop()?.location?.address).toBe('1 High St');
            page.rowLocationCleared();
            expect(places[0]).toMatchObject({ address: '', lat: null, lng: null, zoom: null });
            // The box fits in the window: never wider than the room on the right, never past the bottom.
            expect(page.pop()!.left).toBeLessThanOrEqual(window.innerWidth - 440 - 8);
            expect(page.pop()!.top + page.pop()!.maxHeight!).toBeLessThanOrEqual(window.innerHeight);
            // In a translation the point does not move.
            editor.session.isTranslating.set(true);
            page.rowLocationPicked({ address: 'x', lat: 1, lng: 2, zoom: 3 });
            expect(places[0]['lat']).toBeNull();
            el.remove();
        });

        it('in a translation a map row\'s point is shared and its address typed', () => {
            const where = { key: 'events-where', label: 'Where', type: 'maplocation' };
            Object.assign(editor, { currentFields: [faqDef, where] });
            editor.session.isTranslating.set(true);
            const spot = { key: 'where', field: 'events-where', builtin: false, attr: '', row: null, rowId: 'm', sub: 'address' };
            expect(page.sharedField('events-where', false, { ...spot, kind: 'popover' })).toBe(true);
            expect(page.sharedField('events-where', false, { ...spot, kind: 'text' })).toBe(false);
        });

        it('an empty list adds its first row; in a translation a row\'s words are typed, its picture shared', () => {
            expect(page.emptyList('events-faq')?.add).toBe(true);
            expect(page.emptyList('events-price')).toBeNull();
            editor.session.isTranslating.set(true);
            expect(page.sharedField('events-faq', false, info({ rowId: 'a', sub: 'question' }))).toBe(false);
            expect(page.sharedField('events-faq', false, info({ heading: true }))).toBe(false);
        });

        it('shows a row value not translated yet with the default language\'s words', () => {
            editor.session.isTranslating.set(true);
            expect(page.placeholderFor('events-faq', null, info({ rowId: 'a', sub: 'question' }))).toBe('One?');
            expect(page.placeholderFor('events-faq', null, info({ heading: true }))).toBe('Questions');
        });
    });

    it('opens the panel for a field the form editor asks for that the page does not show', () => {
        expect(page.hooks.reveal('price')).toBe(false);
        page.hooks.openPanel();
        expect(page.panel.open()).toBe(true);
    });
});

describe('textPos', () => {
    it('finds the clicked text in the editor, the same piece of several alike, else nothing', () => {
        const el = document.createElement('div');
        const editor = new Editor({ element: el, extensions: [StarterKit], content: '<p>Same</p><p><strong>Same</strong> and more</p>' });
        try {
            const second = textPos(editor, { data: 'Same', nth: 1, offset: 2 })!;
            expect(editor.state.doc.textBetween(second, second + 2)).toBe('me');
            expect(editor.state.doc.resolve(second).parent.textContent).toBe('Same and more');
            expect(textPos(editor, { data: 'Missing', nth: 0, offset: 0 })).toBeNull();
            expect(textPos(editor, undefined)).toBeNull();
        } finally {
            editor.destroy();
        }
    });
});

describe('inSentence', () => {
    it('puts a label inside "Add ..." with a small first letter, and leaves an acronym and a title-case name alone', () => {
        expect(inSentence('Cover image')).toBe('cover image');
        expect(inSentence('London Office')).toBe('London Office');
        expect(inSentence('FAQ')).toBe('FAQ');
        expect(inSentence('URL slug')).toBe('URL slug');
        expect(inSentence('टिकट मूल्य')).toBe('टिकट मूल्य');
    });
});

describe('the Page settings panel scrolls (layout rules)', () => {
    // jsdom draws no layout, so the rules themselves are checked: without them the form
    // editor grows to its full height, its own list never scrolls and a jump to a field
    // scrolls the clipped panel instead, pushing the tabs out of sight.
    // The screen's styles, shared with a page's Visual Editor (edit-screen.css).
    const source = readFileSync(resolve(__dirname, 'edit-screen.css'), 'utf8');

    it('holds the form editor to the panel height', () => {
        expect(source).toMatch(/\.arc-ed-panel-body > arc-create-content \{[^}]*min-height: 0;[^}]*height: 100%;/);
    });

    it('clips the panel body so a jump to a field cannot scroll it', () => {
        expect(source).toMatch(/\.arc-ed-panel-body \{[^}]*overflow: clip;/);
    });
});

describe('Full width and Phone slide into each other (layout rules)', () => {
    const edit = readFileSync(resolve(__dirname, 'edit-screen.css'), 'utf8');
    const preview = readFileSync(resolve(__dirname, '../preview/content-preview.component.ts'), 'utf8');

    it('the edit screen\'s page slides its width, centred, and not for someone who asks for less motion', () => {
        expect(edit).toMatch(/\.arc-ed-stage \{[^}]*justify-content: center;/);
        expect(edit).toMatch(/\.arc-ed-frame \{[^}]*transition: width \.3s ease/);
        expect(edit).toMatch(/prefers-reduced-motion: reduce\) \{ \.arc-ed-panel, \.arc-ed-frame \{ transition: none; \}/);
    });

    it('the preview window does the same', () => {
        expect(preview).toMatch(/\.arc-pv-frame \{[^}]*transition: max-width \.3s ease/);
        expect(preview).toMatch(/prefers-reduced-motion: reduce\) \{ \.arc-pv-frame \{ transition: none; \}/);
    });
});
