import { RouteMeta } from '@analogjs/router';
import { CommonModule } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { ArcTimePipe } from '../../../core/time/arc-time.pipe';
import { Component, inject, OnInit, signal, ViewChild } from '@angular/core';
import { FormArray, FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTableModule } from '@angular/material/table';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatDrawer, MatSidenavModule } from '@angular/material/sidenav';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Functions } from '@angular/fire/functions';
import { BaseComponent } from '../../../../shared/components/base/base.component';
import { PageHeaderComponent } from '../../../../shared/components/page-header/page-header.component';
import { RowActionsComponent } from '../../../../shared/components/row-actions/row-actions.component';
import { RowAction } from '../../../../shared/components/row-actions/row-actions';
import { roleGuard } from '../../../guards/role.guard';
import { ProductsStore } from './products.store';
import { ProductsService } from './products.service';
import { IProduct, tiersWithoutCodes } from './product.model';
import { arcCallable } from '../../../core/config/arc-functions';
import { LoaderComponent } from '../../../../shared/components/loader/loader.component';
import { ConfirmService } from '../../../../shared/components/confirmation-popup/confirm.service';
import { escapeHtml } from '../../../../shared/utils/escape-html';

export const routeMeta: RouteMeta = {
    title: 'Products',
    canActivate: [roleGuard],
    data: { allowedRoles: ['admin'] },
};

