'use strict';
const assert = require('node:assert');
const path = require('node:path');
const { createManifestDrivenInvalidator, createBatchedManifestInvalidator, createProjectSnapshotRefreshQueue } = require('../../../src/client/services/projectRefreshQueue');

describe('createManifestDrivenInvalidator', () => {
    it('returns asynchronous invalidation failures to its caller', async () => {
        const failure = Error('invalidation failed');
        const invalidator = createManifestDrivenInvalidator({
            indexClient: { getManifestEntries: () => [], invalidate: async () => { throw failure; } },
            findAffectedRoots: () => ['/project/main.k'],
        });
        await assert.rejects(invalidator('/project/child.k'), error => error === failure);
    });

    it('invalidates every affected project root for a changed tracked file', () => {
        const rootA = path.resolve('project', 'root-a.k');
        const rootB = path.resolve('project', 'root-b.k');
        const changedFile = path.resolve('project', 'shared.key');
        const invalidatedRoots = [];
        const invalidateChangedFile = createManifestDrivenInvalidator({
            indexClient: {
                getManifestEntries() {
                    return [
                        { rootFile: rootA, trackedFiles: [rootA, changedFile] },
                        { rootFile: rootB, trackedFiles: [rootB, changedFile] },
                    ];
                },
                invalidate(rootFile) {
                    invalidatedRoots.push(rootFile);
                },
            },
        });

        invalidateChangedFile({ fsPath: changedFile });

        assert.deepEqual(invalidatedRoots, [rootA, rootB]);
    });

    it('ignores untracked files', () => {
        const rootFile = path.resolve('project', 'root.k');
        const invalidatedRoots = [];
        const invalidateChangedFile = createManifestDrivenInvalidator({
            indexClient: {
                getManifestEntries() {
                    return [
                        { rootFile, trackedFiles: [rootFile] },
                    ];
                },
                invalidate(root) {
                    invalidatedRoots.push(root);
                },
            },
        });

        invalidateChangedFile({ fsPath: path.resolve('project', 'other.key') });

        assert.deepEqual(invalidatedRoots, []);
    });
});

