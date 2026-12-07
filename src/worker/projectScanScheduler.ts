import * as os from 'node:os';
import { performance } from 'node:perf_hooks';
import { availableScanMemory } from '../core/cache/entityIndexBudget';
import { normalizeSearchPathFileKey } from '../core/project/effectiveSearchPathLookup';
const { createCancellationError } = require('../core/scanner/scannerContracts');

const GiB = 1024 ** 3;
type ScanMode = 'basic' | 'adaptiveFiles' | 'adaptiveParsing';
type Sample = { idle: number; ticks: number; cores: number; available: number; total: number };
function systemSample(): Sample {
    const cpus = os.cpus();
    let idle = 0, ticks = 0;
    for (const cpu of cpus) {
        idle += cpu.times.idle;
        ticks += Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
    }
    return { idle, ticks, cores: Math.min(cpus.length, os.availableParallelism()), ...availableScanMemory() };
}
type Task = { file: string; run: () => Promise<any>; resolve: (value: any) => void; reject: (error: any) => void; token: any };
class ProjectScanJob {
    started: number;
    progress: number;
    promoted = -Infinity;
    resumeAfter = -Infinity;
    cap = 4;
    previousDemand = 0;
    active = 0;
    files = new Map<string, number>();
    owners = 0;
    queue: Task[] = [];
    localTimes: number[] = [];
    remoteTimes: number[] = [];
    denseStarted = new Set<object>();
    constructor(now: number, readonly root = '') { this.started = this.progress = now; }
}
function median(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
export class ProjectScanScheduler {
    private jobs = new Map<string, ProjectScanJob>();
    private history: { at: number; sample: Sample }[] = [];
    private timer?: NodeJS.Timeout;
    private active = 0;
    private cooldown = -Infinity;
    private parserSafeSince = Infinity;
    private freeForParsers = 0;
    private sampleTime = -Infinity;
    private lastDecision = 'base';
    private peak = 0;
    private lastServed?: ProjectScanJob;
    mode: ScanMode = 'basic';
    constructor(private trimParsers: () => void, private now = () => performance.now(), private sample = systemSample) { }
    configure(value: unknown) {
        this.mode = value === 'adaptiveParsing' || value === 'adaptiveFiles' ? value : 'basic';
        if (this.mode !== 'adaptiveParsing') this.trimParsers();
        if (this.mode === 'basic') { this.reset(); this.cooldown = -Infinity; }
        this.watch();
    }
    acquire(root: string) {
        const key = normalizeSearchPathFileKey(root);
        const job = this.jobs.get(key) || new ProjectScanJob(this.now(), key);
        this.jobs.set(key, job); job.owners++; this.watch();
        return {
            job, release: () => {
                if (--job.owners === 0) {
                    this.jobs.delete(key);
                    if (this.lastServed === job) this.lastServed = undefined;
                }
                this.watch();
            }
        };
    }
    private reset() {
        for (const job of this.jobs.values()) { job.cap = 4; job.previousDemand = 0; }
        this.freeForParsers = 0; this.parserSafeSince = Infinity;
    }
    private watch() {
        if (this.mode === 'basic' || !this.jobs.size) {
            clearInterval(this.timer); this.timer = undefined; this.history = []; this.reset();
        } else if (!this.timer) {
            const minimum = this.mode === 'adaptiveParsing' ? 2 : 8;
            if (![...this.jobs.values()].some(job => job.files.size >= minimum)) return;
            this.tick();
            this.timer = setInterval(() => this.tick(), 500);
            this.timer.unref();
        }
    }
    tick() {
        const at = this.now();
        let s: Sample;
        try { s = this.sample(); } catch { s = undefined; }
        const prev = this.history.at(-1);
        const valid = s && [s.idle, s.ticks, s.cores, s.available, s.total].every(Number.isFinite) &&
            s.total > 0 && s.available >= 0 && s.available <= s.total && s.cores > 0 && s.ticks >= s.idle;
        const floor = valid ? Math.min(8 * GiB, Math.max(2 * GiB, s.total / 10)) : Infinity;
        const discontinuity = prev && (at - prev.at > 1000 || !valid || s.ticks <= prev.sample.ticks || s.idle < prev.sample.idle);
        if (discontinuity || !valid) this.history = [];
        if (valid) this.history.push({ at, sample: s });
        while (this.history.length > 1 && this.history[1].at <= at - 2000) this.history.shift();
        const first = this.history[0];
        const ready = first && at - first.at >= 1950 && s.ticks > first.sample.ticks;
        const idle = ready ? (s.idle - first.sample.idle) / (s.ticks - first.sample.ticks) : 0;
        this.sampleTime = at;
        if (!valid || discontinuity || s.available < floor || ready && (idle <= 0.15 || idle > 1)) {
            this.reset(); this.cooldown = at + 10000; this.lastDecision = 'resource-pressure'; this.trimParsers();
        } else {
            const spare = idle * s.cores;
            const safe = ready && idle >= 0.25 && spare >= 2 && at >= this.cooldown;
            this.freeForParsers = safe && idle >= 0.4
                ? Math.min(2, Math.floor(spare - 2), Math.floor((s.available - floor) / (0.75 * GiB))) : 0;
            this.parserSafeSince = this.freeForParsers >= 2 ? Math.min(at, this.parserSafeSince) : Infinity;
            for (const job of this.jobs.values()) {
                const demand = job.files.size;
                if (at - job.progress >= 2000) {
                    if (job.cap > 4 || job.denseStarted.size) {
                        job.cap = 4;
                        job.resumeAfter = at + 10000;
                        this.lastDecision = 'stalled';
                    }
                } else if (safe && at >= job.resumeAfter && at - job.started >= 2000 && at - job.promoted >= 1000) {
                    const sustained = Math.min(demand, job.previousDemand);
                    const next = job.cap === 4 && sustained >= 8 ? 8 : job.cap === 8 && sustained >= 16 ? 16 : job.cap;
                    if (next !== job.cap) { job.cap = next; job.promoted = at; this.lastDecision = 'queued-files'; }
                }
                job.previousDemand = demand;
            }
        }
        this.pump();
    }
    limit(job: ProjectScanJob, file: string, token: any, run: () => Promise<any>) {
        file = normalizeSearchPathFileKey(file);
        job.files.set(file, (job.files.get(file) || 0) + 1);
        if (!this.timer && this.mode !== 'basic') this.watch();
        return new Promise((resolve, reject) => { job.queue.push({ file, run, token, resolve, reject }); this.pump(); });
    }
    private forget(job: ProjectScanJob, file: string) {
        const count = job.files.get(file) - 1;
        if (count) job.files.set(file, count); else job.files.delete(file);
    }
    cancelQueued() {
        for (const job of this.jobs.values()) job.queue = job.queue.filter(task => {
            if (!task.token?.isCancellationRequested) return true;
            this.forget(job, task.file); task.reject(createCancellationError());
            return false;
        });
    }
    private pump() {
        const jobs = [...this.jobs.values()];
        const stale = this.now() - this.sampleTime > 1000;
        const cap = stale ? 4 : Math.max(4, ...jobs.map(j => j.cap));
        let i = jobs.indexOf(this.lastServed);
        for (let skipped = 0; this.active < cap && skipped < jobs.length;) {
            i = (i + 1) % jobs.length;
            const job = jobs[i];
            if (!job.queue.length || job.active >= (stale ? 4 : job.cap)) { skipped++; continue; }
            const task = job.queue.shift()!;
            if (task.token?.isCancellationRequested) {
                this.forget(job, task.file); task.reject(createCancellationError()); continue;
            }
            skipped = 0; this.lastServed = job;
            this.active++; job.active++; this.peak = Math.max(this.peak, this.active);
            Promise.resolve().then(task.run).then(task.resolve, task.reject).finally(() => {
                this.active--; job.active--; job.progress = this.now(); this.forget(job, task.file); this.pump();
            });
        }
    }
    canProbe(job: ProjectScanJob) {
        const now = this.now();
        return this.mode === 'adaptiveParsing' && job.owners > 0 && now - job.started >= 5000 &&
            now >= job.resumeAfter && now - this.sampleTime <= 1000 && now - job.progress < 2000 &&
            this.freeForParsers > 0 && job.active >= 2 && job.files.size >= 2;
    }
    parserLimit(job: ProjectScanJob, warm: boolean) {
        if (!this.canProbe(job)) return 0;
        const local = median(job.localTimes);
        if (!warm && (job.localTimes.length < 2 || local * job.denseStarted.size < 2000)) return 0;
        return this.freeForParsers >= 2 && job.denseStarted.size >= 2 && this.now() - this.parserSafeSince >= 2000 &&
            job.remoteTimes.length >= 2 && median(job.remoteTimes) < local ? 2 : 1;
    }
    metrics() {
        return {
            mode: this.mode, active: this.active, peak: this.peak, decision: this.lastDecision,
            cap: Math.max(4, ...Array.from(this.jobs.values(), j => j.cap))
        };
    }
    parserFailed() { this.cooldown = this.now() + 10000; this.freeForParsers = 0; this.trimParsers(); }
}
