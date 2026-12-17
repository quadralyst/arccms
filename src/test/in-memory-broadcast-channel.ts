/**
 * The BroadcastChannel every app spec gets (src/test/setup.ts), in place of Node's.
 *
 * Node's BroadcastChannel is process-wide: it reaches every worker thread, and the
 * vmThreads pool runs many spec files in each thread, each with its own zone.js. A
 * channel a spec opens, under a name another spec also uses (the preview's
 * `arc-preview:article.doc-1`), can then hear a message posted by a spec running in
 * another worker, or by an earlier file in its own, and deliver it through a zone.js
 * that is not the one that registered the listener: an unhandled
 * "Cannot read properties of undefined (reading 'false')" from zone.js's
 * globalCallback, blamed on whichever spec was running, with every test passing. Under
 * a busy full run Node's channel also sometimes never delivers at all.
 *
 * This one stays inside the spec file. Like the browser's: the sender clones the
 * message at once (a value that cannot be cloned throws DataCloneError), every other
 * open channel of the same name gets its own copy a moment later (a microtask, which
 * fake timers leave alone), and a closed channel hears nothing. Every channel left
 * open is closed after each test.
 */
type Listener = (event: MessageEvent) => void;

export class InMemoryBroadcastChannel {
    /** The channels open in this spec file. */
    static readonly open = new Set<InMemoryBroadcastChannel>();

    onmessage: Listener | null = null;
    onmessageerror: Listener | null = null;
    private readonly listeners = new Set<Listener>();

    constructor(readonly name: string) {
        this.name = String(name);
        InMemoryBroadcastChannel.open.add(this);
    }

    postMessage(payload: unknown): void {
        if (!InMemoryBroadcastChannel.open.has(this)) throw new DOMException('BroadcastChannel is closed.', 'InvalidStateError');
        const data = structuredClone(payload);
        for (const channel of InMemoryBroadcastChannel.open) {
            if (channel === this || channel.name !== this.name) continue;
            queueMicrotask(() => channel.deliver(structuredClone(data)));
        }
    }

    addEventListener(type: string, listener: Listener): void {
        if (type === 'message') this.listeners.add(listener);
    }

    removeEventListener(type: string, listener: Listener): void {
        if (type === 'message') this.listeners.delete(listener);
    }

    close(): void {
        InMemoryBroadcastChannel.open.delete(this);
    }

    /** After each test: nothing carries into the next one. */
    static closeAll(): void {
        InMemoryBroadcastChannel.open.clear();
    }

    private deliver(data: unknown): void {
        if (!InMemoryBroadcastChannel.open.has(this)) return;
        const event = { data, type: 'message', target: this } as unknown as MessageEvent;
        this.onmessage?.(event);
        for (const listener of [...this.listeners]) listener(event);
    }
}
