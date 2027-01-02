/**
 * A small in-memory stand-in for the Admin SDK Firestore handle, enough for
 * callables that get, set, update, delete, run equality queries, batches and
 * transactions. Transactions apply writes at once (tests run one call at a
 * time). The test setup mocks `FieldValue.delete()` as `{ _delete: true }`,
 * which is honoured on update and merge. `fakeTimestamps` stands in for
 * `Timestamp` where code needs `toMillis()`.
 */

type Data = Record<string, unknown>;

type Op = '==' | '<' | '<=' | '>' | '>=' | 'array-contains' | 'in';

let autoId = 0;

function compare(a: unknown, b: unknown): number {
    if (a === b) return 0;
    return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
}

/** A filter as Firestore has it: a range only ever matches a document that has the field. */
function matches(value: unknown, op: Op, wanted: unknown): boolean {
    if (op === '==') return value === wanted;
    if (value === undefined) return false;
    if (op === 'array-contains') return Array.isArray(value) && value.includes(wanted);
    if (op === 'in') return (wanted as unknown[]).includes(value);
    const order = compare(value, wanted);
    return op === '<' ? order < 0 : op === '<=' ? order <= 0 : op === '>' ? order > 0 : order >= 0;
}

/** A value by its field path (`customFields.colour`), as queries read it. */
const at = (data: Data, path: string): unknown => path.split('.').reduce<unknown>((value, key) => (value as Data | undefined)?.[key], data);

function isDeleteSentinel(value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as { _delete?: boolean })._delete === true;
}

/** A `Timestamp` with the parts the code under test uses. */
export class FakeTimestamp {
    constructor(private readonly ms: number) {}
    static now(): FakeTimestamp {
        return new FakeTimestamp(Date.now());
    }
    static fromMillis(ms: number): FakeTimestamp {
        return new FakeTimestamp(ms);
    }
    toMillis(): number {
        return this.ms;
    }
    /** So a range filter compares times, as Firestore does. */
    valueOf(): number {
        return this.ms;
    }
}

function applyFields(target: Data, fields: Data): Data {
    const next = { ...target };
    for (const [key, value] of Object.entries(fields)) {
        if (isDeleteSentinel(value)) delete next[key];
        else next[key] = value;
    }
    return next;
}

/** An update reads `a.b` as the field `b` inside `a`, and leaves what is beside it. */
function updateFields(target: Data, fields: Data): Data {
    let next = { ...target };
    for (const [path, value] of Object.entries(fields)) {
        const [first, ...rest] = path.split('.');
        next = rest.length
            ? { ...next, [first]: updateFields((next[first] ?? {}) as Data, { [rest.join('.')]: value }) }
            : applyFields(next, { [first]: value });
    }
    return next;
}

interface Query {
    filters: Array<[string, unknown, Op]>;
    max?: number;
    skip?: number;
    order?: string;
    descending?: boolean;
    after?: unknown;
    fields?: string[];
}

export class MemoryFirestore {
    readonly store = new Map<string, Map<string, Data>>();
    /** When a document was made, by `collection/id`, for a test that needs `createTime`. */
    readonly createTimes = new Map<string, FakeTimestamp>();

    private coll(name: string): Map<string, Data> {
        if (!this.store.has(name)) this.store.set(name, new Map());
        return this.store.get(name)!;
    }

    /** Seed or read raw data in tests. */
    seed(collection: string, id: string, data: Data): void {
        this.coll(collection).set(id, { ...data });
    }

    read(collection: string, id: string): Data | undefined {
        return this.coll(collection).get(id);
    }

    all(collection: string): Array<{ id: string; data: Data }> {
        return [...this.coll(collection).entries()].map(([id, data]) => ({ id, data }));
    }

    collection(name: string) {
        const db = this;
        return {
            doc: (id?: string) => db.doc(name, id ?? `auto-${++autoId}`),
            add: async (data: Data) => {
                const ref = db.doc(name, `auto-${++autoId}`);
                await ref.set(data);
                return ref;
            },
            ...db.query(name, { filters: [] }),
        };
    }

