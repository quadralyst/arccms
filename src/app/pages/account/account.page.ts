import { CommonModule } from '@angular/common';
import { TranslocoPipe } from '@jsverse/transloco';
import { Component, computed, inject, OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Functions } from '@angular/fire/functions';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTableModule } from '@angular/material/table';
import { MatChipsModule } from '@angular/material/chips';
import { AuthState } from '../(auth)/auth.store';
import { MembershipService } from '../payments-ui/membership.service';
import { UserShellComponent } from '../user/user-shell.component';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { IUser } from '../admin/users/user.model';
import { TransactionsService } from '../admin/(transactions)/transactions.service';
import { ITransaction } from '../admin/(transactions)/transaction.model';
import { CreditLedgerService } from '../payments-ui/credit-ledger.service';
import { ICreditLedgerEntry } from '../payments-ui/credit-ledger.model';
import { toJsDate } from '../payments-ui/date-utils';
import { arcCallable } from '../../core/config/arc-functions';
import { injectT } from '../../core/i18n/inject-t';
import { memberLocaleNow } from '../../core/i18n/member-language-now';
import { ArcTime } from '../../core/time/arc-time.service';
import { FreePlanHistoryComponent } from '../payments-ui/free-plan-history.component';

/**
 * Public account / membership page. Shows the signed-in user's entitlement
 * (written by the payment Cloud Functions) plus their own transaction history.
 * This is the primary surface for verifying that a payment granted access.
 */
