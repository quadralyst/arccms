import { arcEntry, setArcEntry } from '../../core/site/arc-entry';
import { CommonModule, DOCUMENT, isPlatformBrowser } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { SitePagesService } from '../../core/site/site-pages.service';
import { siteInfoOf } from '../../core/site/site-info-source';
import { attachLiveParts } from '../../core/site/live-parts';
import { SiteIdentityService } from '../../core/services/site-identity.service';
import { SiteBrandService } from '../../core/brand/site-brand';
import { entryOrderOf, sortForDisplay } from '../../core/utils/display-order';
import { QueryParams } from '../../../shared/models/queries.model';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, Injector, OnDestroy, OnInit, PLATFORM_ID, signal, untracked, TransferState, makeStateKey, ViewEncapsulation } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Meta, Title } from '@angular/platform-browser';
import { SafeHtmlPipe } from '../../core/pipes/safe-html.pipe';
import { TemplateHydrationService } from '../../core/services/template-hydration.service';
import { isTemplateFragment } from '../../../shared/utils/template-fragment';
import { DEFAULT_TEMPLATE_FOLDER, siteTemplateUrl, templateFolderFor } from '../../core/site/site';
import { cardData } from '../../core/utils/content-cards';
import { BaseComponent } from '../../../shared/components/base/base.component';
import { ContentsStore } from '../admin/contents/content-store/published-contents.store';
import { ContentTypesStore } from '../admin/contents/content-types/content-types.store';
import { ContentType, contentTypeDescription, contentTypeName } from '../admin/contents/content-types/content-types.model';
import { IContents } from '../admin/contents/content-store/published-contents.model';
import { TagsStore } from '../admin/contents/content-types/tags/tags.store';
import { FooterComponent } from './footer.component';
import { HeaderComponent } from './header.component';
import { PageSpinnerComponent } from './page-spinner.component';
import { GaTrackingService } from '../../../shared/services/ga-tracking.service';
import { LocalizationService } from '../../core/services/localization.service';
import { usePageLanguage } from '../../core/site/page-language';
import { UiStringsService } from '../../core/services/ui-strings.service';
import { notFoundText, NotFoundStringKey } from './not-found-strings';
import { MediaSettingsService } from '../../core/services/media-settings.service';
import { ContentsService } from '../admin/contents/content-store/published-contents.service';
import {
    IContentTranslation,
    mergeTranslation,
} from '../admin/contents/draft-content-store/content-translation.model';
import { ArcZones } from '../../core/time/arc-zones.service';
import { PageTextService } from '../../core/site/page-text.service';
import { PAGE_TEXT_PREVIEW } from '../../core/site/page-text-preview';
import { fillListPage, holdListMarks, listPageWords, listRichAreas, pageTextId, type ListPageTextOptions, type PageTextValues } from '../../core/utils/page-text';
import { LIST_LIMIT, listLimit, listPageData, listPageNamed, showEveryArea, withoutListLimit } from '../../core/site/list-page-file';
import { PageCardDrafts, cardsWithDrafts, markPageCards } from './card-draft';

/**
 * Dynamic Content List Component
 * Shows content list for a given content type, with optional template support
 */
