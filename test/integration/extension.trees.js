'use strict';
const { makeTemp } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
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
    searchFileFromPaths,
    collectIncludeFiles,
    shouldSkipAutomaticDocumentScan
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// LsdynaIncludeTreeProvider
// ---------------------------------------------------------------------------

describe('LsdynaIncludeTreeProvider', () => {
    it('builds include trees without readFileSync on scanned files', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-tree-'));
        const submodelsDir = path.join(tempRoot, 'submodels');
        const mainFile = path.join(tempRoot, 'main.k');
        const aFile = path.join(tempRoot, 'a.key');
        const bFile = path.join(submodelsDir, 'b.key');

        fs.mkdirSync(submodelsDir);
        fs.writeFileSync(mainFile, '*INCLUDE_PATH_RELATIVE\nsubmodels\n*INCLUDE\na.key\nb.key\n');
        fs.writeFileSync(aFile, '*KEYWORD\n');
        fs.writeFileSync(bFile, '*KEYWORD\n');

        const provider = new LsdynaIncludeTreeProvider({ searchFileFromPaths });
        const originalReadFileSync = fs.readFileSync;
        fs.readFileSync = function patchedReadFileSync(filePath) {
            if (filePath === mainFile || filePath === aFile || filePath === bFile) {
                throw new Error('include tree scanning should not use readFileSync for deck files');
            }
            return originalReadFileSync.apply(this, arguments);
        };

        try {
            const root = await provider._buildItem(mainFile, new Set(), { report() {} });
            assert.deepEqual(
                root.children.map(child => child.filePath).sort(),
                [aFile, bFile].sort()
            );
        } finally {
            fs.readFileSync = originalReadFileSync;
        }
    });

    it('builds include tree items from a project snapshot', () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-tree-'));
        const mainFile = path.join(tempRoot, 'main.k');
        const aFile = path.join(tempRoot, 'a.key');
        const bFile = path.join(tempRoot, 'b.key');

        fs.writeFileSync(mainFile, '*KEYWORD\n');
        fs.writeFileSync(aFile, '*KEYWORD\n');
        fs.writeFileSync(bFile, '*KEYWORD\n');

        const provider = new LsdynaIncludeTreeProvider({ searchFileFromPaths });
        const snapshot = {
            graph: {
                toTree(filePath) {
                    assert.equal(filePath, mainFile);
                    return {
                        filePath: mainFile,
                        children: [
                            {
                                filePath: aFile,
                                children: [
                                    {
                                        filePath: bFile,
                                        children: [],
                                    },
                                ],
                            },
                        ],
                    };
                },
            },
        };

        {
            const root = provider._buildRootFromSnapshot(snapshot, mainFile);
            assert.equal(root.filePath, mainFile);
            assert.deepEqual(root.children.map(child => child.filePath), [aFile]);
            assert.deepEqual(root.children[0].children.map(child => child.filePath), [bFile]);
        }
    });

    it('preserves missing include nodes when building tree items from a project snapshot', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-tree-'));
        const mainFile = path.join(tempRoot, 'main.k');
        const childFile = path.join(tempRoot, 'child.key');
        const missingFile = path.join(tempRoot, 'missing.key');
        const provider = new LsdynaIncludeTreeProvider({ searchFileFromPaths });

        fs.writeFileSync(mainFile, '*INCLUDE\nchild.key\nmissing.key\n', 'utf8');
        fs.writeFileSync(childFile, '*KEYWORD\n', 'utf8');

        {
            const snapshot = await buildProjectIndex(mainFile);
            const root = provider._buildRootFromSnapshot(snapshot, mainFile);

            assert.deepEqual(root.children.map(child => child.filePath), [childFile, missingFile]);
            assert.equal(root.children[1].description, 'missing');
            assert.equal(root.children[1].command, undefined);
            assert.equal(root.children[1].collapsibleState, vscodeMock.TreeItemCollapsibleState.None);
        }
    });

    it('preserves duplicate missing include nodes when building tree items from a project snapshot', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-tree-'));
        const mainFile = path.join(tempRoot, 'main.k');
        const childFile = path.join(tempRoot, 'child.key');
        const missingFile = path.join(tempRoot, 'missing.key');
        const provider = new LsdynaIncludeTreeProvider({ searchFileFromPaths });

        fs.writeFileSync(mainFile, '*INCLUDE\nmissing.key\nmissing.key\nchild.key\n', 'utf8');
        fs.writeFileSync(childFile, '*KEYWORD\n', 'utf8');

        {
            const snapshot = await buildProjectIndex(mainFile);
            const root = provider._buildRootFromSnapshot(snapshot, mainFile);

            assert.deepEqual(root.children.map(child => child.filePath), [missingFile, missingFile, childFile]);
            assert.equal(root.children[0].description, 'missing');
            assert.equal(root.children[1].description, 'missing');
            assert.equal(root.children[0].command, undefined);
            assert.equal(root.children[1].command, undefined);
        }
    });

    it('uses the shared project snapshot loader during scans when available', async () => {
        const rootFile = path.join('project', 'snapshot-root', 'main.k');
        const aFile = path.join('project', 'snapshot-root', 'a.key');
        const cancellationToken = { isCancellationRequested: false };
        let progressOptions = null;
        const provider = new LsdynaIncludeTreeProvider({
            searchFileFromPaths() {
                throw new Error('searchFileFromPaths should not be used when loadProjectSnapshot is available');
            },
            loadProjectSnapshot: async (filePath, _options, _onProgress, token) => {
                assert.equal(filePath, rootFile);
                assert.equal(token.isCancellationRequested, cancellationToken.isCancellationRequested);
                return {
                    graph: {
                        toTree(treeRootFile) {
                            assert.equal(treeRootFile, rootFile);
                            return {
                                filePath: rootFile,
                                children: [
                                    { filePath: aFile, children: [] },
                                ],
                            };
                        },
                    },
                };
            },
        });
        const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
        const originalWithProgress = vscodeMock.window.withProgress;
        const originalProgressLocation = vscodeMock.ProgressLocation;

        vscodeMock.window.activeTextEditor = {
            document: {
                languageId: 'lsdyna',
                uri: { fsPath: rootFile },
            },
        };
        vscodeMock.window.withProgress = async (options, task) => {
            progressOptions = options;
            return task({ report() {} }, cancellationToken);
        };
        vscodeMock.ProgressLocation = { Notification: 15 };

        try {
            const scanResult = await provider.scan();

            assert.ok(provider.root);
            assert.equal(provider.root.filePath, rootFile);
            assert.equal(scanResult.rootFile, rootFile);
            assert.ok(scanResult.snapshot.graph);
            assert.deepEqual(provider.root.children.map(child => child.filePath), [aFile]);
            assert.deepEqual(progressOptions.location, { viewId: 'lsdynaIncludeTree' });
            assert.equal(progressOptions.cancellable, undefined);
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            vscodeMock.window.withProgress = originalWithProgress;
            vscodeMock.ProgressLocation = originalProgressLocation;
        }
    });

    it('keeps final include decorations consistent after a file disappears between scan stages', async () => {
        const directory = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-stages-'));
        const rootFile = path.join(directory, 'main.k');
        const childFile = path.join(directory, 'child.k');
        fs.writeFileSync(rootFile, '*INCLUDE\nchild.k\n');
        fs.writeFileSync(childFile, '*KEYWORD\n');
        const { normalizePathKey, LsdynaFileDecorationProvider } = extensionModule._internals;
        const childKey = normalizePathKey(childFile);
        const provider = new LsdynaIncludeTreeProvider({
            loadProjectSnapshot: async (_root, _options, onProgress) => {
                const snapshot = await buildProjectIndex(rootFile);
                onProgress({ type: 'structureReady', snapshot });
                assert.equal(provider.root.children[0].contextValue, 'file');
                fs.unlinkSync(childFile);
                return snapshot;
            },
        });
        const originalEditor = vscodeMock.window.activeTextEditor;
        const originalProgress = vscodeMock.window.withProgress;
        const originalLocation = vscodeMock.ProgressLocation;
        vscodeMock.ProgressLocation = { Window: 10 };
        vscodeMock.window.activeTextEditor = { document: fakeDoc('*INCLUDE\nchild.k\n', rootFile) };
        vscodeMock.window.withProgress = async (_options, task) => task({ report() {} }, {});
        try {
            const result = await provider.scan();
            assert.equal(Boolean(result.snapshot.graph.toTree(rootFile).children[0].missing), false);
            assert.equal(provider.scanPhase, 'complete');
            assert.equal(provider.root.children[0].contextValue, 'file-missing');
            assert.equal(provider.root.children[0].command, undefined);
            assert.equal(provider.listSearchEntries().find(entry => entry.filePath === childFile).missing, true);
            assert.equal(provider.missingPaths.has(childKey), true);
            assert.equal(provider.resolvedPaths.has(childKey), false);
            const decoration = new LsdynaFileDecorationProvider(provider).provideFileDecoration({ scheme: 'file', fsPath: childFile });
            assert.equal(decoration.badge, '!');
        } finally {
            vscodeMock.window.activeTextEditor = originalEditor;
            vscodeMock.window.withProgress = originalProgress;
            vscodeMock.ProgressLocation = originalLocation;
        }
    });

    it('does not publish a completed include scan when current file metadata is inaccessible', async () => {
        const directory = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-access-'));
        const rootFile = path.join(directory, 'main.k');
        const childFile = path.join(directory, 'child.k');
        fs.writeFileSync(rootFile, '*INCLUDE\nchild.k\n');
        fs.writeFileSync(childFile, '*KEYWORD\n');
        const originalStat = fs.statSync;
        const failure = Object.assign(new Error('fixture metadata access denied'), { code: 'EACCES' });
        const provider = new LsdynaIncludeTreeProvider({
            loadProjectSnapshot: async (_root, _options, onProgress) => {
                const snapshot = await buildProjectIndex(rootFile);
                onProgress({ type: 'structureReady', snapshot });
                fs.statSync = function (file) {
                    if (file === childFile) throw failure;
                    return originalStat.apply(this, arguments);
                };
                return snapshot;
            },
        });
        const originalEditor = vscodeMock.window.activeTextEditor;
        const originalProgress = vscodeMock.window.withProgress;
        const originalLocation = vscodeMock.ProgressLocation;
        vscodeMock.ProgressLocation = { Window: 10 };
        vscodeMock.window.activeTextEditor = { document: fakeDoc('*INCLUDE\nchild.k\n', rootFile) };
        vscodeMock.window.withProgress = async (_options, task) => task({ report() {} }, {});
        try {
            await assert.rejects(provider.scan(), error => error === failure);
            assert.equal(provider.scanPhase, 'incomplete');
            assert.strictEqual(provider.root, provider.structureRoot);
            assert.equal(provider.missingPaths.size, 0);
        } finally {
            fs.statSync = originalStat;
            vscodeMock.window.activeTextEditor = originalEditor;
            vscodeMock.window.withProgress = originalProgress;
            vscodeMock.ProgressLocation = originalLocation;
        }
    });

    it('keeps the previous include tree when a cancellable project scan stops', async () => {
        const rootFile = path.join('project', 'cancelled-include', 'main.k');
        const cancellationToken = { isCancellationRequested: false };
        const previousRoot = { filePath: 'previous.k', children: [] };
        const provider = new LsdynaIncludeTreeProvider({
            loadProjectSnapshot: async (_filePath, _options, onProgress) => {
                onProgress({ files: [rootFile] });
                cancellationToken.isCancellationRequested = true;
                const error = new Error('cancelled fixture');
                error.name = 'CancellationError';
                throw error;
            },
        });
        provider.root = previousRoot;
        provider.resolvedPaths.set('previous', '1 KB');
        const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
        const originalWithProgress = vscodeMock.window.withProgress;
        const originalProgressLocation = vscodeMock.ProgressLocation;
        vscodeMock.window.activeTextEditor = {
            document: { languageId: 'lsdyna', uri: { fsPath: rootFile } },
        };
        vscodeMock.window.withProgress = async (_options, task) =>
            task({ report() {} }, cancellationToken);
        vscodeMock.ProgressLocation = { Notification: 15 };

        try {
            await provider.scan();
            assert.strictEqual(provider.root, previousRoot);
            assert.equal(provider.resolvedPaths.get('previous'), '1 KB');
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            vscodeMock.window.withProgress = originalWithProgress;
            vscodeMock.ProgressLocation = originalProgressLocation;
        }
    });
});