@Component({
    standalone: true,
    imports: [
        CommonModule,
        RouterLink,
        MatButtonModule,
        MatCardModule,
        MatProgressSpinnerModule,
        MatTableModule,
        MatChipsModule,
        UserShellComponent,
        FreePlanHistoryComponent,
        PageHeaderComponent, TranslocoPipe],
    template: `
        <app-user-shell>
        <div class="account-container animate-fade-in">
            @if (!uid()) {
                <div class="signin-wrapper">
                    <mat-card class="signin-card">
                        <mat-card-content class="text-center py-5">
                            <div class="signin-icon">
                                <i class="fa-solid fa-lock"></i>
                            </div>
                            <h2>{{ 'user.account.access_restricted' | transloco }}</h2>
                            <p class="mb-4 text-muted">{{ 'user.account.sign_in_manage' | transloco }}</p>
                            <a mat-raised-button color="primary" routerLink="/signup" [queryParams]="{ redirect: '/account' }" class="signin-btn">
                                {{ 'user.account.sign_in_register' | transloco }}
                            </a>
                        </mat-card-content>
                    </mat-card>
                </div>
            } @else {
                <div class="dashboard-header">
                    <div class="header-info">
                        <h1>{{ 'user.account.billing_title' | transloco }}</h1>
                        <p class="subtitle text-muted">{{ 'user.account.billing_subtitle' | transloco }}</p>
                    </div>
                    <button mat-flat-button class="refresh-btn" type="button" (click)="refresh()" [disabled]="loadingEntitlement()">
                        <i class="fa-solid fa-rotate" [class.fa-spin]="loadingEntitlement()"></i>
                        <span>{{ 'user.account.refresh' | transloco }}</span>
                    </button>
                </div>

                <div class="dashboard-grid">
                    <!-- Entitlement Card -->
                    <mat-card class="status-card">
                        @if (loadingEntitlement()) {
                            <div class="spinner-container"><mat-spinner diameter="40"></mat-spinner></div>
                        } @else {
                            <div class="card-header">
                                <div class="header-main">
                                    <div class="icon-box icon-blue">
                                        <i class="fa-solid fa-crown"></i>
                                    </div>
                                    <div class="tier-info">
                                        <h3>{{ 'user.account.current_plan' | transloco }}</h3>
                                        <div class="badge-row">
                                            @if (entitlement()?.isPro) {
                                                <span class="plan-badge pro">{{ entitlement()?.premiumType | uppercase }}</span>
                                                <span class="status-badge active"><span class="pulse-dot"></span>{{ (freePlan() ? 'user.free_plans.free' : 'user.account.active') | transloco }}</span>
                                            } @else {
                                                <span class="plan-badge free">{{ 'user.account.free_tier' | transloco }}</span>
                                            }
                                        </div>
                                    </div>
                                </div>
                            </div>
                            
                            <div class="card-content">
                                <div class="info-list">
                                    <div class="info-item">
                                        <div class="info-icon"><i class="fa-solid fa-calendar-days"></i></div>
                                        <div class="info-data">
                                            <span class="info-label">{{ (freePlan() ? 'user.free_plans.until_label' : 'user.account.renews_expires') | transloco }}</span>
                                            <span class="info-val font-semibold" data-plan-until>{{ freePlan() ? freeUntil() : fmtDate(entitlement()?.premiumExpiresAt) }}</span>
                                        </div>
                                    </div>

                                    <div class="info-item">
                                        <div class="info-icon"><i class="fa-solid fa-arrow-up-right-dots"></i></div>
                                        <div class="info-data">
                                            <span class="info-label">{{ 'user.account.tier_rank' | transloco }}</span>
                                            <span class="info-val">{{ entitlement()?.premiumTierRank ?? '-' }}</span>
                                        </div>
                                    </div>

                                    <div class="info-item">
                                        <div class="info-icon"><i class="fa-solid fa-receipt"></i></div>
                                        <div class="info-data">
                                            <span class="info-label">{{ 'user.account.subscription_id' | transloco }}</span>
                                            <span class="info-val mono">{{ entitlement()?.providerSubscriptionId || '-' }}</span>
                                        </div>
                                    </div>

                                    <div class="info-item">
                                        <div class="info-icon"><i class="fa-solid fa-id-card"></i></div>
                                        <div class="info-data">
                                            <span class="info-label">{{ 'user.account.customer_id' | transloco }}</span>
                                            <span class="info-val mono">{{ entitlement()?.providerCustomerId || '-' }}</span>
                                        </div>
                                    </div>
                                </div>

                                @if (!entitlement()?.isPro || freePlan()) {
                                    <div class="upgrade-section">
                                        <p class="text-muted mb-3">{{ (freePlan() ? 'user.free_plans.note' : 'user.account.upgrade_note') | transloco }}</p>
                                        <a mat-flat-button class="upgrade-btn" routerLink="/pricing">
                                            {{ (freePlan() ? 'user.account.view_plans' : 'user.account.upgrade') | transloco }} <i class="fa-solid fa-arrow-right ms-2"></i>
                                        </a>
                                    </div>
                                }
                            </div>
                        }
                    </mat-card>

                    <!-- Credits Card -->
                    <mat-card class="status-card">
                        <div class="card-header">
                            <div class="header-main">
                                <div class="icon-box icon-yellow">
                                    <i class="fa-solid fa-coins"></i>
                                </div>
                                <div class="tier-info">
                                    <h3>{{ 'user.account.credits_title' | transloco }}</h3>
                                    <p class="subtitle text-muted">{{ 'user.account.credits_subtitle' | transloco }}</p>
                                </div>
                            </div>
                        </div>

                        <div class="card-content">
                            <div class="balance-display">
                                <div class="balance-count">
                                    <span class="count">{{ creditBalance() }}</span>
                                    <span class="label">{{ 'user.account.available_credits' | transloco }}</span>
                                </div>
                                <button mat-flat-button class="use-credit-btn" type="button" (click)="useCredit()" [disabled]="spending() || creditBalance() < 1">
                                    @if (spending()) { 
                                        <mat-spinner diameter="18" class="me-2 spinner-light"></mat-spinner> 
                                    } @else {
                                        <i class="fa-solid fa-bolt me-2"></i>
                                    }
                                    {{ 'user.account.use_credit' | transloco }}
                                </button>
                            </div>
                            
                            @if (creditError()) { 
                                <div class="error-banner">
                                    <i class="fa-solid fa-triangle-exclamation me-2"></i>
                                    {{ creditError() }}
                                </div>
                            }

                            <!-- Ledger Sub-list -->
                            @if (ledger().length > 0) {
                                <div class="ledger-summary">
                                    <h4>{{ 'user.account.ledger_title' | transloco }}</h4>
                                    <div class="ledger-list">
                                        @for (e of ledger().slice(0, 3); track e.id) {
                                            <div class="ledger-item">
                                                <div class="ledger-main">
                                                    <span class="reason">{{ e.reason }}</span>
                                                    <span class="date">{{ fmtDate(e.createdAt) }}</span>
                                                </div>
                                                <span class="delta" [class.pos]="e.delta > 0" [class.neg]="e.delta < 0">
                                                    {{ e.delta > 0 ? '+' : '' }}{{ e.delta }}
                                                </span>
                                            </div>
                                        }
                                    </div>
                                </div>
                            }
                        </div>
                    </mat-card>
                </div>

                <arc-free-plan-history [accountId]="entitlement()?.id" [refreshed]="entitlement()" />

                <!-- Transaction History -->
                <div class="history-container animate-slide-up" style="animation-delay: 0.1s;">
                    <div class="history-header">
                        <h2>{{ 'user.account.history_title' | transloco }}</h2>
                    </div>

                    <div class="history-tables">
                        <!-- Transactions Table -->
                        <div class="table-section">
                            <h3>{{ 'user.account.transactions' | transloco }}</h3>
                            @if (loadingTxns()) {
                                <div class="spinner-container"><mat-spinner diameter="32"></mat-spinner></div>
                            } @else if (transactions().length === 0) {
                                <div class="empty-state">
                                    <i class="fa-solid fa-receipt"></i>
                                    <p>{{ 'user.account.no_billing' | transloco }}</p>
                                </div>
                            } @else {
                                <div class="premium-table-wrap">
                                    <table class="premium-table">
                                        <thead>
                                            <tr>
                                                <th>{{ 'user.account.col_date' | transloco }}</th>
                                                <th>{{ 'user.account.col_amount' | transloco }}</th>
                                                <th>{{ 'user.account.col_plan' | transloco }}</th>
                                                <th>{{ 'user.account.col_status' | transloco }}</th>
                                                <th>{{ 'user.account.col_event' | transloco }}</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            @for (t of transactions(); track t.id) {
                                                <tr>
                                                    <td>{{ fmtDate(t.createdAt) }}</td>
                                                    <td class="amount-cell">{{ t.amount | number: '1.2-2' }} {{ t.currency }}</td>
                                                    <td>
                                                        <span class="plan-indicator">{{ t.premiumType }}</span>
                                                        @if (t.tierApplied) {
                                                            <span class="tier-indicator">{{ t.tierApplied }}</span>
                                                        }
                                                    </td>
                                                    <td>
                                                        <span class="status-indicator-pill" [class]="t.status">
                                                            {{ t.status }}
                                                        </span>
                                                    </td>
                                                    <td class="mono font-xs text-muted">{{ t.eventType }}</td>
                                                </tr>
                                            }
                                        </tbody>
                                    </table>
                                </div>
                            }
                        </div>
                    </div>
                </div>
            }
        </div>
        </app-user-shell>
    `,
    styles: [`
        .account-container {
            max-width: 1000px;
            margin: 0 auto;
            padding: 40px 24px;
            font-family: 'Outfit', 'Inter', system-ui, -apple-system, sans-serif;
            color: light-dark(#1e293b, #a0b2cf);
        }

        /* Signin Styling */
        .signin-wrapper {
            display: flex;
            justify-content: center;
            align-items: center;
            min-height: 60vh;
        }
        .signin-card {
            width: 100%;
            max-width: 460px;
            border-radius: 16px;
            border: 1px solid light-dark(#e2e8f0, #2e3236);
            box-shadow: 0 4px 12px rgba(0,0,0,0.02);
            background: light-dark(#ffffff, #1e2124);
            overflow: hidden;
        }
        .signin-icon {
            width: 56px;
            height: 56px;
            background: light-dark(#f1f5f9, #26292c);
            color: light-dark(#64748b, #808a93);
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 50%;
            font-size: 20px;
            margin: 0 auto 20px;
        }

        /* Header */
        .dashboard-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 28px;
            gap: 20px;
            flex-wrap: wrap;
        }
        .dashboard-header h1 {
            font-size: 2.1rem;
            font-weight: 800;
            color: light-dark(#0f172a, #96aad9);
            margin: 0 0 6px;
            letter-spacing: -0.03em;
        }
        .dashboard-header .subtitle {
            margin: 0;
            font-size: 0.98rem;
        }
        .refresh-btn {
            background: light-dark(#ffffff, #1e2124) !important;
            border: 1px solid light-dark(#cbd5e1, #3c4146) !important;
            color: light-dark(#334155, #a6b4c9) !important;
            border-radius: 10px !important;
            padding: 8px 18px !important;
            font-weight: 600 !important;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: all 0.2s ease !important;
        }
        .refresh-btn:hover {
            background: light-dark(#f8fafc, #222528) !important;
        }

        /* Grid */
        .dashboard-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(450px, 1fr));
            gap: 28px;
            margin-bottom: 36px;
        }
        @media (max-width: 600px) {
            .dashboard-grid {
                grid-template-columns: 1fr;
            }
        }

        .status-card {
            border: 1px solid light-dark(#e2e8f0, #2e3236);
            border-radius: 16px;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.01);
            background: light-dark(#ffffff, #1e2124);
            padding: 0;
            overflow: hidden;
            transition: border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .status-card:hover {
            border-color: light-dark(#cbd5e1, #3c4146);
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
        }

        .card-header {
            padding: 20px 24px;
            border-bottom: 1px solid light-dark(#e2e8f0, #2e3236);
        }
        .header-main {
            display: flex;
            align-items: center;
            gap: 16px;
        }
        .icon-box {
            width: 44px;
            height: 44px;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 10px;
            font-size: 1.1rem;
        }
        .icon-box.icon-blue {
            background: light-dark(#eff6ff, #24272a);
            color: #3b82f6;
        }
        .icon-box.icon-yellow {
            background: light-dark(#fef9c3, #4a461c);
            color: #ca8a04;
        }
        .tier-info h3 {
            font-size: 1.15rem;
            font-weight: 700;
            margin: 0 0 4px;
            color: light-dark(#0f172a, #96aad9);
        }

        /* Badges */
        .badge-row {
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .plan-badge {
            font-size: 0.7rem;
            font-weight: 700;
            padding: 3px 8px;
            border-radius: 6px;
            letter-spacing: 0.02em;
        }
        .plan-badge.pro {
            background: #3b82f6;
            color: #ffffff;
        }
        .plan-badge.free {
            background: light-dark(#f1f5f9, #26292c);
            color: #475569;
        }
        .status-badge {
            font-size: 0.72rem;
            font-weight: 700;
            background: light-dark(#e6f4ea, #2b2f33);
            color: light-dark(#137333, #8de2a9);
            padding: 3px 8px;
            border-radius: 6px;
            display: flex;
            align-items: center;
            gap: 4px;
            text-transform: uppercase;
        }
        .pulse-dot {
            width: 6px;
            height: 6px;
            background-color: #137333;
            border-radius: 50%;
        }

        /* Card Content */
        .card-content {
            padding: 24px;
        }
        .info-list {
            display: flex;
            flex-direction: column;
            gap: 16px;
        }
        .info-item {
            display: flex;
            align-items: center;
            gap: 14px;
        }
        .info-icon {
            color: #94a3b8;
            font-size: 1rem;
            width: 20px;
            display: flex;
            justify-content: center;
        }
        .info-data {
            display: flex;
            flex-direction: column;
        }
        .info-label {
            font-size: 0.72rem;
            color: light-dark(#64748b, #808a93);
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin-bottom: 1px;
        }
        .info-val {
            font-size: 0.92rem;
            font-weight: 600;
            color: light-dark(#1e293b, #a0b2cf);
        }
        .info-val.font-semibold {
            font-weight: 700;
            color: light-dark(#0f172a, #96aad9);
        }
        .mono {
            font-family: monospace;
            font-size: 0.85rem;
            color: #475569;
        }

        /* Upgrade section */
        .upgrade-section {
            margin-top: 20px;
            padding-top: 16px;
            border-top: 1px solid light-dark(#e2e8f0, #2e3236);
        }
        .upgrade-btn {
            background: #3b82f6 !important;
            color: #ffffff !important;
            font-weight: 600 !important;
            border-radius: 8px !important;
        }

        /* Credits */
        .balance-display {
            display: flex;
            justify-content: space-between;
            align-items: center;
            background: light-dark(#f8fafc, #222528);
            border: 1px solid light-dark(#e2e8f0, #2e3236);
            border-radius: 12px;
            padding: 16px 20px;
            margin-bottom: 20px;
        }
        .balance-count {
            display: flex;
            flex-direction: column;
        }
        .balance-count .count {
            font-size: 2.2rem;
            font-weight: 800;
            color: light-dark(#0f172a, #96aad9);
            line-height: 1;
            letter-spacing: -0.03em;
        }
        .balance-count .label {
            font-size: 0.8rem;
            color: light-dark(#64748b, #808a93);
            font-weight: 600;
            margin-top: 2px;
        }
        .use-credit-btn {
            background: #0f172a !important;
            color: #ffffff !important;
            border-radius: 8px !important;
            font-weight: 600 !important;
            padding: 6px 14px !important;
        }
        .spinner-light ::ng-deep circle {
            stroke: #ffffff !important;
        }

        /* Error */
        .error-banner {
            background: light-dark(#fef2f2, #23272a);
            color: #991b1b;
            border: 1px solid light-dark(#fee2e2, #4a1c1c);
            padding: 10px 14px;
            border-radius: 8px;
            font-size: 0.85rem;
            font-weight: 600;
            margin-bottom: 16px;
        }

        /* Ledger */
        .ledger-summary h4 {
            font-size: 0.85rem;
            font-weight: 700;
            margin: 0 0 10px;
            color: #475569;
            text-transform: uppercase;
            letter-spacing: 0.05em;
        }
        .ledger-list {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .ledger-item {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 8px 12px;
            background: light-dark(#f8fafc, #222528);
            border-radius: 10px;
            border: 1px solid light-dark(#e2e8f0, #2e3236);
        }
        .ledger-main {
            display: flex;
            flex-direction: column;
        }
        .ledger-main .reason {
            font-size: 0.85rem;
            font-weight: 700;
            color: light-dark(#1e293b, #a0b2cf);
        }
        .ledger-main .date {
            font-size: 0.7rem;
            color: light-dark(#64748b, #808a93);
        }
        .ledger-item .delta {
            font-weight: 700;
            font-size: 0.9rem;
        }
        .ledger-item .delta.pos {
            color: #16a34a;
        }
        .ledger-item .delta.neg {
            color: #dc2626;
        }

        /* History Section */
        .history-container {
            background: light-dark(#ffffff, #1e2124);
            border: 1px solid light-dark(#e2e8f0, #2e3236);
            border-radius: 16px;
            padding: 24px;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.01);
            margin-top: 36px;
        }
        .history-header h2 {
            font-size: 1.25rem;
            font-weight: 800;
            color: light-dark(#0f172a, #96aad9);
            margin: 0 0 20px;
        }
        .table-section h3 {
            font-size: 0.95rem;
            font-weight: 700;
            color: light-dark(#64748b, #808a93);
            text-transform: uppercase;
            letter-spacing: 0.05em;
            margin: 0 0 12px;
        }

        /* Table */
        .premium-table-wrap {
            overflow-x: auto;
            border: 1px solid light-dark(#e2e8f0, #2e3236);
            border-radius: 12px;
        }
        .premium-table {
            width: 100%;
            border-collapse: collapse;
            text-align: start;
        }
        .premium-table th {
            background: light-dark(#f8fafc, #222528);
            padding: 12px 16px;
            font-size: 0.72rem;
            font-weight: 700;
            color: light-dark(#64748b, #808a93);
            text-transform: uppercase;
            letter-spacing: 0.05em;
            border-bottom: 1px solid light-dark(#e2e8f0, #2e3236);
        }
        .premium-table td {
            padding: 12px 16px;
            font-size: 0.88rem;
            border-bottom: 1px solid light-dark(#e2e8f0, #2e3236);
            color: light-dark(#334155, #a6b4c9);
        }
        .premium-table tr:last-child td {
            border-bottom: none;
        }
        .amount-cell {
            font-weight: 700;
            color: light-dark(#0f172a, #96aad9);
        }
        .plan-indicator {
            font-weight: 700;
            text-transform: uppercase;
            font-size: 0.75rem;
            color: #2563eb;
            background: light-dark(#eff6ff, #24272a);
            padding: 2px 6px;
            border-radius: 4px;
        }
        .tier-indicator {
            font-size: 0.78rem;
            color: #475569;
            margin-inline-start: 4px;
        }
        .status-indicator-pill {
            display: inline-block;
            font-size: 0.7rem;
            font-weight: 700;
            text-transform: uppercase;
            padding: 3px 8px;
            border-radius: 6px;
        }
        .status-indicator-pill.succeeded {
            background: light-dark(#e6f4ea, #2b2f33);
            color: light-dark(#137333, #8de2a9);
        }
        .status-indicator-pill.failed {
            background: light-dark(#fef2f2, #23272a);
            color: #991b1b;
        }
        .status-indicator-pill.refunded {
            background: light-dark(#fff9c4, #4a451c);
            color: #ca8a04;
        }

        .empty-state {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 32px 0;
            color: #94a3b8;
        }
        .empty-state i {
            font-size: 32px;
            margin-bottom: 8px;
        }
        .empty-state p {
            font-size: 0.9rem;
            margin: 0;
        }
        .spinner-container {
            display: flex;
            justify-content: center;
            padding: 32px 0;
        }

        /* Animations */
        .animate-fade-in {
            animation: fadeIn 0.3s ease forwards;
        }
        .animate-slide-up {
            opacity: 0;
            animation: slideUp 0.5s cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }

        @keyframes fadeIn {
            from { opacity: 0; }
            to { opacity: 1; }
        }
        @keyframes slideUp {
            from {
                opacity: 0;
                transform: translateY(12px);
            }
            to {
                opacity: 1;
                transform: translateY(0);
            }
        }
    `],
})
export default class AccountPageComponent implements OnInit {
    private authState = inject(AuthState);
    private readonly t = injectT();
    private membership = inject(MembershipService);
    private transactionsService = inject(TransactionsService);
    private creditLedger = inject(CreditLedgerService);
    private arcTime = inject(ArcTime);
    private functions = inject(Functions);