@Component({
    standalone: true,
    imports: [
        LoaderComponent, CommonModule, ReactiveFormsModule, MatCardModule, MatButtonModule, MatIconModule,
        MatFormFieldModule, MatInputModule, MatSelectModule, MatSlideToggleModule, MatTableModule,
        MatSidenavModule, MatTooltipModule, MatProgressSpinnerModule, PageHeaderComponent, RowActionsComponent, TranslocoPipe, ArcTimePipe],
    template: `
      <mat-drawer-container class="products-drawer-container" hasBackdrop="true">
        <!-- ═══════════ Right-side detail panel ═══════════ -->
        <mat-drawer #drawer mode="over" position="end" class="detail-drawer">
          @if (selected(); as p) {
            <div class="detail-panel">
              <div class="detail-header">
                <div>
                  <h5 class="m-0">{{ p.name }}</h5>
                  <span class="status-badge" [class.on]="p.active">{{ (p.active ? 'admin.products.active' : 'admin.products.inactive') | transloco }}</span>
                </div>
                <button mat-icon-button (click)="closeDetail()" [attr.aria-label]="'common.actions.close' | transloco"><mat-icon aria-hidden="true">close</mat-icon></button>
              </div>

              <div class="detail-body">
                @if (p.description) { <p class="desc">{{ p.description }}</p> }

                <div class="field"><span class="k">{{ 'admin.products.dodo_id' | transloco }}</span><span class="v mono">{{ p.providerProductIds?.dodo || legacyDodoId(p) || '-' }}</span></div>
                <div class="field"><span class="k">{{ 'admin.products.type' | transloco }}</span><span class="v">{{ (p.type === 'subscription' ? 'admin.products.subscription' : 'admin.products.one_time') | transloco }}</span></div>
                @if (p.type === 'subscription') {
                  <div class="field"><span class="k">{{ 'admin.products.interval' | transloco }}</span><span class="v">{{ (p.interval === 'year' ? 'admin.products.yearly' : 'admin.products.monthly') | transloco }}</span></div>
                  <div class="field"><span class="k">{{ 'admin.products.trial' | transloco }}</span><span class="v">{{ p.trialDays ? ('admin.products.days' | transloco: { count: p.trialDays }) : ('admin.products.none_value' | transloco) }}</span></div>
                }
                <div class="field"><span class="k">{{ 'admin.products.premium_type' | transloco }}</span><span class="v"><code>{{ p.premiumType }}</code></span></div>
                <div class="field"><span class="k">{{ 'admin.products.tier_rank' | transloco }}</span><span class="v">#{{ p.tierRank }} <small class="text-muted">{{ 'admin.products.higher_more_access' | transloco }}</small></span></div>
                <div class="field"><span class="k">{{ 'admin.products.confirmed_sales' | transloco }}</span><span class="v">{{ p.purchaseCount || 0 }}</span></div>
                @if (p.createdAt) { <div class="field"><span class="k">{{ 'admin.products.created' | transloco }}</span><span class="v">{{ p.createdAt | arcTime: 'dateTime' }}</span></div> }

                @if (p.features?.length) {
                  <div class="section-label">{{ 'admin.products.features' | transloco }}</div>
                  <ul class="features">@for (f of p.features; track f) { <li>{{ f }}</li> }</ul>
                }

                <div class="section-label">{{ 'admin.products.pricing_tiers' | transloco }}</div>
                @if (p.tiers.length) {
                  <table class="tiers-table">
                    <thead><tr><th>{{ 'admin.products.tier' | transloco }}</th><th>{{ 'admin.products.up_to' | transloco }}</th><th>{{ 'admin.products.code' | transloco }}</th><th>{{ 'admin.products.off' | transloco }}</th><th>{{ 'admin.products.test_link' | transloco }}</th></tr></thead>
                    <tbody>
                      @for (t of p.tiers; track $index; let i = $index) {
                        <tr>
                          <td>{{ t.label || '-' }}</td>
                          <td>{{ t.maxCount && t.maxCount > 0 ? t.maxCount : ('admin.products.everyone_else' | transloco) }}</td>
                          <td>{{ codeAt(p, i) || '-' }}</td>
                          <td>{{ t.discountPct ? t.discountPct + '%' : '-' }}</td>
                          <td class="link-cell">
                            @if (testLinks()[i]; as url) {
                              <div class="link-row">
                                <input class="link-input" readonly [value]="url" (click)="selectAll($event)" [attr.aria-label]="'admin.products.test_link' | transloco" />
                                <button mat-icon-button [matTooltip]="'admin.products.copy_link' | transloco" [attr.aria-label]="'admin.products.copy_link' | transloco" (click)="copyLink(url)"><mat-icon aria-hidden="true">content_copy</mat-icon></button>
                                <a mat-icon-button [matTooltip]="'admin.products.open_new_tab' | transloco" [attr.aria-label]="'admin.products.open_new_tab' | transloco" [href]="url" target="_blank" rel="noopener"><mat-icon aria-hidden="true">open_in_new</mat-icon></a>
                              </div>
                            } @else {
                              <button mat-stroked-button class="gen-btn" (click)="generateTestLink(p, i)" [disabled]="generatingTier() === i">
                                @if (generatingTier() === i) {
                                  <span class="btn-inner"><mat-spinner diameter="16" class="me-1"></mat-spinner> {{ 'admin.products.generating' | transloco }}</span>
                                } @else {
                                  <span class="btn-inner"><mat-icon class="me-1" aria-hidden="true">link</mat-icon> {{ 'admin.products.generate' | transloco }}</span>
                                }
                              </button>
                            }
                          </td>
                        </tr>
                      }
                    </tbody>
                  </table>
                  <p class="text-muted small mt-2 mb-0">{{ 'admin.products.link_note' | transloco }}</p>
                } @else {
                  <p class="text-muted small m-0">{{ 'admin.products.no_tiers' | transloco }}</p>
                }
              </div>

              <div class="detail-footer">
                <button mat-stroked-button (click)="closeDetail()">{{ 'common.actions.close' | transloco }}</button>
                <button mat-raised-button color="primary" (click)="editFromDetail(p)"><mat-icon aria-hidden="true">edit</mat-icon> {{ 'common.actions.edit' | transloco }}</button>
              </div>
            </div>
          }
        </mat-drawer>

        <mat-drawer-content>
        <div class="products-page">
            <arc-page-header [title]="'admin.products.title' | transloco"
                [subtitle]="'admin.products.subtitle' | transloco">
                @if (!showForm()) {
                    <button mat-raised-button color="primary" (click)="openCreate()"><i class="fa-solid fa-plus me-2" aria-hidden="true"></i>{{ 'admin.products.new' | transloco }}</button>
                }
            </arc-page-header>

            @if (showForm()) {
                <mat-card class="mb-4">
                    <mat-card-content class="pt-3">
                        <form [formGroup]="form" (ngSubmit)="save()">
                            <div class="row">
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.name' | transloco }}</mat-label>
                                        <input matInput formControlName="name" />
                                    </mat-form-field>
                                </div>
                                <div class="col-md-6">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.dodo_id' | transloco }}</mat-label>
                                        <input matInput formControlName="dodoProductId" placeholder="prod_..." />
                                    </mat-form-field>
                                </div>
                            </div>
                            <mat-form-field appearance="outline" class="w-100">
                                <mat-label>{{ 'admin.products.description' | transloco }}</mat-label>
                                <textarea matInput rows="2" formControlName="description"></textarea>
                            </mat-form-field>
                            <div class="row">
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.type' | transloco }}</mat-label>
                                        <mat-select formControlName="type">
                                            <mat-option value="one_time">{{ 'admin.products.one_time' | transloco }}</mat-option>
                                            <mat-option value="subscription">{{ 'admin.products.subscription' | transloco }}</mat-option>
                                        </mat-select>
                                    </mat-form-field>
                                </div>
                                @if (form.get('type')?.value === 'subscription') {
                                    <div class="col-md-3">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.products.interval' | transloco }}</mat-label>
                                            <mat-select formControlName="interval">
                                                <mat-option value="month">{{ 'admin.products.monthly' | transloco }}</mat-option>
                                                <mat-option value="year">{{ 'admin.products.yearly' | transloco }}</mat-option>
                                            </mat-select>
                                        </mat-form-field>
                                    </div>
                                    <div class="col-md-3">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.products.trial_days' | transloco }}</mat-label>
                                            <input matInput type="number" formControlName="trialDays" />
                                        </mat-form-field>
                                    </div>
                                }
                                @if (form.get('type')?.value === 'one_time') {
                                    <div class="col-md-3">
                                        <mat-form-field appearance="outline" class="w-100">
                                            <mat-label>{{ 'admin.products.updates_years' | transloco }}</mat-label>
                                            <input matInput type="number" formControlName="updatesYears" />
                                            <mat-hint>{{ 'admin.products.updates_hint' | transloco }}</mat-hint>
                                        </mat-form-field>
                                    </div>
                                }
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.credits' | transloco }}</mat-label>
                                        <input matInput type="number" formControlName="creditsGranted" />
                                        <mat-hint>{{ (form.get('type')?.value === 'subscription' ? 'admin.products.credits_hint_renewal' : 'admin.products.credits_hint_purchase') | transloco }}</mat-hint>
                                    </mat-form-field>
                                </div>
                            </div>
                            <div class="row">
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.premium_type' | transloco }}</mat-label>
                                        <input matInput formControlName="premiumType" placeholder="gold" />
                                    </mat-form-field>
                                </div>
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.tier_rank' | transloco }}</mat-label>
                                        <input matInput type="number" formControlName="tierRank" />
                                        <mat-hint>{{ 'admin.products.rank_hint' | transloco }}</mat-hint>
                                    </mat-form-field>
                                </div>
                                <div class="col-md-3 d-flex align-items-center">
                                    <mat-slide-toggle formControlName="active" color="primary">{{ 'admin.products.active' | transloco }}</mat-slide-toggle>
                                </div>
                            </div>

                            <div class="row">
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.list_price' | transloco }}</mat-label>
                                        <input matInput type="number" formControlName="price" />
                                        <mat-hint>{{ 'admin.products.display_only' | transloco }}</mat-hint>
                                    </mat-form-field>
                                </div>
                                <div class="col-md-3">
                                    <mat-form-field appearance="outline" class="w-100">
                                        <mat-label>{{ 'admin.products.currency' | transloco }}</mat-label>
                                        <input matInput formControlName="currency" placeholder="USD" />
                                    </mat-form-field>
                                </div>
                            </div>

                            <!-- {{ 'admin.products.pricing_tiers' | transloco }} -->
                            <div class="tiers-section">
                                <div class="d-flex justify-content-between align-items-center mb-2">
                                    <h6 class="m-0">{{ 'admin.products.pricing_tiers' | transloco }}</h6>
                                    <button mat-stroked-button type="button" (click)="addTier()"><i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ 'admin.products.add_tier' | transloco }}</button>
                                </div>
                                <p class="text-muted small">{{ 'admin.products.tier_note' | transloco }} {{ 'admin.products.code_note' | transloco }}</p>
                                @if (form.get('type')?.value === 'subscription') {
                                    <p class="text-warning-emphasis small"><i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i><span [innerHTML]="'admin.products.grandfathering_note' | transloco"></span></p>
                                }
                                <div formArrayName="tiers">
                                    @for (tier of tiers.controls; track tier; let i = $index) {
                                        <div class="row tier-row" [formGroupName]="i">
                                            <div class="col-md-2"><mat-form-field appearance="outline" class="w-100"><mat-label>{{ 'admin.products.label' | transloco }}</mat-label><input matInput formControlName="label" /></mat-form-field></div>
                                            <div class="col-md-2"><mat-form-field appearance="outline" class="w-100"><mat-label>{{ 'admin.products.limit' | transloco }}</mat-label><input matInput type="number" formControlName="maxCount" /></mat-form-field></div>
                                            <div class="col-md-3"><mat-form-field appearance="outline" class="w-100"><mat-label>{{ 'admin.products.discount_code' | transloco }}</mat-label><input matInput formControlName="discountCode" /></mat-form-field></div>
                                            <div class="col-md-1"><mat-form-field appearance="outline" class="w-100"><mat-label>{{ 'admin.products.off_percent' | transloco }}</mat-label><input matInput type="number" formControlName="discountPct" /></mat-form-field></div>
                                            <div class="col-md-2"><mat-form-field appearance="outline" class="w-100"><mat-label>{{ 'admin.products.price' | transloco }}</mat-label><input matInput type="number" formControlName="price" /></mat-form-field></div>
                                            <div class="col-md-2 d-flex align-items-center"><button mat-icon-button color="warn" type="button" (click)="removeTier(i)" [attr.aria-label]="'admin.products.delete_tier' | transloco: { number: i + 1 }"><mat-icon aria-hidden="true">delete</mat-icon></button></div>
                                        </div>
                                    }
                                </div>
                            </div>

                            <div class="action-row mt-3">
                                <button mat-stroked-button type="button" (click)="closeForm()">{{ 'common.actions.cancel' | transloco }}</button>
                                <button mat-raised-button color="primary" type="submit" [disabled]="form.invalid">{{ 'admin.products.save' | transloco }}</button>
                            </div>
                        </form>
                    </mat-card-content>
                </mat-card>
            }

            <mat-card>
                <mat-card-content class="pt-3">
                    @if (store.isLoading()) {
                        <arc-loader kind="rows"></arc-loader>
                    } @else if (store.error() && store.items().length === 0) {
                        <!-- The detail is in the console; the admin reads a plain sentence and can try again. -->
                        <div class="alert alert-danger d-flex flex-wrap align-items-center gap-2 mb-0" role="alert">
                            <span class="flex-grow-1"><strong>{{ 'common.table.load_failed_title' | transloco }}.</strong> {{ 'common.table.load_failed_text' | transloco }}</span>
                            <button type="button" class="btn btn-sm btn-outline-danger" (click)="store.getAll()">{{ 'common.table.retry' | transloco }}</button>
                        </div>
                    } @else if (store.items().length === 0) {
                        <p class="text-muted">{{ 'admin.products.none' | transloco }}</p>
                    } @else {
                        <table mat-table [dataSource]="store.items()" class="w-100">
                            <ng-container matColumnDef="name"><th mat-header-cell *matHeaderCellDef>{{ 'admin.products.name' | transloco }}</th><td mat-cell *matCellDef="let p">{{ p.name }}</td></ng-container>
                            <ng-container matColumnDef="type"><th mat-header-cell *matHeaderCellDef>{{ 'admin.products.type' | transloco }}</th><td mat-cell *matCellDef="let p">{{ (p.type === 'subscription' ? 'admin.products.subscription' : 'admin.products.one_time') | transloco }}</td></ng-container>
                            <ng-container matColumnDef="premiumType"><th mat-header-cell *matHeaderCellDef>{{ 'admin.products.tier' | transloco }}</th><td mat-cell *matCellDef="let p">{{ p.premiumType }} (#{{ p.tierRank }})</td></ng-container>
                            <ng-container matColumnDef="purchaseCount"><th mat-header-cell *matHeaderCellDef>{{ 'admin.products.sold' | transloco }}</th><td mat-cell *matCellDef="let p">{{ p.purchaseCount || 0 }}</td></ng-container>
                            <ng-container matColumnDef="active"><th mat-header-cell *matHeaderCellDef>{{ 'admin.products.active' | transloco }}</th><td mat-cell *matCellDef="let p">{{ (p.active ? 'common.yes' : 'common.no') | transloco }}</td></ng-container>
                            <ng-container matColumnDef="actions">
                                <th mat-header-cell *matHeaderCellDef><span class="visually-hidden">{{ 'common.table.actions' | transloco }}</span></th>
                                <td mat-cell *matCellDef="let p" class="text-end">
                                    <arc-row-actions [actions]="rowActions" [row]="p" [rows]="store.items()"></arc-row-actions>
                                </td>
                            </ng-container>
                            <tr mat-header-row *matHeaderRowDef="columns"></tr>
                            <tr mat-row *matRowDef="let row; columns: columns"></tr>
                        </table>
                    }
                </mat-card-content>
            </mat-card>
        </div>
        </mat-drawer-content>
      </mat-drawer-container>
    `,
    styles: [`
        :host { display: block; }
        .products-drawer-container { min-height: 100vh; background: transparent; }
        .products-page { padding: 24px; }
        .tiers-section { border: 1px solid light-dark(#e9ecef, #2c3034); border-radius: 8px; padding: 16px; margin-top: 8px; background: light-dark(#fafbfc, #212427); }
        .tier-row { align-items: center; }
        table { background: light-dark(#fff, #1e2124); }

        /* Detail panel */
        .detail-drawer { width: 460px; max-width: 90vw; }
        .detail-panel { display: flex; flex-direction: column; height: 100%; }
        .detail-header { display: flex; justify-content: space-between; align-items: flex-start; padding: 20px 20px 12px; border-bottom: 1px solid light-dark(#e9ecef, #2c3034); }
        .detail-header h5 { font-weight: 600; }
        .status-badge { display: inline-block; margin-top: 4px; padding: 2px 10px; border-radius: 10px; font-size: 0.72rem; background: light-dark(#e2e3e5, #32363b); color: light-dark(#41464b, #a9b0b6); }
        .status-badge.on { background: light-dark(#d1e7dd, #373c41); color: light-dark(#0f5132, #8de2ba); }
        .detail-body { padding: 16px 20px; overflow-y: auto; flex: 1; }
        .detail-body .desc { color: light-dark(#495057, #a1a8af); margin-bottom: 16px; }
        .field { display: flex; justify-content: space-between; gap: 16px; padding: 8px 0; border-bottom: 1px solid light-dark(#f1f3f5, #272b2e); font-size: 0.875rem; }
        .field .k { color: light-dark(#6c757d, #838c95); }
        .field .v { font-weight: 500; text-align: right; }
        .field .v.mono { font-family: monospace; font-size: 0.8rem; word-break: break-all; }
        .field code { background: light-dark(#eef, #25282b); padding: 1px 6px; border-radius: 4px; }
        .section-label { font-weight: 600; font-size: 0.8rem; text-transform: uppercase; color: light-dark(#6c757d, #838c95); margin: 18px 0 8px; }
        .features { margin: 0; padding-left: 18px; font-size: 0.875rem; }
        .tiers-table { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
        .tiers-table th, .tiers-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid light-dark(#f1f3f5, #272b2e); }
        .tiers-table th { color: light-dark(#6c757d, #838c95); font-weight: 600; }
        .link-cell { min-width: 160px; }
        .gen-btn { font-size: 0.75rem; line-height: 1.6; min-height: 30px; padding: 0 10px; }
        .btn-inner { display: inline-flex; align-items: center; }
        .link-row { display: flex; align-items: center; gap: 2px; }
        .link-input { width: 110px; font-size: 0.72rem; font-family: monospace; border: 1px solid light-dark(#e9ecef, #2c3034); border-radius: 4px; padding: 3px 6px; background: light-dark(#f8f9fa, #232629); }
        .detail-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 20px; border-top: 1px solid light-dark(#e9ecef, #2c3034); }
    `],
})
export default class ProductsPageComponent extends BaseComponent implements OnInit {
    private fb = inject(FormBuilder);
    private functions = inject(Functions);
    private productsService = inject(ProductsService);
    private confirmDialog = inject(ConfirmService);
    store = inject(ProductsStore);
    /** Tier discount codes by product id, from the admin-only ProductCodes documents. */
    codes = signal<Record<string, string[]>>({});
    /**
     * The id a new product is saved under, made when the form opens: saving again
     * after a failed save writes the same product, never a second one.
     */
    private newProductId: string | null = null;

