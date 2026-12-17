const path = require('path');
const { findAffectedProjectRoots } = require('../../core/incremental/fileInvalidation');

/**
 * Creates an invalidation trigger that flushes caches mapping to modified files.
 *
 * @param {Object} params - Options.
 * @param {Object} params.indexClient - Index client handle.
 * @param {function} [params.findAffectedRoots] - Roots mapping function.
 * @returns {function(string|import('vscode').Uri): Promise<unknown[]>|void} Invalidation callback; failures remain observable by its caller.
 */
type ManifestDrivenInvalidatorOptions = {
    indexClient?: any;
    findAffectedRoots?: (changedFilePath: string, manifestEntries: any[]) => string[];
};

export function createManifestDrivenInvalidator({ indexClient, findAffectedRoots = findAffectedProjectRoots }: ManifestDrivenInvalidatorOptions = {}) {
    if (!indexClient || typeof indexClient.invalidate !== 'function' || typeof indexClient.getManifestEntries !== 'function') {
        throw new TypeError('createManifestDrivenInvalidator requires indexClient.invalidate and indexClient.getManifestEntries');
    }
    if (typeof findAffectedRoots !== 'function') {
        throw new TypeError('createManifestDrivenInvalidator requires a findAffectedRoots function');
    }

    return function invalidateChangedFile(fileUriOrPath) {
        const changedFilePath = typeof fileUriOrPath === 'string'
            ? fileUriOrPath
            : fileUriOrPath && fileUriOrPath.fsPath;
        if (!changedFilePath) return;

        const affectedRoots = findAffectedRoots(changedFilePath, indexClient.getManifestEntries());
        return Promise.all(affectedRoots.map(async rootFile => indexClient.invalidate(rootFile)));
    };
}

/**
 * Creates a debounced invalidation trigger that groups file modifications into batched updates.
 *
 * @param {Object} params - Options.
 * @param {Object} params.indexClient - Index client.
 * @param {function} [params.findAffectedRoots] - Affected roots resolver.
 * @param {function(string[]): void} [params.onInvalidatedRoots] - Batched roots completion callback.
 * @param {function(Error, string): void} [params.onError] - Manifest lookup failure callback.
 * @param {number} [params.delayMs=100] - Debounce delay.
 * @param {function} [params.schedule=setTimeout] - Scheduler.
 * @param {function} [params.cancel=clearTimeout] - Canceler.
 * @returns Enqueuing callback with a dispose method that cancels pending work.
 */
export function createBatchedManifestInvalidator({
    indexClient,
    findAffectedRoots = findAffectedProjectRoots,
    onInvalidatedRoots = () => {},
    onError = () => {},
    delayMs = 100,
    schedule = setTimeout,
    cancel = clearTimeout,
}: {
    indexClient?: any;
    findAffectedRoots?: (changedFilePath: string, manifestEntries: any[]) => string[];
    onInvalidatedRoots?: (roots: string[]) => void;
    onError?: (error: Error, changedFilePath: string) => void;
    delayMs?: number;
    schedule?: (callback: () => void, delayMs: number) => any;
    cancel?: (timer: any) => void;
} = {}) {
    if (typeof onInvalidatedRoots !== 'function') {
        throw new TypeError('createBatchedManifestInvalidator requires onInvalidatedRoots to be a function');
    }
    let timer = null;
    let disposed = false;
    const pendingRoots = new Map();

    function queueAffectedRoots(changedFilePath, manifestEntries, directRoots = null) {
        if (disposed) return;
        const affectedRoots = directRoots || findAffectedRoots(changedFilePath, manifestEntries);
        if (affectedRoots.length === 0) return;
        for (const rootFile of affectedRoots) {
            const resolvedRootFile = path.resolve(rootFile);
            const rootKey = process.platform === 'win32'
                ? resolvedRootFile.toLowerCase()
                : resolvedRootFile;
            pendingRoots.set(rootKey, rootFile);
        }

        if (timer) cancel(timer);
        timer = schedule(() => {
            timer = null;
            if (disposed) return;
            const roots = [...pendingRoots.values()];
            pendingRoots.clear();
            void Promise.all(roots.map(async rootFile => indexClient.invalidate(rootFile)))
                .then(() => { if (!disposed) onInvalidatedRoots(roots); })
                .catch(error => reportManifestError(error, changedFilePath));
        }, delayMs);
    }

    function reportManifestError(error, changedFilePath) {
        const manifestError = error instanceof Error ? error : new Error(String(error));
        onError(manifestError, changedFilePath);
    }

    return Object.assign(function queueChangedFile(fileUriOrPath) {
        if (disposed) return;
        const changedFilePath = typeof fileUriOrPath === 'string'
            ? fileUriOrPath
            : fileUriOrPath && fileUriOrPath.fsPath;
        if (!changedFilePath) return;

        if (typeof indexClient.affectedProjectRoots === 'function') {
            return indexClient.affectedProjectRoots(changedFilePath)
                .then(roots => queueAffectedRoots(changedFilePath, [], roots))
                .catch(error => reportManifestError(error, changedFilePath));
        }

        let manifestEntries;
        try {
            manifestEntries = indexClient.getManifestEntries();
        } catch (error) {
            reportManifestError(error, changedFilePath);
            return;
        }

        if (manifestEntries && typeof manifestEntries.then === 'function') {
            return Promise.resolve(manifestEntries)
                .then(entries => queueAffectedRoots(changedFilePath, entries))
                .catch(error => reportManifestError(error, changedFilePath));
        }

        try {
            queueAffectedRoots(changedFilePath, manifestEntries);
        } catch (error) {
            reportManifestError(error, changedFilePath);
        }
    }, { dispose() { disposed = true; cancel(timer); timer = null; pendingRoots.clear(); } });
}