@Component({
    selector: 'arc-content-list',
    standalone: true,
    imports: [CommonModule, HeaderComponent, FooterComponent, PageSpinnerComponent, SafeHtmlPipe, TranslocoPipe],
    template: `
    <arc-header></arc-header>
    
    @if(awaitingFirstData()) {
        <arc-page-spinner />
    }
    @if(hydrated()) {
    @if(contentTypesStore.isLoading() || contentsStore.isLoading() || !contentTypesStore.isSuccess()) {
        <div class="loading-container">
            <div class="spinner-border text-primary" role="status">
                <span class="visually-hidden">{{ 'common.state.loading' | transloco }}</span>
            </div>
        </div>
    } @else if(!currentContentType()) {
        <!-- Content type not found - show warning -->
        <div class="not-found-container">
            <div class="container text-center py-5">
                <i class="fas fa-folder-open fa-4x text-muted mb-4"></i>
                <h2>{{ notFound('type_not_found_title') }}</h2>
                <p class="text-muted">{{ notFound('type_not_found_body', { type: contentTypeSlug() }) }}</p>
                <a href="/" class="btn btn-primary mt-3">{{ notFound('go_home') }}</a>
            </div>
        </div>
    } @else if(templateHtml()) {
        <!-- The type's list template (its folder's, else the default), hydrated -->
        <div [innerHTML]="templateHtml() | safeHtml" [attr.data-arc-list-drawn]="textPreview?.editing ? '' : null"></div>
    } @else {
        <!-- The template is on its way -->
        <div class="loading-container">
            <div class="spinner-border text-primary" role="status">
                <span class="visually-hidden">{{ 'common.state.loading' | transloco }}</span>
            </div>
        </div>
    }
    }
    
    <arc-footer></arc-footer>
    `,
    styles: [`
        .loading-container {
            min-height: 60vh;
            display: flex;
            align-items: center;
            justify-content: center;
        }

        .not-found-container {
            min-height: 60vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: linear-gradient(180deg, light-dark(#f5f5f7, #25282b) 0%, light-dark(#ffffff, #1e2124) 100%);
        }
    `],
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
})
export class ContentListComponent extends BaseComponent implements OnInit, OnDestroy {
    private document = inject(DOCUMENT);
    /** The site's zone, so a card's date matches the published page (docs/app/clock-and-zones.html). */
    private zones = inject(ArcZones);
    // Router and ActivatedRoute are already injected in BaseComponent as 'router' and 'activatedRoute'
    private http = inject(HttpClient);
    private titleService = inject(Title);
    private metaService = inject(Meta);
    private platformId = inject(PLATFORM_ID);
    private transferState = inject(TransferState);

    contentTypesStore = inject(ContentTypesStore);
    contentsStore = inject(ContentsStore);
    // Resolved lazily — only the /{lang}/ route needs it. See
    // ContentDetailComponent for why this is not injected eagerly.
    private injector = inject(Injector);
    private localization = inject(LocalizationService);
    /** `<html lang>` and `dir` follow the content's language, as on the published page. */
    private pageLanguage = usePageLanguage(() => this.pageLang());
    private uiStrings = inject(UiStringsService);
    private mediaSettings = inject(MediaSettingsService);
    private siteIdentity = inject(SiteIdentityService);
    private siteBrand = inject(SiteBrandService);
    private sitePages = inject(SitePagesService);
    tagsStore = inject(TagsStore);
    private gaTracking = inject(GaTrackingService);
    private trackedContentTypes = new Set<string>();
    /** Live Preview and the Visual Editor of the list page (VE-D58): the draft's words, and no admin strip. */
    protected textPreview = inject(PAGE_TEXT_PREVIEW, { optional: true });
    /** On the list page's Visual Editor, and Live Preview from it: its cards with unpublished changes, drawn from their drafts (VE-D62). */
    private pageCards = inject(PageCardDrafts, { optional: true });
    private host = inject<ElementRef<HTMLElement>>(ElementRef);
    /** On the Visual Editor (not its Live Preview, which shows the list as Publish leaves it). */
    private get pageEditing(): boolean {
        return !!this.pageCards?.editing;
    }
    /** How many cards are drawn: 100, as published, the template cutting them to its own limit; on a page's Visual Editor that limit, once it is read. */
    private shownLimit = signal(LIST_LIMIT);
    /**
     * What editors changed on the page (specs/visual-editing-spec.md, VE-D64), as
     * published or, on a preview, as drafted; undefined until it was read. The page
     * is drawn once it is, so the type's name never shows first.
     */
    private pageText = signal<PageTextValues | null | undefined>(undefined);
    /** Whether the template marks its heading and intro as rich text, once it is read: the browser title and description follow. */
    private richAreas = signal({ title: false, intro: false }, { equal: (a, b) => a.title === b.title && a.intro === b.intro });
    /** The share picture put on the page's head, taken off when it is left. */
    private shareImageSet = false;

