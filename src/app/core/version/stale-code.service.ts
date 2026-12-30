/**
 * When a screen's code cannot be loaded (specs/app-route-code-spec.md, R-D6 to R-D8).
 *
 * After a deploy the server no longer has the old version's code files, so a page left
 * open cannot open a screen it had not opened before: the router's lazy import fails and,
 * before this, the tap simply did nothing. Now:
 *
 * - on a normal page, Arc CMS loads the address the person asked for, fresh, so the tap
 *   lands on that screen in the new version (a loop guard stops a second try within 10
 *   seconds and shows a short message with a Reload button instead). On an installed app the
 *   service worker may still hold the old version and answer that load with it, so a new
 *   version found waiting is switched to first;
 * - on a page that shows updates itself (`data: { pwaUpdate: 'app' }`, docs/app/pwa.html),
 *   Arc CMS never reloads: `stale()` turns true and the app decides when.
 */
import { Injectable, InjectionToken, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationError, NavigationStart, Router } from '@angular/router';
import { filter } from 'rxjs';
import { PwaService } from '../pwa/pwa.service';
import { routeOwnsPwaUpdate } from '../pwa/pwa-update-route';

/** What browsers say when a lazy code file is not there (Chrome, Safari, Firefox, Vite, webpack-style). */
const MISSING_CODE = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading chunk [\w-]+ failed|ChunkLoadError/i;

/** Whether a navigation failed because a screen's code file could not be loaded. */
export function isMissingCode(error: unknown): boolean {
    const message = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? '');
    return MISSING_CODE.test(message);
}

/** A second fresh load of the same address within this long means the fresh load did not help. */
export const RETRY_WINDOW_MS = 10_000;
/** How long a tap waits for the service worker to have the new version ready, before a plain fresh load. */
export const NEW_VERSION_WAIT_MS = 4_000;
/** How long the switch to it may take before a plain fresh load is tried after all. */
export const SWITCH_WAIT_MS = 5_000;
const GUARD_KEY = 'arc-stale-code-load';

/** The page's own controls, swappable in tests. */
export interface StaleCodePage {
    assign(url: string): void;
    reload(): void;
    /** Puts an address in the address bar without loading it, for the reload that follows. */
    show(url: string): void;
    read(key: string): string | null;
    write(key: string, value: string): void;
    now(): number;
}

export const STALE_CODE_PAGE = new InjectionToken<StaleCodePage>('StaleCodePage', {
    providedIn: 'root',
    factory: () => ({
        assign: (url) => location.assign(url),
        reload: () => location.reload(),
        show: (url) => history.replaceState(history.state, '', url),
        read: (key) => { try { return sessionStorage.getItem(key); } catch { return null; } },
        write: (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* private mode: no guard, still safe */ } },
        now: () => Date.now(),
    }),
});

@Injectable({ providedIn: 'root' })
export class StaleCodeService {
    private readonly router = inject(Router);
    private readonly page = inject(STALE_CODE_PAGE);
    private readonly pwa = inject(PwaService);
    private readonly flag = signal(false);
    private readonly stuck = signal(false);
    /** Counts navigations, so a wait here never takes a person back from where they went meanwhile. */
    private started = 0;

    /** This page's code is older than the server's: a screen could not be loaded. Read-only. */
    readonly stale = this.flag.asReadonly();
    /** A fresh load did not help either: Arc CMS's message with a Reload button shows. */
    readonly needsReload = this.stuck.asReadonly();

    constructor() {
        if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
        this.router.events.pipe(filter((e) => e instanceof NavigationStart), takeUntilDestroyed()).subscribe(() => this.started++);
        this.router.events
            .pipe(filter((e): e is NavigationError => e instanceof NavigationError), takeUntilDestroyed())
            .subscribe((event) => this.onNavigationError(event.url, event.error));
    }

    /**
     * Reload this page into the new version. For an app that owns its updates, at a safe point.
     * With a new version waiting in the service worker, a plain reload could bring the old one
     * back, so that version is switched to, which reloads the page.
     */
    reload(): void {
        if (this.pwa.updateReady()) void this.pwa.applyUpdate();
        else this.page.reload();
    }

    private onNavigationError(url: string, error: unknown): void {
        if (!isMissingCode(error)) return;
        this.flag.set(true);
        // The app shows updates itself here, and must never be reloaded under someone.
        if (routeOwnsPwaUpdate(this.router.routerState.snapshot.root)) return;
        const last = this.lastLoad();
        if (last && last.url === url && this.page.now() - last.at < RETRY_WINDOW_MS) {
            this.stuck.set(true);
            // So the Reload button finds the new version, if there is one.
            if (this.pwa.controlled) void this.pwa.checkForUpdate();
            return;
        }
        this.page.write(GUARD_KEY, JSON.stringify({ url, at: this.page.now() }));
        // No service worker answers for this page: a fresh load comes from the server.
        if (!this.pwa.controlled) this.page.assign(url);
        else void this.openInNewVersion(url);
    }

    /** Switches to the new version at the address asked for; with none to be had in time, loads it fresh. */
    private async openInNewVersion(url: string): Promise<void> {
        const asked = this.started;
        if (await this.newVersionWaits()) {
            if (asked !== this.started) return;
            this.page.show(url);
            void this.pwa.applyUpdate();
            await wait(SWITCH_WAIT_MS);
        }
        if (asked === this.started) this.page.assign(url);
    }

    private async newVersionWaits(): Promise<boolean> {
        const until = this.page.now() + NEW_VERSION_WAIT_MS;
        if (!this.pwa.updateReady()) void this.pwa.checkForUpdate();
        while (!this.pwa.updateReady() && this.page.now() < until) await wait(100);
        return this.pwa.updateReady();
    }

    private lastLoad(): { url: string; at: number } | null {
        try {
            const value = JSON.parse(this.page.read(GUARD_KEY) ?? 'null');
            return value && typeof value.url === 'string' && typeof value.at === 'number' ? value : null;
        } catch {
            return null;
        }
    }
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