    uid = computed(() => this.authState.currentUser()?.uid ?? null);

    entitlement = signal<IUser | null>(null);
    transactions = signal<ITransaction[]>([]);
    ledger = signal<ICreditLedgerEntry[]>([]);
    loadingEntitlement = signal(false);
    loadingTxns = signal(false);
    spending = signal(false);
    creditError = signal('');

    columns = ['date', 'amount', 'plan', 'status', 'event'];

    updatesUntil = computed(() => this.entitlement()?.updatesUntil ?? null);
    statusClass = computed(() => this.entitlement()?.premiumStatus ?? 'active');
    /** What they have was given for free, not paid for. */
    freePlan = computed(() => this.entitlement()?.isPro === true && !!this.entitlement()?.premiumFreePlan);
    creditBalance = computed(() => this.entitlement()?.creditBalance ?? 0);

    ngOnInit(): void {
        this.refresh();
    }

    refresh(): void {
        const uid = this.uid();
        if (!uid) return;
        this.loadEntitlement(uid);
        this.loadTransactions(uid);
        this.loadLedger(uid);
    }

    private loadEntitlement(uid: string): void {
        this.loadingEntitlement.set(true);
        this.membership.getById(uid).subscribe({
            next: (user) => {
                this.entitlement.set(user);
                this.loadingEntitlement.set(false);
            },
            error: () => this.loadingEntitlement.set(false),
        });
    }