    contentTypeSlug = signal<string>('');

    /** The not-found text in the page's language (the site's strings). */
    notFound(key: NotFoundStringKey, params?: Record<string, unknown>): string {
        return notFoundText(this.uiStrings.strings(), key, params);
    }
    templateHtml = signal<string>('');

    /**
     * Hydration guard: stays false until client-side data has loaded.
     * While false, the component renders nothing — letting SSR DOM survive.
     */
    hydrated = signal<boolean>(false);

    /**
     * Show a spinner in the body until the first client-side data lands.
     *
     * Only when the page arrived without server-rendered markup: production
     * serves an empty SPA shell for content routes, so without this the body
     * is blank and the site footer sits under the header until the data
     * arrives, then jumps. A server-rendered page keeps its own markup
     * (the dehydrated DOM survives until the app is stable), so a second
     * spinner would just stack on top of it.
     */
    awaitingFirstData = computed<boolean>(() => !this.hydrated() && !this.serverRendered);
    private readonly serverRendered = !isPlatformBrowser(this.platformId)
        || !!this.document.getElementById('ng-state');

    // Gradient colors for cards without images
    private gradients = [
        'linear-gradient(135deg, #3c76f5 0%, #1d47a3 100%)',
        'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)',
        'linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)',
        'linear-gradient(135deg, #43e97b 0%, #38f9d7 100%)',
        'linear-gradient(135deg, #fa709a 0%, #fee140 100%)',
        'linear-gradient(135deg, #a8edea 0%, #fed6e3 100%)',
    ];

    currentContentType = computed(() => {
        const slug = this.contentTypeSlug();
        const types = this.contentTypesStore.items();
        return types.find((ct: ContentType) => ct.slug === slug) || null;
    });

    /** The language the page is in, the default one too: a type may have a name of its own there, as published. */
    private contentLang = computed(() => this.pageLang() || this.localization.defaultLanguage());

    /** The content type's name in the page's language (M-D19). */
    typeName = computed(() => {
        const type = this.currentContentType();
        return type ? contentTypeName(type, this.contentLang()) : '';
    });

    /**
     * The type's description in the page's language — the subtitle under the
     * heading, and the most visible English left if it goes untranslated.
     */
    typeDescription = computed(() => contentTypeDescription(this.currentContentType(), this.contentLang()));

    /** Language prefix of the current URL — '' on the default-language route. */
    pageLang = signal<string>('');
    /** Translations for the listed items, keyed by document id. */
    private translations = signal<Record<string, IContentTranslation>>({});

    /** The type whose entries were all read, for its own order (SS2). */
    private readAllFor = '';

    /** The type's published entries, in the page's language. */
    private publishedContents = computed(() => {
        const contentType = this.currentContentType();
        if (!contentType) return [];
        const translations = this.translations();
        const lang = this.pageLang();
        return this.contentsStore.items()
            .filter((content: IContents) =>
                content.type === contentType.slug && content.publishedStatus
            )
            // Untranslated items keep their default-language card rather than
            // dropping out — a half-empty list reads as a broken site, and
            // partial translation is the normal state. Matches the deploy.
            .map((content: IContents): IContents =>
                lang ? mergeTranslation(content, translations[content.id] ?? null) : content
            );
    });

    /** On the list page's Visual Editor: the list after Publish, and the cards it pushes out (VE-D62, VE-D72). */
    private pageShown = computed(() => {
        const contentType = this.currentContentType();
        // A changed card in another language shows its draft's own translation (PageCardDrafts).
        const page = contentType ? this.pageCards?.cardsOf(contentType.slug, this.pageLang()) : null;
        if (!contentType || !page) return null;
        const shown = cardsWithDrafts(this.publishedContents() as unknown as Record<string, any>[], page,
            entryOrderOf(contentType), this.shownLimit());
        return { ...shown, notes: page.notes ?? {}, cards: shown.cards as unknown as IContents[], leaving: shown.leaving as unknown as IContents[] };
    });

