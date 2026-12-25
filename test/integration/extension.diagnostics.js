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
    LsdynaKeywordSymbolProvider,
    LsDynaFoldingProvider,
    updateDocumentDiagnostics,
    collectIncludePathCaseDiagnostics,
    setResolveIncludeWithCaseCheckForTesting,
    LsdynaIncludePathCaseCodeActionProvider,
    LsdynaUnknownKeywordCodeActionProvider,
    buildStatusDashboardDiagnosticItems,
    startLanguageClient
} = extensionModule._internals;

describe('language client lifecycle', () => {
    it('waits for asynchronous startup before returning the client', async () => {
        let releaseStart;
        let startCalls = 0;
        const startGate = new Promise(resolve => {
            releaseStart = resolve;
        });
        const client = {
            async start() {
                startCalls += 1;
                await startGate;
            },
            async dispose() {},
        };
        const context = { subscriptions: [] };
        let settled = false;

        const started = startLanguageClient(client, context).then(result => {
            settled = true;
            return result;
        });
        await Promise.resolve();

        assert.equal(startCalls, 1);
        assert.equal(settled, false);
        assert.equal(context.subscriptions.length, 1);

        releaseStart();
        assert.strictEqual(await started, client);
        assert.equal(settled, true);
    });

    it('disposes once after startup failure and across repeated shutdown requests', async () => {
        let disposeCalls = 0;
        const startupError = new Error('language server failed to start');
        const client = {
            async start() {
                throw startupError;
            },
            async dispose() {
                disposeCalls += 1;
            },
        };
        const context = { subscriptions: [] };

        await assert.rejects(
            startLanguageClient(client, context),
            error => error === startupError
        );
        context.subscriptions[0].dispose();
        context.subscriptions[0].dispose();
        await Promise.resolve();

        assert.equal(disposeCalls, 1);
    });
});

describe('include directory corrections', () => {
    it('offers a directory case fix past an opaque END and suppresses it after a real END', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-directory-case-'));
        const realPath = path.join(root, 'Parts');
        fs.mkdirSync(realPath);
        const doc = fakeDoc('*COMMENT\n *END\n*INCLUDE_PATH_RELATIVE\nparts\n*END\n*INCLUDE_PATH\nparts', path.join(root, 'main.k'));
        doc.languageId = 'lsdyna';
        const diagnostics = await collectIncludePathCaseDiagnostics(doc, { mode: 'strict',
            resolveIncludeWithCaseCheck: async () => ({ status: 'case-mismatch', realPath, resolvedPath: realPath,
                deckRelative: 'parts', diskRelative: 'Parts' }) });
        assert.deepEqual(diagnostics.map(d => d.range.start.line), [3]);
        const provider = new LsdynaIncludePathCaseCodeActionProvider();
        const [action] = provider.provideCodeActions(doc, diagnostics[0].range, { diagnostics });
        provider.resolveCodeAction(action);
        assert.equal(action.edit.edits[0].text, 'Parts');
    });
});

