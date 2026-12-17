// Older Darwin libuv counts only free pages; match libuv 1.52's reclaimable-page estimate.
const legacyDarwin = process.platform === 'darwin' && /^1\.(\d+)\./.test(process.versions.uv)
    && Number(process.versions.uv.split('.')[1]) < 52;
function darwinAvailableMemory(): number | undefined {
    const output: string = require('node:child_process').execFileSync('/usr/bin/vm_stat', [], {
        encoding: 'utf8', timeout: 1000, maxBuffer: 65536, env: { ...process.env, LC_ALL: 'C' },
    });
    const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
    const counts = ['free', 'inactive', 'purgeable'].map(name =>
        Number(new RegExp(`^Pages ${name}:\\s+(\\d+)\\.\\s*$`, 'm').exec(output)?.[1]));
    if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || counts.some(n => !Number.isSafeInteger(n) || n < 0)) return undefined;
    const bytes = counts.reduce((sum, n) => sum + n, 0) * pageSize;
    return Number.isSafeInteger(bytes) ? bytes : undefined;
}

// Periodic worker sampling must not spawn vm_stat. Free pages are a conservative
// estimate on older Darwin runtimes; the one-time cache budget retains its original probe.
export function availableScanMemory() {
    const os = require('node:os');
    const available = !legacyDarwin && typeof process.availableMemory === 'function'
        ? process.availableMemory() : os.freemem();
    const constrained = process.constrainedMemory?.();
    const total = Math.min(os.totalmem(), constrained || Infinity);
    // A runtime that only reports host-wide free pages cannot promise container headroom.
    const remaining = constrained > 0
        ? (typeof process.availableMemory === 'function' ? Math.max(0, constrained - process.memoryUsage.rss()) : 0)
        : total;
    return { available: Math.min(available, os.freemem(), remaining), total };
}

/** One managed budget shared by host caches, result pages and the query worker. */
export function entityIndexBudget(memoryMiB: unknown = 'auto', diskMiB: unknown = 4096,
    memory: { available: () => unknown; free: () => unknown; total: () => unknown; availableSource?: string } = {
        available: () => legacyDarwin ? darwinAvailableMemory()
            : typeof process.availableMemory === 'function' ? process.availableMemory() : undefined,
        availableSource: legacyDarwin ? 'macOS vm_stat' : 'process.availableMemory',
        free: () => require('node:os').freemem(), total: () => require('node:os').totalmem() }) {
    const bounded = (value: unknown, fallback: number, min: number, max: number) =>
        typeof value === 'number' && Number.isFinite(value)
            ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
    const parsedMemory = typeof memoryMiB === 'string' && /^\s*\d+\s*$/.test(memoryMiB) ? Number(memoryMiB) : memoryMiB;
    const manual = typeof parsedMemory === 'number' && Number.isFinite(parsedMemory);
    const read = (fn: () => unknown) => { try {
        const value = fn();
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    } catch { return undefined; } };
    const available = manual ? undefined : read(memory.available);
    const availableBytes = manual ? undefined : available ?? read(memory.free);
    const totalBytes = manual ? undefined : read(memory.total);
    const calculatedBytes = manual ? bounded(parsedMemory, 512, 128, 4096) * 1024 ** 2
        : Math.floor(Math.min((availableBytes ?? 0) / 10, (totalBytes ?? 0) / 20, 2 * 1024 ** 3) / 1024 ** 2) * 1024 ** 2;
    const blocked = calculatedBytes < 128 * 1024 ** 2;
    const memoryBytes = blocked ? 0 : calculatedBytes;
    return Object.freeze({
        mode: manual ? 'manual' : 'auto', blocked, calculatedBytes, availableBytes, totalBytes,
        memorySource: manual ? 'manual' : available !== undefined ? memory.availableSource ?? 'process.availableMemory' : 'os.freemem',
        memoryBytes,
        hostBytes: memoryBytes * 24 / 64,
        liveBytes: memoryBytes * 7 / 64,
        resultBytes: memoryBytes / 64,
        workerBytes: memoryBytes / 2,
        diskBytes: bounded(diskMiB, 4096, 128, 65536) * 1024 ** 2,
    });
}