    filteredContents = computed(() => {
        const contentType = this.currentContentType();
        if (!contentType) return [];
        const page = this.pageShown();
        if (page) return [...page.cards, ...(this.pageEditing ? page.leaving : [])];
        // In the type's entry order (newest first, or the order an admin
        // arranged), as when published (core/utils/display-order.ts).
        return sortForDisplay(this.publishedContents() as unknown as Record<string, any>[], entryOrderOf(contentType))
            .slice(0, this.shownLimit()) as unknown as IContents[];
    });

    constructor() {
        super();
        // Image size bindings fit the configured maximum, as when published.
        void this.mediaSettings.load();
        // The site's own details for data-arc-site (SS3) and its standard pages (SS6);
        // the template redraws when they arrive.
        void this.siteIdentity.load();
        void this.sitePages.load(this.uiStrings.activeLang());

        // On the server, mark as hydrated immediately so SSR renders content
        if (!isPlatformBrowser(this.platformId)) {
            this.hydrated.set(true);
        }

        // A type in its own order lists its arranged entries, whatever their
        // age: read them all, not only the newest 100 (SS2).
        effect(() => {
            const type = this.currentContentType();
            if (!type || this.readAllFor === type.slug || entryOrderOf(type) !== 'manual') return;
            this.readAllFor = type.slug;
            untracked(() => this.contentsStore.getAll(
                { orderByField: 'publishedOn', orderByDirection: 'desc', limitCount: 0 } as QueryParams,
                type.slug,
            ));
        });

        // Load the listed items' translations once the store has filled — ids
        // are not known before then. Reads only the store and the language, so
        // writing `translations` below cannot re-trigger it.
        effect(() => {
            const lang = this.pageLang();
            const items = this.contentsStore.items();
            if (!lang || this.translationsRequested) return;

            const forType = items.filter((content: IContents) => content.type === this.contentTypeSlug());
            if (forType.length === 0) return;

            this.translationsRequested = true;
            untracked(() => this.loadTranslations(lang, this.contentTypeSlug(), forType));
        });

        // Watch for content type and contents to load, then trigger template loading and SEO updates
        effect(() => {
            const contentType = this.currentContentType();
            const contents = this.filteredContents();
            const isLoading = this.contentTypesStore.isLoading() || this.contentsStore.isLoading();

            // Update SEO meta tags when content type is available
            if (contentType && !isLoading && this.pageText() !== undefined) {
                this.updateSeoMeta(contentType);
                // Mark as hydrated — client data is now available
                if (!this.hydrated()) {
                    this.hydrated.set(true);
                }
                // Track content list view (once per content type)
                if (!this.textPreview && !this.trackedContentTypes.has(contentType.slug)) {
                    this.trackedContentTypes.add(contentType.slug);
                    this.gaTracking.trackContentListView(contentType.slug, contents.length);
                }
            }

            // An address no content type has: the types were read and this one is not among them, so
            // the not-found message shows. Without this the page kept its spinner for good.
            if (!contentType && this.contentTypeSlug() && !this.contentTypesStore.isLoading() && this.contentTypesStore.isSuccess() && !this.hydrated()) {
                this.hydrated.set(true);
            }

            // Only load template when we have content type, not loading, and haven't loaded yet
            if (contentType && !isLoading && this.pageText() !== undefined && !this.templateHtml()) {
                this.loadCustomTemplate(contentType, contents);
            }
        });

        // Translations and the page's strings arrive after the template was
        // first hydrated; hydrate it again with them, without re-running its scripts.
        effect(() => {
            const contents = this.filteredContents();
            this.uiStrings.strings();
            this.mediaSettings.maxSize();
            this.siteIdentity.identity();
            this.sitePages.pages();
            untracked(() => {
                if (!this.lastTemplate) return;
                this.hydrateAndSetTemplate(this.lastTemplate.html, this.lastTemplate.contentType, contents, false);
            });
        });
    }

