import { RouteMeta } from '@analogjs/router';
import { Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { canActivate, redirectUnauthorizedTo } from '@angular/fire/auth-guard';
import { Router } from '@angular/router';
import { combineLatest, take } from 'rxjs';
import { ConstantVariables } from '../../shared/constants';
import { LoadingComponent } from '../../shared/components/loading/loading.component';
import { AuthState } from './(auth)/auth.store';
import { OnboardingSetupService } from './(onboarding)/onboarding-setup.service';
import { homeFor } from '../core/home/home';

const signedInOnly = canActivate(() => redirectUnauthorizedTo(['/']));

export const routeMeta: RouteMeta = {
    title: 'Signing in',
    ...signedInOnly,
    data: { ...signedInOnly.data, titleKey: 'member.titles.signing_in' },
};

@Component({
    selector: 'arc-auth-checker',
    standalone: true,
    imports: [LoadingComponent],
    template: `<arc-loading [isLoading]="isLoading"></arc-loading>`,
})
export default class AuthCheckerComponent implements OnInit {
    authStore = inject(AuthState);
    private setupService = inject(OnboardingSetupService);
    constantVariables = inject(ConstantVariables);
    router = inject(Router);
    private destroyRef = inject(DestroyRef);
    isLoading = true;

    ngOnInit() {
        this.isLoading = true;

        // Debug mode: bypass onboarding redirect for deployment verification
        if (new URLSearchParams(window.location.search).has('debug')) {
            this.isLoading = false;
            return;
        }

        // Send first-run and abandoned-wizard installs to onboarding before
        // role-based routing. The person's record is read at the same time, not
        // after: on a device that has seen setup finished the check answers at
        // once, and otherwise its server read overlaps the record's.
        combineLatest([
            this.setupService.shouldShowOnboarding().pipe(take(1)),
            this.authStore.initAuthStateListener(),
        ]).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(([showOnboarding, res]: [boolean, any]) => {
            if (showOnboarding) {
                this.router.navigate(['/onboarding']);
            } else if (res) {
                // Their role's home page (src/custom/home.ts over Arc CMS's defaults).
                this.router.navigateByUrl(homeFor(res.role));
            } else {
                this.router.navigate(['/signup']);
            }
            this.isLoading = false;
        });
    }
}
