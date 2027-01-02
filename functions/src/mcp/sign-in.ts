/**
 * Letting an assistant in (specs/mcp-server-spec.md, MC-D8): OAuth 2.1 with PKCE, as the
 * Model Context Protocol asks for it.
 *
 * The assistant finds the sign-in from the address it was given, says who it is, and sends
 * the admin to Arc CMS's own page. Their Allow makes a code, good once and for five minutes,
 * which the assistant swaps for keys, proving it is the one that asked. What it asked for
 * travels in the page's address and is checked again with the answer, so nothing is stored
 * until somebody allows it.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { refuse } from '../auth/refusal.js';
import { db, owner } from '../init.js';
import { getSiteConfig } from '../shared/site-settings.js';
import { homeFor, type Home } from './address.js';
import { answersAt, askerOf, findClient, register, type Asker, type Client } from './clients.js';
import { accessOf, findKey, fingerprint, inFuture, keyRef, newSecret, type Grant, type Key, type KeyKind } from './keys.js';
import { ASSISTANT_CODES, ASSISTANT_CONNECTIONS, ASSISTANT_KEYS, connectionRef, DAY_MS, endFamily, MINUTE_MS, type Connection } from './store.js';

/** Arc CMS's page that asks the admin (src/app/pages/assistant-permission). */
export const PERMISSION_PATH = '/assistant-permission';
/** The one thing there is to ask for; whether it may write is chosen by the admin. */
export const SCOPE = 'site';

const CODE_LASTS = 5 * MINUTE_MS;
const ACCESS_LASTS = 60 * MINUTE_MS;
const REFRESH_LASTS = 180 * DAY_MS;
/** How long a swapped renewal key is remembered, to notice it coming back from somebody else. */
const USED_LASTS = 7 * DAY_MS;
/** An assistant that never heard the answer asks again with the old key. After this it is somebody else. */
const SECOND_ASK = MINUTE_MS;
const MAX_CONNECTIONS = 10;

