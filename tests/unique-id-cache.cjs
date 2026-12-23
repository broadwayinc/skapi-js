// The unique_id -> record_id cache (src/utils/unique_ids.ts): the same answers as walking the whole
// cache gave, at any size, within a part of the free memory. No network calls.
//
//   node ./tests/unique-id-cache.cjs

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const esbuild = require('esbuild');

const repoRoot = path.resolve(__dirname, '..');
const MB = 1024 * 1024;

function load() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skapi-unique-ids-'));
    const outfile = path.join(dir, 'ids.cjs');
    esbuild.buildSync({ entryPoints: [path.join(repoRoot, 'src/utils/unique_ids.ts')], bundle: true, platform: 'node', format: 'cjs', outfile });
    try { return require(outfile); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const c = load();
const S = 'service/owner';
const host = () => ({ __my_unique_ids: {} });
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
/** Runs fn with a runtime that says this much memory is free. */
function withFree(bytes, fn) {
    const real = process.availableMemory;
    process.availableMemory = () => bytes;
    try { return fn(); } finally { process.availableMemory = real; }
}

test('gives the answers of the walk it replaces', () => {
    const walk = (bucket, record_id, keep) => {
        let dropped = false;
        for (const uid of Object.keys(bucket || {})) if (bucket[uid] === record_id && uid !== keep) { delete bucket[uid]; dropped = true; }
        return dropped;
    };
    let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const h = host(); const old = {};
    for (let i = 0; i < 60000; i++) {
        const scope = 's' + rnd(3); const uid = 'u' + rnd(40); const rid = 'r' + rnd(25); const what = rnd(10);
        old[scope] = old[scope] || {};
        if (what < 5) { c.setCachedUniqueId(h, scope, uid, rid); old[scope][uid] = rid; }
        else if (what < 8) { const keep = rnd(2) ? uid : undefined; assert.strictEqual(c.dropCachedIdsOf(h, scope, rid, keep), walk(old[scope], rid, keep)); }
        else if (what === 8) { c.deleteCachedUniqueId(h, scope, uid); delete old[scope][uid]; }
        // what the MCP server does: takes entries out, or replaces the bucket
        else if (rnd(20)) { if (h.__my_unique_ids[scope]) delete h.__my_unique_ids[scope][uid]; delete old[scope][uid]; }
        else { h.__my_unique_ids[scope] = {}; old[scope] = {}; }
        assert.strictEqual(c.getCachedUniqueId(h, scope, uid), old[scope][uid]);
    }
    for (const scope of Object.keys(old)) assert.deepStrictEqual({ ...(h.__my_unique_ids[scope] || {}) }, old[scope]);
});

test('uses a bucket restored from sessionStorage', () => {
    const h = { __my_unique_ids: { [S]: { a: 'r1', b: 'r1', c: 'r2', bad: 5 } } };
    assert.strictEqual(c.dropCachedIdsOf(h, S, 'r1', 'b'), true);
    assert.deepStrictEqual(h.__my_unique_ids[S], { b: 'r1', c: 'r2', bad: 5 });
    assert.strictEqual(c.dropCachedIdsOf(h, 'other', 'r1'), false);
    assert.strictEqual(c.dropCachedIdsOf(h, S, undefined), false);
});

test('100 records take no longer with 200,000 ids cached', () => withFree(1e12, () => {
    const h = host();
    for (let i = 0; i < 200000; i++) c.setCachedUniqueId(h, S, 'src::folder/file ' + i, 'record' + i);
    const t = Date.now();
    for (let i = 0; i < 100; i++) { c.dropCachedIdsOf(h, S, 'new' + i, 'n' + i); c.setCachedUniqueId(h, S, 'n' + i, 'new' + i); }
    const ms = Date.now() - t;
    assert.ok(ms < 100, `took ${ms} ms`);
}));

test('stays within its part of the free memory, and drops the oldest', () => withFree(100 * MB, () => {
    const h = host(); const n = 50000;
    for (let i = 0; i < n; i++) c.setCachedUniqueId(h, S, 'src::folder/file ' + i, 'record' + i);
    const left = Object.keys(h.__my_unique_ids[S]);
    assert.ok(left.length > 1500 && left.length < 5000, `${left.length} ids are cached`);
    assert.strictEqual(left[left.length - 1], 'src::folder/file ' + (n - 1));
    assert.strictEqual(c.getCachedUniqueId(h, S, 'src::folder/file 0'), undefined);
    assert.ok(c.dropCachedIdsOf(h, S, 'record' + (n - 1)));
}));

test('a project not written to for long goes first', () => withFree(100 * MB, () => {
    const h = host();
    c.setCachedUniqueId(h, 'old', 'a', 'r');
    for (let i = 0; i < 6000; i++) c.setCachedUniqueId(h, S, 'src::folder/file ' + i, 'record' + i);
    assert.strictEqual(h.__my_unique_ids.old, undefined);
    assert.ok(h.__my_unique_ids[S]);
}));

test('takes less when memory runs out, and never nothing', () => {
    const h = host();
    withFree(1e12, () => { for (let i = 0; i < 20000; i++) c.setCachedUniqueId(h, S, 'file ' + i, 'record' + i); });
    assert.strictEqual(Object.keys(h.__my_unique_ids[S]).length, 20000);
    withFree(0, () => { for (let i = 0; i < 1000; i++) c.setCachedUniqueId(h, S, 'more ' + i, 'more' + i); });
    const left = Object.keys(h.__my_unique_ids[S]).length;
    assert.ok(left > 300 && left < 2000, `${left} ids are cached`);
});

test('memory is estimated in every runtime', () => {
    assert.ok(c.availableMemory() > 10 * MB);
    const run = (globals) => {
        const keep = {};
        for (const k of ['process', 'performance', 'navigator']) { keep[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: globals[k], configurable: true, writable: true }); }
        try { return c.availableMemory(); } finally { for (const k in keep) if (keep[k]) Object.defineProperty(globalThis, k, keep[k]); else delete globalThis[k]; }
    };
    assert.strictEqual(run({}), 512 * MB);                                                                       // Safari, Firefox
    assert.strictEqual(run({ navigator: { deviceMemory: 2 } }), 512 * MB);                                       // a phone with 2 GB
    assert.strictEqual(run({ navigator: { deviceMemory: 8 }, performance: { memory: { jsHeapSizeLimit: 900 * MB, usedJSHeapSize: 800 * MB } } }), 100 * MB);   // Chrome, page nearly full
    assert.strictEqual(run({ process: { versions: { node: '18' } } }), 512 * MB);                                // Node that does not tell
});

(async () => {
    let failed = 0;
    for (const [name, fn] of tests) {
        const t = Date.now();
        try { await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)`); }
        catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.message}`); }
    }
    if (failed) process.exit(1);
})();