/**
 * Creates a sequential execution queue for rebuilding project snapshots, deduplicating rapid triggers.
 *
 * @param {Object} params - Options.
 * @param {function(string): Promise<any>} params.loadProjectSnapshot - Loader function.
 * @param {function(Error, string): void} [params.onError] - Error callback.
 * @param {function} [params.schedule=setImmediate] - Queue execution handler.
 * @param {function} [params.cancel=clearImmediate] - Cancels queued execution.
 * @returns Enqueue project callback with a dispose method that stops new refreshes.
 */
export function createProjectSnapshotRefreshQueue({
    loadProjectSnapshot,
    onError = () => {},
    schedule = setImmediate,
    cancel = clearImmediate,
}: {
    loadProjectSnapshot?: (rootFile: string) => Promise<any>;
    onError?: (error: any, rootFile: string | null) => void;
    schedule?: (callback: () => void) => any;
    cancel?: (timer: any) => void;
} = {}) {
    if (typeof loadProjectSnapshot !== 'function') {
        throw new TypeError('createProjectSnapshotRefreshQueue requires a loadProjectSnapshot function');
    }
    if (typeof onError !== 'function') {
        throw new TypeError('createProjectSnapshotRefreshQueue requires an onError function');
    }
    if (typeof schedule !== 'function') {
        throw new TypeError('createProjectSnapshotRefreshQueue requires a schedule function');
    }

    const pendingRoots = new Map();
    let timer = null;
    let disposed = false;
    let processing = false;

    async function drainQueue() {
        if (disposed || processing) return;
        processing = true;
        try {
            while (!disposed && pendingRoots.size > 0) {
                const [rootKey, rootFile] = pendingRoots.entries().next().value;
                pendingRoots.delete(rootKey);
                try {
                    await loadProjectSnapshot(rootFile);
                } catch (error) {
                    onError(error, rootFile);
                }
            }
        } finally {
            processing = false;
        }
    }

    return Object.assign(function enqueueProjectSnapshotRefresh(rootFile) {
        if (disposed) return;
        const resolvedRootFile = path.resolve(rootFile);
        const rootKey = process.platform === 'win32'
            ? resolvedRootFile.toLowerCase()
            : resolvedRootFile;
        if (pendingRoots.has(rootKey)) return;

        pendingRoots.set(rootKey, resolvedRootFile);
        if (timer !== null || processing) return;

        timer = schedule(() => {
            timer = null;
            drainQueue().catch(error => onError(error, null));
        });
    }, { dispose() { disposed = true; cancel(timer); timer = null; pendingRoots.clear(); } });
}
