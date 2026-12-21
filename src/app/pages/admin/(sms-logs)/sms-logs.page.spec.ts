import { describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import SmsLogsComponent from './sms-logs.page';

const proto = SmsLogsComponent.prototype as unknown as Record<string, (this: unknown, ...args: unknown[]) => void>;

function ctx() {
    const c: Record<string, any> = {
        store: { getAll: vi.fn() },
        currentPage: signal(2),
        pageSize: signal(25),
        statusFilter: signal(''),
    };
    c['fetch'] = (proto as any)['fetch'].bind(c);
    c['refresh'] = proto['refresh'].bind(c);
    return c;
}

describe('SmsLogsComponent', () => {
    it('lists newest first', () => {
        const c = ctx();
        c['fetch']();
        expect(c['store'].getAll).toHaveBeenCalledWith(expect.objectContaining({
            orderByField: 'createdAt', orderByDirection: 'desc', whereConditions: [], limitCount: 25,
        }));
    });

    it('filters by status from the first page', () => {
        const c = ctx();
        proto['onStatusFilterChange'].call(c, 'failed');
        expect(c['currentPage']()).toBe(0);
        expect(c['store'].getAll).toHaveBeenCalledWith(expect.objectContaining({
            currentPageNumber: 0,
            whereConditions: [{ field: 'status', operator: '==', value: 'failed' }],
        }));
    });

    it('names a text held back by the daily limit plainly, and offers it as a filter', () => {
        const c: Record<string, any> = { t: (key: string) => key };
        expect((proto as any)['statusLabel'].call(c, 'limited')).toBe('admin.settings.sms.status_limited');
        expect((proto as any)['statusLabel'].call(c, 'failed')).toBe('admin.settings.sms.status_failed');
        const source = readFileSync(resolve(__dirname, 'sms-logs.page.ts'), 'utf8');
        expect(source).toContain('<mat-option value="limited">{{ \'admin.settings.sms.status_limited\' | transloco }}</mat-option>');
    });

    it("names a sign-in code, a test and the app's own text", () => {
        const c: Record<string, any> = { t: (key: string) => key };
        const label = (purpose: string) => (proto as any)['purposeLabel'].call(c, purpose);
        expect(['otp', 'test', 'app'].map(label)).toEqual(['purpose_otp', 'purpose_test', 'purpose_app'].map((k) => `admin.sms_logs.${k}`));
    });

    it('passes its load error to the table, with Retry, and says when the filter finds nothing', () => {
        const source = readFileSync(resolve(__dirname, 'sms-logs.page.ts'), 'utf8');
        expect(source).toContain('[error]="store.error() ? true : null" (retry)="refresh()"');
        expect(source).toContain(`[filtered]="!!statusFilter()" (clearFilters)="onStatusFilterChange('')"`);
        const c = ctx();
        c['onStatusFilterChange'] = proto['onStatusFilterChange'].bind(c);
        c['onStatusFilterChange']('');
        expect(c['statusFilter']()).toBe('');
        expect(c['store'].getAll).toHaveBeenLastCalledWith(expect.objectContaining({ currentPageNumber: 0, whereConditions: [] }));
    });

    it("names each provider, and shows an id this page does not know yet as it is stored", () => {
        const c: Record<string, any> = { t: (key: string) => key };
        const label = (provider: string) => (proto as any)['providerLabel'].call(c, provider);
        expect(label('log')).toBe('admin.sms_logs.provider_test');
        expect(label('msg91')).toBe('MSG91');
        expect(label('twilio')).toBe('twilio');
    });

    it("shows the provider's own message id, with a hint only when there is one", () => {
        const c: Record<string, any> = { t: (key: string) => key, fetch: vi.fn() };
        (proto as any)['ngOnInit'].call(c);
        const col = c['columns'].find((x: { key: string }) => x.key === 'providerMessageId');
        expect(col).toMatchObject({ header: 'admin.sms_logs.col_message_id', type: 'text' });
        expect(col.classFn({})).toContain('font-monospace');
        expect(col.transformFn({ providerMessageId: '366c756f744b' })).toBe('366c756f744b');
        expect(col.transformFn({ provider: 'twilio', providerMessageId: 'SM0123' })).toBe('SM0123');
        expect(col.transformFn({})).toBe('');
        expect(col.titleFn({ providerMessageId: 'r' })).toBe('admin.sms_logs.message_id_hint');
        expect(col.titleFn({})).toBe('');
        const keys = c['columns'].map((x: { key: string }) => x.key);
        expect(keys.indexOf('providerMessageId')).toBe(keys.indexOf('provider') + 1);
    });
});