    ngOnInit() {
        const slug = this.activatedRoute.snapshot.paramMap.get('contentTypeSlug') || '';
        // Present only on the /{lang}/... route; absent means default language.
        const lang = this.activatedRoute.snapshot.paramMap.get('lang') || '';
        this.contentTypeSlug.set(slug);
        this.pageLang.set(lang);
        // List pages are deployed for every enabled language, so all of them
        // are genuinely reachable here.
        this.localization.languageVariants.set(
            this.localization.enabledLanguages().map(language => language.code),
        );
        this.loadPageText(slug);
        // Chrome for this page's language; '' restores the authored English.
        this.uiStrings.use(lang);

        if (!slug) {
            return;
        }


        this.pageCards?.watch(slug);

        // Subscribe to stores to load data
        // Only the type this page is for. One equality query on `slug`
        // (ordered by the same field, so no composite index is needed) instead
        // of the store's default first page of ten ordered by createdAt, which
        // silently dropped the oldest types on sites with more than ten.
        this.subscribeToData(this.contentTypesStore, {
            whereConditions: [{ field: 'slug', operator: '==', value: slug }],
            orderByField: { field: 'slug', direction: 'asc' },
            limitCount: 1,
        });
        // The newest 100, as on the published list page (deployContentListPage.ts).
        // The store's default was a first page of ten in no useful order.
        this.contentsStore.getAll(
            { orderByField: 'publishedOn', orderByDirection: 'desc', limitCount: 100 } as QueryParams,
            slug || undefined,
        );
    }

    /**
     * Open Graph locale for the current page. Open Graph wants
     * `language_TERRITORY`; a bare language subtag is emitted when the
     * configured code carries no region. Mirrors toOgLocale() in
     * functions/src/shared/html-document.ts.
     */
    ogLocale(): string {
        const lang = this.pageLang();
        if (!lang) return 'en_US';
        const [language, region] = lang.toLowerCase().split('-');
        return region ? `${language}_${region.toUpperCase()}` : language;
    }

    /** Keeps card links inside the language currently being viewed. */
    itemUrl(urlSlug: string): string {
        const prefix = this.pageLang() ? `/${this.pageLang()}` : '';
        return `${prefix}/${this.contentTypeSlug()}/${urlSlug}`;
    }

    ngOnDestroy(): void {
        for (const timer of [this.laterTimer, this.scriptsTimer]) if (timer) clearTimeout(timer);
        this.liveScript?.remove();
        setArcEntry(this.metaService, null);
        if (this.shareImageSet) {
            this.metaService.removeTag("property='og:image'");
            this.metaService.removeTag("name='twitter:image'");
        }
        // The next page may have no variants at all.
        this.localization.languageVariants.set(null);
    }

    /**
     * Reads the language variant of every listed item.
     *
     * Waits for the store to fill, since the ids are only known then. One read
     * per item is acceptable here: the SPA path is a fallback for previews and
     * pages that are not yet deployed, not the production render.
     */
    private translationsRequested = false;

    private async loadTranslations(lang: string, typeSlug: string, items: IContents[]): Promise<void> {
        try {

            const service = this.injector.get(ContentsService);
            const loaded: Record<string, IContentTranslation> = {};
            await Promise.all(items.map(async (content: IContents) => {
                const translation = await service.getTranslation(typeSlug, content.id, lang);
                if (translation) loaded[content.id] = translation;
            }));
            this.translations.set(loaded);
        } catch (error) {
            // Rendering the list in the default language is correct degradation.
            console.error('Error loading list translations:', error);
        }
    }

    /** Reads the list page's published words, and which language is the default one they are kept under. */
    private loadPageText(slug: string): void {
        const preview = this.textPreview;
        if (preview) {
            // The draft is kept by language: it is read once the site's default one is known.
            void this.localization.load().catch(() => null).then(() => this.pageText.set(preview.values()));
            return;
        }
        // The server draws no template; the browser reads them.
        if (!slug || !isPlatformBrowser(this.platformId)) {
            this.pageText.set(null);
            return;
        }
        const read = async () => {
            const [values] = await Promise.all([
                this.injector.get(PageTextService).published(pageTextId.listPage(slug)),
                this.localization.load(),
            ]);
            return values;
        };
        // Unreadable words cost the page its edits, never its entries.
        read().catch(() => null).then((values) => this.pageText.set(values));
    }

