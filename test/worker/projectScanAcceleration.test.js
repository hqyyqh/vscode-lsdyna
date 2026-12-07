'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const temporary = require('../support/tempDirectories').trackTempDirectories();
const { ProjectScanScheduler } = require('../../out/worker/projectScanScheduler');
const { FileParsePool } = require('../../out/worker/fileParsePool');
const { buildFileStructure } = require('../../out/core/scanner/fileIndexBuilder');
const turn = () => new Promise(r => setImmediate(r));

function host() {
    let now = 0, idle = 0, ticks = 0, trims = 0;
    const env = { available: 12 * 2 ** 30, total: 16 * 2 ** 30, cores: 8 };
    const s = new ProjectScanScheduler(() => trims++, () => now, () => ({ idle, ticks, ...env }));
    s.configure('adaptiveParsing');
    const lease = s.acquire('root.k'), job = lease.job;
    function tick(free = 0.75) { now += 500; ticks += 100; idle += 100 * free; s.tick(); }
    return { s, job, lease, env, tick, time: () => now, trims: () => trims };
}
describe('resource-aware project scan scheduling', function() {
    it('respects a process memory limit even when the runtime reports host-wide free memory', () => {
        const originalLimit = process.constrainedMemory, originalAvailable = process.availableMemory;
        try {
            process.constrainedMemory = () => 512 * 2 ** 20;
            process.availableMemory = () => 16 * 2 ** 30;
            const { availableScanMemory } = require('../../out/core/cache/entityIndexBudget');
            const sample = availableScanMemory();
            assert.equal(sample.total, 512 * 2 ** 20);
            assert.ok(sample.available < sample.total);
            process.availableMemory = undefined;
            assert.equal(availableScanMemory().available, 0);
        } finally {
            process.constrainedMemory = originalLimit;
            process.availableMemory = originalAvailable;
        }
    });
    it('uses sustained distinct file demand, waits two seconds and shares capacity across roots', async () => {
        const h = host(), release = [];
        const run = (job, file) => h.s.limit(job, file, {}, () => new Promise(r => release.push(r)));
        const tasks = Array.from({ length: 24 }, (_, i) => run(h.job, String(i)));
        const other = h.s.acquire('second.k'); tasks.push(run(other.job, 'new'));
        try {
            await turn(); assert.equal(h.s.metrics().active, 4);
            for (let i = 0; i < 3; i++) { h.job.progress = h.time(); h.tick(); }
            assert.equal(h.job.cap, 4);
            h.job.progress = h.time(); h.tick(); await turn(); assert.equal(h.job.cap, 8); assert.equal(other.job.cap, 4);
            h.job.progress = h.time(); h.tick(); h.job.progress = h.time(); h.tick(); await turn();
            assert.equal(h.job.cap, 16); assert.equal(h.s.metrics().active, 16);
            h.env.available = 512 * 2 ** 20; h.tick(); assert.equal(h.job.cap, 4);
            for (let i = 0; i < 6; i++) { h.env.available = 12 * 2 ** 30; h.job.progress = h.time(); h.tick(); }
            assert.equal(h.job.cap, 4);
        } finally { for (let i = 0; i < 30; i++) { release.splice(0).forEach(f => f()); await turn(); } await Promise.all(tasks); other.release(); h.lease.release(); }
    });
    it('does not count duplicate file subscriptions as an independent backlog; cancels queued work', async () => {
        const h = host(), token = { isCancellationRequested: false }, waiting = [];
        const aliases = process.platform === 'win32' ? ['same.k', './SAME.k'] : ['same.k', './same.k'];
        const tasks = Array.from({ length: 12 }, (_, i) =>
            h.s.limit(h.job, aliases[i % 2], token, () => new Promise(r => waiting.push(r))));
        assert.equal(h.job.files.size, 1);
        assert.equal(h.s.timer, undefined, 'A single physical file needs no resource sampling');
        const done = Promise.allSettled(tasks); await turn();
        for (let i = 0; i < 8; i++) { h.job.progress = h.time(); h.tick(); }
        assert.equal(h.job.cap, 4); token.isCancellationRequested = true; h.s.cancelQueued();
        waiting.forEach(f => f()); const r = await done; assert.equal(r.filter(x => x.status === 'rejected').length, 8); h.lease.release();
    });
    it('gates parser startup on time, remaining dense work, CPU, memory and completed worker samples', () => {
        const h = host(); h.job.active = 4; h.job.localTimes = [800, 900];
        h.job.files.set('first', 1); h.job.files.set('second', 1);
        for (let i = 0; i < 3; i++)h.job.denseStarted.add({});
        try {
            for (let i = 0; i < 9; i++) { h.job.progress = h.time(); h.tick(); } assert.equal(h.s.parserLimit(h.job, false), 0);
            h.job.progress = h.time(); h.tick(); assert.equal(h.s.parserLimit(h.job, false), 1);
            h.job.remoteTimes = [200, 250]; assert.equal(h.s.parserLimit(h.job, false), 2);
            h.job.files.delete('second'); assert.equal(h.s.parserLimit(h.job, true), 0);
            h.job.files.set('second', 1);
            h.job.denseStarted.clear(); assert.equal(h.s.parserLimit(h.job, false), 0);
            for (let i = 0; i < 4; i++)h.tick(0.05); assert.equal(h.s.parserLimit(h.job, true), 0);
            h.env.available = NaN; h.tick(); assert.equal(h.job.cap, 4);
            assert.equal(h.s.parserLimit(h.job, true), 0); assert.ok(h.trims() > 0);
        } finally { h.lease.release(); }
    });
    it('falls back on unknown CPU, low headroom, and stalled I/O', () => {
        for (const total of [8, 16]) {
            const h = host(); h.env.total = total * 2 ** 30; h.env.available = 1.9 * 2 ** 30;
            h.job.active = 4; h.job.cap = 16;
            try {
                h.tick(); assert.equal(h.job.cap, 4); assert.equal(h.s.parserLimit(h.job, true), 0);
                h.env.available = 4 * 2 ** 30; h.env.cores = 0; h.tick(); assert.equal(h.job.cap, 4);
                h.env.cores = 8; h.job.cap = 8; for (let i = 0; i < 4; i++)h.tick(); assert.equal(h.job.cap, 4);
            } finally { h.lease.release(); }
        }
    });
    it('requires fresh CPU samples after a pressure spike and honors a live downgrade', () => {
        const h = host();
        h.job.active = 4;
        for (let i = 0; i < 16; i++)h.job.files.set(String(i), 1);
        const advance = idle => { h.job.progress = h.time(); h.tick(idle); };
        try {
            for (let i = 0; i < 10; i++)advance(.8);
            assert.equal(h.job.cap, 16);
            for (let i = 0; i < 4; i++)advance(.05);
            assert.equal(h.job.cap, 4);
            for (let i = 0; i < 19; i++)advance(.8);
            assert.equal(h.job.cap, 4);
            advance(.8); assert.equal(h.job.cap, 8);
            h.s.configure('basic');
            assert.equal(h.job.cap, 4);
            assert.equal(h.s.parserLimit(h.job, true), 0);
            h.s.configure('adaptiveFiles');
            assert.equal(h.job.cap, 4);
            for (let i = 0; i < 4; i++)advance(.8);
            assert.equal(h.job.cap, 8);
            assert.equal(h.s.parserLimit(h.job, true), 0);
        } finally { h.lease.release(); }
    });
    it('parses physical files with a real auxiliary worker, keeps ranges, and reaps an interrupted worker', async function() {
        this.timeout(30000);
        const dir = temporary(path.join(os.tmpdir(), 'dynasense-scan-pool-')), file = path.join(dir, 'part.k');
        const scheduler = { mode: 'adaptiveParsing', canProbe: () => true, parserLimit: () => 1, parserFailed() { } };
        const pool = new FileParsePool(scheduler), job = { root: 'root', active: 3, localTimes: [], remoteTimes: [], denseStarted: new Set() };
        const token = { isCancellationRequested: false };
        const opts = { scanJob: job, highWaterMark: 65536, largeFileThresholdBytes: 1, cancellationToken: token };
        try {
            fs.writeFileSync(file, '*KEYWORD\r\n' + ('*NODE\r\n1,0,0,0\r\n').repeat(4000) + '*END\r\n');
            const clean = r => ({ ...r, scanStats: { ...r.scanStats, durationMs: 0 } });
            const expected = clean(await buildFileStructure(file, opts));
            const completed = [], progress = [];
            const result = await pool.structure(file, {
                ...opts, onStructureBlock: (b, closed) => { if (closed) completed.push(b); },
                onLargeFileProgress: p => progress.push({ bytes: p.scannedBytes, offsets: [...p.largeFileLineMap.offsets] })
            });
            assert.ok(progress.length > 1);
            assert.deepEqual(progress.at(-1), { bytes: fs.statSync(file).size, offsets: expected.largeFileLineMap.offsets });
            assert.deepEqual(clean(result), expected); assert.equal(completed[0], result.keywordBlocks[0]); assert.equal(pool.metrics().launches, 1);
            const retried = await pool.structure(file, {
                ...opts, flushStructure: async () => {
                    const slot = [...pool.slots][0]; if (slot && !slot.retiring) { slot.retiring = true; await slot.worker.terminate(); }
                }
            });
            assert.deepEqual(clean(retried), expected);
            await assert.rejects(pool.structure(file, { ...opts, flushStructure: () => { token.isCancellationRequested = true; } }), { name: 'CancellationError' });
        } finally { await pool.close(); }
    });
});