    private query(name: string, asked: Query): any {
        const db = this;
        const and = (more: Partial<Query>) => db.query(name, { ...asked, ...more });
        const q: any = {
            where: (field: string, op: Op, value: unknown) => and({ filters: [...asked.filters, [field, value, op]] }),
            orderBy: (field: string, direction?: 'asc' | 'desc') => and({ order: field, descending: direction === 'desc' }),
            startAfter: (value: unknown) => and({ after: value }),
            limit: (n: number) => and({ max: n }),
            offset: (n: number) => and({ skip: n }),
            select: (...fields: string[]) => and({ fields }),
            /** The aggregate count: `(await q.count().get()).data().count`. */
            count: () => ({
                get: async () => {
                    const { size } = await q.get();
                    return { data: () => ({ count: size }) };
                },
            }),
            get: async () => {
                const { filters, order, descending, after, skip = 0, max = Infinity, fields } = asked;
                let rows = [...db.coll(name).entries()].filter(([, data]) => filters.every(([f, v, op]) => matches(at(data, f), op, v)));
                const turn = descending ? -1 : 1;
                if (order) rows = rows.sort(([, a], [, b]) => turn * compare(at(a, order), at(b, order)));
                if (order && after !== undefined) rows = rows.filter(([, data]) => turn * compare(at(data, order), after) > 0);
                const docs = rows.slice(skip, skip + max).map(([id]) => db.snapshot(name, id, fields));
                return { empty: docs.length === 0, size: docs.length, docs };
            },
        };
        return q;
    }

    private snapshot(name: string, id: string, fields?: string[]) {
        const stored = this.coll(name).get(id);
        const data = stored && fields ? Object.fromEntries(Object.entries(stored).filter(([key]) => fields.includes(key))) : stored;
        return { id, exists: data !== undefined, ref: this.doc(name, id), data: () => (data ? { ...data } : undefined), createTime: this.createTimes.get(`${name}/${id}`) };
    }

    doc(name: string, id: string): any {
        const db = this;
        return {
            id,
            path: `${name}/${id}`,
            _name: name,
            /** A subcollection, kept as the collection `${name}/${id}/${sub}`. */
            collection: (sub: string) => db.collection(`${name}/${id}/${sub}`),
            get: async () => db.snapshot(name, id),
            set: async (data: Data, options?: { merge?: boolean }) => {
                const existing = options?.merge ? db.coll(name).get(id) ?? {} : {};
                db.coll(name).set(id, applyFields(existing, data));
            },
            create: async (data: Data) => {
                if (db.coll(name).has(id)) throw Object.assign(new Error('already exists'), { code: 6 });
                db.coll(name).set(id, applyFields({}, data));
            },
            update: async (data: Data) => {
                const existing = db.coll(name).get(id);
                if (!existing) throw Object.assign(new Error(`No document to update: ${name}/${id}`), { code: 5 });
                db.coll(name).set(id, updateFields(existing, data));
            },
            delete: async () => {
                db.coll(name).delete(id);
            },
        };
    }

    /** A document with everything under it. */
    async recursiveDelete(ref: { path: string; delete: () => Promise<void> }): Promise<void> {
        await ref.delete();
        for (const name of [...this.store.keys()]) if (name.startsWith(`${ref.path}/`)) this.store.delete(name);
    }

    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
        const tx = {
            get: (ref: any) => ('get' in ref && !('where' in ref) ? ref.get() : ref.get()),
            set: (ref: any, data: Data, options?: { merge?: boolean }) => void ref.set(data, options),
            create: (ref: any, data: Data) => {
                if (this.coll(ref._name).has(ref.id)) throw Object.assign(new Error('already exists'), { code: 6 });
                this.coll(ref._name).set(ref.id, applyFields({}, data));
            },
            update: (ref: any, data: Data) => void ref.update(data),
            delete: (ref: any) => void ref.delete(),
        };
        return fn(tx);
    }

    batch() {
        const ops: Array<() => Promise<void>> = [];
        return {
            set: (ref: any, data: Data, options?: { merge?: boolean }) => void ops.push(() => ref.set(data, options)),
            update: (ref: any, data: Data) => void ops.push(() => ref.update(data)),
            delete: (ref: any) => void ops.push(() => ref.delete()),
            commit: async () => {
                for (const op of ops) await op();
            },
        };
    }
}
