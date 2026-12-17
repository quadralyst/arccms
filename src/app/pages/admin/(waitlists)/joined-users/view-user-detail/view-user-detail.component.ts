/**
 * One sign-up, in a side panel: their answers, where they came from, their tags
 * and the admin's notes on them.
 */

import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, OnInit, OnChanges, SimpleChanges, Injector, inject, runInInjectionContext, signal, computed } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Firestore, collection, getDocs, addDoc, deleteDoc, doc, updateDoc, orderBy, query, Timestamp } from '@angular/fire/firestore';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { IWaitlistUserTag } from '../waitlist-user-tags.model';
import { IWaitlistUserNote, getWaitlistUserNotesPath } from '../waitlist-user-notes.model';
import { WaitlistUserTagsStore } from '../waitlist-user-tags.store';
import { GlobalService } from '../../../../../../shared/services/global.service';
import { ISignupMetadata } from '../../../../waitlist/signup-metadata.model';
import { VisitDetailsComponent } from '../../../../../core/visit/visit-details.component';
import { LoaderComponent } from '../../../../../../shared/components/loader/loader.component';
import { NotifyService } from '../../../../../../shared/services/notify.service';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { toSignal } from '@angular/core/rxjs-interop';

interface WaitlistUser {
    id: string;
    email: string;
    firstName: string;
    emailVerified: boolean;
    isConfirmed: boolean;
    signupTimestamp: any;
    verifiedAt?: any;
    formData?: Record<string, any>;
    tags?: string[];
    signupMetadata?: ISignupMetadata;
}

@Component({
    selector: 'arc-view-user-detail',
    templateUrl: './view-user-detail.component.html',
    styleUrls: ['./view-user-detail.component.scss'],
    standalone: true,
    imports: [
        LoaderComponent, CommonModule,
        FormsModule,
        MatIconModule,
        MatButtonModule,
        TranslocoPipe,
        VisitDetailsComponent,
    ],
})
export class ViewUserDetailComponent implements OnInit, OnChanges {
    @Input() user: WaitlistUser | null = null;
    @Input() waitlistId: string = '';
    @Output() close = new EventEmitter<void>();
    @Output() userUpdated = new EventEmitter<WaitlistUser>();

    private firestore = inject(Firestore);
    private tagsStore = inject(WaitlistUserTagsStore);
    public globalService = inject(GlobalService);
    private injector = inject(Injector);
    private notify = inject(NotifyService);
    private transloco = inject(TranslocoService);
    /** The admin language, so the details below re-read their words when it changes. */
    private lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

    // User signal for reactive computed properties
    private userSignal = signal<WaitlistUser | null>(null);

    // Notes state
    notes = signal<IWaitlistUserNote[]>([]);
    newNoteContent = signal<string>('');
    isLoadingNotes = signal(false);
    isSavingNote = signal(false);

    // Note editing state
    editingNoteId = signal<string | null>(null);
    editNoteContent = signal<string>('');

    // Tags state
    allTags = computed(() => this.tagsStore.items());
    selectedTags = signal<IWaitlistUserTag[]>([]);
    tagSearchTerm = signal<string>('');
    showTagDropdown = signal(false);
    filteredTags = computed(() => {
        const term = this.tagSearchTerm().toLowerCase();
        const selected = this.selectedTags();
        return this.allTags().filter(tag =>
            tag.label.toLowerCase().includes(term) &&
            !selected.some(s => s.id === tag.id)
        );
    });
    isSavingTags = signal(false);

    // Form data keys for display - uses userSignal for reactivity
    formDataEntries = computed(() => {
        const user = this.userSignal();
        if (!user?.formData) return [];
        this.lang();
        return Object.entries(user.formData).map(([key, value]) => ({
            key,
            label: this.formatFieldLabel(key),
            value: this.formatFieldValue(value)
        }));
    });

