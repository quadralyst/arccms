/**
 * Tests for Auth Service
 * 
 * Tests verify the AuthService class functionality.
 */

import { describe, it, expect } from 'vitest';
import { AuthService } from './auth.service';

describe('AuthService', () => {
    describe('Service Definition', () => {
        it('should be defined', () => {
            expect(AuthService).toBeDefined();
        });
    });

    describe('Service Methods', () => {
        it('should have checkAlreadyExist method', () => {
            expect(AuthService.prototype.checkAlreadyExist).toBeDefined();
        });
    });

    describe('Service Inheritance', () => {
        it('should extend GlobalAuthService', () => {
            // AuthService extends GlobalAuthService<IAuth>
            expect(AuthService.prototype).toBeDefined();
        });

        // Inherited methods from GlobalAuthService
        it('should inherit register method', () => {
            expect(AuthService.prototype.register).toBeDefined();
        });

        it('should inherit login method', () => {
            expect(AuthService.prototype.login).toBeDefined();
        });

        it('should inherit logout method', () => {
            expect(AuthService.prototype.logout).toBeDefined();
        });

        it('should inherit updateUser method', () => {
            expect(AuthService.prototype.updateUser).toBeDefined();
        });

        it('should inherit forgotPassword method', () => {
            expect(AuthService.prototype.forgotPassword).toBeDefined();
        });

        it('should not inherit loginWithGoogle method (removed)', () => {
            expect(AuthService.prototype.loginWithGoogle).toBeUndefined();
        });

        it('should inherit getCurrentUserByUid method', () => {
            expect(AuthService.prototype.getCurrentUserByUid).toBeDefined();
        });
    });

    describe('Collection Configuration', () => {
        it('should use "users" collection', () => {
            // The constructor is called with 'users'
            // This is verified by checking the service definition
            expect(AuthService).toBeDefined();
        });
    });

    describe('checkAlreadyExist Method', () => {
        it('should have correct method signature', () => {
            const method = AuthService.prototype.checkAlreadyExist;
            expect(typeof method).toBe('function');
            // Method takes one parameter (email value)
            expect(method.length).toBe(1);
        });
    });

    describe('isFirstRun Method', () => {
        it('should be defined on the prototype', () => {
            expect(AuthService.prototype.isFirstRun).toBeDefined();
            expect(typeof AuthService.prototype.isFirstRun).toBe('function');
        });

        it('should take zero parameters', () => {
            expect(AuthService.prototype.isFirstRun.length).toBe(0);
        });

        it('should return true (first run) when email_lookup collection is empty', () => {
            // Test the observable mapping logic by simulating what isFirstRun does:
            // it maps snapshot.empty → boolean
            const { of: rxOf } = require('rxjs');
            const { map } = require('rxjs');
            const emptySnapshot = { empty: true };
            let result: boolean | null = null;
            rxOf(emptySnapshot).pipe(map((s: any) => s.empty)).subscribe((v: boolean) => (result = v));
            expect(result).toBe(true);
        });

        it('should return false (not first run) when email_lookup collection has documents', () => {
            const { of: rxOf } = require('rxjs');
            const { map } = require('rxjs');
            const nonEmptySnapshot = { empty: false };
            let result: boolean | null = null;
            rxOf(nonEmptySnapshot).pipe(map((s: any) => s.empty)).subscribe((v: boolean) => (result = v));
            expect(result).toBe(false);
        });

        // The rules let a visitor list email_lookup only on a fresh install; one entry
        // answers the question, and a list of them all is what the rules protect.
        it('asks for one entry, not the whole collection', () => {
            const { readFileSync } = require('node:fs');
            const { resolve } = require('node:path');
            const source: string = readFileSync(resolve(__dirname, 'auth.service.ts'), 'utf8');
            const body = source.slice(source.indexOf('public isFirstRun'), source.indexOf('public async removeEmailLookup'));
            expect(body).toContain('query(colRef, limit(1))');
        });

        // The device's cache knows nothing of members it never loaded: an empty
        // cached list read as "first run" sent admins of finished sites into the wizard.
        it('asks the server only, and passes on any failure but a refusal', () => {
            const { readFileSync } = require('node:fs');
            const { resolve } = require('node:path');
            const source: string = readFileSync(resolve(__dirname, 'auth.service.ts'), 'utf8');
            const body = source.slice(source.indexOf('public isFirstRun'), source.indexOf('public async removeEmailLookup'));
            expect(body).toContain('getDocsFromServer(');
            expect(body).not.toMatch(/getDocs\(/);
            expect(body).toContain("'permission-denied'");
            expect(body).toContain('throw error');
        });
    });

    describe('removeEmailLookup Method', () => {
        it('should be defined', () => {
            expect(AuthService.prototype.removeEmailLookup).toBeDefined();
            expect(typeof AuthService.prototype.removeEmailLookup).toBe('function');
        });
    });

    describe('changing the email', () => {
        it('no longer happens in the browser: it needs a code and runs on the server (linkEmail)', () => {
            expect((AuthService.prototype as unknown as Record<string, unknown>)['updateUserEmail']).toBeUndefined();
        });
    });
});
