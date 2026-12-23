/**
 * The unique_id -> record_id cache (`__my_unique_ids`, one plain object per service/owner).
 *
 * It used to gain an entry for every record with a unique_id and lose none, and dropping the
 * ids a record had before meant walking all of it, for every record posted or deleted. In a
 * process that posts for days (a server importing files) 100 records took 16 seconds of pure
 * walking once 100,000 ids were cached, and nothing else ran meanwhile.
 *
 *   - An index by record_id finds a record's ids at once, whatever the size of the cache.
 *   - The cache takes a small part of the memory that is free (memoryBudget). When it has
 *     grown past that, the ids cached longest ago go. Dropping an entry is always safe: an id
 *     with no entry goes to the backend to resolve.
 *
 * The buckets stay plain objects that others may read, delete from or replace (the MCP server
 * does). The index is only a hint, checked against the bucket, and made anew when the bucket
 * is another object than the one it was made from.
 */

type Bucket = { [unique_id: string]: string };

/** What the cache needs to remember about one bucket. */
type ScopeIndex = {
    of: Bucket;
    /** record_id -> its cached unique_id, or several. */
    ids: Map<string, string | Set<string>>;
    /** Estimated bytes of the bucket and this index. */
    bytes: number;
};

export type UniqueIdIndex = { scopes: Map<string, ScopeIndex>; budget: number; writes: number };

type Host = { __my_unique_ids: { [scope: string]: Bucket }; __uniqueIdIndex?: UniqueIdIndex };

const MB = 1024 * 1024;
/** The part of the free memory the cache may take. */
const MEMORY_PART = 0.01;
/** Free memory assumed where the runtime does not tell (Safari, Firefox, React Native). */
const ASSUMED_FREE = 512 * MB;
/** Enough for a page's own records even when memory is nearly gone. */
const LEAST_BUDGET = MB / 4;
/** The free memory is looked at again after this many new ids. */
const WRITES_PER_CHECK = 1000;
/** How much of the budget is kept when ids are dropped, so that it is not done for every new one. */
const KEEP = 0.75;
/** Two hash table entries, their strings' headers and the index entry, beside the letters. */
const ENTRY_BYTES = 200;

const entryBytes = (unique_id: string, record_id: string) => ENTRY_BYTES + 2 * (unique_id.length + record_id.length);

/** An estimate of the memory this program can still take, in bytes. */
export function availableMemory(): number {
    const g: any = globalThis;
    const found: number[] = [];
    const add = (n: any) => { if (typeof n === 'number' && isFinite(n) && n >= 0) found.push(n); };

    try {
        // Chrome and its relatives: the limit of this page's heap, and what is taken of it.
        const heap = g.performance?.memory;
        if (heap) add(heap.jsHeapSizeLimit - heap.usedJSHeapSize);
    } catch (e) { /* not told */ }

    try {
        // The device's memory in GB, rounded and at most 8. A page gets a part of it.
        const gb = g.navigator?.deviceMemory;
        if (typeof gb === 'number') add(gb * 1024 * MB / 4);
    } catch (e) { /* not told */ }

    try {
        const p = g.process;
        if (p?.versions?.node) {
            // Free on the machine or in the container, and free in the heap, which is smaller.
            add(p.availableMemory?.());
            const heap = p.getBuiltinModule?.('v8')?.getHeapStatistics?.();
            if (heap) add(heap.heap_size_limit - heap.used_heap_size);
        }
    } catch (e) { /* not told */ }

    return found.length ? Math.min(...found) : ASSUMED_FREE;
}

export const memoryBudget = () => Math.max(LEAST_BUDGET, availableMemory() * MEMORY_PART);

function stateOf(host: Host): UniqueIdIndex {
    return host.__uniqueIdIndex || (host.__uniqueIdIndex = { scopes: new Map(), budget: memoryBudget(), writes: 0 });
}

function link(index: ScopeIndex, unique_id: string, record_id: string) {
    const has = index.ids.get(record_id);
    if (has === undefined) index.ids.set(record_id, unique_id);
    else if (typeof has === 'string') { if (has !== unique_id) index.ids.set(record_id, new Set([has, unique_id])); }
    else has.add(unique_id);
}

function unlink(index: ScopeIndex, unique_id: string, record_id: string) {
    const has = index.ids.get(record_id);
    if (has === unique_id) index.ids.delete(record_id);
    else if (has && typeof has !== 'string') {
        has.delete(unique_id);
        if (!has.size) index.ids.delete(record_id);
    }
}

