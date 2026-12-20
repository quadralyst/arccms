/**
 * MemoryFirestore whose transactions really race: every read lets the other calls run, writes
 * wait for the commit, and a transaction whose reads changed meanwhile starts again, as
 * Firestore does it. Reading after a write throws, also as Firestore does.
 */
import { MemoryFirestore } from './memoryFirestore.js';

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, Math.random() * 3));

export class RacingFirestore extends MemoryFirestore {
    /** Transactions that had to start again, so a test can show there was a race at all. */
    restarts = 0;

    override async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
        for (let tries = 0; tries < 200; tries++) {
            const reads: Array<() => boolean> = [];
            const writes: Array<() => unknown> = [];
            const tx = {
                get: async (ref: any) => {
                    if (writes.length) throw new Error('Firestore transactions require all reads to be executed before all writes.');
                    await turn();
                    const snap = await ref.get();
                    const docs: any[] = 'docs' in snap ? snap.docs : [snap];
                    for (const doc of docs) {
                        const was = this.read(doc.ref._name, doc.id);
                        reads.push(() => this.read(doc.ref._name, doc.id) === was);
                    }
                    await turn();
                    return snap;
                },
                set: (ref: any, data: any, options?: any) => void writes.push(() => ref.set(data, options)),
                create: (ref: any, data: any) => void writes.push(() => {
                    if (this.read(ref._name, ref.id)) throw Object.assign(new Error('already exists'), { code: 6 });
                    return ref.set(data);
                }),
                update: (ref: any, data: any) => void writes.push(() => {
                    if (!this.read(ref._name, ref.id)) throw Object.assign(new Error(`No document to update: ${ref.path}`), { code: 5 });
                    return ref.update(data);
                }),
                delete: (ref: any) => void writes.push(() => ref.delete()),
            };
            const result = await fn(tx);
            if (reads.every((same) => same())) {
                // One step: nothing else runs between these writes.
                writes.forEach((write) => write());
                return result;
            }
            this.restarts++;
        }
        throw new Error('too much contention');
    }
}
