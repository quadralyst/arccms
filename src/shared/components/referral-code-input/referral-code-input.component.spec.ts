import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReferralCodeInputComponent } from './referral-code-input.component';
import { ReferralService } from '../../../app/core/referrals/referrals.service';
import { translocoTestingModule } from '../../../test/transloco-test-providers';
import { english } from '../../../test/english';

describe('ReferralCodeInputComponent', () => {
    let fixture: ComponentFixture<ReferralCodeInputComponent>;
    const codeExists = vi.fn();
    const box = () => fixture.componentInstance;
    const type = (text: string) => {
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        input.value = text;
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
    };
    const said = () => (fixture.nativeElement.querySelector('.code-status') as HTMLElement).textContent!.trim();

    beforeEach(() => {
        codeExists.mockReset().mockResolvedValue(true);
        TestBed.configureTestingModule({
            imports: [ReferralCodeInputComponent, translocoTestingModule({ lang: 'en' })],
            providers: [{ provide: ReferralService, useValue: { codeExists } }],
        });
        fixture = TestBed.createComponent(ReferralCodeInputComponent);
        fixture.detectChanges();
    });

    it('is optional: an empty box lets the form go on, and asks nobody', async () => {
        expect(await box().ready()).toBe(true);
        expect(box().code()).toBeNull();
        expect(codeExists).not.toHaveBeenCalled();
    });

    it('says a code was found, without saying whose', async () => {
        type('bcdf34');
        await vi.waitFor(() => { fixture.detectChanges(); expect(said()).toBe(english('member.referral.code_found')); });
        expect(codeExists).toHaveBeenCalledTimes(1);
        expect(await box().ready()).toBe(true);
        expect(box().code()).toBe('BCDF34');
    });

    it('waits until the box is left before calling a short code wrong', async () => {
        type('BCD');
        expect(box().bad()).toBe(false);
        fixture.nativeElement.querySelector('input').dispatchEvent(new Event('blur'));
        expect(box().bad()).toBe(true);
        expect(await box().ready()).toBe(false);
    });

    it('says at once that six characters with a vowel are not a code', () => {
        type('ABCDEF');
        expect(box().bad()).toBe(true);
        expect(said()).toBe(english('member.referral.code_letters', { letters: 'A, E' }));
    });

    it('names the 8 typed for a B, which no code has, and does not say there are too few', () => {
        type('3cc9g8');
        expect(said()).toContain(' 8 ');
        expect(codeExists).not.toHaveBeenCalled();
    });

    it('says how long a code is when there are too many letters, all of them good ones', () => {
        type('BCDF347');
        expect(box().state()).toBe('format');
    });

    it('stops a form sent before the answer when the code is nobody\'s', async () => {
        codeExists.mockResolvedValue(false);
        type('BCDF34');
        expect(await box().ready()).toBe(false);
        fixture.detectChanges();
        expect(said()).toBe(english('member.referral.code_unknown'));
        expect(fixture.nativeElement.querySelector('[role=alert]')).not.toBeNull();
    });

    it('never stops anyone because the check failed', async () => {
        codeExists.mockRejectedValue(new Error('offline'));
        type('BCDF34');
        expect(await box().ready()).toBe(true);
        expect(box().code()).toBe('BCDF34');
    });

    it('keeps the answer for what is in the box now, not for an earlier code', async () => {
        let first!: (found: boolean) => void;
        codeExists.mockImplementationOnce(() => new Promise((resolve) => (first = resolve)));
        type('BCDF34');
        const early = box().ready();
        type('GHJK79');
        first(false);
        await early;
        expect(box().state()).toBe('checking');
        await vi.waitFor(() => expect(box().state()).toBe('found'));
    });
});
