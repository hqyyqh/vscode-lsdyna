'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const extensionModule = require("../../src/extension");
const {
    LsdynaIncludeTreeProvider
} = require("../../src/client/providers/includeTreeProvider");
const {
    LsdynaKeywordIndexProvider
} = require("../../src/client/providers/keywordIndexProvider");
const {
    buildProjectIndex
} = require("../../src/core/project/projectIndexer");
const {
    createProjectIndexLoader
} = extensionModule._internals;

describe('activate', () => {
    it('only releases project references owned by the disposing activation', async () => {
        const { hoverActionsState, workspaceState } = require('../../src/client/runtime/workspace');
        const first = { subscriptions: [] }, second = { subscriptions: [] };
        const dispose = context => {
            for (const resource of context.subscriptions.splice(0)) resource?.dispose?.();
        };
        try {
            await extensionModule.activate(first);
            await extensionModule.activate(second);
            const store = hoverActionsState.projectDiagnosticStoreRef;
            assert.ok(store);
            dispose(first);
            assert.strictEqual(hoverActionsState.projectDiagnosticStoreRef, store);
        } finally {
            dispose(first);
            dispose(second);
        }
        assert.strictEqual(hoverActionsState.projectDiagnosticStoreRef, null);
        assert.strictEqual(workspaceState.referenceSnapshotLoader, null);
        assert.strictEqual(workspaceState.referenceQueryClient, null);
    });

    it('registers delayed refresh disposal with the extension context', async () => {
        const context = { subscriptions: [] };
        try {
            await extensionModule.activate(context);
            const delayed = context.subscriptions.filter(item => typeof item === 'function' && typeof item.dispose === 'function');
            assert.equal(delayed.length, 3);
            assert.ok(delayed.some(item => item.name === 'enqueueProjectSnapshotRefresh'));
            assert.ok(delayed.some(item => item.name === 'queueChangedFile'));
        } finally { for (const resource of context.subscriptions) resource?.dispose?.(); }
    });

    it('creates diagnostics before snippet loading can request a refresh', async () => {
        const context = { subscriptions: [] };
        const document = fakeDoc('*KEYWORD\n', '/project/main.k');
        document.languageId = 'lsdyna';
        const originalReadFile = fs.readFile;
        const originalTextDocuments = vscodeMock.workspace.textDocuments;
        const originalConsoleError = console.error;
        const errors = [];

        fs.readFile = (_filePath, _encoding, callback) => {
            callback(null, JSON.stringify({ '*KEYWORD': {} }));
        };
        vscodeMock.workspace.textDocuments = [document];
        console.error = (...args) => {
            errors.push(args.map(String).join(' '));
        };

        try {
            await extensionModule.activate(context);
            assert.equal(
                errors.some(message => message.includes("Cannot access 'diagnostics' before initialization")),
                false
            );
        } finally {
            fs.readFile = originalReadFile;
            vscodeMock.workspace.textDocuments = originalTextDocuments;
            console.error = originalConsoleError;
        }
    });

    it('registers internal PDF and main-deck context commands', async () => {
        const context = { subscriptions: [] };
        const disposable = { dispose() {} };
        const originalRegisterCommand = vscodeMock.commands.registerCommand;
        let pickerCommand;
        let mainDeckCommand;

        vscodeMock.commands.registerCommand = (id, callback) => {
            if (id === 'extension.manual.pickPdfLocation') pickerCommand = callback;
            if (id === 'extension.selectMainDeckContext') mainDeckCommand = callback;
            return disposable;
        };

        try {
            await extensionModule.activate(context);
            assert.equal(typeof pickerCommand, 'function');
            assert.equal(typeof mainDeckCommand, 'function');
        } finally {
            vscodeMock.commands.registerCommand = originalRegisterCommand;
        }
    });

    it('registers document links for clickable include paths', async () => {
        const context = { subscriptions: [] };
        const disposable = { dispose() {} };
        let registration;
        const originalRegisterTreeDataProvider = vscodeMock.window.registerTreeDataProvider;
        const originalOnDidChangeActiveTextEditor = vscodeMock.window.onDidChangeActiveTextEditor;
        const originalOnDidChangeTextEditorSelection = vscodeMock.window.onDidChangeTextEditorSelection;
        const originalCreateTextEditorDecorationType = vscodeMock.window.createTextEditorDecorationType;
        const originalRegisterHoverProvider = vscodeMock.languages.registerHoverProvider;
        const originalRegisterCodeLensProvider = vscodeMock.languages.registerCodeLensProvider;
        const originalRegisterDocumentLinkProvider = vscodeMock.languages.registerDocumentLinkProvider;

        vscodeMock.window.registerTreeDataProvider = () => disposable;
        vscodeMock.window.onDidChangeActiveTextEditor = () => disposable;
        vscodeMock.window.onDidChangeTextEditorSelection = () => disposable;
        vscodeMock.window.createTextEditorDecorationType = () => disposable;
        vscodeMock.languages.registerHoverProvider = () => disposable;
        vscodeMock.languages.registerCodeLensProvider = () => disposable;
        vscodeMock.languages.registerDocumentLinkProvider = (selector, provider) => {
            registration = { selector, provider };
            return disposable;
        };

        try {
            await extensionModule.activate(context);

            assert.deepEqual(registration.selector, { language: 'lsdyna' });
            assert.equal(typeof registration.provider.provideDocumentLinks, 'function');
        } finally {
            vscodeMock.window.registerTreeDataProvider = originalRegisterTreeDataProvider;
            vscodeMock.window.onDidChangeActiveTextEditor = originalOnDidChangeActiveTextEditor;
            vscodeMock.window.onDidChangeTextEditorSelection = originalOnDidChangeTextEditorSelection;
            vscodeMock.window.createTextEditorDecorationType = originalCreateTextEditorDecorationType;
            vscodeMock.languages.registerHoverProvider = originalRegisterHoverProvider;
            vscodeMock.languages.registerCodeLensProvider = originalRegisterCodeLensProvider;
            vscodeMock.languages.registerDocumentLinkProvider = originalRegisterDocumentLinkProvider;
        }
    });

    it('injects a shared project snapshot loader into both tree providers', async () => {
        const context = { subscriptions: [] };
        const registrations = new Map();
        const disposable = { dispose() {} };
        const originalRegisterTreeDataProvider = vscodeMock.window.registerTreeDataProvider;
        const originalCreateTreeView = vscodeMock.window.createTreeView;
        const originalOnDidChangeActiveTextEditor = vscodeMock.window.onDidChangeActiveTextEditor;
        const originalOnDidChangeTextEditorSelection = vscodeMock.window.onDidChangeTextEditorSelection;
        const originalCreateTextEditorDecorationType = vscodeMock.window.createTextEditorDecorationType;
        const originalRegisterHoverProvider = vscodeMock.languages.registerHoverProvider;
        const originalRegisterCodeLensProvider = vscodeMock.languages.registerCodeLensProvider;

        vscodeMock.window.registerTreeDataProvider = (viewId, provider) => {
            registrations.set(viewId, provider);
            return disposable;
        };
        vscodeMock.window.createTreeView = (viewId, options) => {
            registrations.set(viewId, options.treeDataProvider);
            return {
                title: '',
                dispose() {}
            };
        };
        vscodeMock.window.onDidChangeActiveTextEditor = () => disposable;
        vscodeMock.window.onDidChangeTextEditorSelection = () => disposable;
        vscodeMock.window.createTextEditorDecorationType = () => disposable;
        vscodeMock.languages.registerHoverProvider = () => disposable;
        vscodeMock.languages.registerCodeLensProvider = () => disposable;

        try {
            await extensionModule.activate(context);

            const includeTreeProvider = registrations.get('lsdynaIncludeTree');
            const keywordIndexProvider = registrations.get('lsdynaKeywordIndex');
            assert.ok(includeTreeProvider instanceof LsdynaIncludeTreeProvider);
            assert.ok(keywordIndexProvider instanceof LsdynaKeywordIndexProvider);
            assert.equal(typeof includeTreeProvider.loadProjectSnapshot, 'function');
            assert.equal(typeof keywordIndexProvider.loadProjectSnapshot, 'function');
            assert.strictEqual(keywordIndexProvider.loadProjectSnapshot, includeTreeProvider.loadProjectSnapshot);
        } finally {
            vscodeMock.window.registerTreeDataProvider = originalRegisterTreeDataProvider;
            vscodeMock.window.createTreeView = originalCreateTreeView;
            vscodeMock.window.onDidChangeActiveTextEditor = originalOnDidChangeActiveTextEditor;
            vscodeMock.window.onDidChangeTextEditorSelection = originalOnDidChangeTextEditorSelection;
            vscodeMock.window.createTextEditorDecorationType = originalCreateTextEditorDecorationType;
            vscodeMock.languages.registerHoverProvider = originalRegisterHoverProvider;
            vscodeMock.languages.registerCodeLensProvider = originalRegisterCodeLensProvider;
        }
    });

    it('registers a workspace watcher for LS-DYNA project files', async () => {
        const context = { subscriptions: [] };
        const disposable = { dispose() {} };
        const watcherGlobs = [];
        const originalCreateFileSystemWatcher = vscodeMock.workspace.createFileSystemWatcher;
        const originalRegisterTreeDataProvider = vscodeMock.window.registerTreeDataProvider;
        const originalOnDidChangeActiveTextEditor = vscodeMock.window.onDidChangeActiveTextEditor;
        const originalOnDidChangeTextEditorSelection = vscodeMock.window.onDidChangeTextEditorSelection;
        const originalCreateTextEditorDecorationType = vscodeMock.window.createTextEditorDecorationType;
        const originalRegisterHoverProvider = vscodeMock.languages.registerHoverProvider;
        const originalRegisterCodeLensProvider = vscodeMock.languages.registerCodeLensProvider;

        vscodeMock.workspace.createFileSystemWatcher = (glob) => {
            watcherGlobs.push(glob);
            return {
                onDidChange: () => disposable,
                onDidCreate: () => disposable,
                onDidDelete: () => disposable,
                dispose() {},
            };
        };
        vscodeMock.window.registerTreeDataProvider = () => disposable;
        vscodeMock.window.onDidChangeActiveTextEditor = () => disposable;
        vscodeMock.window.onDidChangeTextEditorSelection = () => disposable;
        vscodeMock.window.createTextEditorDecorationType = () => disposable;
        vscodeMock.languages.registerHoverProvider = () => disposable;
        vscodeMock.languages.registerCodeLensProvider = () => disposable;

        try {
            await extensionModule.activate(context);
            assert.deepEqual(watcherGlobs.sort(), ['**/*.asc', '**/*.dyn', '**/*.dyna', '**/*.dynain', '**/*.k', '**/*.key', '**/dynain']);
        } finally {
            vscodeMock.workspace.createFileSystemWatcher = originalCreateFileSystemWatcher;
            vscodeMock.window.registerTreeDataProvider = originalRegisterTreeDataProvider;
            vscodeMock.window.onDidChangeActiveTextEditor = originalOnDidChangeActiveTextEditor;
            vscodeMock.window.onDidChangeTextEditorSelection = originalOnDidChangeTextEditorSelection;
            vscodeMock.window.createTextEditorDecorationType = originalCreateTextEditorDecorationType;
            vscodeMock.languages.registerHoverProvider = originalRegisterHoverProvider;
            vscodeMock.languages.registerCodeLensProvider = originalRegisterCodeLensProvider;
        }
    });
});

