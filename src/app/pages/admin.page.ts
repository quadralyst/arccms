import { useLocationLookupCopy } from '../core/visit/location-lookup-copy';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, inject, signal, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import {
    MatDrawer,
    MatDrawerContainer,
    MatDrawerContent,
    MatDrawerMode,
    MatSidenavModule,
} from '@angular/material/sidenav';
import { MatToolbarModule } from '@angular/material/toolbar';
import { NavigationEnd, RouterOutlet } from '@angular/router';
import { filter, finalize, take } from 'rxjs';
import { BaseComponent } from '../../shared/components/base/base.component';
import SideNavbarComponent from '../../shared/components/side-navbar/side-navbar.component';
import { CommonModule } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { useAdminOverlay } from '../core/brand/admin-overlay';
import { useTranslatedPaginator } from '../core/i18n/paginator-intl';
import { SiteBrandService } from '../core/brand/site-brand';
import { pagePathOf } from '../core/nav/menu';
import { useProductCodesUpkeep } from './admin/(products)/product-codes-upkeep';

@Component({
    standalone: true,
    imports: [
        RouterOutlet,
        MatDrawer,
        MatDrawerContainer,
        MatDrawerContent,
        SideNavbarComponent,
        MatIconModule,
        MatSidenavModule,
        MatToolbarModule,
        MatButtonModule,
        CommonModule,
        TranslocoPipe,
    ],
    templateUrl: './admin/admin.html',
    styles: [`
        :host {
            display: block;
            height: 100vh;
            width: 100vw;
        }
        
        .arc-admin {
            height: 100%;
        }
        
        .arc-main-page {
            height: 100vh;
        }
        
        /* The panel scrolls its menu itself (side-navbar), so the drawer around it never
           scrolls: two scrolling boxes would each give the other a scrollbar. */
        .arc-side-panel {
            height: 100%;
            overflow: hidden;
        }

        :host ::ng-deep .arc-side-panel > .mat-drawer-inner-container {
            overflow: hidden;
        }
        
        mat-drawer {
            height: 100%;
        }

        /* Room under the page while the feedback button shows (feedback.component.ts), so the
           last row and a table's pages can always be scrolled clear of it. */
        :host-context(html.arc-feedback-room) mat-drawer-content::after {
            content: '';
            display: block;
            height: 4.5rem;
        }

        /* On a phone the menu bar stays at the top while the page scrolls; the page's own
           sticky bars sit below it (--arc-admin-sticky-top, src/styles.css). */
        .arc-admin.is-phone {
            --arc-admin-sticky-top: 48px;
        }

        .arc-mobile-bar {
            position: sticky;
            top: 0;
            z-index: 30;
            height: 48px;
            box-sizing: border-box;
            background-color: light-dark(#fff, #1e2124);
            border-bottom: 1px solid light-dark(#e9ecef, #2c3034);
            padding: 6px 12px;
            box-shadow: 0 2px 5px rgba(0, 0, 0, 0.05);
        }

        .arc-mobile-bar span {
            font-weight: 600;
        }
    `]
})
export default class AdminComponent extends BaseComponent {
    isExpanded = true;
    /** 'over' on a phone. A signal, so a window crossing the width redraws the layout (there is no zone.js). */
    readonly drawerMode = signal<MatDrawerMode>('side');
    @ViewChild('drawer') drawer!: MatDrawer;
    @ViewChild(MatDrawerContent) private content?: MatDrawerContent;
    breakpointObserver = inject(BreakpointObserver);
    /** The site's name for the mobile bar (core/brand/site-brand.ts). */
    readonly brandName = inject(SiteBrandService).name;
    /**
     * The page opens once its words are in. A select reads the label of its chosen option
     * once, and Material re-reads it only when the label had text, so an option whose
     * translation arrives later stays blank (a Status filter on a fresh load).
     */
    readonly textReady = signal(false);
    private pagePath = pagePathOf(this.router.url);

    constructor() {
        super();
        // However the load ends. A language file that fails can also just complete, with no
        // answer and no error, when the fallback is the language asked for (Transloco's
        // handleFailure), and every later load repeats that. Keys on the page beat no page.
        this.transloco.load(this.transloco.getActiveLang()).pipe(
            take(1),
            finalize(() => this.textReady.set(true)),
            takeUntilDestroyed(),
        ).subscribe({ error: () => undefined });
        // The dialog layer takes the admin's colours while the admin is open.
        useAdminOverlay();
        // The tables' paginators in the admin's language (kept out of the first script, F34).
        useTranslatedPaginator();
        // Tier codes older versions left on public products move once a session (admins only).
        useProductCodesUpkeep();
        // The visitor location switch moves to the Cookie notice once (core/visit/location-lookup-copy.ts).
        useLocationLookupCopy();
        this.breakpointObserver.observe('(max-width: 768px)').subscribe((state) => {
            this.drawerMode.set(state.matches ? 'over' : 'side');
        });
        this.router.events
            .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd), takeUntilDestroyed())
            .subscribe((event) => this.pageOpened(event.urlAfterRedirects));
    }

    /**
     * This shell stays through every admin page (app.routes.ts), so a new page opens at its
     * top and the phone's panel gets out of its way. A filter or sort in the address is the same page.
     */
    private pageOpened(url: string): void {
        const path = pagePathOf(url);
        if (path === this.pagePath) return;
        this.pagePath = path;
        const content = this.content?.getElementRef().nativeElement;
        if (content) content.scrollTop = 0;
        if (this.drawerMode() === 'over') void this.drawer?.close();
    }

    ngOnInit() {
        // Open until this browser has collapsed it.
        if (typeof localStorage !== 'undefined') {
            const stored = localStorage.getItem('isExpanded');
            if (stored !== null) this.isExpanded = stored === 'true';
        }
    }

    public toggleMenu() {
        // On a phone the panel slides over the page: this closes it, and the
        // choice of an open or collapsed panel on a wider screen stays as it was.
        if (this.drawerMode() === 'over') {
            this.drawer.toggle();
            return;
        }
        this.isExpanded = !this.isExpanded;
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('isExpanded', this.isExpanded.toString());
        }
    }
}