export interface Answer {
    status: number;
    body?: unknown;
    headers?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// What the sign-in says about itself
// ---------------------------------------------------------------------------

export const aboutResource = ({ origin }: Home, name: string): Answer => ({
    status: 200,
    body: {
        resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: [SCOPE], bearer_methods_supported: ['header'],
        ...(name ? { resource_name: name } : {}),
    },
});

export const aboutSignIn = ({ origin, pages }: Home): Answer => ({
    status: 200,
    body: {
        issuer: origin,
        authorization_endpoint: `${pages}${PERMISSION_PATH}`,
        token_endpoint: `${origin}/mcp-sign-in/token`,
        registration_endpoint: `${origin}/mcp-sign-in/register`,
        revocation_endpoint: `${origin}/mcp-sign-in/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        scopes_supported: [SCOPE],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
    },
});

const no = (error: string, about: string): Answer => ({ status: 400, body: { error, error_description: about } });

export function registerClient(asked: unknown): Answer {
    const client = register(asked);
    if (!client) return no('invalid_redirect_uri', 'Give one to five redirect_uris, each over https or on this computer.');
    return {
        status: 201,
        body: {
            client_id: client.id, client_id_issued_at: Math.floor(Date.now() / 1000), ...(client.name ? { client_name: client.name } : {}),
            redirect_uris: client.redirects, token_endpoint_auth_method: 'none',
            grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: SCOPE,
        },
    };
}

// ---------------------------------------------------------------------------
// The admin's answer
// ---------------------------------------------------------------------------

/** What an assistant asked for, as it stands in the permission page's address. */
interface Asked {
    client: Client;
    redirect: string;
    state: string;
    challenge: string;
    asker: Asker;
    /** What the sign-in called itself to this assistant. */
    issuer: string;
}

/** The home an assistant means by the `resource` it names, or null when that is not an address of ours. */
async function homeOfResource(resource: unknown, page?: string): Promise<Home | null> {
    if (resource === undefined || resource === null || resource === '') return homeFor(page);
    if (typeof resource !== 'string' || resource.length > 400) return null;
    const home = await homeFor(resource);
    const asked = resource.replace(/\/+$/, '');
    return !!home.origin && (asked === `${home.origin}/mcp` || asked === home.origin) ? home : null;
}

/** Reads and checks it. Nobody is sent anywhere until the address to send them to is known to be the assistant's own. */
export async function readAsked(data: unknown, page?: string): Promise<Asked> {
    const asked = ((data as { asked?: unknown } | undefined)?.asked ?? {}) as Record<string, unknown>;
    const client = await findClient(asked['client_id']);
    const redirect = asked['redirect_uri'] || (client?.redirects.length === 1 ? client.redirects[0] : '');
    if (!client || !answersAt(client, redirect)) throw refuse('invalid-argument', 'assistant-unknown', 'It is not known which assistant sent you here.');
    const { state, code_challenge: challenge } = asked;
    const home = await homeOfResource(asked['resource'], page);
    const good = asked['response_type'] === 'code' && asked['code_challenge_method'] === 'S256'
        && typeof challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(challenge)
        && (state === undefined || (typeof state === 'string' && state.length <= 4000));
    if (!good || !home) throw refuse('invalid-argument', 'assistant-unreadable', 'The assistant asked in a way this site does not understand.');
    const { siteName } = await getSiteConfig();
    return { client, redirect, state: (state as string) || '', challenge: challenge as string, asker: askerOf(client.name, redirect, siteName), issuer: home.origin };
}

function sendTo({ redirect, state, issuer }: Asked, more: Record<string, string>): string {
    const to = new URL(redirect);
    for (const [name, value] of Object.entries({ ...more, ...(state ? { state } : {}), iss: issuer })) to.searchParams.set(name, value);
    return to.toString();
}

/** The admin said no: nothing is kept, and the assistant is told. */
export const refusedAddress = (asked: Asked): string => sendTo(asked, { error: 'access_denied' });

/** The admin said yes: the connection, and the address that takes its code to the assistant. */
export async function allow(asked: Asked, admin: { uid: string; userId: string; name: string }, canWrite: boolean): Promise<string> {
    const { kind, name, place } = asked.asker;
    // The same assistant for the same admin again is the same line in Settings, not a second one.
    const id = fingerprint([admin.uid, kind, kind === 'claude' ? '' : name, kind === 'claude' ? '' : place].join('|')).slice(0, 24);
    const code = newSecret();
    await db.runTransaction(async (tx) => {
        const mine = await tx.get(db.collection(ASSISTANT_CONNECTIONS).where('uid', '==', admin.uid));
        const before = mine.docs.find((doc) => doc.id === id)?.data() as Connection | undefined;
        // Allowed once and never fetched by the assistant: not shown in Settings, so it must not take up a place.
        const unfinished = mine.docs.filter((doc) => {
            const other = doc.data() as Connection;
            return doc.id !== id && !other.connectedAt && Date.now() - other.askedAt.toMillis() > CODE_LASTS;
        });
        if (!before && mine.docs.length - unfinished.length >= MAX_CONNECTIONS) {
            throw refuse('resource-exhausted', 'assistant-full', 'You have connected as many assistants as fit. Disconnect one first.');
        }
        const grant = before?.grant || newSecret();
        const connection: Connection = {
            uid: admin.uid, userId: admin.userId, userName: admin.name, kind, name, place, canWrite, grant, askedAt: Timestamp.now(),
            ...(before?.connectedAt ? { connectedAt: before.connectedAt } : {}), ...(before?.lastUsedAt ? { lastUsedAt: before.lastUsedAt } : {}),
        };
        unfinished.forEach((doc) => tx.delete(doc.ref));
        tx.set(connectionRef(id), connection);
        tx.set(db.collection(ASSISTANT_CODES).doc(fingerprint(code)), {
            uid: admin.uid, connection: id, grant, client: asked.client.id, allowedAt: Date.now(),
            redirect: asked.redirect, challenge: asked.challenge, expiresAt: inFuture(CODE_LASTS),
        });
    });
    return sendTo(asked, { code });
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

interface Code extends Grant {
    redirect: string;
    challenge: string;
    expiresAt: Timestamp;
}

function provesIt(verifier: unknown, challenge: string): boolean {
    if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
    const made = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
    const kept = Buffer.from(challenge);
    return made.length === kept.length && timingSafeEqual(made, kept);
}

async function giveKeys({ uid, connection, grant, client, allowedAt }: Grant, family: string): Promise<Answer> {
    const access = newSecret();
    const refresh = newSecret();
    const key = (kind: KeyKind, lasts: number): Key => ({ kind, uid, connection, grant, client, allowedAt, family, expiresAt: inFuture(lasts) });
    const batch = db.batch();
    batch.set(keyRef(access), key('access', ACCESS_LASTS));
    batch.set(keyRef(refresh), key('refresh', REFRESH_LASTS));
    await batch.commit();
    return {
        status: 200,
        body: { access_token: access, token_type: 'Bearer', expires_in: ACCESS_LASTS / 1000, refresh_token: refresh, scope: SCOPE },
    };
}

const ended = () => no('invalid_grant', 'This connection has ended. Connect again.');

/** Signed out everywhere, a new password or PIN, or the account switched off since Allow was pressed. */
async function signedOutSince({ uid, allowedAt }: Grant): Promise<boolean> {
    try {
        const account = await owner.getUser(uid);
        // Firebase keeps this time in whole seconds.
        return account.disabled || Date.parse(account.tokensValidAfterTime ?? '') >= Math.ceil(allowedAt / 1000) * 1000;
    } catch (err) {
        if ((err as { code?: unknown })?.code === 'auth/user-not-found') return true;
        throw err;
    }
}

const stillGood = async (grant: Grant): Promise<boolean> => !!(await accessOf(grant)) && !(await signedOutSince(grant));

async function fromCode(asked: Record<string, unknown>): Promise<Answer> {
    if (typeof asked['code'] !== 'string' || !asked['code']) return no('invalid_request', 'There is no code.');
    const ref = db.collection(ASSISTANT_CODES).doc(fingerprint(asked['code']));
    // Read and gone in one step, so two at once cannot both use it.
    const code = await db.runTransaction(async (tx) => {
        const found = (await tx.get(ref)).data() as Code | undefined;
        if (found) tx.delete(ref);
        return found;
    });
    const good = !!code && code.expiresAt.toMillis() > Date.now() && code.client === asked['client_id']
        && (asked['redirect_uri'] === undefined || asked['redirect_uri'] === code.redirect)
        && provesIt(asked['code_verifier'], code.challenge) && (await stillGood(code));
    if (!good) return ended();
    const answered = await giveKeys(code, newSecret());
    // Only now is it connected, and shown in Settings.
    await connectionRef(code.connection).update({ connectedAt: Timestamp.now() });
    return answered;
}

async function fromRefresh(asked: Record<string, unknown>): Promise<Answer> {
    const key = await findKey(asked['refresh_token'], 'refresh');
    if (!key || (asked['client_id'] !== undefined && asked['client_id'] !== key.client)) return ended();
    // Asked before the key is marked: a moment's trouble at Firebase must not use it up.
    const good = await stillGood(key);
    const ref = keyRef(asked['refresh_token'] as string);
    // Marked as used in one step, so of two at once the second knows.
    const usedAt = await db.runTransaction(async (tx) => {
        const now = (await tx.get(ref)).data() as Key | undefined;
        if (now && !now.usedAt) tx.update(ref, { usedAt: Timestamp.now(), expiresAt: inFuture(USED_LASTS) });
        return now ? now.usedAt?.toMillis() ?? 0 : null;
    });
    if (usedAt === null) return ended();
    // Swapped a while ago and here again: one of the two holding it should not be. Or nobody may use it any more.
    if ((usedAt && Date.now() - usedAt > SECOND_ASK) || !good) {
        await endFamily(key.family);
        return ended();
    }
    return giveKeys(key, key.family);
}

/** `POST /mcp-sign-in/token` */
export async function token(asked: unknown): Promise<Answer> {
    const body = (asked ?? {}) as Record<string, unknown>;
    if (!(await homeOfResource(body['resource']))) return no('invalid_target', 'That is not an address of this site.');
    if (body['grant_type'] === 'authorization_code') return fromCode(body);
    if (body['grant_type'] === 'refresh_token') return fromRefresh(body);
    return no('unsupported_grant_type', 'Only a code or a refresh token can be swapped.');
}

/** `POST /mcp-sign-in/revoke`: the site was taken out on the assistant's side. Always answers the same. */
export async function revoke(asked: unknown): Promise<Answer> {
    const secret = (asked as { token?: unknown } | undefined)?.token;
    const key = (await findKey(secret, 'refresh')) ?? (await findKey(secret, 'access'));
    if (key) {
        await endFamily(key.family);
        // The same assistant may still be connected from a second account of theirs.
        const left = await Promise.all([ASSISTANT_KEYS, ASSISTANT_CODES].map((name) => db.collection(name).where('connection', '==', key.connection).limit(1).get()));
        if (left.every((found) => found.empty)) await connectionRef(key.connection).delete();
    }
    return { status: 200, body: {} };
}
