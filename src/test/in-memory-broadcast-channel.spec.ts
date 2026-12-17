import { describe, expect, it, vi } from 'vitest';
import { InMemoryBroadcastChannel } from './in-memory-broadcast-channel';

/**
 * Every app spec's BroadcastChannel stays in its own file (src/test/setup.ts): Node's
 * reached other worker threads and earlier files, and threw from zone.js in a full run.
 */
describe('the BroadcastChannel app specs get', () => {
    it('is the in-memory one, never Node\'s process-wide channel', () => {
        expect(globalThis.BroadcastChannel).toBe(InMemoryBroadcastChannel);
    });

    it('delivers a copy to the other open channels of the same name only, a moment later', async () => {
        const sender = new BroadcastChannel('k1');
        const viaProperty = vi.fn();
        const viaListener = vi.fn();
        const receiver = new BroadcastChannel('k1');
        receiver.onmessage = (event) => viaProperty(event.data);
        receiver.addEventListener('message', (event) => viaListener(event.data));
        const other = new BroadcastChannel('k2');
        const otherGot = vi.fn();
        other.onmessage = otherGot;
        const own = vi.fn();
        sender.onmessage = own;

        const sent = { kind: 'hello', list: [1] };
        sender.postMessage(sent);
        expect(viaProperty).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(viaListener).toHaveBeenCalledWith(sent));
        expect(viaProperty).toHaveBeenCalledWith(sent);
        expect(viaProperty.mock.calls[0][0]).not.toBe(sent);
        expect(otherGot).not.toHaveBeenCalled();
        expect(own).not.toHaveBeenCalled();
    });

    it('a closed channel hears nothing and cannot send; a value that cannot be copied throws', async () => {
        const sender = new BroadcastChannel('k1');
        const receiver = new BroadcastChannel('k1');
        const got = vi.fn();
        receiver.onmessage = got;
        sender.postMessage('first');
        receiver.close();
        await Promise.resolve();
        expect(got).not.toHaveBeenCalled();
        expect(() => sender.postMessage(() => undefined)).toThrow(expect.objectContaining({ name: 'DataCloneError' }));
        sender.close();
        expect(() => sender.postMessage('late')).toThrow(expect.objectContaining({ name: 'InvalidStateError' }));
    });

    it('leaves a channel opened by one test out of the next', () => {
        new BroadcastChannel('left-open');
        expect(InMemoryBroadcastChannel.open.size).toBe(1);
    });

    it('starts each test with none open', () => {
        expect(InMemoryBroadcastChannel.open.size).toBe(0);
    });
});
