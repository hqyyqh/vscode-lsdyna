'use strict';
const assert = require('assert');
const path = require('path');
const {
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    clientProjectCacheStats,
    getFileIndexForDocument,
    clearClientProjectSemanticCaches,
    cacheRemovalTotals,
    handleClearProjectIndexCachesCommand,
    cacheLimitBytes,
    cacheLimitMilliseconds
} = extensionModule._internals;
const {
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting,
    getMainDeckContextForDocumentPath,
    setFileIndexForTesting
} = extensionModule._internals;

describe('project index cache controls', () => {
    function compactSnapshot(rootFile, padding = '') {
        return {
            rootFile,
            files: [rootFile],
            fileIndexes: new Map([[rootFile, {
                keywordBlocks: [],
                parameterEvents: [],
                referenceDefinitions: { curves: [], tables: [], genericDefinitions: [] },
                padding,
            }]]),
        };
    }

    it('clamps configured limits to the documented hard ceilings', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get(key, fallback) {
                return {
                    'cache.memoryMaxMiB': 999,
                    'cache.projectSnapshotDiskMaxMiB': 1,
                    'cache.maxAgeDays': 0,
                }[key] ?? fallback;
            },
        });
        try {
            assert.equal(cacheLimitBytes('cache.memoryMaxMiB', 48, 16, 64), 64 * 1024 * 1024);
            assert.equal(cacheLimitBytes('cache.projectSnapshotDiskMaxMiB', 256, 32, 256), 32 * 1024 * 1024);
            assert.equal(cacheLimitMilliseconds('cache.maxAgeDays', 30, 1, 30), 24 * 60 * 60 * 1000);
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        }
    });

    it('clears the LSP layers with progress and reports aggregate removed bytes', async () => {
        const originalWithProgress = vscodeMock.window.withProgress;
        const originalProgressLocation = vscodeMock.ProgressLocation;
        const originalSetStatusBarMessage = vscodeMock.window.setStatusBarMessage;
        const progressOptions = [];
        const statusMessages = [];
        const expected = {
            memory: { cachedSnapshotCount: 2, totalSnapshotBytes: 1024 },
            projectSnapshotDisk: { entryCount: 3, totalBytes: 2048 },
            fileScanDisk: { entryCount: 4, totalBytes: 4096 },
            entityIndex: { cleared: { removed: 2, reclaimedBytes: 4096, bytes: 65536 } },
        };
        let clearCalls = 0;
        let diagnosticClearCalls = 0;
        let includeClearCalls = 0;
        let keywordLocalCalls = 0;
        vscodeMock.ProgressLocation = { Notification: 15 };
        vscodeMock.window.withProgress = async (options, task) => {
            progressOptions.push(options);
            return task({ report() {} });
        };
        vscodeMock.window.setStatusBarMessage = (message, timeout) => {
            statusMessages.push({ message, timeout });
            return { dispose() {} };
        };

        try {
            const result = await handleClearProjectIndexCachesCommand({
                async clearCaches() {
                    clearCalls += 1;
                    return expected;
                },
            }, {
                projectDiagnosticStore: { clearAll() { diagnosticClearCalls++; } },
                includeTreeProvider: { clearProjectSnapshot() { includeClearCalls++; } },
                keywordIndexProvider: { async setLocal() { keywordLocalCalls++; } },
            });
            assert.strictEqual(result, expected);
            assert.equal(clearCalls, 1);
            assert.equal(diagnosticClearCalls, 1);
            assert.equal(includeClearCalls, 1);
            assert.equal(keywordLocalCalls, 1);
            assert.equal(progressOptions.length, 1);
            assert.equal(progressOptions[0].cancellable, false);
            assert.deepEqual(cacheRemovalTotals(expected), { entryCount: 11, totalBytes: 11264 });
            assert.equal(statusMessages.length, 1);
            assert.match(statusMessages[0].message, /11/);
            assert.match(statusMessages[0].message, /11\.0 KB/);
            assert.equal(statusMessages[0].timeout, 8000);
        } finally {
            clearClientProjectSemanticCaches();
            vscodeMock.window.withProgress = originalWithProgress;
            vscodeMock.ProgressLocation = originalProgressLocation;
            vscodeMock.window.setStatusBarMessage = originalSetStatusBarMessage;
        }
    });

    it('reports cache-clear failure in an error notification without claiming success', async () => {
        const originalError = vscodeMock.window.showErrorMessage;
        const originalStatus = vscodeMock.window.setStatusBarMessage;
        const originalLog = console.error;
        const messages = [], statuses = [], logs = [];
        vscodeMock.window.showErrorMessage = message => { messages.push(message); return Promise.resolve(); };
        vscodeMock.window.setStatusBarMessage = message => { statuses.push(message); };
        console.error = (...args) => logs.push(args);
        try {
            assert.equal(await handleClearProjectIndexCachesCommand({ async clearCaches() { throw new Error('stop failed'); } }), null);
            const cleared = { memory: {}, projectSnapshotDisk: {}, fileScanDisk: {} };
            assert.strictEqual(await handleClearProjectIndexCachesCommand({ async clearCaches() { return cleared; } }, {
                projectDiagnosticStore: { clearAll() { throw new Error('view cleanup failed'); } },
            }), cleared);
            assert.deepEqual(messages, [i18n.get('projectCacheClearFailed'), i18n.get('projectCacheClearFailed')]);
            assert.deepEqual(statuses, []);
            assert.equal(logs.length, 2);
        } finally {
            vscodeMock.window.showErrorMessage = originalError;
            vscodeMock.window.setStatusBarMessage = originalStatus;
            console.error = originalLog;
        }
    });

    it('evicts least-recently-used client project skeletons by estimated bytes', () => {
        const rootA = path.resolve('client-cache', 'a.k');
        const rootB = path.resolve('client-cache', 'b.k');
        const rootC = path.resolve('client-cache', 'c.k');
        clearReferenceIndexCacheForTesting();
        try {
            assert.equal(cacheReferenceIndexFromSnapshot(compactSnapshot(rootA, 'a'.repeat(1024))), true);
            assert.equal(cacheReferenceIndexFromSnapshot(compactSnapshot(rootB, 'b'.repeat(1024))), true);
            const twoProjectBudget = clientProjectCacheStats().totalBytes;
            assert.equal(clientProjectCacheStats().entryCount, 2);

            // Resolve A to make it the MRU project, then admit C under the exact
            // two-project budget. B must be the only eviction candidate.
            assert.equal(getMainDeckContextForDocumentPath(rootA).rootFile, rootA);
            assert.equal(cacheReferenceIndexFromSnapshot(
                compactSnapshot(rootC, 'c'.repeat(1024)),
                { maxBytes: twoProjectBudget },
            ), true);

            assert.equal(clientProjectCacheStats(twoProjectBudget).entryCount, 2);
            assert.equal(getMainDeckContextForDocumentPath(rootA).rootFile, rootA);
            assert.equal(getMainDeckContextForDocumentPath(rootB).rootFile, rootB);
            assert.equal(getMainDeckContextForDocumentPath(rootB).project.snapshot, undefined);
            assert.equal(getMainDeckContextForDocumentPath(rootC).rootFile, rootC);
            assert.ok(clientProjectCacheStats(twoProjectBudget).totalBytes <= twoProjectBudget);
        } finally {
            clearReferenceIndexCacheForTesting();
        }
    });

    it('rejects an oversized client project and preserves live open-document indexes on clear', () => {
        const rootFile = path.resolve('client-cache', 'oversize.k');
        const liveFile = path.resolve('client-cache', 'open.k');
        clearReferenceIndexCacheForTesting();
        setFileIndexForTesting(liveFile, {
            filePath: liveFile,
            documentVersion: 7,
            keywordBlocks: [],
        });
        try {
            assert.equal(cacheReferenceIndexFromSnapshot(
                compactSnapshot(rootFile, 'large'),
                { maxBytes: 1 },
            ), false);
            assert.equal(clientProjectCacheStats().entryCount, 0);
            assert.equal(getMainDeckContextForDocumentPath(rootFile).rootFile, rootFile);
            assert.equal(getMainDeckContextForDocumentPath(rootFile).project.snapshot, undefined);
            clearClientProjectSemanticCaches();
            assert.equal(getMainDeckContextForDocumentPath(rootFile).rootFile, null);
            assert.equal(getFileIndexForDocument({ uri: { fsPath: liveFile } }).documentVersion, 7);
        } finally {
            setFileIndexForTesting(liveFile, null);
            clearReferenceIndexCacheForTesting();
        }
    });

    it('bounds cache admission work without serializing an entire project', () => {
        const rootFile = path.resolve('client-cache', 'bounded.k');
        const snapshot = compactSnapshot(rootFile, 'small');
        let visited = 0;
        const occurrence = { filePath: rootFile };
        const occurrences = Array(100000).fill(occurrence);
        Object.defineProperty(occurrences, 99999, {
            get() { visited++; throw new Error('cache admission traversed the entire project'); },
        });
        // Search-path metadata is walked by cache sizing, without an earlier
        // snapshot copy. A rejected admission must retain project membership.
        snapshot.effectiveSearchPathsByFile = new Map([[rootFile, occurrences]]);
        clearReferenceIndexCacheForTesting();
        try {
            assert.equal(cacheReferenceIndexFromSnapshot(snapshot), false);
            assert.equal(visited, 0);
            assert.equal(clientProjectCacheStats().entryCount, 0);
            assert.equal(getMainDeckContextForDocumentPath(rootFile).rootFile, rootFile);
        } finally {
            clearReferenceIndexCacheForTesting();
        }
    });

    it('accounts for retained slots when project metadata shares objects', () => {
        const rootFile = path.resolve('client-cache', 'shared.k');
        const snapshot = compactSnapshot(rootFile, 'small');
        const shared = { path: rootFile };
        snapshot.effectiveSearchPathsByFile = new Map([[rootFile, [shared]]]);
        clearReferenceIndexCacheForTesting();
        try {
            assert.equal(cacheReferenceIndexFromSnapshot(snapshot), true);
            const small = clientProjectCacheStats().totalBytes;
            snapshot.effectiveSearchPathsByFile = new Map([[rootFile, Array(1001).fill(shared)]]);
            assert.equal(cacheReferenceIndexFromSnapshot(snapshot), true);
            assert.ok(clientProjectCacheStats().totalBytes >= small + 8000);
        } finally {
            clearReferenceIndexCacheForTesting();
        }
    });
});