describe('createProjectIndexLoader', () => {
    it('creates the worker pool lazily on first project index request and disposes it', async () => {
        const createdPools = [];
        let disposed = false;
        const snapshot = { rootFile: path.resolve('project', 'main.k') };
        const loader = createProjectIndexLoader({
            createPool({ workerPath }) {
                createdPools.push(workerPath);
                return {
                    buildProjectIndex: async () => snapshot,
                    dispose: async () => {
                        disposed = true;
                    },
                };
            },
            workerPath: path.resolve('custom', 'scanWorker.js'),
        });

        assert.deepEqual(createdPools, []);
        assert.strictEqual(await loader.buildProjectIndex(snapshot.rootFile), snapshot);
        assert.deepEqual(createdPools, [path.resolve('custom', 'scanWorker.js')]);

        await loader.dispose();
        assert.equal(disposed, true);
    });

    it('recreates the worker pool after a fatal worker failure', async () => {
        const createdPools = [];
        const snapshot = { rootFile: path.resolve('project', 'main.k') };
        let firstPoolDisposed = false;
        const loader = createProjectIndexLoader({
            createPool() {
                createdPools.push(createdPools.length + 1);
                if (createdPools.length === 1) {
                    return {
                        async buildProjectIndex() {
                            firstPoolDisposed = true;
                            throw new Error('worker crashed');
                        },
                        isDisposed() {
                            return firstPoolDisposed;
                        },
                        dispose: async () => {},
                    };
                }

                return {
                    async buildProjectIndex() {
                        return snapshot;
                    },
                    isDisposed() {
                        return false;
                    },
                    dispose: async () => {},
                };
            },
        });

        await assert.rejects(loader.buildProjectIndex(snapshot.rootFile), /worker crashed/);
        assert.strictEqual(await loader.buildProjectIndex(snapshot.rootFile), snapshot);
        assert.deepEqual(createdPools, [1, 2]);
    });

    it('does not recreate a worker pool once disposal starts and disposes idempotently', async () => {
        const createdPools = [];
        let releaseDispose;
        let signalDisposeStarted;
        let disposeCalls = 0;
        const disposeStarted = new Promise(resolve => {
            signalDisposeStarted = resolve;
        });
        const disposeGate = new Promise(resolve => {
            releaseDispose = resolve;
        });
        const loader = createProjectIndexLoader({
            createPool() {
                const pool = {
                    disposed: false,
                    async buildProjectIndex() {
                        return { rootFile: path.resolve('project', 'main.k') };
                    },
                    isDisposed() {
                        return pool.disposed;
                    },
                    async dispose() {
                        disposeCalls += 1;
                        pool.disposed = true;
                        signalDisposeStarted();
                        await disposeGate;
                    },
                };
                createdPools.push(pool);
                return pool;
            },
        });

        await loader.buildProjectIndex(path.resolve('project', 'main.k'));
        const firstDispose = loader.dispose();
        await disposeStarted;
        const secondDispose = loader.dispose();

        try {
            await assert.rejects(
                loader.buildProjectIndex(path.resolve('project', 'late.k')),
                /disposed/i,
            );
            assert.strictEqual(createdPools.length, 1);
            assert.strictEqual(loader.isDisposed(), true);
        } finally {
            releaseDispose();
            await Promise.all([firstDispose, secondDispose]);
        }

        assert.strictEqual(disposeCalls, 1);
        await assert.rejects(
            loader.buildProjectIndex(path.resolve('project', 'after.k')),
            /disposed/i,
        );
        assert.strictEqual(createdPools.length, 1);
    });

    it('recycles the worker before clearing the bounded per-file cache', async () => {
        const createdPools = [];
        const cacheOptionsSeen = [];
        let poolDisposeCalls = 0;
        const loader = createProjectIndexLoader({
            createPool(options) {
                createdPools.push(options);
                return {
                    async buildProjectIndex(rootFile) { return { rootFile }; },
                    async dispose() { poolDisposeCalls += 1; },
                };
            },
            createFileScanCache(options) {
                cacheOptionsSeen.push(options);
                return {
                    async invalidateAll() {
                        return { entryCount: 3, totalBytes: 4096 };
                    },
                };
            },
            fileScanCacheDirectory: path.resolve('cache', 'file-scans'),
            fileScanCacheOptions: { maxCacheBytes: 1024, maxEntryAgeMs: 2000 },
        });

        await loader.buildProjectIndex(path.resolve('project', 'main.k'));
        const removed = await loader.clearPersistentCache();
        assert.deepEqual(removed, { entryCount: 3, totalBytes: 4096 });
        assert.equal(poolDisposeCalls, 1);
        assert.deepEqual(cacheOptionsSeen, [{
            cacheDirectory: path.resolve('cache', 'file-scans'),
            maxCacheBytes: 1024,
            maxEntryAgeMs: 2000,
        }]);

        await loader.buildProjectIndex(path.resolve('project', 'again.k'));
        assert.equal(createdPools.length, 2);
        assert.deepEqual(createdPools[1].fileScanCacheOptions, {
            maxCacheBytes: 1024,
            maxEntryAgeMs: 2000,
        });
        await loader.dispose();
    });
});