    /** The page's language and what its type says in it, for the words editors changed. */
    private textOptions(contentType: ContentType): ListPageTextOptions {
        const defaultLang = this.localization.defaultLanguage();
        const lang = this.pageLang() || defaultLang;
        return {
            lang, defaultLang, named: listPageNamed(contentType, lang),
            strings: this.uiStrings.strings(), keepMarks: !!this.textPreview?.editing, rich: this.richAreas(),
        };
    }

    /** A template folder whose file turned out not to be a template; the default is used instead. */
    private rejectedTemplateFolder: string | null = null;
    /** The template whose request is in flight. */
    private pendingTemplateUrl: string | null = null;
    /** The template as loaded, so it can be hydrated again. */
    private lastTemplate: { html: string; contentType: ContentType } | null = null;

    /**
     * Loads the type's list template, its folder's or the default
     * (siteTemplateUrl), and hydrates it. A folder file that turns out not to be
     * a template falls back to the default's once.
     */
    private loadCustomTemplate(contentType: ContentType, contents: IContents[]): void {
        const folder = templateFolderFor(contentType.templateFolder);
        const url = this.rejectedTemplateFolder === folder
            ? siteTemplateUrl(DEFAULT_TEMPLATE_FOLDER, 'list')
            : siteTemplateUrl(folder, 'list');

        if (url === this.pendingTemplateUrl) return;

        // Not while prerendering: a request from the server goes back to the app
        // itself, not to the static file. The page fills in once in the browser.
        if (!isPlatformBrowser(this.platformId)) return;

        const stateKey = makeStateKey<string>(`tpl-list-${url}`);
        if (this.transferState.hasKey(stateKey)) {
            const cachedHtml = this.transferState.get(stateKey, '');
            this.transferState.remove(stateKey);
            if (isTemplateFragment(cachedHtml)) {
                this.hydrateAndSetTemplate(cachedHtml, contentType, contents);
                return;
            }
        }

        this.pendingTemplateUrl = url;
        this.http.get(url, { responseType: 'text' }).subscribe({
            next: (templateHtml) => {
                this.pendingTemplateUrl = null;
                // A missing file answers with the app shell (HTTP 200, the 404
                // page); that is not a template.
                if (!isTemplateFragment(templateHtml)) {
                    console.warn(`[ContentListComponent] ${url} is not a template fragment.`);
                    if (folder !== DEFAULT_TEMPLATE_FOLDER && this.rejectedTemplateFolder !== folder) {
                        this.rejectedTemplateFolder = folder;
                        this.loadCustomTemplate(contentType, contents);
                    }
                    return;
                }
                this.hydrateAndSetTemplate(templateHtml, contentType, contents);
            },
            error: (error) => {
                this.pendingTemplateUrl = null;
                console.warn(`[ContentListComponent] Failed to load ${url}:`, error.message);
            }
        });
    }

