/**
 * The username box (specs/usernames-terms-dark-spec.md): drawn as the sign-in page's fields
 * when `inside`, and an empty box says nothing until the form is sent.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { UsernameInputComponent } from './username-input.component';
import { SignInService } from '../../../app/pages/(auth)/sign-in.service';
import { translocoTestingModule } from '../../../test/transloco-test-providers';

describe('UsernameInputComponent', () => {
    let fixture: ComponentFixture<UsernameInputComponent>;
    const el = () => fixture.nativeElement as HTMLElement;

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [UsernameInputComponent, translocoTestingModule({ lang: 'en' })],
            providers: [{ provide: SignInService, useValue: { checkUsername: async () => ({ state: 'available' }) } }],
        }).compileComponents();
        fixture = TestBed.createComponent(UsernameInputComponent);
    });

    it('on the sign-in page: a label anyone can see, and the @ inside the field', () => {
        fixture.componentRef.setInput('inside', true);
        fixture.detectChanges();
        expect(el().querySelector('label')!.classList.contains('visually-hidden')).toBe(false);
        expect(el().querySelector('label')!.classList.contains('auth-field-label')).toBe(true);
        expect(el().querySelector('.auth-field > .auth-field-icon')!.textContent).toBe('@');
        expect(el().querySelector('.input-group')).toBeNull();
    });

    it('elsewhere: Bootstrap\'s input group, as on the profile', () => {
        fixture.detectChanges();
        expect(el().querySelector('.input-group > .input-group-text')).not.toBeNull();
        expect(el().querySelector('.auth-field')).toBeNull();
    });

    it('says nothing about an empty required box when it is left, only once the form asks', async () => {
        fixture.detectChanges();
        const box = el().querySelector('input')!;
        box.dispatchEvent(new Event('blur'));
        fixture.detectChanges();
        expect(fixture.componentInstance.bad()).toBe(false);
        expect(await fixture.componentInstance.ready()).toBe(false);
        fixture.detectChanges();
        expect(fixture.componentInstance.bad()).toBe(true);
    });
});