describe('createBatchedManifestInvalidator', () => {
    for (const phase of ['manifest', 'timer', 'invalidation']) it(`stops new work when disposed during ${phase}`, async () => {
        let finishManifest, finishInvalidation, scheduled;
        const completed = [], invalidated = [], cancelled = [];
        const invalidator = createBatchedManifestInvalidator({
            indexClient: {
                getManifestEntries: () => new Promise(resolve => { finishManifest = resolve; }),
                invalidate: root => { invalidated.push(root); return new Promise(resolve => { finishInvalidation = resolve; }); },
            },
            findAffectedRoots: () => ['/project/main.k'],
            schedule: callback => { scheduled = callback; return callback; },
            cancel: timer => cancelled.push(timer),
            onInvalidatedRoots: roots => completed.push(roots),
        });
        const lookup = invalidator('/project/child.k');
        if (phase !== 'manifest') { finishManifest([]); await lookup; }
        if (phase === 'invalidation') scheduled();
        invalidator.dispose();
        invalidator.dispose();
        invalidator('/project/later.k');
        if (phase === 'manifest') { finishManifest([]); await lookup; assert.equal(scheduled, undefined); }
        if (phase === 'timer') { assert.ok(cancelled.includes(scheduled)); scheduled(); }
        if (phase === 'invalidation') finishInvalidation();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(invalidated, phase === 'invalidation' ? ['/project/main.k'] : []);
        assert.deepEqual(completed, []);
    });

    it('observes an in-flight invalidation rejection after disposal', async () => {
        let scheduled, rejectInvalidation;
        const errors = [], failure = Error('invalidation failed during shutdown');
        const invalidator = createBatchedManifestInvalidator({
            indexClient: { getManifestEntries: () => [], invalidate: () => new Promise((_, reject) => { rejectInvalidation = reject; }) },
            findAffectedRoots: () => ['/project/main.k'], schedule: callback => { scheduled = callback; },
            onError: error => errors.push(error),
        });
        invalidator('/project/child.k');
        scheduled();
        invalidator.dispose();
        rejectInvalidation(failure);
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(errors, [failure]);
    });

    it('observes earlier rejected invalidations even when a later root throws synchronously', async () => {
        let scheduled;
        const failure = Error('earlier invalidation failed'), errors = [], attempted = [];
        const roots = ['/project/main.k', '/project/other.k'];
        const invalidator = createBatchedManifestInvalidator({
            indexClient: { getManifestEntries: () => [], invalidate: root => {
                attempted.push(root);
                if (root === roots[0]) return Promise.reject(failure);
                throw Error('later invalidation failed');
            } },
            findAffectedRoots: () => roots, schedule: callback => { scheduled = callback; },
            onError: error => errors.push(error),
        });
        invalidator('/project/child.k');
        scheduled();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(attempted, roots);
        assert.equal(errors.length, 1);
        assert.ok(errors[0] === failure || errors[0].message === 'later invalidation failed');
    });

    it('publishes completion only after every asynchronous invalidation finishes', async () => {
        let scheduled;
        const completed = [], finishes = [];
        const roots = ['/project/main.k', '/project/other.k'];
        const invalidator = createBatchedManifestInvalidator({
            indexClient: { getManifestEntries: () => [], invalidate: () => new Promise(resolve => { finishes.push(resolve); }) },
            findAffectedRoots: () => roots, schedule: callback => { scheduled = callback; },
            onInvalidatedRoots: values => completed.push(values),
        });
        invalidator('/project/child.k');
        scheduled();
        assert.deepEqual(completed, []);
        finishes[0]();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(completed, []);
        finishes[1]();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(completed, [roots]);
    });

    for (const asynchronous of [false, true]) it(`reports ${asynchronous ? 'async' : 'sync'} invalidation failure without publishing success`, async () => {
        let scheduled;
        const failure = Error('invalidation failed'), errors = [], completed = [];
        const invalidator = createBatchedManifestInvalidator({
            indexClient: { getManifestEntries: () => [], invalidate: () => {
                if (asynchronous) return Promise.reject(failure);
                throw failure;
            } },
            findAffectedRoots: () => ['/project/main.k'], schedule: callback => { scheduled = callback; },
            onInvalidatedRoots: roots => completed.push(roots), onError: (error, file) => errors.push([error, file]),
        });
        invalidator('/project/child.k');
        scheduled();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(errors, [[failure, '/project/child.k']]);
        assert.deepEqual(completed, []);
    });

    it('waits for asynchronous LSP manifest entries before batching invalidation', async () => {
        const rootFile = path.resolve('project', 'root.k');
        const changedFile = path.resolve('project', 'shared.key');
        const invalidatedRoots = [];
        const scheduled = [];
        const batchedInvalidator = createBatchedManifestInvalidator({
            indexClient: {
                async getManifestEntries() {
                    return [{ rootFile, trackedFiles: [rootFile, changedFile] }];
                },
                invalidate(root) {
                    invalidatedRoots.push(root);
                },
            },
            schedule(callback) {
                scheduled.push(callback);
                return callback;
            },
        });

        await batchedInvalidator({ fsPath: changedFile });
        assert.equal(scheduled.length, 1);

        scheduled[0]();

        assert.deepEqual(invalidatedRoots, [rootFile]);
    });

    it('reports asynchronous manifest lookup failures without scheduling invalidation', async () => {
        const changedFile = path.resolve('project', 'shared.key');
        const errors = [];
        let scheduledCount = 0;
        const batchedInvalidator = createBatchedManifestInvalidator({
            indexClient: {
                async getManifestEntries() {
                    throw new Error('manifest unavailable');
                },
                invalidate() {
                    throw new Error('invalidate should not run');
                },
            },
            onError(error, filePath) {
                errors.push({ error, filePath });
            },
            schedule() {
                scheduledCount += 1;
            },
        });

        await batchedInvalidator({ fsPath: changedFile });

        assert.equal(scheduledCount, 0);
        assert.equal(errors.length, 1);
        assert.match(errors[0].error.message, /manifest unavailable/);
        assert.equal(errors[0].filePath, changedFile);
    });

    it('coalesces rapid file events into one invalidation per affected root', () => {
        const rootFile = path.resolve('project', 'root.k');
        const changedFile = path.resolve('project', 'shared.key');
        const invalidatedRoots = [];
        const scheduled = new Map();
        let nextTimerId = 1;
        const batchedInvalidator = createBatchedManifestInvalidator({
            indexClient: {
                getManifestEntries() {
                    return [{ rootFile, trackedFiles: [rootFile, changedFile] }];
                },
                invalidate(root) {
                    invalidatedRoots.push(root);
                },
            },
            delayMs: 50,
            schedule(callback) {
                const timerId = nextTimerId++;
                scheduled.set(timerId, callback);
                return timerId;
            },
            cancel(timerId) {
                scheduled.delete(timerId);
            },
        });

        batchedInvalidator({ fsPath: changedFile });
        batchedInvalidator({ fsPath: changedFile });
        scheduled.forEach(callback => callback());

        assert.deepEqual(invalidatedRoots, [rootFile]);
    });

    it('batches multiple roots discovered across rapid file events', () => {
        const rootA = path.resolve('project', 'root-a.k');
        const rootB = path.resolve('project', 'root-b.k');
        const invalidatedRoots = [];
        const scheduled = new Map();
        let nextTimerId = 1;
        const batchedInvalidator = createBatchedManifestInvalidator({
            indexClient: {
                getManifestEntries() {
                    return [
                        { rootFile: rootA, trackedFiles: [rootA, path.resolve('project', 'a.key')] },
                        { rootFile: rootB, trackedFiles: [rootB, path.resolve('project', 'b.key')] },
                    ];
                },
                invalidate(root) {
                    invalidatedRoots.push(root);
                },
            },
            delayMs: 50,
            schedule(callback) {
                const timerId = nextTimerId++;
                scheduled.set(timerId, callback);
                return timerId;
            },
            cancel(timerId) {
                scheduled.delete(timerId);
            },
        });

        batchedInvalidator({ fsPath: path.resolve('project', 'a.key') });
        batchedInvalidator({ fsPath: path.resolve('project', 'b.key') });
        scheduled.forEach(callback => callback());

        assert.deepEqual(invalidatedRoots.sort(), [rootA, rootB].sort());
    });

    it('does not reschedule the timer for untracked file events', () => {
        const rootFile = path.resolve('project', 'root.k');
        const trackedFile = path.resolve('project', 'tracked.key');
        const untrackedFile = path.resolve('project', 'other.key');
        const invalidatedRoots = [];
        const scheduled = new Map();
        let nextTimerId = 1;
        let scheduledCount = 0;
        let cancelledCount = 0;
        const batchedInvalidator = createBatchedManifestInvalidator({
            indexClient: {
                getManifestEntries() {
                    return [{ rootFile, trackedFiles: [rootFile, trackedFile] }];
                },
                invalidate(root) {
                    invalidatedRoots.push(root);
                },
            },
            delayMs: 50,
            schedule(callback) {
                scheduledCount += 1;
                const timerId = nextTimerId++;
                scheduled.set(timerId, callback);
                return timerId;
            },
            cancel(timerId) {
                cancelledCount += 1;
                scheduled.delete(timerId);
            },
        });

        batchedInvalidator({ fsPath: trackedFile });
        batchedInvalidator({ fsPath: untrackedFile });
        scheduled.forEach(callback => callback());

        assert.equal(scheduledCount, 1);
        assert.equal(cancelledCount, 0);
        assert.deepEqual(invalidatedRoots, [rootFile]);
    });
});

