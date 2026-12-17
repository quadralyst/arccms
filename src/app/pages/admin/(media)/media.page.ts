import { RouteMeta } from '@analogjs/router';
import { NgClass, NgTemplateOutlet } from '@angular/common';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { TranslocoPipe } from '@jsverse/transloco';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    inject,
    Injector,
    runInInjectionContext,
    signal,
    ViewChild,
    ViewEncapsulation,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MAT_DIALOG_DATA, MatDialog, MatDialogClose, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatListModule } from '@angular/material/list';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatProgressSpinnerModule, ProgressSpinnerMode } from '@angular/material/progress-spinner';
import { doc, DocumentSnapshot, Firestore, getDoc } from '@angular/fire/firestore';
import { firstValueFrom, Subscription } from 'rxjs';
import { DEFAULT_MISC_SETTINGS, IMiscSettings } from '../(settings)/misc/misc-settings.model';
import { DEFAULT_UPLOAD_SETTINGS, MediaUploadSettings, UploadedMedia, uploadSettingsFromMisc } from '../../../../shared/services/file-upload.service';
import { ImageVariant } from '../../../../shared/services/file-upload.service';
import { DEFAULT_IMAGE_SIZE, IMAGE_SIZE_LABELS, IMAGE_SIZES, ImageSize, imageSizeUrls, imageSizeLimits } from '../../../../shared/utils/image-sizes';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { mediaDeleteMessage } from './media-delete-message';
import { FileUploadService } from '../../../../shared/services/file-upload.service';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { MediaItem, PaginationInfo } from '../../../../shared/models/media-manage-modal';
import { MediaManagerService, type MediaUsage } from './media-manager.service';
import { MediaManagerStore } from './media-manager.store';
import { roleGuard } from '../../../guards/role.guard';
import { IconBrowserComponent } from '../../../../shared/components/icon-browser/icon-browser.component';
import { ArcIcon } from '../../../../shared/models/icon.model';
import { escapeHtml } from '../../../../shared/utils/escape-html';
import { ImageCropperComponent, CropImageSize } from '../../../../shared/components/image-cropper/image-cropper.component';
import { CROP_RATIOS, CropRatio, CropRect, cropRatioValue, isWholeImage, scaleCropRect, unsplashCropUrl } from '../../../../shared/utils/image-crop';
import { mimeTypeOfName } from '../../../../shared/services/file-upload.service';
import { ALLOWED_FILE_ACCEPT, defaultTitle, isLibraryDocument, isPdfFile, MediaFileRef } from '../../../../shared/utils/media-files';
import { filterBySearch } from '../../../../shared/utils/media-search';
import { LibraryImage } from './media-manager.service';
import { IMediaFile } from './media-files.model';
import { MediaFilesService } from './media-files.service';
import { MediaFilesTabComponent } from './media-files-tab/media-files-tab.component';
import { MediaFilePanelComponent } from './media-file-panel/media-file-panel.component';
import { MediaDetailsChange, MediaDetailsComponent } from './media-details/media-details.component';
import { PdfImageSaved, PdfImageSource, PdfImageTakerComponent } from './pdf-image-taker/pdf-image-taker.component';
import { MediaPdfTabComponent } from './media-pdf-tab/media-pdf-tab.component';
import { PdfPickerMemory, PdfPlace } from './pdf-picker-memory.service';
import { localPdfSource } from './local-pdf-source';
import { MediaAiTabComponent, type MediaAiEditSource, type MediaAiSaved } from './media-ai-tab/media-ai-tab.component';
import { MEDIA_IMAGE_PURPOSE, MediaAiService, type MediaAiNote, type MediaAiPreset } from './media-ai.service';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { uploadProblem } from './media-upload-problem';
import { TranslationKey } from '../../../core/i18n/translation-keys';
import { MediaOwnerService } from '../../../../shared/services/media-owner.service';

export const routeMeta: RouteMeta = {
    title: 'Media',
    canActivate: [roleGuard],
    data: { allowedRoles: ['admin'] },
};

/** Union type for any selectable media (uploaded or Unsplash) */
export interface SelectableMedia {
    id: string;
    url?: string;
    name?: string;
    /** An upload's details (MF-D21). */
    title?: string;
    alt?: string;
    notes?: string;
    uploadTime?: Date;
    urls?: { regular: string; full?: string; raw?: string; small?: string };
    /** The stored sizes of an upload. Absent on Unsplash results and on uploads older than sizes. */
    variants?: Record<ImageSize, ImageVariant>;
    /** An Unsplash photo's original size, which its crop is measured in. */
    width?: number;
    height?: number;
    /** A library picture made in Create with AI: what made it (AM-D25). */
    ai?: MediaAiNote;
}

/** Shape of a menu item in the media manager tab bar */
interface MediaMenuItem {
    name: string;
    value: string;
    icon?: string;
    /** What this tab produces. Tabs whose kind the caller cannot use are hidden. */
    kind?: 'image' | 'icon' | 'file';
}

/**
 * What a caller passes when opening the Media Manager as a dialog.
 *
 * The two `allow*` flags describe what the caller can accept back. A caller
 * that only understands one of them gets a dialog with only those tabs — and
 * with no tab bar at all, since a single tab is not a choice.
 */
export interface MediaDialogData {
    isDialogOpen: boolean;
    /**
     * What the picker is choosing for, shown as its heading on every tab and
     * step: the field's name ("Hero image"), already in the admin's language.
     * Without it the picker shows no heading, as before.
     */
    title?: string;
    /** Show the upload and Unsplash tabs. Defaults to true. */
    allowImages?: boolean;
    /** Show the Icons tab. Defaults to false. */
    allowIcons?: boolean;
    /**
     * Show the Files tab: documents such as PDFs (docs/features/media.html,
     * Files). Defaults to false in a dialog, so a caller that only knows
     * images never gets a document back. The Media page always shows it.
     */
    allowFiles?: boolean;
    /**
     * Let the admin pick several images in one visit.
     *
     * For a caller that creates one thing per selection — a gallery row per
     * photo — where picking twelve images otherwise means opening this dialog
     * twelve times.
     */
    multiple?: boolean;
    /** Tab to open on, e.g. `icons` for a field that only wants a glyph. */
    initialTab?: string;
    /**
     * The size preselected in the picker — what the caller recommends for
     * the slot being filled (a cover image wants XL; a thumbnail S). M when
     * omitted. The admin can still pick another.
     */
    size?: ImageSize;
    /**
     * The ratio the crop frame opens with when the admin crops: what the
     * caller's slot wants (`1:1` for a square card). Free when omitted. The
     * admin can still pick another.
     */
    cropRatio?: CropRatio;
    /**
     * Create with AI (docs/features/media.html; specs/ai-media-spec.md, AM-D24): what the tab
     * starts with, such as `{ purpose: 'cover-picture', prompt: articleTitle }` with
     * `initialTab: 'ai'`. The admin can change every one before Generate.
     */
    ai?: MediaAiPreset;
}

