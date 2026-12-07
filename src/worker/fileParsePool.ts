import { Worker, MessageChannel } from 'node:worker_threads';
import { open } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { ProjectScanScheduler } from './projectScanScheduler';
import { normalizeSearchPathFileKey } from '../core/project/effectiveSearchPathLookup';
const { throwIfCancellationRequested } = require('../core/scanner/scannerContracts');
const { buildFileStructure } = require('../core/scanner/fileIndexBuilder');

type Slot = { worker: Worker; busy: boolean; retiring: boolean; timer?: NodeJS.Timeout; fail?: (e: Error) => void };
class ParserExited extends Error { }
export class FileParsePool {
    private slots = new Set<Slot>();
    private closing = new Set<Promise<number>>();
    private launches = 0;
    private firstLaunch = -Infinity;
    constructor(private scheduler: ProjectScanScheduler) { }
    private retire(slot: Slot) {
        clearTimeout(slot.timer);
        slot.retiring = true;
        if (slot.busy || !this.slots.delete(slot)) return;
        const pending = slot.worker.terminate();
        this.closing.add(pending); pending.finally(() => this.closing.delete(pending)).catch(() => { });
    }
    trim() { for (const slot of this.slots) this.retire(slot); }
    async close() { this.trim(); await Promise.allSettled([...this.closing]); }
    metrics() { return { workers: this.slots.size, terminating: this.closing.size, launches: this.launches }; }
    private slot(limit: number) {
        if (!limit) return;
        if ([...this.slots].filter(s => s.busy).length >= limit) return;
        const idle = [...this.slots].find(slot => !slot.busy && !slot.retiring);
        if (idle) return idle;
        if (this.slots.size + this.closing.size >= limit) return;
        if (this.slots.size && performance.now() - this.firstLaunch < 2000) return;
        const worker = new Worker(require.resolve('./fileParseWorker'), { execArgv: [] });
        const slot: Slot = { worker, busy: false, retiring: false };
        if (!this.slots.size) this.firstLaunch = performance.now();
        this.slots.add(slot); this.launches++;
        const dead = (error: Error) => {
            slot.retiring = true; this.slots.delete(slot); clearTimeout(slot.timer);
            slot.fail?.(new ParserExited(error.message));
        };
        worker.on('error', dead); worker.once('exit', code => dead(new Error('Parser exited: ' + code)));
        return slot;
    }
    async structure(file: string, options: any) {
        const job = options.scanJob;
        if (this.scheduler.mode !== 'adaptiveParsing' || !job || normalizeSearchPathFileKey(file) === job.root ||
            options.singleFileOnly || options.includeGraphOnly || job.active < 2) return buildFileStructure(file, options);
        const started = performance.now();
        const candidate = {};
        const dense = (chunk: Buffer) => (chunk.toString('latin1').match(/^[ \t]*\*/gm) || []).length >= 32;
        const local = async (prefix?: Buffer) => {
            const result = await buildFileStructure(file, {
                ...options, prefix, onFirstChunk: chunk => {
                    if (dense(chunk)) job.denseStarted.add(candidate);
                }
            });
            if (job.denseStarted.has(candidate)) this.record(job.localTimes, started);
            return result;
        };
        try {
            if (!this.scheduler.canProbe(job)) return await local();
            const handle = await open(file, 'r');
            let prefix: Buffer;
            try {
                const buffer = Buffer.allocUnsafe(65536);
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
                prefix = buffer.subarray(0, bytesRead);
            } finally { await handle.close(); }
            throwIfCancellationRequested(options.cancellationToken);
            if (!dense(prefix)) return await buildFileStructure(file, { ...options, prefix });
            job.denseStarted.add(candidate);
            const warm = [...this.slots].some(s => !s.retiring && !s.busy);
            let slot: Slot;
            try { slot = this.slot(this.scheduler.parserLimit(job, warm)); }
            catch { this.scheduler.parserFailed(); }
            if (!slot) return await local(prefix);
            clearTimeout(slot.timer);
            slot.busy = true;
            try {
                const result = await this.request(slot, file, options, prefix);
                this.record(job.remoteTimes, started);
                return result;
            } catch (error) {
                throwIfCancellationRequested(options.cancellationToken);
                if (!(error instanceof ParserExited)) throw error;
                this.scheduler.parserFailed();
                return await local(prefix);
            } finally {
                slot.busy = false;
                if (slot.retiring) this.retire(slot);
                else {
                    slot.timer = setTimeout(() => this.retire(slot), 15000);
                    slot.timer.unref();
                }
            }
        } finally { job.denseStarted.delete(candidate); }
    }
    private record(times: number[], started: number) {
        times.push(performance.now() - started);
        if (times.length > 9) times.shift();
    }
    private request(slot: Slot, file: string, options: any, prefix: Buffer) {
        const { port1, port2 } = new MessageChannel();
        const flag = new Int32Array(new SharedArrayBuffer(4));
        const timer = setInterval(() => { if (options.cancellationToken?.isCancellationRequested) Atomics.store(flag, 0, 1); }, 25);
        const closed: any[] = [];
        const offsets: number[] = [];
        const wire = {};
        for (const k of ['highWaterMark', 'deferDisplayIdentity', 'maxStructureBytes', 'largeFileThresholdBytes', 'maxDefinitionBlockBytes', 'maxReferenceBlockBytes'])
            if (options[k] !== undefined) wire[k] = options[k];
        return new Promise((resolve, reject) => {
            let settled = false;
            function finish(error?, result?) {
                if (settled) return;
                settled = true; clearInterval(timer); port1.close(); slot.fail = undefined;
                if (error) reject(error); else resolve(result);
            }
            slot.fail = finish;
            port1.on('message', async msg => {
                if (settled) return;
                try {
                    throwIfCancellationRequested(options.cancellationToken);
                    if (msg.batch) {
                        options.scanJob.progress = performance.now();
                        for (const row of msg.batch) {
                            if (row.entries) options.onIncludePending?.(file, row.entries);
                            else if (row.progress) {
                                for (const offset of row.offsets) offsets.push(offset);
                                options.onLargeFileProgress?.({
                                    ...row.progress, keywordBlocks: closed,
                                    largeFileLineMap: { ...row.map, offsets }
                                });
                            } else {
                                options.onStructureBlock?.(row.block, row.complete);
                                if (row.complete) closed.push(row.block);
                            }
                        }
                        await options.flushStructure?.();
                        port1.postMessage(true);
                    } else if (msg.error) finish(Object.assign(new Error(msg.error.message), { name: msg.error.name }));
                    else {
                        const r = msg.result;
                        if (closed.length !== msg.blockCount) throw new ParserExited('Incomplete parser block stream');
                        r.keywordBlocks = closed;
                        finish(null, r);
                    }
                } catch (e) {
                    // The child may be awaiting an acknowledgement. Retire it before reusing a slot.
                    slot.retiring = true; finish(e);
                }
            });
            try { slot.worker.postMessage({ file, options: wire, prefix, signal: flag.buffer, port: port2 }, [port2]); }
            catch (e) { port2.close(); slot.retiring = true; finish(new ParserExited(e.message)); }
        });
    }
}
