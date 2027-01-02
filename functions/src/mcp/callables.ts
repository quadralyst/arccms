/**
 * What the permission page and Settings, AI assistants call (docs/features/mcp.html).
 * Admins only, by their record as it is now:
 *
 *   assistantAsking       who is asking to connect, and what it will be able to use
 *   answerAssistant       Allow or Do not allow, and where that takes the admin
 *   assistantSetup        the address to give an assistant, and the tools there are
 *   setAssistantWriting   whether a connected assistant may make changes
 *   disconnectAssistant   ends a connection, one's own or another admin's
 *   undoAssistantChange   puts an entry back to what it was before an assistant changed it
 */
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { requireOwnRecord } from '../auth/accounts.js';
import { refuse } from '../auth/refusal.js';
import { db } from '../init.js';
import { getSiteConfig } from '../shared/site-settings.js';
import { isActiveAdmin } from '../users/activeAdmins.js';
import { homeFor } from './address.js';
import { APP_TOOLS } from './app-tools.js';
import { arcTools } from './arc-tools.js';
import { allow, readAsked, refusedAddress } from './sign-in.js';
import { connectionRef, endConnection } from './store.js';
import { undoChange } from './content/changes.js';
import { McpRefusal } from './types.js';

async function activeAdmin(request: CallableRequest): Promise<{ uid: string; userId: string; name: string }> {
    const { ref, data } = await requireOwnRecord(request);
    if (!isActiveAdmin(data)) throw refuse('permission-denied', 'assistant-not-admin', 'Only an admin of this site can connect an assistant.');
    return { uid: request.auth!.uid, userId: ref.id, name: String(data['name'] || data['email'] || '') };
}

/** The page's own origin, such as `https://example.com`. Believed only when it is one of the site's (address.ts). */
const pageOf = (request: CallableRequest): string | undefined => {
    const origin = request.rawRequest?.headers?.['origin'];
    return typeof origin === 'string' ? origin : undefined;
};

const toolList = () => ({
    arcTools: arcTools().map(({ name, title, changes }) => ({ name, title, changes })),
    appTools: APP_TOOLS.map(({ name, title, changes }) => ({ name, title, changes })),
});

const textOf = (data: unknown, key: string): string => {
    const value = (data as Record<string, unknown> | undefined)?.[key];
    if (typeof value !== 'string' || !/^[\w-]{1,60}$/.test(value)) throw new HttpsError('invalid-argument', `${key} is missing.`);
    return value;
};

export const assistantAsking = onCall(async (request) => {
    await activeAdmin(request);
    const { asker } = await readAsked(request.data, pageOf(request));
    return { ...asker, site: (await getSiteConfig()).siteName, ...toolList() };
});

export const answerAssistant = onCall(async (request) => {
    const admin = await activeAdmin(request);
    const asked = await readAsked(request.data, pageOf(request));
    const { allowed, canWrite } = (request.data ?? {}) as { allowed?: unknown; canWrite?: unknown };
    return { to: allowed === true ? await allow(asked, admin, canWrite === true) : refusedAddress(asked) };
});

export const assistantSetup = onCall(async (request) => {
    await activeAdmin(request);
    const { origin } = await homeFor(pageOf(request));
    return { address: origin ? `${origin}/mcp` : '', ...toolList() };
});

export const setAssistantWriting = onCall(async (request) => {
    await activeAdmin(request);
    const ref = connectionRef(textOf(request.data, 'connection'));
    const canWrite = (request.data as { canWrite?: unknown }).canWrite === true;
    await db.runTransaction(async (tx) => {
        if (!(await tx.get(ref)).exists) throw refuse('not-found', 'assistant-gone', 'This assistant is not connected any more.');
        tx.update(ref, { canWrite });
    });
    return { canWrite };
});

export const disconnectAssistant = onCall(async (request) => {
    await activeAdmin(request);
    await endConnection(textOf(request.data, 'connection'));
    return { done: true };
});

export const undoAssistantChange = onCall(async (request) => {
    const admin = await activeAdmin(request);
    try {
        await undoChange(textOf(request.data, 'change'), admin);
    } catch (error) {
        if (error instanceof McpRefusal) throw refuse('failed-precondition', error.message, 'This change cannot be undone any more.');
        throw error;
    }
    return { done: true };
});
