'use strict';
const assert = require('assert');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const extensionModule = require("../../src/extension");
const {
    resolveWorkspaceReferenceSearch,
    handleWorkspaceReferenceSearchCommand,
    workspaceReferenceSearchPosition
} = extensionModule._internals;
const {
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting
} = extensionModule._internals;

describe('manual workspace reference text search', () => {
    function materialReferenceDocument(filePath, value = '1001') {
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '         1       7.8     210.0       0.3     400.0       0.0',
            [0, 0, value, 0, 0].map(item => String(item).padStart(10)).join(''),
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        doc.version = 7;
        return doc;
    }

    const emptyFileIndex = () => ({
        keywordBlocks: [],
        parameterEvents: [],
        referenceDefinitions: { curves: [], tables: [], genericDefinitions: [] },
    });

    let originalExecuteCommand;
    let originalGetConfiguration;
    let originalStatusMessage;

    beforeEach(() => {
        originalExecuteCommand = vscodeMock.commands.executeCommand;
        originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        originalStatusMessage = vscodeMock.window.setStatusBarMessage;
    });

    afterEach(() => {
        vscodeMock.commands.executeCommand = originalExecuteCommand;
        vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        vscodeMock.window.setStatusBarMessage = originalStatusMessage;
        vscodeMock.window.activeTextEditor = null;
        clearReferenceIndexCacheForTesting();
    });

    it('re-parses the active field and ignores a forged command ID', async () => {
        const filePath = path.resolve('workspace-search', 'main.k');
        const document = materialReferenceDocument(filePath);
        vscodeMock.window.activeTextEditor = {
            document,
            selection: { active: new vscodeMock.Position(2, 24) },
        };
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'additionalExtensions'
                ? ['dat', '.incl', '.K', '*.unsafe']
                : key === 'associations' ? { '**/models/*.inp': 'lsdyna', '**/other/*.dat': 'plaintext' } : defaultValue,
        });
        const calls = [];
        const statuses = [];
        vscodeMock.commands.executeCommand = async (command, args) => {
            calls.push({ command, args });
        };
        vscodeMock.window.setStatusBarMessage = (message, timeout) => {
            statuses.push({ message, timeout });
            return { dispose() {} };
        };

        const result = await handleWorkspaceReferenceSearchCommand({
            filePath,
            lineIndex: 2,
            character: 20,
            documentVersion: 7,
            id: 9999,
            targetKinds: ['material'],
        });

        assert.equal(result.id, 1001);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].command, 'workbench.action.findInFiles');
        assert.deepEqual(calls[0].args, {
            query: '1001',
            triggerSearch: true,
            isRegex: false,
            isCaseSensitive: false,
            matchWholeWord: true,
            filesToInclude: '**/*.k,**/*.key,**/*.dyna,**/*.asc,**/*.dyn,**/*.dynain,**/*.dat,**/*.incl,**/dynain,**/models/*.inp',
            filesToExclude: '**/other/*.dat',
        });
        assert.equal(Object.hasOwn(calls[0].args, 'useExcludeSettingsAndIgnoreFiles'), false);
        assert.ok(statuses[0].message.includes('text'));
    });

    it('uses the cached Include occurrence to search the effective ID after IDFOFF', async () => {
        const rootFile = path.resolve('workspace-search', 'root.k');
        const sourceFile = path.resolve('workspace-search', 'included-material.k');
        const document = materialReferenceDocument(sourceFile, '1001');
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, sourceFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:source',
                    fromFile: rootFile,
                    filePath: sourceFile,
                    fileName: path.basename(sourceFile),
                    lineIndex: 1,
                    keyword: '*INCLUDE_TRANSFORM',
                    transform: {
                        offsets: {
                            idfoff: { kind: 'numeric', raw: '100', value: 100 },
                        },
                    },
                }],
            },
            fileIndexes: new Map([
                [rootFile, emptyFileIndex()],
                [sourceFile, emptyFileIndex()],
            ]),
        });
        vscodeMock.window.activeTextEditor = {
            document,
            selection: { active: new vscodeMock.Position(2, 24) },
        };
        const calls = [];
        vscodeMock.commands.executeCommand = async (command, args) => calls.push({ command, args });

        const resolved = resolveWorkspaceReferenceSearch(
            document,
            new vscodeMock.Position(2, 24)
        );
        const result = await handleWorkspaceReferenceSearchCommand({
            filePath: sourceFile,
            lineIndex: 2,
            character: 20,
            documentVersion: 7,
            projectRootFile: rootFile,
        });

        assert.equal(resolved.id, 1101);
        assert.equal(resolved.analysis.transformResolution.offset, 100);
        assert.equal(result.id, 1101);
        assert.equal(calls[0].args.query, '1101');

        const staleContext = await handleWorkspaceReferenceSearchCommand({
            filePath: sourceFile,
            lineIndex: 2,
            character: 20,
            documentVersion: 7,
            projectRootFile: path.resolve('workspace-search', 'other-root.k'),
        });
        assert.equal(staleContext, null);
        assert.equal(calls.length, 1);
    });

    it('fails open when the hover source is stale or the parameter remains dynamic', async () => {
        const filePath = path.resolve('workspace-search', 'stale.k');
        const document = materialReferenceDocument(filePath);
        vscodeMock.window.activeTextEditor = {
            document,
            selection: { active: new vscodeMock.Position(2, 24) },
        };
        let executeCount = 0;
        const statuses = [];
        vscodeMock.commands.executeCommand = async () => { executeCount += 1; };
        vscodeMock.window.setStatusBarMessage = message => {
            statuses.push(message);
            return { dispose() {} };
        };

        assert.equal(workspaceReferenceSearchPosition(vscodeMock.window.activeTextEditor, {
            filePath,
            lineIndex: 2,
            character: 20,
            documentVersion: 6,
        }), null);
        assert.equal(await handleWorkspaceReferenceSearchCommand({
            filePath,
            lineIndex: 2,
            character: 20,
            documentVersion: 6,
        }), null);

        const parameterDocument = materialReferenceDocument(filePath, '&CID');
        vscodeMock.window.activeTextEditor = {
            document: parameterDocument,
            selection: { active: new vscodeMock.Position(2, 24) },
        };
        assert.equal(await handleWorkspaceReferenceSearchCommand(), null);
        assert.equal(executeCount, 0);
        assert.equal(statuses.length, 2);
    });

    it('uses the current file value when main-deck context is ambiguous', async () => {
        const rootA = path.resolve('workspace-search', 'root-a.k');
        const rootB = path.resolve('workspace-search', 'root-b.k');
        const sourceFile = path.resolve('workspace-search', 'shared.k');
        const document = materialReferenceDocument(sourceFile);
        for (const [rootFile, offset] of [[rootA, 100], [rootB, 200]]) {
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sourceFile],
                graph: {
                    includeOccurrences: [{
                        occurrenceId: `${rootFile}:source`,
                        fromFile: rootFile,
                        filePath: sourceFile,
                        fileName: path.basename(sourceFile),
                        lineIndex: 1,
                        keyword: '*INCLUDE_TRANSFORM',
                        transform: {
                            offsets: {
                                idfoff: { kind: 'numeric', raw: String(offset), value: offset },
                            },
                        },
                    }],
                },
                fileIndexes: new Map([
                    [rootFile, emptyFileIndex()],
                    [sourceFile, emptyFileIndex()],
                ]),
            });
        }
        vscodeMock.window.activeTextEditor = {
            document,
            selection: { active: new vscodeMock.Position(2, 24) },
        };
        let executeCount = 0;
        vscodeMock.commands.executeCommand = async () => { executeCount += 1; };

        const resolved = resolveWorkspaceReferenceSearch(
            document,
            new vscodeMock.Position(2, 24)
        );
        const result = await handleWorkspaceReferenceSearchCommand();

        assert.notEqual(resolved?.unavailableReason, 'project-root-ambiguous');
        assert.equal(result.id, 1001);
        assert.equal(executeCount, 1);
    });

    it('keeps search planning bounded near the tail of an unindexed million-line deck', async () => {
        const functionalOnly = process.env.LSDYNA_CI_FUNCTIONAL_ONLY === '1';
        const filePath = path.resolve('workspace-search', 'million-line.k');
        const lineCount = 1_000_000;
        const keywordLine = lineCount - 3;
        const cardOne = '         1       7.8     210.0       0.3     400.0       0.0';
        const cardTwo = [0, 0, 1001, 0, 0].map(item => String(item).padStart(10)).join('');
        let reads = 0;
        const document = {
            languageId: 'lsdyna',
            version: 1,
            isDirty: false,
            lineCount,
            uri: { fsPath: filePath },
            lineAt(line) {
                reads += 1;
                let text = '';
                if (line === 0) text = '*KEYWORD';
                else if (line === keywordLine) text = '*MAT_PIECEWISE_LINEAR_PLASTICITY';
                else if (line === keywordLine + 1) text = cardOne;
                else if (line === keywordLine + 2) text = cardTwo;
                return { text, range: new vscodeMock.Range(line, 0, line, text.length) };
            },
        };
        vscodeMock.window.activeTextEditor = {
            document,
            selection: { active: new vscodeMock.Position(lineCount - 1, 24) },
        };
        let searchCount = 0;
        vscodeMock.commands.executeCommand = async (command, args) => {
            assert.equal(command, 'workbench.action.findInFiles');
            assert.equal(args.query, '1001');
            searchCount += 1;
        };

        const samples = [];
        for (let index = 0; index < (functionalOnly ? 3 : 100); index++) {
            const started = performance.now();
            const result = await handleWorkspaceReferenceSearchCommand();
            samples.push(performance.now() - started);
            assert.equal(result.id, 1001);
        }
        samples.sort((left, right) => left - right);
        const p95 = samples[Math.floor(samples.length * 0.95)];
        if (!functionalOnly && process.env.LSDYNA_BENCHMARK_LOG === '1') {
            const p50 = samples[Math.floor(samples.length * 0.50)];
            const p99 = samples[Math.floor(samples.length * 0.99)];
            console.log(
                `    workspace text search planning: P50 ${p50.toFixed(3)} ms, ` +
                `P95 ${p95.toFixed(3)} ms, P99 ${p99.toFixed(3)} ms, ` +
                `${(reads / samples.length).toFixed(1)} lineAt/call`,
            );
        }

        assert.equal(searchCount, samples.length);
        assert.ok(reads < samples.length * 40, `expected bounded source reads, got ${reads}`);
        if (!functionalOnly) assert.ok(p95 < 5, `expected workspace search planning P95 <5 ms, got ${p95.toFixed(3)} ms`);
    });
});