/** What the dialog hands back when the admin confirms a selection. */
export interface MediaSelection {
    type: 'submit';
    /**
     * The image URL, kept for every existing caller. Empty for an icon
     * selection — a caller that only understands images sees "nothing chosen"
     * rather than a URL that does not resolve.
     */
    mediaUrl: string;
    /** Which kind of thing was picked. Absent on older callers' expectations. */
    kind?: 'image' | 'icon' | 'file';
    /** Present only when `kind` is `icon`. */
    icon?: ArcIcon;
    /**
     * Every image picked, when the caller asked for `multiple`.
     *
     * `mediaUrl` still holds the first of them, so a caller that does not know
     * about this field keeps working rather than receiving nothing.
     */
    mediaUrls?: string[];
    /** The size the admin picked; `mediaUrl` (and `mediaUrls`) already point at it. */
    size?: ImageSize;
    /** The picked image's alt text from the library, when it has one (MF-D22). */
    alt?: string;
    /** Present only when `kind` is `file`; `mediaUrl` is its URL. */
    file?: MediaFileRef;
    /** Every file picked, when the caller asked for `multiple`. */
    files?: MediaFileRef[];
}

/** An image just taken from a PDF, as the picker's grid and Insert see it. */
export function pdfImageToSelectable(saved: PdfImageSaved): SelectableMedia {
    return {
        id: saved.id,
        url: saved.media.downloadURL,
        name: saved.media.name,
        title: saved.media.title,
        uploadTime: saved.media.uploadTime,
        variants: saved.media.variants,
    };
}

/** Whether a picture is already a crop ratio's shape, within 2%. */
export function sameShape(width: number | undefined, height: number | undefined, ratio: string): boolean {
    const [w, h] = ratio.split(':').map(Number);
    if (!width || !height || !w || !h) return false;
    return Math.abs(width / height / (w / h) - 1) < 0.02;
}

/** A library file as the picker hands it back. */
export function mediaFileRef(file: IMediaFile): MediaFileRef {
    const ref: MediaFileRef = { id: file.id, url: file.downloadURL, title: file.title, type: file.type, bytes: file.bytes };
    if (file.pages) ref.pages = file.pages;
    return ref;
}

