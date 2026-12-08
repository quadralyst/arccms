import { describe, expect, it } from 'vitest';
import { fileSize, rawTemplateNote, sentSubject } from './email-log.model';

describe('sentSubject (App audience test, 2026-09-29)', () => {
    it('shows what was sent, even a blank subject, never the raw template', () => {
        expect(sentSubject({ subject: '##TITLE##', processedSubject: '' })).toBe('(no subject)');
        expect(sentSubject({ subject: 'Hi ##NAME##', processedSubject: 'Hi Asha' })).toBe('Hi Asha');
    });

    it('falls back to the template subject before the email is sent', () => {
        expect(sentSubject({ subject: 'Hi ##NAME##' })).toBe('Hi ##NAME##');
        expect(sentSubject({ subject: '' })).toBe('(no subject)');
    });

    it('says a blank subject in the words it is given', () => {
        expect(sentSubject({ subject: '' }, '(कोई विषय नहीं)')).toBe('(कोई विषय नहीं)');
    });

    it('says "not sent" for a stopped email whose tags were never filled in, never the raw tags', () => {
        expect(sentSubject({ subject: '##TITLE##', status: 'skipped' }, '(no subject)', '(not sent)')).toBe('(not sent)');
        expect(sentSubject({ subject: 'Hi ##NAME##', status: 'suppressed' }, '(none)', '(नहीं भेजा गया)')).toBe('(नहीं भेजा गया)');
        // A subject with no tags is still worth reading; a filled-in one is the truth.
        expect(sentSubject({ subject: 'Welcome', status: 'skipped' }, '(no subject)', '(not sent)')).toBe('Welcome');
        expect(sentSubject({ subject: '##TITLE##', processedSubject: 'Lesson 4', status: 'skipped' }, '(no subject)', '(not sent)')).toBe('Lesson 4');
        // Waiting to go, or with no words for it (the drawer, beside its note): the template's subject.
        expect(sentSubject({ subject: '##TITLE##', status: 'pending' }, '(no subject)', '(not sent)')).toBe('##TITLE##');
        expect(sentSubject({ subject: '##TITLE##', status: 'skipped' })).toBe('##TITLE##');
    });
});

describe('rawTemplateNote (the drawer, when it shows the template)', () => {
    it('says why, by what happened to the email', () => {
        const template = '<p>##TITLE##</p>';
        expect(rawTemplateNote({ status: 'skipped', template })).toBe('admin.email_logs.raw_template_not_sent');
        expect(rawTemplateNote({ status: 'suppressed', template })).toBe('admin.email_logs.raw_template_not_sent');
        for (const status of ['pending', 'retrying', 'deferred']) {
            expect(rawTemplateNote({ status, template })).toBe('admin.email_logs.raw_template_waiting');
        }
        expect(rawTemplateNote({ status: 'success', template })).toBe('admin.email_logs.raw_template');
    });

    it('says nothing when the email as it reads is there, or there is no template', () => {
        expect(rawTemplateNote({ status: 'skipped', template: '<p>##TITLE##</p>', processedTemplate: '<p>Lesson 4</p>' })).toBeNull();
        expect(rawTemplateNote({ status: 'skipped', template: '' })).toBeNull();
    });
});

describe('fileSize (an email\'s attachments, specs/app-email-spec.md)', () => {
    it('says a size the way people read it', () => {
        expect(fileSize(820)).toBe('820 B');
        expect(fileSize(12_698)).toBe('12.4 KB');
        expect(fileSize(5 * 1024 * 1024)).toBe('5.0 MB');
    });
});