describe('updateDocumentDiagnostics', () => {
    it('deletes stale diagnostics when a document is no longer LS-DYNA', async () => {
        const deleted = [];
        const document = fakeDoc('plain text', '/project/readme.txt');
        document.languageId = 'plaintext';
        await updateDocumentDiagnostics(document, {
            set() {},
            delete(uri) { deleted.push(uri.fsPath); },
        });

        assert.deepStrictEqual(deleted, ['/project/readme.txt']);
    });

    it('emits include-path-case-mismatch warning under crossPlatform mode', async () => {
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', '/project/main.k');
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: path.resolve('/project/Sub/Part.k'),
            realPath: path.resolve('/project/Sub/Part.k'),
            diffs: [{ index: 0, deck: 'sub', disk: 'Sub' }],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const collected = [];
            await updateDocumentDiagnostics(document, {
                set(_uri, diags) { collected.push(...diags); },
                delete() {},
            }, { mode: 'crossPlatform' });

            const caseDiags = collected.filter(d => d.code === 'include-path-case-mismatch');
            assert.equal(caseDiags.length, 1);
            assert.equal(caseDiags[0].severity, vscodeMock.DiagnosticSeverity.Warning);
            assert.equal(caseDiags[0].source, 'lsdyna');
            assert.match(caseDiags[0].message, /Sub\/Part\.k|sub\/part\.k/);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('uses Error severity for include path case mismatch in strict mode', async () => {
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', '/project/main.k');
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: '/project/Sub/Part.k',
            realPath: '/project/Sub/Part.k',
            diffs: [],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'strict' });
            assert.equal(diags.length, 1);
            assert.equal(diags[0].severity, vscodeMock.DiagnosticSeverity.Error);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('skips include path case diagnostics when mode is off', async () => {
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', '/project/main.k');
        document.languageId = 'lsdyna';
        let called = false;
        setResolveIncludeWithCaseCheckForTesting(async () => {
            called = true;
            return { status: 'case-mismatch', resolvedPath: 'x', realPath: 'x', diffs: [], deckRelative: 'a', diskRelative: 'A' };
        });

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'off' });
            assert.deepStrictEqual(diags, []);
            assert.equal(called, false);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('offers a quick fix to rewrite include path casing to match disk', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-case-action-'));
        const realFile = path.join(root, 'Sub', 'Part.k');
        fs.mkdirSync(path.dirname(realFile), { recursive: true });
        fs.writeFileSync(realFile, '*KEYWORD\n*END\n');
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', path.join(root, 'main.k'));
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'crossPlatform' });
            assert.equal(diags.length, 1);
            const provider = new LsdynaIncludePathCaseCodeActionProvider();
            const actions = provider.provideCodeActions(document, diags[0].range, { diagnostics: diags });
            assert.equal(actions.length, 1);
            assert.equal(actions[0].edit, undefined);
            provider.resolveCodeAction(actions[0]);
            assert.equal(actions[0].edit.edits.length, 1);
            assert.equal(actions[0].edit.edits[0].text, 'Sub/Part.k');
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('preserves continued include layout while fixing path casing', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-continued-case-action-'));
        const realFile = path.join(root, 'Sub', 'Part.k');
        fs.mkdirSync(path.dirname(realFile), { recursive: true });
        fs.writeFileSync(realFile, '*KEYWORD\n*END\n');
        const document = fakeDoc(
            '*INCLUDE\nsub/ +\npart.k\n',
            path.join(root, 'main.k'),
        );
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [
                { index: 0, deck: 'sub', disk: 'Sub' },
                { index: 1, deck: 'part.k', disk: 'Part.k' },
            ],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'strict' });
            assert.equal(diags.length, 1);
            const provider = new LsdynaIncludePathCaseCodeActionProvider();
            const actions = provider.provideCodeActions(
                document,
                diags[0].range,
                { diagnostics: diags },
            );
            assert.equal(actions.length, 1);
            provider.resolveCodeAction(actions[0]);
            assert.equal(actions[0].edit.edits.length, 2);
            assert.deepStrictEqual(
                actions[0].edit.edits.map(edit => edit.text),
                ['Sub/ +', 'Part.k'],
            );
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('does not offer a stale include casing fix after the target is removed', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-stale-include-action-'));
        const realFile = path.join(root, 'Sub', 'Part.k');
        fs.mkdirSync(path.dirname(realFile), { recursive: true });
        fs.writeFileSync(realFile, '*KEYWORD\n*END\n');
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', path.join(root, 'main.k'));
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'strict' });
            fs.rmSync(realFile);
            const provider = new LsdynaIncludePathCaseCodeActionProvider();
            const actions = provider.provideCodeActions(document, diags[0].range, { diagnostics: diags });
            assert.deepStrictEqual(actions, []);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('does not resolve an include casing edit after the target is removed while the action is open', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-open-include-action-'));
        const realFile = path.join(root, 'Sub', 'Part.k');
        fs.mkdirSync(path.dirname(realFile), { recursive: true });
        fs.writeFileSync(realFile, '*KEYWORD\n*END\n');
        const document = fakeDoc('*INCLUDE\nsub/part.k\n', path.join(root, 'main.k'));
        document.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(document, { mode: 'strict' });
            const provider = new LsdynaIncludePathCaseCodeActionProvider();
            const actions = provider.provideCodeActions(document, diags[0].range, { diagnostics: diags });
            assert.equal(actions.length, 1);
            fs.rmSync(realFile);
            provider.resolveCodeAction(actions[0]);
            assert.equal(actions[0].edit, undefined);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('does not offer a stale include casing fix over newly edited path text', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-edited-include-action-'));
        const realFile = path.join(root, 'Sub', 'Part.k');
        fs.mkdirSync(path.dirname(realFile), { recursive: true });
        fs.writeFileSync(realFile, '*KEYWORD\n*END\n');
        const originalDocument = fakeDoc('*INCLUDE\nsub/part.k\n', path.join(root, 'main.k'));
        originalDocument.languageId = 'lsdyna';
        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [],
            deckRelative: 'sub/part.k',
            diskRelative: 'Sub/Part.k',
        }));

        try {
            const diags = await collectIncludePathCaseDiagnostics(originalDocument, { mode: 'strict' });
            const editedDocument = fakeDoc('*INCLUDE\nother/part.k\n', path.join(root, 'main.k'));
            editedDocument.languageId = 'lsdyna';
            const provider = new LsdynaIncludePathCaseCodeActionProvider();
            const actions = provider.provideCodeActions(editedDocument, diags[0].range, { diagnostics: diags });
            assert.deepStrictEqual(actions, []);
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });

    it('offers quick fixes to add unknown keywords to the custom valid list', () => {
        const document = fakeDoc('*FOO_BAR\n', '/project/main.k');
        document.languageId = 'lsdyna';
        const diagnostic = new vscodeMock.Diagnostic(
            new vscodeMock.Range(0, 0, 0, 8),
            'Unknown keyword: *FOO_BAR',
            vscodeMock.DiagnosticSeverity.Error
        );
        diagnostic.code = 'unknown-keyword';
        diagnostic.unknownKeyword = 'FOO_BAR';
        const provider = new LsdynaUnknownKeywordCodeActionProvider();
        const actions = provider.provideCodeActions(document, diagnostic.range, {
            diagnostics: [diagnostic],
        });
        assert.ok(actions.length >= 2);
        const preferred = actions.find(action => action.isPreferred);
        assert.ok(preferred);
        assert.equal(preferred.command.command, 'extension.addCustomValidKeyword');
        assert.equal(preferred.command.arguments[0].keyword, '*FOO_BAR');
        assert.equal(preferred.command.arguments[0].mode, 'exact');
        const workspaceAction = actions.find(action =>
            action.command
            && action.command.arguments
            && action.command.arguments[0]
            && action.command.arguments[0].target === 'workspace'
        );
        assert.ok(workspaceAction);
        const prefixAction = actions.find(action =>
            action.command
            && action.command.arguments
            && action.command.arguments[0]
            && action.command.arguments[0].mode === 'prefix'
        );
        assert.ok(prefixAction);
        const batch = actions.find(action =>
            action.command && action.command.command === 'extension.addAllUnknownKeywordsInFile'
        );
        assert.ok(batch);
        assert.equal(batch.command.arguments[0].target, 'global');
    });
});