@Component({
    selector: 'arc-media-manager',
    standalone: true,
    imports: [
        LoaderComponent, MatPaginatorModule,
        NgClass,
        NgTemplateOutlet,
        ArcTimePipe,
        MatFormFieldModule,
        MatInputModule,
        FormsModule,
        MatButtonModule,
        MatIconModule,
        MatListModule,
        MatCardModule,
        MatDialogClose,
        MatProgressSpinnerModule, TranslocoPipe, IconBrowserComponent, ImageCropperComponent,
        MediaFilesTabComponent, MediaFilePanelComponent, MediaDetailsComponent, PdfImageTakerComponent, MediaPdfTabComponent, MediaAiTabComponent],
    templateUrl: './media-manager.html',
    styleUrls: ['./media-manager.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export default class MediaManagerComponent extends BaseComponent {
    @ViewChild('searchInput') searchInput!: ElementRef<HTMLInputElement>;
    @ViewChild('fileInput') fileInputRef!: ElementRef<HTMLInputElement>;
    @ViewChild(MediaFilesTabComponent) filesTab?: MediaFilesTabComponent;
    @ViewChild(MediaPdfTabComponent) pdfTab?: MediaPdfTabComponent;
    mediaManagerService = inject(MediaManagerService);
    ref = inject(ChangeDetectorRef);
    mediaStore = inject(MediaManagerStore);

    readonly dialog = inject(MatDialog);
    readonly _DIALOG_DATA = inject<MediaDialogData>(MAT_DIALOG_DATA, { optional: true }) ?? { isDialogOpen: false };
    readonly dialogRef = inject(MatDialogRef<MediaManagerComponent>, { optional: true });
    fileUploadService = inject(FileUploadService);
    private mediaFilesService = inject(MediaFilesService);
    private pdfMemory = inject(PdfPickerMemory);
    private mediaAi = inject(MediaAiService);
    private firestore = inject(Firestore);
    private injector = inject(Injector);
    private confirmDialog = inject(ConfirmService);
    private mediaOwner = inject(MediaOwnerService);
    private host = inject<ElementRef<HTMLElement>>(ElementRef);

    selectedItem: MediaMenuItem | null = null;
    selectedMediaUrl: SelectableMedia | null = null;
    uploadImage: string = '';
    searchResults: MediaItem[] = [];
    pagination: PaginationInfo | null = null;
    showUploadingSpinner = false;
    progressValue = 0;
    mode: ProgressSpinnerMode = 'determinate';
    isSearching = false;
    unsplashConfigured: boolean | null = null;
    selectedImageDimensions: string | null = null;
    /** The size an insert hands back: the caller's recommendation, else M, unless the admin picks another. */
    selectedSize: ImageSize = this._DIALOG_DATA.size ?? DEFAULT_IMAGE_SIZE;
    readonly imageSizes = IMAGE_SIZES;
    readonly imageSizeLabels = IMAGE_SIZE_LABELS;
    /** The icon highlighted in the Icons tab, if any. */
    selectedIcon: ArcIcon | null = null;
    /**
     * Every image picked in multi-select mode, in the order they were chosen.
     *
     * Order matters: it becomes the order of the gallery rows created from it,
     * and an admin clicking photos in sequence expects that sequence.
     */
    selectedMediaList: SelectableMedia[] = [];

    // Cropping. The frame sits over the image shown in the crop step: an
    // upload's XL file, or an Unsplash photo's 1080 px copy.
    readonly cropRatios = CROP_RATIOS;
    isCropping = false;
    /**
     * On a phone the details panel is a sheet over the images
     * (media-manager.scss): choosing one item opens it, Back closes it. A wider
     * screen shows the panel beside the images and ignores this.
     */
    detailsOpen = false;
    cropRatio: CropRatio = this._DIALOG_DATA.cropRatio ?? 'free';
    /** The frame, in the pixels of the image shown in the crop step. */
    cropRect: CropRect | null = null;
    cropImageSize: CropImageSize | null = null;
    isSavingCrop = false;
    cropProgress = 0;
    /** Each Unsplash photo's crop, in its original pixels, by photo id. */
    private unsplashCrops = new Map<string, CropRect>();
    /** Set once the view is gone, so a save finishing after the dialog closed leaves the view alone. */
    private destroyed = false;

    // Files tab (docs/features/media.html, Files).
    selectedFile: IMediaFile | null = null;
    /** Every file picked in multi-select mode, in order. */
    selectedFiles: IMediaFile[] = [];
    readonly uploadAccept = `image/jpeg,image/png,image/webp,image/gif,${ALLOWED_FILE_ACCEPT}`;

    // Take an image from a PDF (MF3, MF4) on the Media page. Set while that screen is open.
    pdfSource: PdfImageSource | null = null;
    /** Tells a PDF from the computer whether it opened, so it is kept in Files only then (PI-D3). */
    private pdfOpened: ((ok: boolean) => void) | null = null;
    /** The newest image taken from the PDF, selected when the screen closes. */
    private lastPdfImage: PdfImageSaved | null = null;
    /** The PDF and page From a PDF opens on: the remembered one (PI-D8), else none. */
    pdfResume: PdfPlace | null = null;

    // Create with AI (AM-D21): offered once Settings, AI is known to have a picture model.
    aiAvailable = false;
    /** What the tab starts with: the caller's preset, or Generate again's settings. */
    aiPreset: MediaAiPreset | null = this._DIALOG_DATA.ai ?? null;
    /** The library picture Edit with AI changes, while the tab is open for it (AM-D26). */
    aiEditSource: MediaAiEditSource | null = null;

    // My Uploads search (MF-D23): every upload's details, loaded on the first search.
    librarySearch = '';
    private allImages: LibraryImage[] | null = null;

    /** My Uploads did not load and nothing is on screen: the grid shows a sentence and Retry. */
    loadFailed = false;

    // Multi-file upload tracking
    uploadCurrent = 0;
    uploadTotal = 0;

    // Drag-and-drop state
    isDragOver = false;

    // Media upload settings (loaded from Settings/misc)
    private mediaSettings: MediaUploadSettings = { ...DEFAULT_UPLOAD_SETTINGS };
    /** Resolves once Settings/misc has been read, so an upload never runs on the defaults by accident. */
    private mediaSettingsLoaded: Promise<void> = Promise.resolve();

    // Track page documents for backward navigation
    private pageDocumentStack: DocumentSnapshot[] = [];
    currentPageIndex: number = 0;

    // Track subscriptions for cleanup
    private subscriptions: Subscription[] = [];

    /**
     * The tabs this instance shows — only those producing something the caller
     * can accept.
     *
     * A caller asking for neither kind is a mistake, not a request for an
     * empty dialog, so images win: that is what every caller predating the
     * flags expects.
     */
    get menuItems(): MediaMenuItem[] {
        const data = this._DIALOG_DATA;
        const allowIcons = data.allowIcons === true;
        const allowFiles = data.allowFiles === true || !data.isDialogOpen;
        // Asking for nothing at all is a mistake, so images win (see above);
        // asking for files or icons alone is a real request.
        const allowImages = data.allowImages !== false || (!allowIcons && data.allowFiles !== true);

        const menu = this.constantVariables.mediaManagerMenu as MediaMenuItem[];
        return menu.map((item) => ({ ...item, name: this.tabName(item) })).filter(item => {
            // From a PDF is for pickers; the Media page has Files > Take an image (PI-D1).
            if (item.value === 'pdf') return allowImages && data.isDialogOpen;
            // Create with AI only with a picture model set up (AM-D21).
            if (item.value === 'ai') return allowImages && this.aiAvailable;
            return item.kind === 'icon' ? allowIcons : item.kind === 'file' ? allowFiles : allowImages;
        });
    }

    /** A tab's name in the admin's language; the constant's English name for a tab this page does not know. */
    private tabName(item: MediaMenuItem): string {
        const known = ['upload', 'ai', 'pdf', 'files', 'search', 'icons'];
        return known.includes(item.value) ? this.t(`admin.media.tabs.${item.value}` as TranslationKey) : item.name;
    }

    /**
     * Whether to draw the tab bar. One tab is not a choice — showing a lone
     * highlighted "Icons" tab just implies there are others to switch to.
     */
    get showTabBar(): boolean {
        return this.menuItems.length > 1;
    }

    /** The caller's heading (MediaDialogData.title); empty for none, and on the Media page. */
    get pickerTitle(): string {
        return this._DIALOG_DATA.isDialogOpen ? (this._DIALOG_DATA.title ?? '').trim() : '';
    }

    ngOnInit(): void {
        // Where the last image came from (PI-D8): a picker after an image from
        // a PDF opens on that PDF and page. A caller's initialTab wins.
        const pdfItem = this.menuItems.find(item => item.value === 'pdf');
        const resume = !this._DIALOG_DATA.initialTab && pdfItem && this.pdfMemory.lastChoiceFromPdf() ? this.pdfMemory.place() : null;
        const initial = this.menuItems.find(item => item.value === this._DIALOG_DATA.initialTab)
            ?? (resume ? pdfItem : undefined)
            ?? this.menuItems[0];

        // Upload limits are only read to validate an upload; an icons-only
        // dialog cannot upload anything, so skip the Firestore round-trip.
        if (this.menuItems.some(item => item.kind === 'image' || item.kind === 'file')) {
            this.mediaSettingsLoaded = this.loadMediaUploadSettings();
        }

        this.selectedMenu(initial);
        this.pdfResume = resume;
        void this.checkAi();
        void this.checkOwnUploadsOnly();
    }

    /** True when this library lists only the person's own uploads (Private media per user, PM-D14). */
    ownUploadsOnly = false;

    private async checkOwnUploadsOnly(): Promise<void> {
        if (!this.menuItems.some((item) => item.kind === 'image' || item.kind === 'file')) return;
        try {
            const scope = await this.mediaOwner.scope();
            if (this.destroyed || scope.all) return;
            this.ownUploadsOnly = true;
            this.ref.detectChanges();
        } catch {
            // The notice only explains the list; the list itself follows the rules.
        }
    }

    /** Offers Create with AI when a picture model is set; a picker asked to open on it goes there then. */
    private async checkAi(): Promise<void> {
        if (!this.menuItems.some((item) => item.kind === 'image')) return;
        const available = await this.mediaAi.available(this._DIALOG_DATA.ai?.purpose ?? MEDIA_IMAGE_PURPOSE);
        if (this.destroyed || !available) return;
        this.aiAvailable = true;
        const ai = this.menuItems.find((item) => item.value === 'ai');
        if (ai && this._DIALOG_DATA.initialTab === 'ai' && this.selectedItem?.value !== 'ai' && !this.isSavingCrop) this.selectedMenu(ai);
        this.ref.detectChanges();
    }

    get isAiTab(): boolean {
        return this.selectedItem?.value === 'ai';
    }

    /** Edit with AI on a library picture (AM-D26): the tab opens to change it. */
    editWithAi(media: SelectableMedia | null): void {
        const ai = this.menuItems.find((item) => item.value === 'ai');
        if (!ai || !media || media.urls || !media.variants) return;
        this.selectedMenu(ai);
        this.aiPreset = null;
        const xl = media.variants.xl;
        this.aiEditSource = { id: media.id, url: media.variants.s?.url ?? media.url ?? '', title: media.title || media.name || '', ...(xl?.width && xl?.height ? { width: xl.width, height: xl.height } : {}) };
        this.ref.detectChanges();
    }

    /** Generate again from a "Made with AI" note (AM-D25): the tab opens with its settings. */
    generateAgain(note: MediaAiNote): void {
        const ai = this.menuItems.find((item) => item.value === 'ai');
        if (!ai) return;
        this.selectedMenu(ai);
        this.aiEditSource = null;
        this.aiPreset = {
            ...(note.purpose && note.purpose !== MEDIA_IMAGE_PURPOSE ? { purpose: note.purpose } : {}),
            prompt: note.prompt,
            ...(note.negativePrompt ? { negativePrompt: note.negativePrompt } : {}),
            model: `${note.connection}/${note.model}`,
            ...note.settings,
        };
        this.ref.detectChanges();
    }

    leaveAiEdit(): void {
        this.aiEditSource = null;
        this.ref.detectChanges();
    }

    /**
     * A picture saved from Create with AI. In a picker, My Uploads opens with it selected, so
     * the crop and size steps and Insert work as for any upload; with the caller's ratio, the
     * crop step opens at once. The Media page stays in the tab.
     */
    onAiSaved(saved: MediaAiSaved): void {
        this.allImages = null;
        if (!this._DIALOG_DATA.isDialogOpen) return;
        const uploads = this.menuItems.find((item) => item.value === 'upload');
        if (uploads) this.selectedMenu(uploads);
        const media: SelectableMedia = { ...pdfImageToSelectable(saved), ai: saved.media.ai };
        this.selectMedia(media);
        // Cropped only when the picture is not already the caller's shape (the tab asks for it).
        const ratio = this._DIALOG_DATA.cropRatio;
        if (ratio && ratio !== 'free' && ratio !== 'original' && !this.isMultiSelect && !sameShape(saved.media.width, saved.media.height, ratio)) this.startCrop();
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.subscriptions.forEach(sub => sub.unsubscribe());
        this.subscriptions = [];
    }

    public searchImage(event?: string, page?: number): void {
        if (event === undefined || event === '') {
            return;
        }
        if (event) {
            this.isSearching = true;
            this.ref.detectChanges();
            this.mediaManagerService
                .getImagesFromUnsplash(event, page || 1)
                .then((result) => {
                    this.isSearching = false;
                    if (result.status === 200) {
                        this.selectedItem!.value = 'search';
                        this.searchResults = result.items;
                        this.pagination = result.pagination;
                        this.ref.detectChanges();
                    }
                })
                .catch((error) => {
                    this.isSearching = false;
                    this.ref.detectChanges();
                    console.error('Error occurred while retrieving images from unsplash', error);
                    this.notify.error('admin.media.search_failed');
                });
        } else {
            this.searchResults = [];
            this.selectedItem = null;
            this.selectedMediaUrl = null;
        }
    }

    /** The dropdown that stands in for the tabs on a phone (media-manager.scss). */
    onTabSelect(select: HTMLSelectElement): void {
        const item = this.menuItems.find((menu) => menu.value === select.value);
        if (item) this.selectedMenu(item);
        // A tab change can be refused (a crop still saving): show the tab that is open.
        select.value = this.selectedItem?.value ?? '';
    }

    public selectedMenu(event: MediaMenuItem): void {
        // A cropped copy being saved will select itself in My Uploads when it
        // lands; switching tabs under it would mix its list into another tab.
        if (this.isSavingCrop) return;
        this.searchResults = [];
        this.pagination = null;
        this.selectedMediaUrl = null;
        this.selectedIcon = null;
        this.selectedMediaList = [];
        this.selectedFile = null;
        this.selectedFiles = [];
        this.librarySearch = '';
        this.allImages = null;
        this.pdfSource = null;
        this.pdfOpened = null;
        this.pdfResume = null;
        this.aiEditSource = null;
        this.closeCrop();
        this.detailsOpen = false;
        this.selectedItem = event;
        // Reset page tracking when switching menus
        this.pageDocumentStack = [];
        this.currentPageIndex = 0;

        switch (event.value) {
            case 'upload':
                this.loadMediaItems();
                break;

            case 'search':
                this.uploadImage = '';
                this.unsplashConfigured = null;
                this.ref.detectChanges();
                this.mediaManagerService.isUnsplashConfigured().then((configured) => {
                    this.unsplashConfigured = configured;
                    if (configured) {
                        // Pre-warm the Cloud Function to reduce cold-start latency
                        this.mediaManagerService.warmupUnsplash();
                        // Focus the search input after a short delay to ensure it's rendered
                        setTimeout(() => {
                            this.searchInput?.nativeElement?.focus();
                        }, 100);
                    }
                    this.ref.detectChanges();
                });
                break;

            default:
                break;
        }
    }

    public navigateToIntegrations(): void {
        if (this.dialogRef) {
            this.dialogRef.close({ type: 'navigate' });
        }
        this.router.navigate(['/admin/settings/integrations']);
    }

    /** An icon was highlighted in the Icons tab. */
    public onIconSelected(icon: ArcIcon | null): void {
        this.selectedIcon = icon;
        if (icon) this.openDetails();
        this.ref.detectChanges();
    }

    /** One item chosen: its details, with Insert, cover the images on a phone. Picking several keeps the images in view. */
    private openDetails(): void {
        if (!this.isMultiSelect) this.detailsOpen = true;
    }

    /** The sheet is open and has something to show: a deleted or cleared selection closes it. */
    get showDetails(): boolean {
        if (!this.detailsOpen) return false;
        if (this.isIconsTab) return !!this.selectedIcon;
        if (this.isFilesTab) return !!this.selectedFile;
        return !!this.selectedMediaUrl;
    }

    /** Back from the details to the images (a phone). */
    closeDetails(): void {
        this.detailsOpen = false;
        this.ref.detectChanges();
    }

    /** Insert has nothing to insert yet, or a step (crop, a PDF) is open. */
    get insertDisabled(): boolean {
        return this.isCropping || !!this.pdfSource
            || (this.isIconsTab && !this.selectedIcon)
            || (this.isFilesTab && (this.isMultiSelect ? !this.selectedFiles.length : !this.selectedFile))
            || (this.isMultiSelect && !this.isFilesTab && !this.selectedMediaList.length);
    }

    /** True when the caller asked to pick more than one image. */
    get isMultiSelect(): boolean {
        return this._DIALOG_DATA.multiple === true;
    }

    /** Whether an item is in the multi-select basket. */
    public isPicked(item: SelectableMedia): boolean {
        return this.selectedMediaList.some((picked) => picked.id === item.id);
    }

    /** Position in the basket, 1-based — shown on the tile so the order is visible. */
    public pickIndex(item: SelectableMedia): number {
        return this.selectedMediaList.findIndex((picked) => picked.id === item.id) + 1;
    }

    public selectMedia(selectedMediaUrl: SelectableMedia): void {
        if (this.isMultiSelect) {
            // Clicking a picked tile takes it back out, which is the only
            // way to correct a mis-click without starting over.
            this.selectedMediaList = this.isPicked(selectedMediaUrl)
                ? this.selectedMediaList.filter((picked) => picked.id !== selectedMediaUrl.id)
                : [...this.selectedMediaList, selectedMediaUrl];
        }

        this.selectedMediaUrl = selectedMediaUrl;
        this.selectedImageDimensions = null;
        this.openDetails();
        this.ref.detectChanges();

        const crop = this.unsplashCrops.get(selectedMediaUrl.id);
        if (crop) {
            this.selectedImageDimensions = `${crop.width} × ${crop.height}`;
            this.ref.detectChanges();
            return;
        }

        const imageUrl = selectedMediaUrl.urls?.regular || selectedMediaUrl.url;
        if (imageUrl) {
            const img = new Image();
            img.onload = () => {
                this.selectedImageDimensions = `${img.naturalWidth} × ${img.naturalHeight}`;
                this.ref.detectChanges();
            };
            img.src = imageUrl;
        }
    }

    /**
     * Closes the dialog with whatever is selected.
     *
     * `mediaUrl` stays first-class so the four callers that read only that
     * field keep working untouched. An icon leaves it empty rather than
     * inventing a URL — a caller that does not know about `kind` then treats
     * the result as "nothing picked", which is the safe reading.
     */
    public insertMedia() {
        if (!this.dialogRef) return;
        // Chosen from another tab: the next picker opens as usual (PI-D8).
        this.pdfMemory.chose(false);

        if (this.isIconsTab && this.selectedIcon) {
            const selection: MediaSelection = {
                type: 'submit',
                mediaUrl: '',
                kind: 'icon',
                icon: this.selectedIcon,
            };
            this.dialogRef.close(selection);
            return;
        }

        if (this.isFilesTab) {
            const picked = this.isMultiSelect ? this.selectedFiles : (this.selectedFile ? [this.selectedFile] : []);
            const files = picked.map(mediaFileRef);
            const selection: MediaSelection = { type: 'submit', kind: 'file', mediaUrl: files[0]?.url ?? '' };
            if (files[0]) selection.file = files[0];
            if (this.isMultiSelect) selection.files = files;
            this.dialogRef.close(selection);
            return;
        }

        if (this.isMultiSelect) {
            const urls = this.selectedMediaList
                .map((picked) => this.urlAtSize(picked, this.selectedSize))
                .filter(Boolean);

            this.dialogRef.close({
                type: 'submit',
                kind: 'image',
                mediaUrl: urls[0] ?? '',
                mediaUrls: urls,
                size: this.selectedSize,
            } satisfies MediaSelection);
            return;
        }

        const selectedMedia = this.selectedMediaUrl ? this.urlAtSize(this.selectedMediaUrl, this.selectedSize) : '';
        const selection: MediaSelection = { type: 'submit', mediaUrl: selectedMedia, kind: 'image', size: this.selectedSize };
        if (this.selectedMediaUrl?.alt) selection.alt = this.selectedMediaUrl.alt;
        this.dialogRef.close(selection);
    }

    /**
     * The URL of `media` at `size`.
     *
     * An upload with stored sizes answers from them. An Unsplash photo is
     * resized by its CDN. An upload from before sizes existed has one file,
     * which is what every size returns — the chips are disabled for it.
     */
    urlAtSize(media: SelectableMedia, size: ImageSize): string {
        if (media.variants?.[size]?.url) return media.variants[size].url;
        const crop = this.unsplashCrops.get(media.id);
        const uncropped = media.urls?.raw || media.urls?.regular || media.url || '';
        const source = crop && media.urls ? unsplashCropUrl(uncropped, crop) : uncropped;
        return imageSizeUrls(source, this.mediaSettings.maxSize)?.[size] ?? source;
    }

    /** True when the selection can actually be handed back in more than one size. */
    hasSizeChoice(media: SelectableMedia | null): boolean {
        if (!media) return false;
        if (media.variants) return true;
        return !!media.urls?.raw;
    }

    /** "300 × 200" for a stored size, or the longest-side limit for a CDN-resized photo. */
    sizeDimensions(media: SelectableMedia, size: ImageSize): string {
        const variant = media.variants?.[size];
        if (variant) return `${variant.width} × ${variant.height}`;
        return `≤ ${imageSizeLimits(this.mediaSettings.maxSize)[size]} px`;
    }

    selectSize(size: ImageSize): void {
        this.selectedSize = size;
        this.ref.detectChanges();
    }

    /** The small size for a grid tile, so the gallery does not download every image at full width. */
    thumbnailUrl(media: SelectableMedia): string {
        return media.variants?.s?.url || media.url || '';
    }

    /** The preview panel's image: an Unsplash photo shows its crop. */
    previewUrl(media: SelectableMedia | null): string {
        if (!media) return '';
        const shown = media.urls?.regular || media.url || '';
        const crop = this.unsplashCrops.get(media.id);
        return crop && media.urls ? unsplashCropUrl(shown, crop) : shown;
    }

    /** The preview image that has finished downloading; until the shown one has, a spinner covers it. */
    private previewLoadedUrl = '';

    /** True while the preview panel's image is still downloading (a crop just applied, or another photo). */
    get isPreviewLoading(): boolean {
        const url = this.previewUrl(this.selectedMediaUrl);
        return !!url && url !== this.previewLoadedUrl;
    }

    /** The preview image has loaded, or failed (the placeholder then shows): the spinner goes. */
    onPreviewLoaded(): void {
        this.previewLoadedUrl = this.previewUrl(this.selectedMediaUrl);
    }

    /** True when the Unsplash photo has a crop the insert will carry. */
    isCropped(media: SelectableMedia | null): boolean {
        return !!media && this.unsplashCrops.has(media.id);
    }

    /**
     * Whether `media` can be cropped here. Not in multi-select (one frame
     * cannot serve twelve photos), and not a GIF (cropping would drop the
     * animation). An Unsplash photo needs its original size to place `rect`,
     * and is only worth cropping when it is about to be inserted.
     */
    canCrop(media: SelectableMedia | null): boolean {
        if (!media || this.isMultiSelect || this.isIconsTab) return false;
        if (media.urls) {
            return this._DIALOG_DATA.isDialogOpen && !!media.urls.raw && !!media.width && !!media.height;
        }
        const name = media.name || media.url || '';
        return !!media.url && mimeTypeOfName(name.split('?')[0]) !== 'image/gif';
    }

    /** The image the crop step shows, and crops: an upload's largest size, or Unsplash's 1080 px copy. */
    get cropSourceUrl(): string {
        const media = this.selectedMediaUrl;
        if (!media) return '';
        return media.urls?.regular || media.variants?.xl?.url || media.url || '';
    }

    /** True when the crop step works on an upload (and saves a copy), not an Unsplash photo. */
    get isCroppingUpload(): boolean {
        return !this.selectedMediaUrl?.urls;
    }

    /** The frame's ratio as a number, or null when free. */
    get cropRatioNumber(): number | null {
        const size = this.cropImageSize;
        if (this.cropRatio === 'original') return size ? size.width / size.height : null;
        return cropRatioValue(this.cropRatio, 1, 1);
    }

    /** The cropped image's size in its own pixels: what the result will measure. */
    get cropResultSize(): { width: number; height: number } | null {
        const rect = this.cropRect;
        const size = this.cropImageSize;
        const media = this.selectedMediaUrl;
        if (!rect || !size || !media) return null;
        if (media.urls && media.width && media.height) {
            const raw = scaleCropRect(rect, size.width, size.height, media.width, media.height);
            return { width: raw.width, height: raw.height };
        }
        return { width: rect.width, height: rect.height };
    }

    /**
     * True when the crop is smaller than the size picked, so that size will
     * be the crop as it is (never enlarged) and may look soft where the slot
     * is large. Only in the picker: the Media Manager page picks no size.
     */
    get cropTooSmall(): boolean {
        const result = this.cropResultSize;
        if (!result || !this._DIALOG_DATA.isDialogOpen) return false;
        return Math.max(result.width, result.height) < imageSizeLimits(this.mediaSettings.maxSize)[this.selectedSize];
    }

    get selectedSizeLimit(): number {
        return imageSizeLimits(this.mediaSettings.maxSize)[this.selectedSize];
    }

    /** Drops an Unsplash photo's crop: the insert is the whole photo again. */
    removeCrop(): void {
        const media = this.selectedMediaUrl;
        if (!media) return;
        this.unsplashCrops.delete(media.id);
        this.selectMedia(media);
    }

    startCrop(): void {
        if (!this.canCrop(this.selectedMediaUrl)) return;
        this.isCropping = true;
        this.detailsOpen = false;
        this.cropRatio = this._DIALOG_DATA.cropRatio ?? 'free';
        this.cropRect = null;
        this.cropImageSize = null;
        this.ref.detectChanges();
        this.showStepFromTop();
    }

    /**
     * On a phone the details panel sits below the images and the dialog
     * scrolls, so a step started from it (Crop, Take an image) would open out
     * of sight at the top. Elsewhere nothing scrolls and this does nothing.
     */
    private showStepFromTop(): void {
        this.host.nativeElement.querySelector('.modal-body')?.scrollTo?.({ top: 0 });
    }

    /** Leaves the crop step without changing anything. */
    cancelCrop(): void {
        if (this.isSavingCrop) return;
        this.closeCrop();
        // Back to the details Crop was pressed in (on a phone, a sheet).
        this.openDetails();
        this.ref.detectChanges();
    }

    private closeCrop(): void {
        this.isCropping = false;
        this.cropRect = null;
        this.cropImageSize = null;
        this.cropProgress = 0;
    }

    selectCropRatio(ratio: CropRatio): void {
        this.cropRatio = ratio;
        this.ref.detectChanges();
    }

    onCropLoaded(size: CropImageSize): void {
        this.cropImageSize = size;
        this.ref.detectChanges();
    }

    onCropRect(rect: CropRect): void {
        this.cropRect = rect;
        this.ref.detectChanges();
    }

    onCropFailed(): void {
        this.notify.error('admin.media.crop.load_failed');
        this.closeCrop();
        this.ref.detectChanges();
    }

    /**
     * Applies the frame. An Unsplash photo keeps the crop as a URL setting
     * for the insert (a frame over the whole photo clears it). An upload is
     * saved as a new cropped image, selected once it is in the library; the
     * original stays as it was.
     */
    async applyCrop(): Promise<void> {
        const media = this.selectedMediaUrl;
        const rect = this.cropRect;
        const size = this.cropImageSize;
        if (!media || !rect || !size || this.isSavingCrop) return;

        const whole = isWholeImage(rect, size.width, size.height);

        if (media.urls) {
            if (whole) {
                this.unsplashCrops.delete(media.id);
            } else {
                this.unsplashCrops.set(media.id, scaleCropRect(rect, size.width, size.height, media.width!, media.height!));
            }
            this.closeCrop();
            this.selectMedia(media);
            return;
        }

        if (whole) {
            this.closeCrop();
            this.ref.detectChanges();
            return;
        }

        this.isSavingCrop = true;
        this.cropProgress = 0;
        this.ref.detectChanges();
        await this.mediaSettingsLoaded;

        try {
            // The frame was placed on the XL file; the bytes are that same file.
            const source = await this.mediaManagerService.readMediaImage(media.id);
            const saved = await this.fileUploadService.uploadCroppedCopy(
                source,
                media.name || media.url || 'image',
                rect,
                this.mediaSettings,
                (progress) => {
                    this.cropProgress = progress;
                    this.ref.detectChanges();
                },
            );
            // A picture made with AI keeps its note and title on the cropped copy (AM-D25).
            const copy = media.ai ? { ...saved, ai: media.ai, ...(media.title ? { title: media.title } : {}) } : saved;
            const ids = await firstValueFrom(this.mediaStore.addBatch([copy]));
            this.isSavingCrop = false;
            if (this.destroyed) return;
            this.closeCrop();
            // The copy is the newest upload, so it heads the first page.
            this.pagination = null;
            this.pageDocumentStack = [];
            this.currentPageIndex = 0;
            this.loadMediaItems();
            this.selectMedia({
                id: ids[0],
                url: saved.downloadURL,
                name: saved.name,
                uploadTime: saved.uploadTime,
                variants: saved.variants,
                ...(media.ai ? { ai: media.ai, title: media.title } : {}),
            });
            this.notify.success('admin.media.crop.saved');
        } catch (error) {
            console.error('Failed to save the cropped image:', error);
            this.isSavingCrop = false;
            if (this.destroyed) return;
            const problem = uploadProblem(error, this.mediaSettings.maxFileSize);
            this.notify.error('admin.media.crop.save_failed', { reason: this.t(problem.key, problem.params) });
        }
        this.ref.detectChanges();
    }

    /** True while the Icons tab is the active one. */
    get isIconsTab(): boolean {
        return this.selectedItem?.value === 'icons';
    }

    /** True while From a PDF is the active tab. */
    get isPdfTab(): boolean {
        return this.selectedItem?.value === 'pdf';
    }

    /** True while the Files tab is the active one. */
    get isFilesTab(): boolean {
        return this.selectedItem?.value === 'files';
    }

    /** The upload grid: the page shown, or every upload matching the search box. */
    get uploadItems(): SelectableMedia[] {
        if (!this.librarySearch.trim()) return this.searchResults as SelectableMedia[];
        return filterBySearch(this.allImages ?? [], this.librarySearch);
    }

    /** True while the My Uploads search box has words in it. */
    get isLibrarySearching(): boolean {
        return this.selectedItem?.value === 'upload' && !!this.librarySearch.trim();
    }

    /** The search box on My Uploads. The first search loads every upload's details once. */
    async onLibrarySearch(value: string): Promise<void> {
        this.librarySearch = value;
        this.ref.detectChanges();
        if (!value.trim() || this.allImages) return;
        try {
            this.allImages = await this.mediaManagerService.getAllMediaForSearch();
        } catch (error) {
            console.error('Failed to load uploads for search:', error);
            this.notify.error('admin.media.load_failed');
            this.allImages = [];
        }
        this.ref.detectChanges();
    }

    clearLibrarySearch(): void {
        this.librarySearch = '';
        this.ref.detectChanges();
    }

    /** An upload's title, alt text or notes changed in the side panel. */
    /**
     * An upload's title, alt text or notes changed in the side panel. The
     * change shows at once, before the save finishes: a field saves when it
     * loses focus, which is also when Insert is clicked, and the insert must
     * carry the alt text just typed. A failed save puts the old values back.
     */
    async onImageDetailsChanged(change: MediaDetailsChange): Promise<void> {
        const media = this.selectedMediaUrl;
        if (!media || media.urls) return;
        const before: MediaDetailsChange = {};
        for (const key of Object.keys(change) as (keyof MediaDetailsChange)[]) before[key] = media[key] ?? '';
        this.applyImageDetails(media.id, change);
        try {
            await this.mediaManagerService.saveMediaDetails(media.id, change);
        } catch (error) {
            console.error('Failed to save image details:', error);
            this.notify.error('admin.media.details.save_failed');
            this.applyImageDetails(media.id, before);
        }
        this.ref.detectChanges();
    }

    /** Puts details on an upload wherever the page holds it; the selection only if it is still selected. */
    private applyImageDetails(id: string, change: MediaDetailsChange): void {
        const apply = <T extends SelectableMedia>(item: T): T => (item.id === id ? { ...item, ...change } : item);
        if (this.selectedMediaUrl?.id === id) this.selectedMediaUrl = apply(this.selectedMediaUrl);
        this.searchResults = (this.searchResults as SelectableMedia[]).map(apply) as MediaItem[];
        this.allImages = this.allImages?.map(apply) ?? null;
        this.selectedMediaList = this.selectedMediaList.map(apply);
        this.ref.detectChanges();
    }

    /** The title an upload shows: its own, else its file name. */
    imageTitle(media: SelectableMedia): string {
        return media.title || media.name || '';
    }

    // ── Files tab ──────────────────────────────────────────────

    selectFile(file: IMediaFile): void {
        if (this.isMultiSelect) {
            this.selectedFiles = this.selectedFiles.some((f) => f.id === file.id)
                ? this.selectedFiles.filter((f) => f.id !== file.id)
                : [...this.selectedFiles, file];
        }
        this.selectedFile = file;
        this.openDetails();
        this.ref.detectChanges();
    }

    get pickedFileIds(): string[] {
        return this.selectedFiles.map((f) => f.id);
    }

    /** A file's details changed in its panel; another file may be selected by now. */
    onFileChanged(file: IMediaFile): void {
        if (this.selectedFile?.id === file.id) this.selectedFile = file;
        this.selectedFiles = this.selectedFiles.map((f) => (f.id === file.id ? file : f));
        this.filesTab?.replace(file);
        this.ref.detectChanges();
    }

    onFileDeleted(id: string): void {
        if (this.selectedFile?.id === id) this.selectedFile = null;
        this.selectedFiles = this.selectedFiles.filter((f) => f.id !== id);
        void this.filesTab?.refresh();
        this.ref.detectChanges();
    }

    openUploadPicker(): void {
        if (this.isFilesTab) {
            this.filesTab?.openPicker();
            return;
        }
        this.openFilePicker();
    }

    // ── Take an image from a PDF (MF3, MF4) ──────────────────

    /**
     * A PDF from the admin's computer (a PDF dropped on My Uploads, PI-D5).
     * In a picker it opens in From a PDF, ready to insert; on the Media page
     * its pages open here. Either way it is kept in Files once it opens (PI-D3).
     */
    takeImageFromLocalPdf(file: File): void {
        if (this.openInPdfTab((tab) => tab.openLocal(file))) return;
        const local = localPdfSource(file, (f, onProgress) => this.mediaFilesService.keepPdf(f, onProgress), this.notify);
        this.pdfOpened = local.opened;
        this.lastPdfImage = null;
        this.selectedMediaUrl = null;
        this.pdfSource = local.source;
        this.ref.detectChanges();
    }

    /** A PDF in the library: its bytes from this visit's upload, or read in parts. */
    takeImageFromFile(file: IMediaFile): void {
        this.detailsOpen = false;
        this.showStepFromTop();
        if (this.openInPdfTab((tab) => tab.openFile(file))) return;
        this.pdfOpened = null;
        this.lastPdfImage = null;
        this.pdfSource = {
            title: file.title,
            fileId: file.id,
            key: file.id,
            load: (onProgress) => this.mediaFilesService.pdfBytes(file.id, onProgress),
        };
        this.ref.detectChanges();
    }

    /** In a picker, From a PDF takes the PDF, so Insert is at hand. False where there is no such tab. */
    private openInPdfTab(open: (tab: MediaPdfTabComponent) => void): boolean {
        const pdfItem = this.menuItems.find((item) => item.value === 'pdf');
        if (!pdfItem) return false;
        if (!this.isPdfTab) this.selectedMenu(pdfItem);
        this.ref.detectChanges();
        // The tab exists once the view has caught up.
        setTimeout(() => {
            if (this.pdfTab) open(this.pdfTab);
        });
        return true;
    }

    /** The taker opened the PDF, or could not: a PDF from the computer is kept only once it opened. */
    onPdfOpened(ok: boolean): void {
        this.pdfOpened?.(ok);
        this.pdfOpened = null;
    }

    onPdfImageSaved(saved: PdfImageSaved): void {
        this.lastPdfImage = saved;
        this.allImages = null;
    }

    /**
     * Leaves the PDF screen. When an image was taken, My Uploads opens with the
     * newest one selected, ready to insert, as a cropped copy does.
     */
    closePdf(): void {
        const last = this.lastPdfImage;
        this.pdfSource = null;
        this.pdfOpened = null;
        this.lastPdfImage = null;
        if (!last) {
            this.ref.detectChanges();
            return;
        }
        const uploads = this.menuItems.find((item) => item.value === 'upload');
        if (uploads && this.selectedItem?.value !== 'upload') this.selectedMenu(uploads);
        else {
            this.pagination = null;
            this.pageDocumentStack = [];
            this.currentPageIndex = 0;
            this.loadMediaItems();
        }
        this.selectMedia(pdfImageToSelectable(last));
    }

    /**
     * Insert from From a PDF's crop step (PI-D16, PI-D18): closes with the
     * images as picking them in My Uploads would, at the size chosen there.
     */
    insertFromPdf(saved: PdfImageSaved[]): void {
        if (!this.dialogRef || !saved.length) return;
        this.pdfMemory.chose(true);
        this.allImages = null;
        const urls = saved.map((image) => this.urlAtSize(pdfImageToSelectable(image), this.selectedSize)).filter(Boolean);
        if (this.isMultiSelect) {
            this.dialogRef.close({ type: 'submit', kind: 'image', mediaUrl: urls[0] ?? '', mediaUrls: urls, size: this.selectedSize } satisfies MediaSelection);
            return;
        }
        const selection: MediaSelection = { type: 'submit', kind: 'image', mediaUrl: urls[0] ?? '', size: this.selectedSize };
        const alt = (saved[0].media as { alt?: string }).alt;
        if (alt) selection.alt = alt;
        this.dialogRef.close(selection);
    }

    onPdfSizeChange(size: ImageSize): void {
        this.selectedSize = size;
    }

    get uploadSettings(): MediaUploadSettings {
        return this.mediaSettings;
    }

    /**
     * Handle file selection from either the file input or drag-and-drop.
     * Supports multiple files. Validates types upfront, then uploads sequentially.
     */
    public onFileChange(event: Event | DragEvent): void {
        if (this.showUploadingSpinner) {
            return;
        }

        let fileList: FileList | null = null;

        if (typeof DragEvent !== 'undefined' && event instanceof DragEvent) {
            fileList = event.dataTransfer?.files ?? null;
        } else {
            const input = event.target as HTMLInputElement;
            fileList = input.files ?? null;
        }

        if (!fileList || fileList.length === 0) {
            return;
        }

        // Snapshot the files before clearing the input (clearing empties the FileList)
        const validFiles: File[] = [];
        const documents: File[] = [];
        for (let i = 0; i < fileList.length; i++) {
            const file = fileList[i];
            if (isLibraryDocument(file.name)) {
                documents.push(file);
                continue;
            }
            const typeError = this.fileUploadService.validateFileType(file);
            if (typeError) {
                this.notify.error('admin.media.problem.type', { name: file.name });
            } else {
                validFiles.push(file);
            }
        }

        // Clear the input so the same files can be re-selected
        if (!(typeof DragEvent !== 'undefined' && event instanceof DragEvent)) {
            (event.target as HTMLInputElement).value = '';
        }

        // Documents dropped on My Uploads (MF-D11). One PDF on its own opens
        // "Take an image": this is the images tab, so an image is what is
        // wanted. Anything else goes to Files, where documents live.
        if (documents.length && !validFiles.length && documents.length === 1 && isPdfFile(documents[0])) {
            this.takeImageFromLocalPdf(documents[0]);
            return;
        }
        if (documents.length) {
            this.sendToFiles(documents);
        }

        if (validFiles.length === 0) {
            return;
        }

        // Show preview of first file
        this.uploadImage = URL.createObjectURL(validFiles[0]);
        this.ref.detectChanges();

        this.uploadFilesSequentially(validFiles);
    }

    /** Documents dropped on My Uploads go to the Files tab, which uploads them. */
    private sendToFiles(documents: File[]): void {
        const files = this.menuItems.find((item) => item.value === 'files');
        if (!files) {
            this.notify.error('admin.media.files.not_here');
            return;
        }
        this.notify.info('admin.media.files.moved_to_files', { count: documents.length });
        this.selectedMenu(files);
        this.ref.detectChanges();
        setTimeout(() => void this.filesTab?.upload(documents));
    }

    /**
     * Upload validated files sequentially to Firebase Storage,
     * then batch-write all metadata to Firestore and refresh the list.
     */
    private async uploadFilesSequentially(files: File[]): Promise<void> {
        this.showUploadingSpinner = true;
        this.uploadTotal = files.length;
        this.uploadCurrent = 0;
        this.ref.detectChanges();

        // A fast admin can drop a file before Settings/misc has answered;
        // uploading on the defaults would silently ignore their limits.
        await this.mediaSettingsLoaded;

        const results: UploadedMedia[] = [];

        for (const file of files) {
            this.uploadCurrent++;
            this.uploadImage = URL.createObjectURL(file);
            this.progressValue = 0;
            this.ref.detectChanges();

            try {
                const data = await this.fileUploadService.uploadFile(
                    file,
                    this.mediaSettings,
                    (progress: number) => {
                        this.progressValue = progress;
                        this.ref.detectChanges();
                    },
                );
                results.push(data);
            } catch (error) {
                console.error(`Failed to upload ${file.name}:`, error);
                const problem = uploadProblem(error, this.mediaSettings.maxFileSize, file.name);
                this.notify.error(problem.key, problem.params);
            }
        }

        // Reset upload UI state
        this.showUploadingSpinner = false;
        this.uploadImage = '';
        this.selectedMediaUrl = null;
        this.uploadCurrent = 0;
        this.uploadTotal = 0;
        this.pagination = null;
        this.pageDocumentStack = [];
        this.currentPageIndex = 0;

        if (results.length > 0) {
            // Batch-write all metadata to Firestore, then refresh gallery
            const sub = this.mediaStore.addBatch(results).subscribe({
                next: () => {
                    this.loadMediaItems();
                },
                error: (err: any) => {
                    console.error('Failed to save media metadata:', err);
                    this.notify.error('admin.media.metadata_failed');
                    this.loadMediaItems();
                },
            });
            this.subscriptions.push(sub);
        }

        this.ref.detectChanges();
    }

    private loadMediaItems(pageSize: number = 20, lastVisible?: DocumentSnapshot) {
        // The list changed (an upload, a crop, a delete): the search must see it too.
        if (this.allImages) {
            this.allImages = null;
            if (this.librarySearch.trim()) void this.onLibrarySearch(this.librarySearch);
        }
        this.loadFailed = false;
        const sub = this.mediaManagerService.getMediaListFromFirestore(pageSize, lastVisible).subscribe({
            next: (response) => {
                // Always replace items (we handle stack-based navigation)
                this.searchResults = response.items;
                this.pagination = response.pagination;
                this.loadFailed = false;
                this.ref.detectChanges();
            },
            error: (error) => {
                console.error('Failed to load the uploads:', error);
                // With nothing on screen the grid says so in place of "No images yet", with
                // Retry; a later page that fails keeps the rows shown and tells by toast.
                if (this.searchResults.length) this.notify.error('admin.media.load_failed');
                this.loadFailed = true;
                this.ref.detectChanges();
            },
        });
        this.subscriptions.push(sub);
    }

    /** Retry on the "did not load" line: the first page of My Uploads again. */
    retryLoad(): void {
        this.pagination = null;
        this.pageDocumentStack = [];
        this.currentPageIndex = 0;
        this.loadMediaItems();
    }

    public async getPaginatorData(event: any) {
        const pageSize = 20;

        if (this.selectedItem?.value === 'search') {
            if (this.searchValue) {
                await this.searchImage(this.searchValue, event.pageIndex + 1);
            }
        } else {
            if (event.pageIndex > event.previousPageIndex!) {
                // Moving forward - save current document for backward navigation
                if (this.pagination?.lastVisible) {
                    this.pageDocumentStack.push(this.pagination.lastVisible);
                }
                this.currentPageIndex = event.pageIndex;
                await this.loadMediaItems(pageSize, this.pagination?.lastVisible);
            } else {
                // Moving backward
                this.handleBackwardPagination(event.pageIndex, pageSize);
            }
        }
    }

    private handleBackwardPagination(targetPageIndex: number, pageSize: number) {
        // Going to first page
        if (targetPageIndex === 0) {
            this.pageDocumentStack = [];
            this.currentPageIndex = 0;
            this.loadMediaItems(pageSize);
            return;
        }

        // Pop documents from stack until we reach the target page
        while (this.pageDocumentStack.length > targetPageIndex) {
            this.pageDocumentStack.pop();
        }

        this.currentPageIndex = targetPageIndex;

        // Load from the document at target position (or undefined for first page)
        const startAfterDoc = this.pageDocumentStack[targetPageIndex - 1];
        this.loadMediaItems(pageSize, startAfterDoc);
    }

    /**
     * The image whose delete question waits for the "used in content" check (up to
     * a few seconds). Its button spins and every delete button waits meanwhile.
     */
    readonly checkingUsageId = signal<string | null>(null);

    /**
     * Ask before deleting an image, saying how many content entries use it
     * (mediaUsage). The admin can still delete it.
     */
    public async confirmationToDeleteItem(media: SelectableMedia): Promise<void> {
        if (this.checkingUsageId() !== null) return;
        this.checkingUsageId.set(media.id);
        let usage: MediaUsage | null;
        try {
            usage = await this.mediaManagerService.mediaUsage({ mediaId: media.id });
        } finally {
            this.checkingUsageId.set(null);
        }
        const question = this.t('admin.media.delete_confirm', { name: escapeHtml(this.imageTitle(media)) });
        const confirmed = await this.confirmDialog.ask({
            titleKey: 'common.dialog.delete',
            dialogMessage: mediaDeleteMessage((key, params) => this.t(key, params), question, usage, 'image'),
            btnText: this.t('common.actions.delete'),
            panelType: 'warn',
        });
        if (confirmed) await this.deleteUploadedMedia(media.id);
    }

    async deleteUploadedMedia(mediaId: string) {
        try {
            await this.fileUploadService.deleteMediaItem(mediaId);
            // The preview and the pick list must not keep showing an item
            // that no longer exists.
            if (this.selectedMediaUrl?.id === mediaId) {
                this.selectedMediaUrl = null;
                this.selectedImageDimensions = null;
            }
            this.selectedMediaList = this.selectedMediaList.filter((picked) => picked.id !== mediaId);
            this.loadMediaItems();
        } catch (error) {
            console.error('Failed to delete media item:', error);
            this.notify.error('admin.media.delete_failed');
        }
    }

    getUrl(element: any): string {
        return element?.urls?.regular ?? '';
    }

    /** A preview that would not download shows a plain grey panel, with no words in it to translate. */
    handleImageError(event: any) {
        const blank = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="#e9ecef"/></svg>');
        if (event?.target && event.target.src !== blank) event.target.src = blank;
    }

    /** Open the selected media's full-size image in a new browser tab */
    openFullImage() {
        const url = this.selectedMediaUrl?.urls?.full
            || this.selectedMediaUrl?.urls?.raw
            || this.selectedMediaUrl?.urls?.regular
            || this.selectedMediaUrl?.url;
        if (url) {
            window.open(url, '_blank');
        }
    }

    openFilePicker(): void {
        this.fileInputRef?.nativeElement?.click();
    }

    /** Drag-and-drop handlers */
    onDragOver(event: DragEvent): void {
        event.preventDefault();
        event.stopPropagation();
        this.isDragOver = true;
        this.ref.detectChanges();
    }

    onDragLeave(event: DragEvent): void {
        event.preventDefault();
        event.stopPropagation();
        this.isDragOver = false;
        this.ref.detectChanges();
    }

    onDrop(event: DragEvent): void {
        event.preventDefault();
        event.stopPropagation();
        this.isDragOver = false;
        this.onFileChange(event);
    }

    /**
     * Load media upload settings from Settings/misc.
     * Falls back to defaults if the document doesn't exist.
     */
    private async loadMediaUploadSettings(): Promise<void> {
        try {
            const docSnap = await runInInjectionContext(this.injector, () => {
                const docRef = doc(this.firestore, 'Settings', 'misc');
                return getDoc(docRef);
            });
            if (docSnap.exists()) {
                const data = { ...DEFAULT_MISC_SETTINGS, ...docSnap.data() } as IMiscSettings;
                this.mediaSettings = uploadSettingsFromMisc(data);
            }
        } catch (error) {
            console.error('Error loading media upload settings:', error);
        }
    }
}