describe('createProjectSnapshotRefreshQueue', () => {
    for (const failed of [false, true]) it(`keeps one same-root refresh after an active load ${failed ? 'fails' : 'finishes'}`, async () => {
        const root = path.resolve('/project/main.k'), started = [], finishes = [], errors = [];
        const failure = Error('old generation cancelled');
        const enqueue = createProjectSnapshotRefreshQueue({
            loadProjectSnapshot: file => { started.push(file); return new Promise((resolve, reject) => { finishes.push(() => failed && started.length === 1 ? reject(failure) : resolve()); }); },
            onError: error => errors.push(error),
        });
        try {
            enqueue(root);
            await new Promise(resolve => setImmediate(resolve));
            enqueue(root); enqueue(root);
            finishes.shift()();
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(started, [root, root]);
            assert.deepEqual(errors, failed ? [failure] : []);
            finishes.shift()();
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(started, [root, root]);
        } finally { enqueue.dispose(); }
    });

    it('cancels the native immediate and ignores later refresh requests after disposal', async () => {
        const started = [];
        const enqueue = createProjectSnapshotRefreshQueue({ loadProjectSnapshot: async root => { started.push(root); } });
        enqueue('/project/main.k');
        enqueue.dispose();
        enqueue.dispose();
        enqueue('/project/later.k');
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(started, []);
    });

    for (const failed of [false, true]) it(`finishes the current refresh ${failed ? 'failure' : 'success'} without starting queued roots after disposal`, async () => {
        let scheduled, finish;
        const started = [], errors = [], failure = Error('refresh failed during shutdown');
        const root = path.resolve('/project/main.k');
        const enqueue = createProjectSnapshotRefreshQueue({
            loadProjectSnapshot: file => { started.push(file); return new Promise((resolve, reject) => { finish = () => failed ? reject(failure) : resolve(); }); },
            schedule: callback => { scheduled = callback; }, onError: error => errors.push(error),
        });
        enqueue(root);
        enqueue('/project/queued.k');
        scheduled();
        enqueue.dispose();
        enqueue('/project/later.k');
        finish();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(started, [root]);
        assert.deepEqual(errors, failed ? [failure] : []);
    });

    it('refreshes queued roots sequentially and deduplicates repeated roots', async () => {
        const rootA = path.resolve('project', 'root-a.k');
        const rootB = path.resolve('project', 'root-b.k');
        const startedRoots = [];
        const resolvers = [];
        const scheduled = [];
        const enqueueRefresh = createProjectSnapshotRefreshQueue({
            loadProjectSnapshot(rootFile) {
                startedRoots.push(rootFile);
                return new Promise(resolve => resolvers.push(resolve));
            },
            schedule(callback) {
                scheduled.push(callback);
                return scheduled.length;
            },
        });

        enqueueRefresh(rootA);
        enqueueRefresh(rootA);
        enqueueRefresh(rootB);

        assert.equal(scheduled.length, 1);

        scheduled.shift()();
        assert.deepEqual(startedRoots, [rootA]);

        resolvers.shift()();
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(startedRoots, [rootA, rootB]);
    });

    it('continues refreshing later roots after a refresh failure', async () => {
        const rootA = path.resolve('project', 'root-a.k');
        const rootB = path.resolve('project', 'root-b.k');
        const errors = [];
        const startedRoots = [];
        const scheduled = [];
        const enqueueRefresh = createProjectSnapshotRefreshQueue({
            async loadProjectSnapshot(rootFile) {
                startedRoots.push(rootFile);
                if (rootFile === rootA) throw new Error('refresh failed');
            },
            onError(error, rootFile) {
                errors.push({ message: error.message, rootFile });
            },
            schedule(callback) {
                scheduled.push(callback);
                return scheduled.length;
            },
        });

        enqueueRefresh(rootA);
        enqueueRefresh(rootB);
        scheduled.shift()();
        await new Promise(resolve => setImmediate(resolve));

        assert.deepEqual(startedRoots, [rootA, rootB]);
        assert.deepEqual(errors, [{ message: 'refresh failed', rootFile: rootA }]);
    });

    it('keeps refreshes sequential when new roots are enqueued during active processing', async () => {
        const rootA = path.resolve('project', 'root-a.k');
        const rootB = path.resolve('project', 'root-b.k');
        const startedRoots = [];
        const activeRoots = new Set();
        let maxConcurrent = 0;
        let resolveRootA;
        const scheduled = [];
        const enqueueRefresh = createProjectSnapshotRefreshQueue({
            loadProjectSnapshot(rootFile) {
                startedRoots.push(rootFile);
                activeRoots.add(rootFile);
                maxConcurrent = Math.max(maxConcurrent, activeRoots.size);
                if (rootFile === rootA) {
                    return new Promise(resolve => {
                        resolveRootA = () => {
                            activeRoots.delete(rootFile);
                            resolve();
                        };
                    });
                }
                activeRoots.delete(rootFile);
                return Promise.resolve();
            },
            schedule(callback) {
                scheduled.push(callback);
                return scheduled.length;
            },
        });

        enqueueRefresh(rootA);
        scheduled.shift()();
        assert.deepEqual(startedRoots, [rootA]);

        enqueueRefresh(rootB);
        assert.equal(scheduled.length, 0);

        resolveRootA();
        await new Promise(resolve => setImmediate(resolve));

        assert.deepEqual(startedRoots, [rootA, rootB]);
        assert.equal(maxConcurrent, 1);
    });
});