describe('status dashboard diagnostic details', () => {
    it('builds actions and jump targets for visible diagnostics', () => {
        const document = fakeDoc('*KEYWORD\n' + 'x'.repeat(81) + '\n', '/project/main.k');
        document.languageId = 'lsdyna';
        const editor = { document };
        const diagnostics = [
            {
                severity: vscodeMock.DiagnosticSeverity.Warning,
                message: 'Line exceeds 80 characters',
                range: new vscodeMock.Range(1, 80, 1, 81),
            },
        ];

        const items = buildStatusDashboardDiagnosticItems(editor, diagnostics, {
            keyword: '*KEYWORD',
        });

        assert.deepStrictEqual(items.map(item => item.id), [
            'openProblems',
            'copyDiagnostics',
            'diagnostic',
        ]);
        assert.match(items[0].label, /问题|Problems/);
        assert.match(items[1].label, /复制|Copy/);
        assert.match(items[2].label, /2:81 (警告|Warning)/);
        assert.strictEqual(items[2].diagnostic, diagnostics[0]);
    });
});

it('keeps field labels and isolated notes visible, including after *END', () => {
    const document = fakeDoc(['$a', '  $b', '*PART', '$a', '$b', '$# pid', '1', '$one',
        '*COMMENT_NOECHO', '$hidden', '$hidden', '*END', '$tail', '$tail', '-----BEGIN PGP MESSAGE-----', '$x', '$y'].join('\n'));
    document.languageId = 'lsdyna';
    const ranges = new LsDynaFoldingProvider().provideFoldingRanges(document);
    assert.deepStrictEqual(ranges.filter(r => r.kind).map(r => [r.start, r.end]), [[0, 1], [3, 4], [8, 10], [12, 13]]);
    const limited = new LsDynaFoldingProvider().provideFoldingRanges(document, { rangeLimit: 3 });
    assert(limited.some(r => r.start === 2 && r.end === 7));
    assert(limited.length <= 3);
});

it('folds only the encrypted section between cards without adding an outline keyword', () => {
    const document = fakeDoc('*KEYWORD\n*PARAMETER\nRload,1\n-----BEGIN PGP MESSAGE-----\nRANDOMDATA\n-----END PGP MESSAGE-----\n*END');
    document.languageId = 'lsdyna';
    const ranges = new LsDynaFoldingProvider().provideFoldingRanges(document);
    assert.deepStrictEqual(ranges.map(r => [r.start, r.end]), [[1, 2], [3, 5]]);
    assert.equal(new LsdynaKeywordSymbolProvider().provideDocumentSymbols(document).length, 3);
});

describe('indented keyword editor features', () => {
    it('provides symbols and folds for indented mixed-case keywords', () => {
        const document = fakeDoc(' \t*node\n1,2,3\n  *Part\ntitle\n');
        document.languageId = 'lsdyna';

        const symbols = new LsdynaKeywordSymbolProvider().provideDocumentSymbols(document);
        const folds = new LsDynaFoldingProvider().provideFoldingRanges(document);

        assert.equal(symbols.length, 2);
        assert.deepStrictEqual(folds.map(range => [range.start, range.end]), [[0, 1], [2, 4]]);
    });
});