    /**
     * Hydrate template HTML with content data and set it for rendering
     */
    private hydrateAndSetTemplate(templateHtml: string, contentType: ContentType, contents: IContents[], runScripts = true): void {
        this.lastTemplate = { html: templateHtml, contentType };
        this.richAreas.set(listRichAreas(templateHtml));
        if (this.pageCards) untracked(() => this.shownLimit.set(listLimit(templateHtml)));
        // Nothing is drawn again under the words being typed on the page: once they are done.
        if (this.drawLater()) return;
        // Prepare data for template hydration
        const lang = this.pageLang();
        const templateData = listPageData(contentType, lang, this.localization.defaultLanguage());

        // The same cards as the published list (core/utils/content-cards.ts), in
        // the page's language: links, dates and the type's name.
        const prefix = lang ? `/${lang}` : '';
        const typeName = contentTypeName(contentType, this.contentLang());
        const listData = contents.map(content =>
            cardData(content as unknown as Record<string, any>, contentType.slug, typeName, lang || 'en', prefix, true, this.zones.site()));

        // First process loops with list data
        // See ContentDetailComponent — chrome before loops and bindings.
        // Then the site's own details (SS3), before a social row's {{ url }} can be hydrated.
        // The marks of the areas editors change are put by first and filled after the bindings (VE-D61).
        const textOptions = this.textOptions(contentType);
        // On a preview the draft as it is now: the cards are drawn again after the page's words changed.
        const values = this.textPreview ? untracked(() => this.textPreview!.values()) : this.pageText();
        // On the Visual Editor every area shows, and the cards are cut here, those leaving after the others.
        const template = this.pageEditing ? withoutListLimit(showEveryArea(templateHtml)) : templateHtml;
        const held = holdListMarks(template, values, textOptions);
        const localizedTemplate = TemplateHydrationService.applySiteInfo(
            TemplateHydrationService.applyStrings(held.html, this.uiStrings.strings()), siteInfoOf(this.siteIdentity.identity(), this.sitePages.pages()));
        // On the Visual Editor each card and its values are marked, to be edited in place (VE-D62).
        const editRows = (loop: string) => (loop === 'items' ? { keepEmpty: () => false } : null);
        let hydratedHtml = TemplateHydrationService.processLoops(localizedTemplate, { items: listData }, this.pageEditing ? { markFields: true, editRows } : {});

        // Then hydrate with page-level data
        hydratedHtml = TemplateHydrationService.hydrateTemplate(hydratedHtml, templateData);
        hydratedHtml = fillListPage(hydratedHtml, held.token, values, textOptions);

        this.templateHtml.set(hydratedHtml);
        if (this.pageEditing && isPlatformBrowser(this.platformId)) {
            // The cards as they are drawn here: by then others may have arrived, to be drawn next.
            const page = untracked(() => this.pageShown());
            setTimeout(() => {
                const list = (this.host.nativeElement as HTMLElement).querySelector('[data-arc-list-drawn]');
                if (page && list) markPageCards(list, contentType.slug, page);
            }, 0);
        }

        // On the Visual Editor the page's scripts do not run and the page shows at rest (VE-D55).
        if (this.textPreview?.editing) {
            this.document.documentElement.classList.add('arc-editing');
            return;
        }
        // Execute scripts after template is rendered (browser only)
        // In Live Preview with the cards' drafts, after every draw: the cards arrive after the first one.
        if ((runScripts || this.pageCards) && isPlatformBrowser(this.platformId)) {
            if (this.scriptsTimer) clearTimeout(this.scriptsTimer);
            this.scriptsTimer = setTimeout(() => this.runTemplateScripts(), 100);
        }
        // Forms on the page work as when published (SS5), after every draw.
        if (isPlatformBrowser(this.platformId)) setTimeout(() => this.refreshLiveParts(), 100);
    }

    private scriptsTimer: ReturnType<typeof setTimeout> | null = null;
    private laterTimer: ReturnType<typeof setTimeout> | null = null;

    /**
     * On the Visual Editor, while words are typed in an area of the page: the list is
     * drawn again when they are done, with what it shows by then.
     */
    private drawLater(): boolean {
        if (!this.textPreview?.editing || !untracked(() => this.templateHtml())) return false;
        if (!this.host.nativeElement.querySelector?.('[data-arc-editing]')) return false;
        this.laterTimer ??= setTimeout(() => {
            this.laterTimer = null;
            const last = this.lastTemplate;
            if (last) this.hydrateAndSetTemplate(last.html, last.contentType, this.filteredContents(), false);
        }, 300);
        return true;
    }

    /** The live parts' script for this draw's forms; removed and added again on each draw. */
    private liveScript: HTMLScriptElement | null = null;

