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
    fieldReferenceAtPosition,
    inferIndexedEntityQueryTarget,
    resolveEntityReferenceCursorEditor,
    activeUnsynchronizedLargeFileUri,
    activeLargeFileViewerUri,
    presentIndexedEntityQueryResult,
    handleIndexedEntityIdQueryCommand,
    refreshCurrentEntityReferenceQuery,
    refreshStoredEntityReferenceQuery,
    prepareIndexedEntityQuerySnapshot,
    refreshCurrentEntityQueryAfterProjectScan
} = extensionModule._internals;
const {
    buildProjectIndex
} = require("../../src/core/project/projectIndexer");
const {
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting
} = extensionModule._internals;

describe('indexed entity ID query command', () => {
    it('keeps the query command and replaces its menu with the large-file entry', () => {
        const manifest = require('../../package.json');
        assert.ok(manifest.contributes.commands.some(item => item.command === 'extension.queryLsdynaEntityId'));
        assert.ok(!manifest.contributes.menus['editor/context'].some(item => item.command === 'extension.queryLsdynaEntityId'));
        for (const menu of ['editor/context', 'explorer/context']) {
            const item = manifest.contributes.menus[menu].find(item => item.command === 'extension.openLsdynaLargeFileViewer');
            assert.ok(item?.when.includes('resourceLangId == lsdyna'));
            assert.ok(!item.when.includes('resourceExtname'));
        }
    });

    it('contributes the object-reference webview and preserves its command IDs', () => {
        const manifest = require("../../package.json");
        const views = manifest.contributes.views['lsdyna-includes'];
        assert.equal(views.find(view => view.id === 'lsdynaEntityReferences').type, 'webview');
        const commands = new Set(manifest.contributes.commands.map(command => command.command));
        for (const command of [
            'extension.entityReferences.refresh', 'extension.entityReferences.pin',
            'extension.entityReferences.unpin', 'extension.entityReferences.remove',
            'extension.entityReferences.clear', 'extension.entityReferences.next',
            'extension.entityReferences.previous', 'extension.entityReferences.openSide',
            'extension.entityReferences.openCurrent',
        ]) {
            assert.ok(commands.has(command), `missing ${command}`);
        }
        const keybindings = manifest.contributes.keybindings || [];
        assert.equal(keybindings.some(binding => binding.command.startsWith('extension.entityReferences.')), false);
        const editorContext = manifest.contributes.menus['editor/context'] || [];
        assert.ok(!editorContext.some(item => item.command === 'extension.entityReferences.refresh'));
        const viewTitle = manifest.contributes.menus['view/title'] || [];
        assert.ok(viewTitle.some(item =>
            item.command === 'extension.entityReferences.refresh' &&
            item.when === 'view == lsdynaEntityReferences && !lsdynaEntityReferences.scanRunning',
        ));
        const itemContext = manifest.contributes.menus['view/item/context'] || [];
        assert.equal(itemContext.some(item => item.command.startsWith('extension.entityReferences.')), false);
    });



    it('refreshes from the current cursor and clears the current query when no entity is under it', async () => {
        const refreshState = { revision: 0 };
        const calls = [];
        let current = { key: 'old', identity: { targetKind: 'curve', id: 1 } };
        const provider = {
            getCurrentSession: () => current,
            markLoading: session => calls.push({ type: 'loading', session }),
            clearCurrent: () => { calls.push({ type: 'clear' }); current = null; return true; },
        };
        const target = { targetKind: 'curve', id: 1000001, filePath: 'deck.key', line: 2, character: 5 };
        const refreshed = await refreshCurrentEntityReferenceQuery(
            {}, provider, refreshState,
            {
                inferTarget: () => target,
                runQuery: async (_indexClient, actualTarget, options) => {
                    calls.push({ type: 'query', actualTarget, current: options.isCurrentRequest() });
                    return { state: 'complete', locations: [], querySession: { key: 'new' } };
                },
            },
        );
        assert.equal(refreshed.state, 'complete');
        assert.deepEqual(calls.map(call => call.type), ['loading', 'query']);
        assert.deepEqual(calls[1].actualTarget, target);
        assert.equal(calls[1].current, true);

        const cleared = await refreshCurrentEntityReferenceQuery(
            {}, provider, refreshState,
            { inferTarget: () => null, runQuery: async () => { throw new Error('must not query'); } },
        );
        assert.equal(cleared, null);
        assert.equal(calls.at(-1).type, 'clear');
    });

    it('does not publish a superseded current refresh and leaves failures retryable', async () => {
        const refreshState = { revision: 0 };
        const published = [];
        const loading = [];
        let clearCount = 0;
        const provider = {
            current: { key: 'old' },
            getCurrentSession() { return this.current; },
            markLoading(session) { loading.push(session); },
            clearCurrent() { clearCount += 1; this.current = null; return true; },
        };
        let releaseFirst;
        const firstGate = new Promise(resolve => { releaseFirst = resolve; });
        const runQuery = async (_indexClient, target, options) => {
            if (target.id === 1) {
                await firstGate;
                if (!options.isCurrentRequest()) return null;
            }
            published.push(target.id);
            return { state: 'complete', locations: [], querySession: { key: String(target.id) } };
        };
        const first = refreshCurrentEntityReferenceQuery({}, provider, refreshState, {
            inferTarget: () => ({ targetKind: 'curve', id: 1 }), runQuery,
        });
        const second = refreshCurrentEntityReferenceQuery({}, provider, refreshState, {
            inferTarget: () => ({ targetKind: 'curve', id: 2 }), runQuery,
        });
        await second;
        releaseFirst();
        await first;
        assert.deepEqual(published, [2]);
        assert.equal(loading.length, 2);

        const failed = await refreshCurrentEntityReferenceQuery({}, provider, refreshState, {
            inferTarget: () => ({ targetKind: 'curve', id: 3 }),
            runQuery: async () => { throw new Error('query failed'); },
            logError: () => {},
        });
        assert.equal(failed, null);
        assert.equal(clearCount, 1);
    });

    it('refreshes a stale stored query using its saved identity and scope', async () => {
        const refreshState = { revision: 0 };
        const session = {
            key: 'curve:1000001',
            identity: {
                targetKind: 'curve', id: 1000001,
                scope: { kind: 'single-file', filePath: path.resolve('stale.key') },
            },
            state: 'stale',
        };
        const calls = [];
        const provider = {
            getSession: target => target === session ? session : null,
            markLoading: value => calls.push({ type: 'loading', value }),
            markNeedsRefresh: (value, reasons) => calls.push({ type: 'needs-refresh', value, reasons }),
        };
        const result = await refreshStoredEntityReferenceQuery({}, provider, refreshState, session, {
            runQuery: async (_indexClient, target, options) => {
                calls.push({ type: 'query', target, scope: options.scopeIdentity });
                return { state: 'complete', locations: [{ role: 'definition' }], querySession: session };
            },
        });
        assert.equal(result.state, 'complete');
        assert.deepEqual(calls.map(call => call.type), ['loading', 'query']);
        assert.deepEqual(calls[1].target, { targetKind: 'curve', id: 1000001 });
        assert.deepEqual(calls[1].scope, session.identity.scope);
    });

    it('promotes the current single-file query after its root Include tree finishes scanning', async () => {
        const rootFile = path.resolve('entity-query-scan', 'root.k');
        const snapshot = { scope: 'project', rootFile, files: [rootFile] };
        const session = {
            pinned: false,
            identity: {
                targetKind: 'material', id: 2000102,
                scope: { kind: 'single-file', filePath: rootFile },
            },
        };
        const calls = [];
        const result = await refreshCurrentEntityQueryAfterProjectScan(
            { rootFile, snapshot },
            { getActiveSession: () => session },
            async (active, scanResult) => {
                calls.push({ active, scanResult });
                return { state: 'partial', locations: [{ role: 'definition' }] };
            },
        );

        assert.equal(result.state, 'partial');
        assert.equal(calls.length, 1);
        assert.strictEqual(calls[0].active, session);
        assert.strictEqual(calls[0].scanResult.snapshot, snapshot);

        session.pinned = true;
        assert.equal(await refreshCurrentEntityQueryAfterProjectScan(
            { rootFile, snapshot },
            { getActiveSession: () => session },
            async () => { throw new Error('pinned query must not be promoted'); },
        ), null);
    });

    it('routes saved sidebar queries to worker pages without loading host snapshots', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-worker-command-'));
        const filePath = path.join(tempRoot, 'main.key');
        fs.writeFileSync(filePath, '*MAT_ELASTIC\n1\n');
        const documents = vscodeMock.workspace.textDocuments;
        vscodeMock.workspace.textDocuments = [];
        try {
            const requests = [];
            const result = await handleIndexedEntityIdQueryCommand({
                loadProjectSnapshot: () => { throw new Error('Host snapshot must not load'); },
                queryEntity: async request => {
                    requests.push(request);
                    return { status: 'ready', revision: 'r1', result: { state: 'complete', locations: [],
                        page: { counts: { definition: 0, reference: 0 }, next: {} } } };
                },
            }, { targetKind: 'material', id: 1 }, {
                scopeIdentity: { kind: 'single-file', filePath }, presentResult: false,
                entityReferenceProvider: { publish: (_identity, value) => ({ ...value }), getSession: () => null },
                runWithProgress: operation => operation(),
            });
            assert.equal(result.state, 'complete');
            assert.equal(requests.length, 1);
            assert.equal(requests[0].rootFile, filePath);
            assert.equal(requests[0].scope, 'single-file');
            vscodeMock.workspace.textDocuments = [{ isDirty: true }];
            assert.deepEqual(await result.loadPage({ offset: 200 }), { status: 'stale' });
            assert.equal(requests.length, 1);
        } finally { vscodeMock.workspace.textDocuments = documents; }
    });

    it('queries the active disk file without requiring an active TextDocument', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-command-'));
        const filePath = path.join(tempRoot, 'large.key');
        fs.writeFileSync(filePath, '*MAT_ELASTIC\n   2000101\n', 'utf8');
        const snapshot = {
            scope: 'single-file',
            rootFile: filePath,
            files: [filePath],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map(),
        };
        const calls = [];
        const originalTabGroups = vscodeMock.window.tabGroups;
        try {
            vscodeMock.window.activeTextEditor = null;
            vscodeMock.window.tabGroups = {
                ...originalTabGroups,
                activeTabGroup: { activeTab: { input: { uri: { fsPath: filePath } } } },
            };
            const result = await handleIndexedEntityIdQueryCommand(
                { loadProjectSnapshot: async () => { throw new Error('unexpected default load'); } },
                { targetKind: 'material', id: '2000101' },
                {
                    prepareSnapshot: async value => ({ state: 'ready', snapshot: value, reasons: [] }),
                    loadSnapshot: async (requestedPath, token) => {
                        calls.push({ type: 'load', requestedPath, token });
                        return snapshot;
                    },
                    query: async request => {
                        calls.push({ type: 'query', request });
                        return {
                            state: 'complete',
                            id: 2000101,
                            targetKind: 'material',
                            locations: [
                                {
                                    role: 'definition', keyword: '*MAT_ELASTIC', fieldName: 'MID',
                                    filePath, line: 1, startCharacter: 3, endCharacter: 10,
                                },
                                {
                                    role: 'reference', keyword: '*PART', fieldName: 'MID',
                                    filePath, line: 8, startCharacter: 23, endCharacter: 30,
                                },
                            ],
                            reasons: [],
                        };
                    },
                    entityReferenceProvider: {
                        publish: (identity, queryResult) => {
                            calls.push({ type: 'publish', identity, queryResult });
                            return { key: 'material:2000101', identity };
                        },
                        revealSession: async session => calls.push({ type: 'reveal', session }),
                    },
                    presentResult: async queryResult => calls.push({ type: 'present', queryResult }),
                    runWithProgress: operation => operation(null, null),
                },
            );

            assert.equal(result.state, 'complete');
            assert.equal(result.id, 2000101);
            assert.equal(calls[0].type, 'load');
            assert.equal(calls[0].requestedPath, filePath);
            assert.equal(calls[1].type, 'publish');
            assert.equal(calls[1].queryResult.state, 'loading');
            assert.equal(calls[2].type, 'query');
            assert.strictEqual(calls[2].request.snapshot, snapshot);
            assert.equal(calls[2].request.targetKind, 'material');
            assert.equal(calls[2].request.id, 2000101);
            assert.equal(calls[3].type, 'publish');
            assert.deepEqual(calls[3].identity, {
                targetKind: 'material',
                id: 2000101,
                scope: { kind: 'single-file', filePath },
            });
            assert.equal(calls[4].type, 'present');
        } finally {
            vscodeMock.window.tabGroups = originalTabGroups;
        }
    });

    it('uses cursor inference and delegates missing input to the webview form', async () => {
        const snapshot = { scope: 'single-file', fileIndexes: new Map() };
        const run = async options => handleIndexedEntityIdQueryCommand(
            { loadProjectSnapshot: async () => snapshot },
            null,
            {
                scope: { kind: 'single-file', filePath: path.resolve('query.key'), snapshot },
                prepareSnapshot: async value => ({ state: 'ready', snapshot: value }),
                query: async request => ({
                    state: 'complete', locations: [], reasons: [],
                    id: request.id, targetKind: request.targetKind,
                }),
                presentResult: false,
                runWithProgress: operation => operation(null, null),
                ...options,
            },
        );
        const inferred = await run({
            inferTarget: () => ({ targetKind: 'curve', id: 101 }),
        });
        assert.equal(inferred.id, 101);

        let inputRequired = 0;
        const entered = await run({
            inferTarget: () => null,
            onInputRequired: () => { inputRequired += 1; },
        });
        assert.equal(entered, null);
        assert.equal(inputRequired, 1);
    });

    it('keeps the last LS-DYNA editor as the cursor source while the webview has focus', () => {
        const originalActiveEditor = vscodeMock.window.activeTextEditor;
        const originalDocuments = vscodeMock.workspace.textDocuments;
        const originalVisibleEditors = vscodeMock.window.visibleTextEditors;
        const originalTabGroups = vscodeMock.window.tabGroups;
        const document = fakeDoc('*PART\n         1', path.resolve('cursor-source.key'));
        document.languageId = 'lsdyna';
        const editor = { document, selection: { active: new vscodeMock.Position(1, 9) } };
        try {
            vscodeMock.workspace.textDocuments = [document];
            vscodeMock.window.activeTextEditor = undefined;
            assert.strictEqual(resolveEntityReferenceCursorEditor(editor), editor);

            vscodeMock.window.visibleTextEditors = [editor];
            vscodeMock.window.tabGroups = {
                ...originalTabGroups,
                activeTabGroup: { activeTab: { input: { uri: document.uri } } },
            };
            assert.strictEqual(resolveEntityReferenceCursorEditor(null), editor);

            vscodeMock.workspace.textDocuments = [];
            vscodeMock.window.visibleTextEditors = [];
            assert.equal(resolveEntityReferenceCursorEditor(editor), null);
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveEditor;
            vscodeMock.workspace.textDocuments = originalDocuments;
            vscodeMock.window.visibleTextEditors = originalVisibleEditors;
            vscodeMock.window.tabGroups = originalTabGroups;
        }
    });

    it('distinguishes an unsynchronized large-file tab from the custom large-file viewer', () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-large-tab-'));
        const filePath = path.join(tempRoot, 'large.key');
        const uri = { ...vscodeMock.Uri.file(filePath), scheme: 'file' };
        const originalActiveEditor = vscodeMock.window.activeTextEditor;
        const originalTabGroups = vscodeMock.window.tabGroups;
        try {
            fs.writeFileSync(filePath, '*KEYWORD\n', 'utf8');
            fs.truncateSync(filePath, 50 * 1024 * 1024);
            vscodeMock.window.activeTextEditor = undefined;
            vscodeMock.window.tabGroups = {
                ...originalTabGroups,
                activeTabGroup: { activeTab: { input: { uri } } },
            };
            assert.equal(activeUnsynchronizedLargeFileUri().fsPath, filePath);
            assert.equal(activeLargeFileViewerUri(), null);

            vscodeMock.window.tabGroups.activeTabGroup.activeTab.input.viewType =
                'lsdyna.largeFileViewer';
            assert.equal(activeUnsynchronizedLargeFileUri(), null);
            assert.equal(activeLargeFileViewerUri().fsPath, filePath);
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveEditor;
            vscodeMock.window.tabGroups = originalTabGroups;
        }
    });

    it('infers a definition query from the current definition ID and follows cursor changes', () => {
        const document = fakeDoc([
            '*KEYWORD',
            '*SET_NODE_GENERAL',
            '$#     sid       da1       da2       da3       da4',
            '   1000003',
            '*SET_NODE_GENERAL',
            '$#     sid       da1       da2       da3       da4',
            '   1000004',
            '*END',
        ].join('\n'), path.resolve('definition-refresh.key'));
        document.languageId = 'lsdyna';
        document.version = 1;

        assert.deepEqual(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: { line: 3, character: 5 } },
            }),
            {
                targetKind: 'node-set',
                id: 1000003,
                filePath: document.uri.fsPath,
                line: 3,
                character: 5,
            },
        );
        assert.equal(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: { line: 6, character: 5 } },
            }).id,
            1000004,
        );
        assert.equal(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: { line: 3, character: 10 } },
            }).id,
            1000003,
        );
    });

    it('infers LS-PrePost transformation definitions and references at the cursor', () => {
        const document = fakeDoc([
            '*KEYWORD',
            '*DEFINE_TRANSFORMATION',
            '   1000001',
            '*INCLUDE_TRANSFORM',
            'test2/wall2.key',
            '  10000000  10000000  10000000  10000000  10000000  10000000  10000000',
            '  10000000',
            '',
            '$#  tranid',
            '   1000001',
            '*END',
        ].join('\n'), path.resolve('transformation-cursor.key'));
        document.languageId = 'lsdyna';
        document.version = 1;

        for (const line of [2, 9]) {
            assert.deepEqual(
                inferIndexedEntityQueryTarget({
                    document,
                    selection: { active: new vscodeMock.Position(line, 5) },
                }),
                {
                    targetKind: 'transformation',
                    id: 1000001,
                    filePath: document.uri.fsPath,
                    line,
                    character: 5,
                },
            );
        }
    });

    it('omits mesh query targets and selects one CONTACT namespace from its controller', () => {
        const beam = fakeDoc(['*KEYWORD', '*ELEMENT_BEAM',
            [1, 8, 1, 1, 0].map(value => String(value).padStart(8)).join(''),
            [2, 8, 1, 73, 0].map(value => String(value).padStart(8)).join(''), '*END'].join('\n'), path.resolve('native-cursor-beam.key'));
        beam.languageId = 'lsdyna'; beam.version = 1;
        const selected = inferIndexedEntityQueryTarget({ document: beam, selection: { active: new vscodeMock.Position(3, 30) } });
        assert.equal(selected, null);
        for (const [type, expected] of [[3, ['part']], [4, ['node-set']], [5, null], [7, ['part-tree-set', 'part']]]) {
            const contact = fakeDoc(['*KEYWORD', '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
                [73, 0, type, 5, 0, 0, 0, 0].map(value => String(value).padStart(10)).join(''), '*END'].join('\n'), path.resolve('native-cursor-contact-' + type + '.key'));
            contact.languageId = 'lsdyna'; contact.version = 1;
            const target = fieldReferenceAtPosition(contact, new vscodeMock.Position(2, 8), { semanticScope: "keyword-catalog" });
            assert.deepEqual(target?.referenceValue.targetKinds || null, expected, String(type));
            if (type === 7) {
                assert.deepEqual(target.referenceValue.semanticRelation.targetSearch.map(branch => branch.targetKinds),
                    [['part-tree-set'], ['part']]);
                assert.equal(inferIndexedEntityQueryTarget({ document: contact,
                    selection: { active: new vscodeMock.Position(2, 8) } }, { requireUnambiguous: true }), null);
            }
        }
    });

    it('queries the complete LS-PrePost transformation deck through the webview command path', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-transform-webview-'));
        const filePath = path.join(tempRoot, 'main.key');
        fs.writeFileSync(filePath, [
            '*KEYWORD',
            '*DEFINE_TRANSFORMATION',
            '   1000001',
            '$   ROTATE       0.0       0.0       1.0       0.0       0.0       0.0      -25.',
            'TRANSL       -4450.0        2.       0.0',
            '*INCLUDE_TRANSFORM',
            'test2/wall2.key',
            '  10000000  10000000  10000000  10000000  10000000  10000000  10000000',
            '  10000000',
            '$#  fctmas    fcttim    fctlen    fcttem    incout',
            '',
            '$#  tranid',
            '   1000001',
            '*END',
        ].join('\n'), 'utf8');
        {
            const snapshot = await buildProjectIndex(filePath, { singleFileOnly: true });
            const query = await handleIndexedEntityIdQueryCommand(
                { loadProjectSnapshot: async () => snapshot },
                { targetKind: 'transformation', id: 1000001, filePath },
                {
                    scope: { kind: 'single-file', filePath, snapshot },
                    runWithProgress: operation => operation(null, null),
                },
            );
            assert.equal(query.state, 'exact', JSON.stringify(query.reasons));
            assert.deepEqual(query.locations.map(location => [
                location.role, location.keyword, location.fieldName, location.line,
            ]), [
                ['definition', '*DEFINE_TRANSFORMATION', 'TRANID', 2],
                ['reference', '*INCLUDE_TRANSFORM', 'TRANID', 12],
            ]);
        }
    });

    it('keeps a reference value under the cursor at its fixed-width exclusive end', () => {
        const document = fakeDoc([
            '*NODE_TRANSFORM',
            '   2000101',
            '*END',
        ].join('\n'), path.resolve('transformation-boundary.key'));
        document.languageId = 'lsdyna';
        document.version = 1;

        assert.deepEqual(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: new vscodeMock.Position(1, 10) },
            }),
            {
                targetKind: 'transformation',
                id: 2000101,
                filePath: document.uri.fsPath,
                line: 1,
                character: 10,
            },
        );
    });

    it('infers part-set definitions through TITLE schema aliases', () => {
        const document = fakeDoc([
            '*SET_PART_LIST_TITLE',
            'SET_Dummy',
            '   8100001',
            '91200001,91200401,91200601',
            '*END',
        ].join('\n'), path.resolve('definition-refresh-set-part-title.key'));
        document.languageId = 'lsdyna';
        document.version = 1;

        assert.deepEqual(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: new vscodeMock.Position(2, 5) },
            }),
            {
                targetKind: 'part-set',
                id: 8100001,
                filePath: document.uri.fsPath,
                line: 2,
                character: 5,
            },
        );
        assert.equal(
            inferIndexedEntityQueryTarget({
                document,
                selection: { active: new vscodeMock.Position(3, 2) },
            }),
            null,
        );
    });

    it('does not offer node and element records as entity query targets', () => {
        for (const [keyword, targetKind, records] of [
            ['NODE', 'node', [1, 2].map(id => String(id).padStart(8) + '               0               0               0')],
            ['ELEMENT_BEAM', 'element', [1, 2].map(id => [id, 8, 1, 73, 0].map(value => String(value).padStart(8)).join(''))],
        ]) {
            const document = fakeDoc(['*KEYWORD', '*' + keyword, ...records, '*END'].join('\n'),
                path.resolve('repeated-owning-' + keyword + '.key'));
            document.languageId = 'lsdyna'; document.version = 1;
            for (const [line, id] of [[2, 1], [3, 2]]) assert.deepEqual(inferIndexedEntityQueryTarget({ document,
                selection: { active: new vscodeMock.Position(line, 4) } }), null);
        }
    });

    it('opens one result in the current editor and multiple results in native Peek', async () => {
        const originalExecute = vscodeMock.commands.executeCommand;
        const calls = [];
        vscodeMock.commands.executeCommand = async (...args) => calls.push(args);
        try {
            const location = {
                role: 'definition', filePath: path.resolve('definition.key'),
                line: 2, startCharacter: 0, endCharacter: 10,
            };
            await presentIndexedEntityQueryResult({ locations: [location] });
            assert.equal(calls[0][0], 'vscode.open');
            assert.equal(calls[0][2].viewColumn, vscodeMock.ViewColumn.Active);

            await presentIndexedEntityQueryResult({ locations: [location, { ...location, line: 3 }] });
            assert.equal(calls[1][0], 'editor.action.peekLocations');
            assert.equal(calls[1][3].length, 2);
        } finally {
            vscodeMock.commands.executeCommand = originalExecute;
        }
    });

    it('reuses an already-scanned project snapshot instead of loading a single file', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-project-'));
        const rootFile = path.join(tempRoot, 'root.k');
        fs.writeFileSync(rootFile, '*KEYWORD\n*END\n', 'utf8');
        cacheReferenceIndexFromSnapshot({
            scope: 'project',
            rootFile,
            files: [rootFile],
            graph: { includeOccurrences: [], includeOccurrencesComplete: true },
            fileIndexes: new Map([[rootFile, {
                parameterEvents: [],
                referenceDefinitions: { curves: [], tables: [], genericDefinitions: [] },
                registryReferences: {
                    complete: true, reasons: [], referenceOccurrences: [], valueDomainOccurrences: [],
                },
            }]]),
        });
        let loadCount = 0;
        const originalTabGroups = vscodeMock.window.tabGroups;
        try {
            vscodeMock.window.activeTextEditor = null;
            vscodeMock.window.tabGroups = {
                ...originalTabGroups,
                activeTabGroup: { activeTab: { input: { uri: { fsPath: rootFile } } } },
            };
            const result = await handleIndexedEntityIdQueryCommand(
                { loadProjectSnapshot: async () => { loadCount += 1; } },
                { targetKind: 'material', id: 2000101 },
                {
                    loadSnapshot: async () => { loadCount += 1; },
                    query: async request => ({
                        state: 'complete',
                        id: request.id,
                        targetKind: request.targetKind,
                        locations: [],
                        reasons: [],
                    }),
                    runWithProgress: operation => operation(null, null),
                },
            );

            assert.equal(loadCount, 0);
            assert.equal(result.state, 'complete');
        } finally {
            vscodeMock.window.tabGroups = originalTabGroups;
            clearReferenceIndexCacheForTesting();
        }
    });

    it('reloads an oversized scanned project scope instead of falling back to the active root file', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-oversized-scope-'));
        const rootFile = path.join(tempRoot, 'root.k');
        const childFile = path.join(tempRoot, 'child.k');
        fs.writeFileSync(rootFile, '*INCLUDE\nchild.k\n', 'utf8');
        fs.writeFileSync(childFile, '*MAT_ELASTIC\n   2000102\n', 'utf8');
        const snapshot = {
            scope: 'project', rootFile, files: [rootFile, childFile],
            graph: { includeOccurrences: [], includeOccurrencesComplete: true },
            fileIndexes: new Map(),
        };
        const loads = [];
        const originalTabGroups = vscodeMock.window.tabGroups;
        try {
            clearReferenceIndexCacheForTesting();
            assert.equal(cacheReferenceIndexFromSnapshot(snapshot, { maxBytes: 1 }), false);
            vscodeMock.window.activeTextEditor = null;
            vscodeMock.window.tabGroups = {
                ...originalTabGroups,
                activeTabGroup: { activeTab: { input: { uri: { fsPath: rootFile } } } },
            };
            const result = await handleIndexedEntityIdQueryCommand(
                {
                    loadProjectSnapshot: async (requestedRoot, options) => {
                        loads.push({ requestedRoot, options });
                        return snapshot;
                    },
                },
                { targetKind: 'material', id: 2000102 },
                {
                    prepareSnapshot: async value => ({ state: 'ready', snapshot: value, reasons: [] }),
                    query: async request => ({
                        state: 'complete', id: request.id, targetKind: request.targetKind,
                        locations: [], reasons: [],
                    }),
                    runWithProgress: operation => operation(null, null),
                },
            );

            assert.equal(result.state, 'complete');
            assert.equal(loads.length, 1);
            assert.equal(loads[0].requestedRoot, rootFile);
            assert.equal(loads[0].options.singleFileOnly, undefined);
        } finally {
            vscodeMock.window.tabGroups = originalTabGroups;
            clearReferenceIndexCacheForTesting();
        }
    });

    it('uses a dirty ordinary document as a live overlay for references and definitions', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-live-'));
        const filePath = path.join(tempRoot, 'live.key');
        fs.writeFileSync(filePath, '*MAT_ELASTIC\n         1\n', 'utf8');
        const originalDocuments = vscodeMock.workspace.textDocuments;
        try {
            const snapshot = await buildProjectIndex(filePath, { singleFileOnly: true });
            const document = fakeDoc('*MAT_ELASTIC\n   2000101\n', filePath);
            document.isDirty = true;
            document.version = 7;
            document.languageId = 'lsdyna';
            vscodeMock.workspace.textDocuments = [document];

            const prepared = await prepareIndexedEntityQuerySnapshot(snapshot);
            assert.equal(prepared.state, 'ready');
            assert.equal(prepared.snapshot.fileIndexes.get(filePath).documentVersion, 7);

            const query = await handleIndexedEntityIdQueryCommand(
                { loadProjectSnapshot: async () => { throw new Error('unexpected load'); } },
                { targetKind: 'material', id: 2000101 },
                {
                    scope: { kind: 'single-file', filePath, snapshot },
                    runWithProgress: operation => operation(null, null),
                },
            );
            assert.equal(query.state, 'exact', JSON.stringify(query.reasons));
            assert.ok(query.locations.some(location =>
                location.role === 'definition' && location.line === 1
            ));
        } finally {
            vscodeMock.workspace.textDocuments = originalDocuments;
        }
    });

    it('fails closed when a dirty document can change the Include graph', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-entity-dirty-include-'));
        const filePath = path.join(tempRoot, 'root.key');
        fs.writeFileSync(filePath, '*KEYWORD\n*END\n', 'utf8');
        const originalDocuments = vscodeMock.workspace.textDocuments;
        try {
            const snapshot = await buildProjectIndex(filePath, { singleFileOnly: true });
            const document = fakeDoc('*KEYWORD\n*INCLUDE\nchild.key\n*END\n', filePath);
            document.isDirty = true;
            document.version = 2;
            document.languageId = 'lsdyna';
            vscodeMock.workspace.textDocuments = [document];

            const prepared = await prepareIndexedEntityQuerySnapshot(snapshot);
            assert.equal(prepared.state, 'incomplete');
            assert.equal(prepared.snapshot, null);
            assert.ok(prepared.reasons.some(reason => reason.includes('dirty-include-graph-unverified')));
        } finally {
            vscodeMock.workspace.textDocuments = originalDocuments;
        }
    });
});
