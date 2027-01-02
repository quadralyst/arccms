/**
 * AI assistants connected to this site (docs/features/mcp.html): what the permission
 * page and Settings, AI assistants ask the server. Every change is a callable that checks the
 * admin itself (functions/src/mcp/callables.ts); the browser only reads the connections.
 */
import { inject, Injectable, Injector, runInInjectionContext } from '@angular/core';
import { collection, Firestore, onSnapshot, type Timestamp } from '@angular/fire/firestore';
import { Functions } from '@angular/fire/functions';
import { arcCallable } from '../config/arc-functions';
import type { TranslationKey } from '../i18n/translation-keys';

/** One thing an assistant can do here. Arc CMS's own are named in the admin's language; an app's by its title. */
export interface AssistantTool {
    name: string;
    title: string;
    changes: boolean;
}

export interface AssistantTools {
    arcTools: AssistantTool[];
    appTools: AssistantTool[];
}

/** Who is asking to connect. `place` is where the answer goes, '' for this same computer. */
export interface AssistantAsking extends AssistantTools {
    kind: 'claude' | 'other';
    name: string;
    place: string;
    site: string;
}

export interface AssistantSetup extends AssistantTools {
    /** What to give an assistant, such as `https://example.com/mcp`; '' when the site's address is not known. */
    address: string;
}

export interface AssistantConnection {
    id: string;
    name: string;
    place: string;
    userName: string;
    canWrite: boolean;
    connectedAt: Timestamp;
    lastUsedAt?: Timestamp;
}

/** What an assistant asked for, as it stands in the permission page's address. */
export type AskedFor = Record<string, string>;

const ARC_TOOLS: Record<string, TranslationKey> = {
    list_content_types: 'admin.assistants.tools.list_content_types',
};

/** The translated name of one of Arc CMS's tools, or null to show its title. */
export const arcToolKey = (name: string): TranslationKey | null => ARC_TOOLS[name] ?? null;

/** The reason a callable refused, '' when it gave none. */
export function refusedWhy(error: unknown): string {
    const reason = (error as { details?: { reason?: unknown } } | null)?.details?.reason;
    return typeof reason === 'string' ? reason : '';
}

@Injectable({ providedIn: 'root' })
export class AssistantsService {
    private readonly functions = inject(Functions);
    private readonly db = inject(Firestore);
    private readonly injector = inject(Injector);

    private call<Result>(name: string, data: unknown = {}): Promise<Result> {
        return arcCallable<unknown, Result>(this.functions, name)(data).then((answer) => answer.data);
    }

    asking(asked: AskedFor): Promise<AssistantAsking> {
        return this.call('assistantAsking', { asked });
    }

    /** Gives the address that takes the answer back to the assistant. */
    async answer(asked: AskedFor, allowed: boolean, canWrite: boolean): Promise<string> {
        return (await this.call<{ to: string }>('answerAssistant', { asked, allowed, canWrite })).to;
    }

    setup(): Promise<AssistantSetup> {
        return this.call('assistantSetup');
    }

    async setWriting(connection: string, canWrite: boolean): Promise<void> {
        await this.call('setAssistantWriting', { connection, canWrite });
    }

    async disconnect(connection: string): Promise<void> {
        await this.call('disconnectAssistant', { connection });
    }

    /** The connected assistants, newest first, as they change. Returns how to stop watching. */
    watch(next: (connections: AssistantConnection[]) => void, failed: (error: unknown) => void): () => void {
        return runInInjectionContext(this.injector, () => onSnapshot(collection(this.db, 'AssistantConnections'), (snapshot) => {
            next(snapshot.docs
                .map((doc) => ({ ...doc.data(), id: doc.id }) as AssistantConnection)
                // Allowed but never finished by the assistant: not a connection.
                .filter((connection) => !!connection.connectedAt)
                .sort((a, b) => b.connectedAt.toMillis() - a.connectedAt.toMillis()));
        }, failed));
    }
}