    @ViewChild('drawer') drawer!: MatDrawer;

    columns = ['name', 'type', 'premiumType', 'purchaseCount', 'active', 'actions'];
    readonly rowActions: RowAction[] = [
        { action: 'view', icon: 'fas fa-eye text-secondary', label: 'admin.products.view_details', onAction: (p) => this.viewProduct(p) },
        { action: 'edit', icon: 'fas fa-pen text-primary', label: 'common.actions.edit', onAction: (p) => this.editProduct(p) },
        { action: 'delete', icon: 'fas fa-trash text-danger', label: 'common.actions.delete', onAction: (p) => this.remove(p) },
    ];
    showForm = signal(false);
    editingId = signal<string | null>(null);
    selected = signal<IProduct | null>(null);
    testLinks = signal<Record<number, string>>({});
    generatingTier = signal<number | null>(null);
    form!: FormGroup;

    get tiers(): FormArray {
        return this.form.get('tiers') as FormArray;
    }

    ngOnInit(): void {
        this.buildForm();
        this.store.getAll();
        // Codes older versions left on the public products move on the server first
        // (moveProductCodes), so the codes read here are complete. Quiet: a failure
        // leaves the old codes where they were, and they are still read from there.
        this.productsService.moveLegacyCodes()
            .catch((e) => { console.error('Moving tier codes into ProductCodes failed', e); return 0; })
            .then((moved) => {
                if (moved) this.store.getAll();
                return this.productsService.loadCodes();
            })
            .then((codes) => this.codes.set(codes))
            .catch((e) => console.error('Reading tier codes failed', e));
    }

