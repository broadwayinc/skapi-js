// Lists read page by page with fetchMore, two reads of the same query at once: no page is lost,
// repeated or read for ever. The server is a stub (XMLHttpRequest), no network calls.
//
//   node ./tests/paging.cjs            (SRC=<another checkout>/src to try other code)

const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), esbuild = require('esbuild');
const src = process.env.SRC || path.resolve(__dirname, '..', 'src');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skapi-paging-'));
const outfile = path.join(dir, 'n.cjs');
esbuild.buildSync({ entryPoints: [path.join(src, 'utils/network.ts')], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'error', nodePaths: [path.resolve(__dirname, '..', 'node_modules')] });

const PAGES = 5;
let delays = [], plain = false;
const sent = [];
const Stub = class {
    constructor() { this.upload = {}; this.headers = {}; }
    open(method, url) { this.url = url; }
    setRequestHeader() { }
    getResponseHeader(n) { return /content-type/i.test(n) ? 'application/json' : null; }
    getAllResponseHeaders() { return 'content-type: application/json'; }
    abort() { }
    send(body) {
        const b = JSON.parse(body || '{}');
        const p = b.startKey ? b.startKey.p : 0;
        sent.push(p);
        const answer = plain ? { record_id: 'r' } : { list: ['item' + p], startKey: p + 1 < PAGES ? { p: p + 1 } : 'end', endOfList: p + 1 >= PAGES };
        setTimeout(() => {
            this.status = 200; this.readyState = 4; this.response = this.responseText = JSON.stringify(answer);
            if (this.onreadystatechange) this.onreadystatechange();
            if (this.onload) this.onload();
        }, delays.length ? delays.shift() : 2);
    }
};
const net = require(outfile);
global.XMLHttpRequest = Stub; // the bundle puts its own Node one there
fs.rmSync(dir, { recursive: true, force: true });
const client = () => ({
    __connection: Promise.resolve({}), service: 's', owner: 'o', log() { }, requestBatchSize: 20, onBatchProcess: [], __cached_requests: {}, __startKeyHistory: {},
    __version: 'test', session: null, __public_identifier: 'x', record_public: {}, admin_public: {},
    __endpoint: async () => ({}),
});
let n = 0;
/** A query of its own per test. */
const query = () => { const id = ++n; return (c, o) => net.request.call(c, 'https://stub.test/list', { id }, { method: 'post', fetchOptions: o }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function toEnd(get, c, opts = {}) {
    const got = []; let res = null;
    for (let i = 0; i < 30; i++) {
        res = await get(c, { limit: 1, fetchMore: i > 0 }); got.push(...res.list);
        if (res.endOfList) return got;
        if (opts.pause) await wait(opts.pause);
    }
    throw new Error('never ended: ' + got.slice(0, 12).join(' '));
}
const WHOLE = Array.from({ length: PAGES }, (_, i) => 'item' + i);
const tests = {
    async 'one read gets every page once'() {
        assert.deepStrictEqual(await toEnd(query(), client()), WHOLE);
    },
    async 'two first pages asked at once share one request, and the list goes on from it'() {
        const c = client(), get = query(); sent.length = 0;
        const [a, b] = await Promise.all([get(c, { limit: 1, fetchMore: false }), get(c, { limit: 1, fetchMore: false })]);
        assert.deepStrictEqual([a.list, b.list], [['item0'], ['item0']]);
        assert.deepStrictEqual((await get(c, { limit: 1, fetchMore: true })).list, ['item1']);
    },
    async 'a request under way is shared within one instance only'() {
        const a = client(), b = client(), get = query(); sent.length = 0; delays = [40, 40, 40];
        const first = get(a, { limit: 1, fetchMore: false }); await wait(10);
        const same = get(a, { limit: 1, fetchMore: false }), other = get(b, { limit: 1, fetchMore: false });
        await Promise.all([first, same, other]); delays = [];
        assert.strictEqual(sent.length, 2, 'requests sent: ' + sent.length);
    },
    async 'a list started over is whole, however late the old one answers'() {
        for (const late of [1, 15, 40]) {
            const c = client(), get = query(); delays = [];
            await get(c, { limit: 1, fetchMore: false });
            delays = [late, 5];
            const old = get(c, { limit: 1, fetchMore: true });       // page 2 of the old list, on its way
            await wait(1);
            const got = [...(await get(c, { limit: 1, fetchMore: false })).list];
            for (let i = 0; i < 20; i++) { const r = await get(c, { limit: 1, fetchMore: true }); got.push(...r.list); if (r.endOfList) break; if (i === 0) await wait(45); }
            assert.deepStrictEqual((await old).list, ['item1']);
            assert.deepStrictEqual(got, WHOLE, 'late ' + late);
        }
    },
    async 'a list asked for again before its first page came: nobody gets a page twice'() {
        const c = client(), get = query(); delays = [5, 25];
        const a = get(c, { limit: 1, fetchMore: false }); await wait(2);
        const b = get(c, { limit: 1, fetchMore: false });
        const got = [...(await a).list, ...(await get(c, { limit: 1, fetchMore: true })).list]; await b;
        assert.deepStrictEqual(got, ['item0', 'item1']);
    },
    async 'nothing is kept for a page asked by its place, nor for a call that is no list'() {
        const c = client(), get = query(); delays = [];
        const size = () => Object.values(c.__cached_requests).reduce((n, x) => n + Object.keys(x).length, 0);
        const p = await get(c, { limit: 1, fetchMore: false }); const before = size();
        for (let i = 0; i < 6; i++) await get(c, { limit: 1, startKey: { p: 1, at: i } });
        assert.strictEqual(size(), before); assert(p.startKey);
        const lists = () => Object.values(c.__startKeyHistory).reduce((n, x) => n + Object.keys(x).length, 0), had = lists();
        plain = true; for (let i = 0; i < 20; i++) await net.request.call(c, 'https://stub.test/post', { record: i }, { method: 'post' }); plain = false;
        assert.strictEqual(lists(), had);
    },
    async 'reads that name their own place run side by side'() {
        const c = client(), get = query(); delays = [];
        const read = async (pause) => {
            const got = []; let startKey;
            for (let i = 0; i < 20; i++) {
                const r = await get(c, startKey ? { limit: 1, startKey } : { limit: 1, fetchMore: false }); got.push(...r.list);
                if (r.endOfList) return got; startKey = r.startKey; await wait(pause);
            }
        };
        for (const got of await Promise.all([read(0), read(3), read(7)])) assert.deepStrictEqual(got, WHOLE);
    },
};
(async () => {
    let bad = 0;
    for (const [name, fn] of Object.entries(tests)) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { bad++; console.log('FAIL ' + name + '\n     ' + String(e.message).split('\n').slice(0, 14).join('\n     ')); }
    }
    process.exit(bad ? 1 : 0);
})();
