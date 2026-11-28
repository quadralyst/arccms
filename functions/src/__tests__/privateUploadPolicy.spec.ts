/**
 * The upload form's conditions, made by the real Cloud Storage library with a stand-in signer
 * (specs/private-files-spec.md, PF-D5): the policy Storage enforces names the exact object, the
 * bucket, the content type and the size range, and nothing else lets a file in.
 */
import { describe, expect, it, vi } from 'vitest';
import { Storage } from '@google-cloud/storage';

const real = vi.hoisted(() => ({ storage: null as unknown as InstanceType<typeof Storage> }));

vi.mock('../init.js', () => ({ db: {}, owner: {}, storage: { bucket: (name?: string) => real.storage.bucket(name || 'the-bucket') } }));

import { privateFileLink } from '../app-kit/privateFiles.js';

real.storage = new Storage({ projectId: 'demo-project' });
const auth = real.storage.authClient as unknown as { getCredentials: () => Promise<unknown>; sign: (blob: string) => Promise<string> };
auth.getCredentials = async () => ({ client_email: 'fn@demo-project.iam.gserviceaccount.com' });
auth.sign = async () => Buffer.from('signature').toString('base64');

describe('the upload form, as Cloud Storage reads it', () => {
    it('fixes the object name, the bucket, the type and the size, and expires', async () => {
        process.env['ARC_STORAGE_PREFIX'] = 'arccms';
        try {
            const form = await privateFileLink('private/clients/c1/cut.mp4', { action: 'write', contentType: 'video/mp4', maxBytes: 5_000_000, expiresInSeconds: 600 });
            expect(form.url).toBe('https://storage.googleapis.com/the-bucket/');
            expect(form.fields).toMatchObject({ key: 'arccms/private/clients/c1/cut.mp4', 'Content-Type': 'video/mp4', 'x-goog-algorithm': 'GOOG4-RSA-SHA256' });
            const policy = JSON.parse(Buffer.from(form.fields['policy'], 'base64').toString('utf8')) as { conditions: unknown[]; expiration: string };
            expect(policy.conditions).toEqual(expect.arrayContaining([
                ['content-length-range', 1, 5_000_000],
                { key: 'arccms/private/clients/c1/cut.mp4' },
                { bucket: 'the-bucket' },
                { 'Content-Type': 'video/mp4' },
            ]));
            // Nothing starts-with or loose: every condition is exact.
            expect(JSON.stringify(policy.conditions)).not.toContain('starts-with');
            const lifetime = Date.parse(policy.expiration) - Date.now();
            expect(lifetime).toBeGreaterThan(9 * 60_000);
            expect(lifetime).toBeLessThanOrEqual(10 * 60_000);
        } finally {
            delete process.env['ARC_STORAGE_PREFIX'];
        }
    });
});