    /** A tier's discount code: the stored one, else one an older version left on the product. */
    codeAt(p: IProduct, i: number): string {
        return this.codes()[p.id]?.[i] || p.tiers?.[i]?.discountCode || '';
    }

    private buildForm(): void {
        this.form = this.fb.group({
            name: ['', Validators.required],
            dodoProductId: ['', Validators.required],
            description: [''],
            type: ['subscription', Validators.required],
            interval: ['month'],
            trialDays: [0],
            updatesYears: [0],
            creditsGranted: [0],
            price: [0],
            currency: ['USD'],
            premiumType: ['', Validators.required],
            tierRank: [1, Validators.required],
            active: [true],
            tiers: this.fb.array([]),
        });
    }

    private tierGroup(t?: Partial<{ label: string; maxCount: number; discountCode: string; discountPct: number; price: number }>): FormGroup {
        return this.fb.group({
            label: [t?.label ?? ''],
            maxCount: [t?.maxCount ?? 0],
            discountCode: [t?.discountCode ?? ''],
            discountPct: [t?.discountPct ?? 0],
            price: [t?.price ?? 0],
        });
    }

    addTier(): void {
        this.tiers.push(this.tierGroup());
    }

    removeTier(i: number): void {
        this.tiers.removeAt(i);
        this.form.markAsDirty();
    }

