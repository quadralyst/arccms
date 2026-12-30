/**
 * An in-memory Firestore kept by full path, for code that works with subcollections: `parent`,
 * collection groups, ranges, sorting, cursors, and transactions that hold Firestore's rules
 * (every read before the first write, all writes or none, one at a time).
 */
type Data = Record<string, unknown>;

export class PathTimestamp {
  constructor(public ms: number) {}
  toDate() { return new Date(this.ms); }
  toMillis() { return this.ms; }
  valueOf() { return this.ms; }
  static fromDate(d: Date) { return new PathTimestamp(d.getTime()); }
  static fromMillis(ms: number) { return new PathTimestamp(ms); }
  static now() { return new PathTimestamp(Date.now()); }
}

export const DELETE = { op: 'delete' };
export const increment = (inc: number) => ({ inc });

export function pathFirestore() {
  const store = new Map<string, Data>();
  let added = 0;
  const applied = (path: string, data: Data, merge: boolean): Data => {
    const next: Data = merge ? { ...(store.get(path) ?? {}) } : {};
    for (const [k, v] of Object.entries(data)) {
      if (v === DELETE) delete next[k];
      else if (v === undefined) throw new Error(`undefined in ${path}.${k}`);
      else if (v && typeof v === 'object' && 'inc' in v) next[k] = Number(next[k] ?? 0) + Number((v as { inc: number }).inc);
      else next[k] = v;
    }
    return next;
  };
  const write = (path: string, data: Data, merge: boolean) => void store.set(path, applied(path, data, merge));
  const create = (path: string, data: Data) => {
    if (store.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
    write(path, data, false);
  };
  const idOf = (path: string) => path.split('/').pop()!;
  const above = (path: string) => path.split('/').slice(0, -1).join('/');

  const snapshot = (path: string): any => {
    const data = store.get(path);
    return { exists: data !== undefined, id: idOf(path), ref: doc(path), data: () => (data ? { ...data } : undefined) };
  };
  const doc = (path: string): any => ({
    id: idOf(path), path,
    get parent() { return collection(above(path)); },
    get: async () => snapshot(path),
    set: async (data: Data, o?: { merge?: boolean }) => write(path, data, !!o?.merge),
    update: async (data: Data) => write(path, data, true),
    create: async (data: Data) => create(path, data),
    delete: async () => void store.delete(path),
    collection: (name: string) => collection(`${path}/${name}`),
  });

  const field = (data: Data, name: string) => name.split('.').reduce<any>((v, k) => v?.[k], data);
  const holds = (value: any, op: string, wanted: any) => {
    if (value === undefined) return false;
    if (op === '==') return value === wanted;
    const [a, b] = [value?.valueOf(), wanted?.valueOf()];
    return op === '<=' ? a <= b : op === '<' ? a < b : op === '>=' ? a >= b : a > b;
  };
  interface Asked { filters: [string, string, unknown][]; order?: [string, number]; max: number; after?: string }
  const query = (has: (path: string) => boolean, asked: Asked): any => ({
    where: (name: string, op: string, value: unknown) => query(has, { ...asked, filters: [...asked.filters, [name, op, value]] }),
    orderBy: (name: string, way = 'asc') => query(has, { ...asked, order: [name, way === 'desc' ? -1 : 1] }),
    limit: (max: number) => query(has, { ...asked, max }),
    startAfter: (snap: { ref: { path: string } }) => query(has, { ...asked, after: snap.ref.path }),
    get: async () => {
      let paths = [...store.keys()].filter((p) => has(p) && asked.filters.every(([f, op, v]) => holds(field(store.get(p)!, f), op, v)));
      if (asked.order) {
        const [name, way] = asked.order;
        paths = paths.filter((p) => field(store.get(p)!, name) !== undefined).sort((a, b) => way * (field(store.get(a)!, name) - field(store.get(b)!, name)));
      }
      if (asked.after) paths = paths.slice(paths.indexOf(asked.after) + 1);
      const docs = paths.slice(0, asked.max).map(snapshot);
      return { docs, empty: !docs.length, size: docs.length };
    },
  });
  const collection = (path: string): any => ({
    id: idOf(path), path,
    get parent() { return path.includes('/') ? doc(above(path)) : null; },
    ...query((p) => above(p) === path, { filters: [], max: Infinity }),
    doc: (id = `auto${++added}`) => doc(`${path}/${id}`),
    add: async (data: Data) => { const ref = doc(`${path}/auto${++added}`); write(ref.path, data, false); return ref; },
  });

  let turn: Promise<unknown> = Promise.resolve();
  const runTransaction = <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
    const mine = turn.then(async () => {
      const writes: (() => void)[] = [];
      const result = await fn({
        get: async (ref: any) => {
          if (writes.length) throw new Error('Firestore transactions require all reads to be executed before all writes.');
          return ref.get();
        },
        set: (ref: any, data: Data, o?: { merge?: boolean }) => void writes.push(() => write(ref.path, data, !!o?.merge)),
        update: (ref: any, data: Data) => void writes.push(() => write(ref.path, data, true)),
        create: (ref: any, data: Data) => void writes.push(() => create(ref.path, data)),
        delete: (ref: any) => void writes.push(() => store.delete(ref.path)),
      });
      for (const run of writes) run();
      return result;
    });
    turn = mine.catch(() => undefined);
    return mine;
  };

  const db = {
    collection, doc, runTransaction,
    collectionGroup: (name: string) => query((p) => p.split('/').slice(-2)[0] === name, { filters: [], max: Infinity }),
    getAll: async (...refs: any[]) => refs.map((ref) => snapshot(ref.path)),
    batch: () => {
      const writes: (() => void)[] = [];
      return {
        set: (ref: any, data: Data, o?: { merge?: boolean }) => void writes.push(() => write(ref.path, data, !!o?.merge)),
        commit: async () => writes.forEach((run) => run()),
      };
    },
  };
  return { store, db };
}