    private loadTransactions(uid: string): void {
        this.loadingTxns.set(true);
        this.transactionsService
            .getAll({
                whereConditions: [{ field: 'userId', operator: '==', value: uid }],
                limitCount: 50,
                currentPageNumber: 0,
                previousPageNumber: 0,
                getOnce: true,
            })
            .subscribe({
                next: (result) => {
                    const rows = (result.collectionData ?? []).slice();
                    // Sort newest-first client-side to avoid a composite index requirement.
                    rows.sort((a, b) => (toJsDate(b.createdAt)?.getTime() ?? 0) - (toJsDate(a.createdAt)?.getTime() ?? 0));
                    this.transactions.set(rows);
                    this.loadingTxns.set(false);
                },
                error: () => this.loadingTxns.set(false),
            });
    }

    private loadLedger(uid: string): void {
        this.creditLedger
            .getAll({
                whereConditions: [{ field: 'userId', operator: '==', value: uid }],
                limitCount: 50,
                currentPageNumber: 0,
                previousPageNumber: 0,
                getOnce: true,
            })
            .subscribe({
                next: (result) => {
                    const rows = (result.collectionData ?? []).slice();
                    rows.sort((a, b) => (toJsDate(b.createdAt)?.getTime() ?? 0) - (toJsDate(a.createdAt)?.getTime() ?? 0));
                    this.ledger.set(rows);
                },
                error: () => this.ledger.set([]),
            });
    }

    async useCredit(): Promise<void> {
        this.spending.set(true);
        this.creditError.set('');
        try {
            const consume = arcCallable(this.functions, 'consumeCredits');
            await consume({ amount: 1, note: 'account page test' });
            this.refresh();
        } catch (e) {
            const msg = (e as { message?: string })?.message ?? '';
            this.creditError.set(this.t(msg.includes('Insufficient') ? 'user.account.credit_insufficient' : 'user.account.credit_failed'));
        } finally {
            this.spending.set(false);
        }
    }

    /** The last day of a free plan: a day of the site's calendar, as it was given. */
    freeUntil(): string {
        return this.arcTime.format(this.entitlement()?.premiumExpiresAt, 'date', 'site');
    }

    fmtDate(value: unknown): string {
        const d = toJsDate(value);
        return d ? d.toLocaleString(memberLocaleNow()) : '-';
    }
}