/** The index of a scope's bucket; made from the bucket the first time, and when it was replaced. */
function indexOf(host: Host, scope: string): ScopeIndex | null {
    const bucket = host.__my_unique_ids[scope];
    if (!bucket) return null;
    const { scopes } = stateOf(host);
    let index = scopes.get(scope);
    if (!index || index.of !== bucket) {
        index = { of: bucket, ids: new Map(), bytes: 0 };
        for (const unique_id of Object.keys(bucket)) {
            const record_id = bucket[unique_id];
            if (typeof record_id !== 'string') continue;
            link(index, unique_id, record_id);
            index.bytes += entryBytes(unique_id, record_id);
        }
        scopes.set(scope, index);
    }
    return index;
}

export function getCachedUniqueId(host: Host, scope: string, unique_id: string): string | undefined {
    const bucket = host.__my_unique_ids[scope];
    return bucket ? bucket[unique_id] : undefined;
}

export function deleteCachedUniqueId(host: Host, scope: string, unique_id: string): void {
    const index = indexOf(host, scope);
    if (!index) return;
    const record_id = index.of[unique_id];
    if (typeof record_id !== 'string') return;
    delete index.of[unique_id];
    unlink(index, unique_id, record_id);
    index.bytes -= entryBytes(unique_id, record_id);
}

export function setCachedUniqueId(host: Host, scope: string, unique_id: string, record_id: string): void {
    if (!host.__my_unique_ids[scope]) host.__my_unique_ids[scope] = {};
    // Taken out first: an id written again is the newest, and goes last when memory is short.
    deleteCachedUniqueId(host, scope, unique_id);
    const state = stateOf(host);
    const index = indexOf(host, scope)!;
    index.of[unique_id] = record_id;
    link(index, unique_id, record_id);
    index.bytes += entryBytes(unique_id, record_id);
    // The scope written last is the last to be dropped.
    state.scopes.delete(scope);
    state.scopes.set(scope, index);

    if (++state.writes >= WRITES_PER_CHECK) {
        state.writes = 0;
        state.budget = memoryBudget();
    }
    let total = 0;
    state.scopes.forEach((i) => { total += i.bytes; });
    if (total > state.budget) shrink(host, state, total);
}

/**
 * Drops every cached unique_id of `record_id`, except `keep` (its present one, when it has one).
 * After a record's unique_id changed, or the record was deleted, the old id would still resolve
 * to it. Returns whether anything was dropped.
 */
export function dropCachedIdsOf(host: Host, scope: string, record_id: string, keep?: string): boolean {
    const index = record_id ? indexOf(host, scope) : null;
    const has = index?.ids.get(record_id);
    if (!has) return false;
    let dropped = false;
    for (const unique_id of typeof has === 'string' ? [has] : Array.from(has)) {
        if (unique_id === keep) continue;
        if (index!.of[unique_id] === record_id) {
            deleteCachedUniqueId(host, scope, unique_id);
            dropped = true;
        }
        // Someone else took it out of the bucket, or gave it to another record.
        else unlink(index!, unique_id, record_id);
    }
    return dropped;
}

/** Drops the oldest ids, whole scopes first, until the cache is well within its budget. */
function shrink(host: Host, state: UniqueIdIndex, total: number): void {
    const most = state.budget * KEEP;
    for (const scope of Array.from(state.scopes.keys())) {
        // Counted anew: entries may have been taken out of the bucket directly.
        const known = state.scopes.get(scope)!;
        state.scopes.delete(scope);
        const index = indexOf(host, scope);
        if (index) { state.scopes.delete(scope); state.scopes.set(scope, index); }
        total += (index ? index.bytes : 0) - known.bytes;
    }
    const scopes = Array.from(state.scopes.keys());
    for (let i = 0; i < scopes.length && total > most; i++) {
        const index = state.scopes.get(scopes[i])!;
        if (i < scopes.length - 1) {
            delete host.__my_unique_ids[scopes[i]];
            state.scopes.delete(scopes[i]);
            total -= index.bytes;
            continue;
        }
        // Copied and not emptied key by key: an object that lost most of its keys stays large and slow.
        const kept: Bucket = {};
        for (const unique_id of Object.keys(index.of)) {
            const record_id = index.of[unique_id];
            if (total > most && typeof record_id === 'string') total -= entryBytes(unique_id, record_id);
            else kept[unique_id] = record_id;
        }
        host.__my_unique_ids[scopes[i]] = kept;
        state.scopes.delete(scopes[i]);
        indexOf(host, scopes[i]);
    }
}

/** Too large to be worth keeping in sessionStorage, which holds about 5 million characters in all. */
export const tooLargeToPersist = (host: Host, scope: string) => (indexOf(host, scope)?.bytes || 0) > 4 * MB;