// ---------------------------------------------------------------------------
// LsdynaKeywordIndexProvider
// ---------------------------------------------------------------------------

describe('LsdynaKeywordIndexProvider', () => {
    it('builds keyword roots from a project snapshot', () => {
        const rootDir = path.join('project', 'snapshot-root');
        const aFile = path.join(rootDir, 'submodels', 'a.key');
        const bFile = path.join(rootDir, 'b.key');
        const provider = new LsdynaKeywordIndexProvider();
        const snapshot = {
            keywordMap: new Map([
                ['PART', [
                    { filePath: aFile, lineIndex: 1 },
                    { filePath: bFile, lineIndex: 7 },
                ]],
                ['MAT_ELASTIC', [
                    { filePath: bFile, lineIndex: 4 },
                ]],
            ]),
        };

        const roots = provider._buildRootsFromSnapshot(snapshot, rootDir);

        assert.deepEqual(roots.map(item => item.label), ['MAT_ELASTIC', 'PART']);
        assert.deepEqual(
            roots[1].children.map(child => child.command.arguments),
            [
                [aFile, 1],
                [bFile, 7],
            ]
        );
    });

    it('uses the project snapshot during recursive scans when available', async () => {
        const rootFile = path.join('project', 'snapshot-root', 'main.k');
        const provider = new LsdynaKeywordIndexProvider({
            collectIncludeFiles: async () => {
                throw new Error('collectIncludeFiles should not be called when loadProjectSnapshot is available');
            },
            loadProjectSnapshot: async (filePath) => {
                assert.equal(filePath, rootFile);
                return {
                    keywordMap: new Map([
                        ['PART', [{ filePath: rootFile, lineIndex: 2 }]],
                    ]),
                };
            },
            shouldSkipAutomaticDocumentScan,
        });
        const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
        const originalWithProgress = vscodeMock.window.withProgress;
        const originalProgressLocation = vscodeMock.ProgressLocation;

        vscodeMock.window.activeTextEditor = {
            document: {
                languageId: 'lsdyna',
                uri: { fsPath: rootFile },
            },
        };
        vscodeMock.window.withProgress = async (_options, task) => task({ report() {} });
        vscodeMock.ProgressLocation = { Notification: 15 };

        try {
            await provider.scan();

            assert.equal(provider._mode, 'recursive');
            assert.deepEqual(provider.roots.map(item => item.label), ['PART']);
            assert.deepEqual(
                provider.roots[0].children.map(child => child.command.arguments),
                [[rootFile, 2]]
            );
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveTextEditor;
            vscodeMock.window.withProgress = originalWithProgress;
            vscodeMock.ProgressLocation = originalProgressLocation;
        }
    });

    it('yields during large single-file keyword scans', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-keyword-index-'));
        const bigFile = path.join(tempRoot, 'big.k');
        const lines = ['*KEYWORD'];
        for (let i = 0; i < 50000; i++) lines.push(`$ line ${i}`);
        fs.writeFileSync(bigFile, lines.join('\n'));

        const provider = new LsdynaKeywordIndexProvider({ collectIncludeFiles, shouldSkipAutomaticDocumentScan });
        const originalSetImmediate = global.setImmediate;
        let yieldCount = 0;
        global.setImmediate = (callback, ...args) => {
            yieldCount++;
            callback(...args);
            return yieldCount;
        };

        try {
            await provider._buildRootsAsync([bigFile], tempRoot);
            assert.ok(yieldCount >= 2, `expected at least 2 yields, got ${yieldCount}`);
        } finally {
            global.setImmediate = originalSetImmediate;
        }
    });
});