    private refreshLiveParts(): void {
        this.liveScript?.remove();
        const host = this.document.querySelector('arc-content-list');
        this.liveScript = host ? attachLiveParts(host, this.document, this.sitePages.pages(), this.uiStrings.strings()) : null;
    }

    /**
     * Manually execute script tags found in the template
     * Angular's [innerHTML] prevents script execution for security
     */
    private runTemplateScripts(): void {
        const scripts = this.document.querySelectorAll('arc-content-list script');

        scripts.forEach(oldScript => {
            const newScript = this.document.createElement('script');
            Array.from(oldScript.attributes).forEach(attr => newScript.setAttribute(attr.name, attr.value));
            newScript.appendChild(this.document.createTextNode(oldScript.innerHTML));
            oldScript.parentNode?.replaceChild(newScript, oldScript);
        });
    }

    /**
     * Update page SEO meta tags from content type data
     */
    private updateSeoMeta(contentType: ContentType): void {
        // Title and description follow the page's language, like the heading
        // and subtitle they describe.
        const typeName = contentTypeName(contentType, this.contentLang());
        // What editors changed on the page, as published (VE-D64), else what the type says.
        const words = listPageWords(this.pageText(), this.textOptions(contentType));
        const pageTitle = words.seoTitle || typeName;
        if (pageTitle) {
            this.titleService.setTitle(pageTitle);
        }

        // Set meta description from content type description or generate one
        const description = words.seoDescription || contentTypeDescription(contentType, this.contentLang())
            || `Browse all ${typeName?.toLowerCase() || 'content'}`;
        this.metaService.updateTag({ name: 'description', content: description });

        // Build canonical/og:url for the list page
        const listUrl = isPlatformBrowser(this.platformId)
            ? window.location.href
            : `/${contentType.slug}`;
        this.metaService.updateTag({ property: 'og:url', content: listUrl });
        this.updateCanonicalUrl(listUrl);

        // Set Open Graph tags for social sharing
        this.metaService.updateTag({ property: 'og:title', content: pageTitle || '' });
        this.metaService.updateTag({ property: 'og:description', content: description });
        this.metaService.updateTag({ property: 'og:type', content: 'website' });
        // The site's own name (core/brand/site-brand.ts), once Settings, About is in.
        void this.siteBrand.load().then(() => {
            const name = this.siteBrand.name();
            if (name) this.metaService.updateTag({ property: 'og:site_name', content: name });
            else this.metaService.removeTag("property='og:site_name'");
        });
        // Reflects the language prefix in the URL; the default language
        // keeps en_US, matching what the publish pipeline emits.
        this.metaService.updateTag({ property: 'og:locale', content: this.ogLocale() });

        // Robots — allow indexing of all published content list pages
        // A preview is a draft under /admin, never listed.
        if (!this.textPreview) this.metaService.updateTag({ name: 'robots', content: 'index, follow' });
        // What the page is, for the admin strip (VE-D11).
        // Not inside a preview.
        setArcEntry(this.metaService, this.textPreview ? null : arcEntry.list(contentType.slug));
        if (words.shareImage) {
            this.shareImageSet = true;
            this.metaService.updateTag({ property: 'og:image', content: words.shareImage });
            this.metaService.updateTag({ name: 'twitter:image', content: words.shareImage });
        }

        // Set Twitter Card tags
        this.metaService.updateTag({ name: 'twitter:card', content: 'summary' });
        this.metaService.updateTag({ name: 'twitter:title', content: pageTitle || '' });
        this.metaService.updateTag({ name: 'twitter:description', content: description });
    }

    /**
     * Update or create canonical URL link element
     */
    private updateCanonicalUrl(url: string): void {
        let link: HTMLLinkElement | null = this.document.querySelector('link[rel="canonical"]');
        if (!link) {
            link = this.document.createElement('link');
            link.setAttribute('rel', 'canonical');
            this.document.head.appendChild(link);
        }
        link.setAttribute('href', url);
    }

    getGradient(contentId: string): string {
        const index = contentId.charCodeAt(0) % this.gradients.length;
        return this.gradients[index];
    }
}