    /** Open the right-side detail panel for a product. */
    viewProduct(p: IProduct): void {
        this.selected.set(p);
        this.testLinks.set({});
        this.generatingTier.set(null);
        this.drawer.open();
    }

    closeDetail(): void {
        this.drawer.close();
        this.selected.set(null);
        this.testLinks.set({});
    }

    /** Generate a Dodo checkout link applying a specific tier's discount code (read on the server). */
    async generateTestLink(p: IProduct, tierIndex: number): Promise<void> {
        if (this.generatingTier() !== null) return;
        this.generatingTier.set(tierIndex);
        try {
            const callable = arcCallable(this.functions, 'createTestCheckoutLink');
            const result = await callable({ productId: p.id, tierIndex });
            const url = (result.data as { checkoutUrl?: string }).checkoutUrl;
            if (url) {
                this.testLinks.update((m) => ({ ...m, [tierIndex]: url }));
            } else {
                this.notify.error('admin.products.no_checkout_url');
            }
        } catch (e) {
            console.error('generateTestLink failed', e);
            this.notify.error('admin.products.link_failed');
        } finally {
            this.generatingTier.set(null);
        }
    }

    async copyLink(url: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(url);
            this.notify.success('admin.products.link_copied');
        } catch {
            this.notify.error('admin.products.copy_failed');
        }
    }

    selectAll(event: Event): void {
        (event.target as HTMLInputElement)?.select();
    }

    /** Jump from the detail panel into the edit form. */
    editFromDetail(p: IProduct): void {
        this.closeDetail();
        this.editProduct(p);
    }

    /** Legacy flat `dodoProductId` on pre-migration product docs (before providerProductIds). */
    legacyDodoId(p: IProduct): string | undefined {
        return (p as { dodoProductId?: string }).dodoProductId;
    }

    openCreate(): void {
        this.editingId.set(null);
        this.newProductId = this.productsService.newProductId();
        this.buildForm();
        this.showForm.set(true);
    }

    editProduct(p: IProduct): void {
        this.editingId.set(p.id);
        this.buildForm();
        this.form.patchValue({
            name: p.name, dodoProductId: p.providerProductIds?.dodo ?? this.legacyDodoId(p) ?? '', description: p.description ?? '',
            type: p.type, interval: p.interval ?? 'month', trialDays: p.trialDays ?? 0,
            updatesYears: p.updatesYears ?? 0,
            creditsGranted: p.creditsGranted ?? 0,
            price: p.price ?? 0, currency: p.currency ?? 'USD',
            premiumType: p.premiumType, tierRank: p.tierRank, active: p.active,
        });
        (p.tiers ?? []).forEach((t, i) => this.tiers.push(this.tierGroup({ ...t, discountCode: this.codeAt(p, i) })));
        this.showForm.set(true);
    }

    closeForm(): void {
        this.showForm.set(false);
    }

    async save(): Promise<void> {
        if (this.form.invalid) return;
        const v = this.form.getRawValue();
        type TierForm = { label: string; maxCount: number; discountCode: string; discountPct: number; price: number };
        const formTiers: TierForm[] = v.tiers ?? [];
        // Codes go to the admin-only ProductCodes document, never onto the public product.
        const codes = formTiers.map((t) => String(t.discountCode ?? '').trim());
        const payload = {
            name: v.name,
            providerProductIds: { dodo: v.dodoProductId },
            description: v.description,
            type: v.type,
            interval: v.type === 'subscription' ? v.interval : undefined,
            trialDays: v.type === 'subscription' ? Number(v.trialDays) || 0 : 0,
            updatesYears: v.type === 'one_time' ? Number(v.updatesYears) || 0 : 0,
            creditsGranted: Number(v.creditsGranted) || 0,
            price: Number(v.price) || 0,
            currency: v.currency || 'USD',
            premiumType: v.premiumType,
            tierRank: Number(v.tierRank) || 0,
            active: v.active,
            tiers: tiersWithoutCodes(formTiers.map((t) => ({
                label: t.label, maxCount: Number(t.maxCount) || 0, discountPct: Number(t.discountPct) || 0, price: Number(t.price) || 0,
            }))),
            features: [],
        };

        // The product and its codes are written together (saveWithCodes): a failure
        // leaves both as they were, so the codes never fall out of line with the tiers.
        const editingId = this.editingId();
        const id = editingId ?? this.newProductId ?? (this.newProductId = this.productsService.newProductId());
        try {
            await this.productsService.saveWithCodes(id, !editingId, payload, codes);
        } catch (e) {
            console.error('Saving the product failed', e);
            this.notify.error(editingId ? 'admin.products.update_failed' : 'admin.products.create_failed');
            return;
        }
        this.codes.update((all) => ({ ...all, [id]: codes }));
        this.newProductId = null;
        this.notify.success(editingId ? 'admin.products.updated' : 'admin.products.created_toast');
        this.closeForm();
        this.store.getAll();
    }

    async remove(p: IProduct): Promise<void> {
        const confirmed = await this.confirmDialog.ask({
            titleKey: 'common.dialog.delete',
            dialogMessage: this.transloco.translate('admin.products.delete_confirm', { name: escapeHtml(p.name) }),
            btnText: this.transloco.translate('common.actions.delete'),
            panelType: 'warn',
        });
        if (!confirmed) return;
        this.store.delete(p.id).subscribe({
            next: () => {
                this.notify.success('admin.products.deleted');
                this.productsService.deleteCodes(p.id).catch((e) => console.error('Deleting tier codes failed', e));
            },
            error: () => this.notify.error('admin.products.delete_failed'),
        });
    }
}