    /** The visit details this signup recorded (core/visit/visit-details.component.ts). */
    signupMetadata = computed(() => this.userSignal()?.signupMetadata ?? null);
    hasSignupMetadata = computed(() => VisitDetailsComponent.hasAny(this.signupMetadata()));

    ngOnInit(): void {
        if (this.waitlistId) {
            this.tagsStore.setWaitlistId(this.waitlistId);
            this.loadTags();
        }
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['user'] && this.user) {
            // Update signal for reactive computed
            this.userSignal.set(this.user);
            this.loadNotes();
            this.loadUserTags();
        }
        if (changes['waitlistId'] && this.waitlistId) {
            this.tagsStore.setWaitlistId(this.waitlistId);
            this.loadTags();
        }
    }

    closePanel(): void {
        this.close.emit();
    }

    // --- Notes Methods ---

    async loadNotes(): Promise<void> {
        if (!this.user || !this.waitlistId) return;

        this.isLoadingNotes.set(true);
        try {
            const notesPath = getWaitlistUserNotesPath(this.waitlistId, this.user.id);
            const notesRef = runInInjectionContext(this.injector, () => collection(this.firestore, notesPath));
            const q = runInInjectionContext(this.injector, () => query(notesRef, orderBy('createdAt', 'desc')));
            const snapshot = await runInInjectionContext(this.injector, () => getDocs(q));

            const notesList: IWaitlistUserNote[] = [];
            snapshot.forEach((doc) => {
                notesList.push({ id: doc.id, ...doc.data() } as IWaitlistUserNote);
            });
            this.notes.set(notesList);
        } catch (error) {
            console.error('Error loading notes:', error);
            this.notify.error('admin.forms.detail.notes_load_failed');
        } finally {
            this.isLoadingNotes.set(false);
        }
    }

    async addNote(): Promise<void> {
        const content = this.newNoteContent().trim();
        if (!content || !this.user || !this.waitlistId) return;

        this.isSavingNote.set(true);
        try {
            const notesPath = getWaitlistUserNotesPath(this.waitlistId, this.user.id);
            const notesRef = collection(this.firestore, notesPath);
            await addDoc(notesRef, {
                content,
                createdAt: Timestamp.now(),
            });
            this.newNoteContent.set('');
            await this.loadNotes();
        } catch (error) {
            console.error('Error adding note:', error);
            this.notify.error('admin.forms.detail.note_save_failed');
        } finally {
            this.isSavingNote.set(false);
        }
    }

    async deleteNote(note: IWaitlistUserNote): Promise<void> {
        if (!this.user || !this.waitlistId) return;

        try {
            const notesPath = getWaitlistUserNotesPath(this.waitlistId, this.user.id);
            const noteRef = doc(this.firestore, notesPath, note.id);
            await deleteDoc(noteRef);
            await this.loadNotes();
        } catch (error) {
            console.error('Error deleting note:', error);
            this.notify.error('admin.forms.detail.note_delete_failed');
        }
    }

    startEditNote(note: IWaitlistUserNote): void {
        this.editingNoteId.set(note.id);
        this.editNoteContent.set(note.content);
    }

    cancelEditNote(): void {
        this.editingNoteId.set(null);
        this.editNoteContent.set('');
    }

    async saveEditedNote(note: IWaitlistUserNote): Promise<void> {
        if (!this.user || !this.waitlistId) return;

        const content = this.editNoteContent().trim();
        if (!content) return;

        this.isSavingNote.set(true);
        try {
            const notesPath = getWaitlistUserNotesPath(this.waitlistId, this.user.id);
            const noteRef = doc(this.firestore, notesPath, note.id);
            await updateDoc(noteRef, { content });
            this.editingNoteId.set(null);
            this.editNoteContent.set('');
            await this.loadNotes();
        } catch (error) {
            console.error('Error updating note:', error);
            this.notify.error('admin.forms.detail.note_save_failed');
        } finally {
            this.isSavingNote.set(false);
        }
    }

    // --- Tags Methods ---

    loadTags(): void {
        this.tagsStore.getAll({
            limitCount: 100,
            currentPageNumber: 0,
            previousPageNumber: -1
        });
    }

    loadUserTags(): void {
        if (!this.user?.tags) {
            this.selectedTags.set([]);
            return;
        }

        // Match user's tag IDs with full tag objects
        const userTagIds = this.user.tags;
        const matchedTags = this.allTags().filter(tag => userTagIds.includes(tag.id));
        this.selectedTags.set(matchedTags);
    }

    onTagSearchInput(event: Event): void {
        const value = (event.target as HTMLInputElement).value;
        this.tagSearchTerm.set(value);
    }

    onTagSearchFocus(): void {
        this.showTagDropdown.set(true);
    }

    onTagSearchBlur(): void {
        // Delay to allow click events on dropdown
        setTimeout(() => this.showTagDropdown.set(false), 200);
    }

    selectTag(tag: IWaitlistUserTag): void {
        this.selectedTags.update(tags => [...tags, tag]);
        this.tagSearchTerm.set('');
        this.saveTags();
    }

    removeTag(tag: IWaitlistUserTag): void {
        this.selectedTags.update(tags => tags.filter(t => t.id !== tag.id));
        this.saveTags();
    }

    async createTag(): Promise<void> {
        const label = this.tagSearchTerm().trim();
        if (!label || !this.waitlistId) return;

        const tagData = this.tagsStore.addTagWithAutoColor(label);

        // Create the new tag
        this.tagsStore.add({
            ...tagData,
            waitlistId: this.waitlistId,
            usageCount: 1,
        } as any).subscribe({
            next: (newTagId) => {
                this.tagSearchTerm.set('');

                // Create a tag object with the new ID and auto-assign it
                const newTag: IWaitlistUserTag = {
                    id: newTagId,
                    ...tagData,
                    waitlistId: this.waitlistId,
                    usageCount: 1,
                } as IWaitlistUserTag;

                this.selectedTags.update(tags => [...tags, newTag]);
                this.saveTags();
                this.loadTags();
            },
            error: (error) => {
                console.error('Error creating tag:', error);
                this.notify.error('admin.forms.tags.add_failed');
            }
        });
    }

    hasMatchingTag(): boolean {
        const term = this.tagSearchTerm().toLowerCase();
        return this.allTags().some(tag => tag.label.toLowerCase() === term);
    }

    async saveTags(): Promise<void> {
        if (!this.user || !this.waitlistId) return;

        this.isSavingTags.set(true);
        try {
            const userRef = doc(this.firestore, `Waitlists/${this.waitlistId}/users`, this.user.id);
            const tagIds = this.selectedTags().map(t => t.id);
            await updateDoc(userRef, { tags: tagIds });
            this.userUpdated.emit({ ...this.user, tags: tagIds });
        } catch (error) {
            console.error('Error saving tags:', error);
            this.notify.error('admin.forms.detail.tags_save_failed');
        } finally {
            this.isSavingTags.set(false);
        }
    }

    // --- Formatting Helpers ---

    formatFieldLabel(key: string): string {
        // Convert camelCase or snake_case to Title Case
        return key
            .replace(/([A-Z])/g, ' $1')
            .replace(/_/g, ' ')
            .replace(/^\w/, c => c.toUpperCase())
            .trim();
    }

    formatFieldValue(value: any): string {
        if (value === null || value === undefined) return '-';
        if (typeof value === 'boolean') return this.transloco.translate(value ? 'common.yes' : 'common.no');
        if (Array.isArray(value)) return value.join(', ');
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    }

    formatDate(timestamp: any): string {
        if (!timestamp) return '-';
        const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
        return date.toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    }

    /**
     * Copy text to clipboard
     */
    async copyToClipboard(text: string): Promise<void> {
        await this.globalService.copyToClipboard(text);
    }

}
