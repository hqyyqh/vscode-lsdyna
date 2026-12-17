'use strict';
const { makeTemp, decodeCommandUriArgs } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    LsdynaIncludeTreeProvider
} = require("../../src/client/providers/includeTreeProvider");
const {
    LsdynaKeywordIndexProvider
} = require("../../src/client/providers/keywordIndexProvider");
const {
    collectIncludeDecorationSets,
    createIncludeDecorationTypes,
    createLatestDocumentRequestGuard,
    collectKeywordDecorationRanges,
    collectIncludeDocumentLinks,
    collectLineLengthDiagnostics,
    createActiveDocumentDebouncer,
    findParameterDefinitions,
    findParameterReferences,
    getParameterAtCursor,
    isIncludeLine,
    LsdynaFieldHoverProvider,
    LsdynaKeywordOptionsCodeLensProvider,
    LsdynaKeywordSymbolProvider,
    LsDynaFoldingProvider,
    searchFileFromPaths,
    collectIncludeFiles,
    shouldSkipAutomaticDocumentScan,
    setResolveIncludeWithCaseCheckForTesting,
    setFileIndexForTesting
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// Debounce helpers
// ---------------------------------------------------------------------------

describe('createActiveDocumentDebouncer', () => {
    it('cancels the native timeout and ignores later changes after disposal', async () => {
        const document = { uri: { fsPath: '/project/main.k' } }, refreshed = [];
        const debounce = createActiveDocumentDebouncer(() => document, value => refreshed.push(value), 10);
        debounce(document);
        debounce.dispose();
        debounce.dispose();
        debounce(document);
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.deepEqual(refreshed, []);
    });

    it('refreshes only if the changed document is still active when the timer fires', () => {
        const scheduled = new Map();
        let nextTimerId = 1;
        let activeDocument = { uri: { fsPath: '/a.k' } };
        const refreshed = [];

        const debouncer = createActiveDocumentDebouncer(
            () => activeDocument,
            (document) => refreshed.push(document.uri.fsPath),
            500,
            (callback) => {
                const timerId = nextTimerId++;
                scheduled.set(timerId, callback);
                return timerId;
            },
            (timerId) => scheduled.delete(timerId)
        );

        const changedDocument = { uri: { fsPath: '/a.k' } };
        debouncer(changedDocument);
        activeDocument = { uri: { fsPath: '/b.k' } };
        scheduled.forEach(callback => callback());

        assert.deepEqual(refreshed, []);
    });
});

// ---------------------------------------------------------------------------
// large document guards
// ---------------------------------------------------------------------------

describe('large document guards', () => {
    let originalGetConfiguration;

    before(() => {
        originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'largeFile.enableRendering' ? false : defaultValue
        });
    });

    after(() => {
        vscodeMock.workspace.getConfiguration = originalGetConfiguration;
    });

    function createHugeDoc() {
        return {
            languageId: 'lsdyna',
            lineCount: 100001,
            version: 1,
            uri: { fsPath: '/project/huge.k' },
            lineAt() {
                throw new Error('lineAt should not be used for very large automatic scans');
            },
        };
    }

    it('uses file index for folding and symbols without scanning huge documents', () => {
        const document = createHugeDoc();
        const fileIndex = {
            keywordBlocks: [
                { keyword: '*KEYWORD', startLine: 0, endLine: 9, keywordStartChar: 0 },
                { keyword: '*NODE', startLine: 10, endLine: 100, keywordStartChar: 0 },
                { keyword: '*END', startLine: 101, endLine: 101, keywordStartChar: 0 },
            ],
        };

        setFileIndexForTesting(document.uri.fsPath, fileIndex);
        try {
            const folds = new LsDynaFoldingProvider().provideFoldingRanges(document);
            const symbols = new LsdynaKeywordSymbolProvider().provideDocumentSymbols(document);

            assert.deepStrictEqual(folds.map(range => [range.start, range.end]), [[0, 9], [10, 100]]);
            assert.equal(symbols.length, 3);
        } finally {
            setFileIndexForTesting(document.uri.fsPath, null);
        }
    });

    it('skips automatic line-length diagnostics for very large documents', () => {
        assert.deepEqual(collectLineLengthDiagnostics(createHugeDoc()), []);
    });

    it('skips automatic keyword decorations for very large documents', () => {
        assert.deepEqual(collectKeywordDecorationRanges(createHugeDoc()), []);
    });

    it('collects keyword decoration ranges correctly', () => {
        const doc = fakeDoc('*NODE\n*ELEMENT_MASS, id=1\n  *MAT_ADD_EROSION\n$ comment line\n', '/project/main.k');
        doc.languageId = 'lsdyna';

        const ranges = collectKeywordDecorationRanges(doc);
        assert.equal(ranges.length, 3);

        assert.equal(ranges[0].start.line, 0);
        assert.equal(ranges[0].start.character, 0);
        assert.equal(ranges[0].end.line, 0);
        assert.equal(ranges[0].end.character, 5);

        assert.equal(ranges[1].start.line, 1);
        assert.equal(ranges[1].start.character, 0);
        assert.equal(ranges[1].end.line, 1);
        assert.equal(ranges[1].end.character, 13);

        assert.equal(ranges[2].start.line, 2);
        assert.equal(ranges[2].start.character, 2);
        assert.equal(ranges[2].end.line, 2);
        assert.equal(ranges[2].end.character, 18);
    });

    it('skips automatic include decorations for very large documents', async () => {
        assert.deepEqual(await collectIncludeDecorationSets(createHugeDoc()), {
            resolved: [],
            missing: [],
            missingIndicators: [],
        });
    });

    it('puts one missing indicator after the final segment of a continued include', async () => {
        const doc = fakeDoc('*INCLUDE\npart_a +\npart_b.key\n', '/project/main.k');
        doc.languageId = 'lsdyna';

        const { missing, missingIndicators } = await collectIncludeDecorationSets(doc);

        assert.equal(missing.length, 1);
        assert.equal(missing[0].range.start.line, 1);
        assert.equal(missing[0].range.end.line, 2);
        assert.equal(missing[0].range.end.character, 'part_b.key'.length);
        assert.equal(missing[0].hoverMessage, i18n.get('includeDecorationMissingLocal', 'part_apart_b.key'));
        assert.equal(missingIndicators.length, 1);
        assert.equal(missingIndicators[0].range.start.line, 2);
        assert.equal(missingIndicators[0].range.start.character, 'part_b.key'.length);
        assert.equal(missingIndicators[0].range.end.line, 2);
        assert.equal(missingIndicators[0].range.end.character, 'part_b.key'.length);
        assert.equal(
            missingIndicators[0].hoverMessage,
            i18n.get('includeDecorationMissingLocal', 'part_apart_b.key')
        );
    });

    it('reports include access faults as an unchecked path and recovers without a missing-file claim', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dynasense-include-warning-'));
        const child = path.join(directory, 'child.k');
        fs.writeFileSync(child, '*NODE\n1,0,0,0\n');
        const doc = fakeDoc('*INCLUDE\nchild.k\n', path.join(directory, 'main.k'));doc.languageId = 'lsdyna';
        fs.writeFileSync(doc.uri.fsPath, doc.getText());
        const access = fs.promises.access, accessSync = fs.accessSync;
        const fault = Object.assign(new Error('controlled access failure'), { code: 'EACCES' });
        fs.promises.access = async function (file, ...args) {
            if (path.resolve(String(file)) === child) throw fault;
            return access.call(this, file, ...args);
        };
        fs.accessSync = function (file, ...args) {
            if (path.resolve(String(file)) === child) throw fault;
            return accessSync.call(this, file, ...args);
        };
        try {
            for (const mode of ['off', 'crossPlatform', 'strict']) {
                const result = await collectIncludeDecorationSets(doc, { mode });
                assert.equal(result.resolved.length, 0);
                assert.equal(result.missingIndicators.length, 1);
                assert.equal(result.missingIndicators[0].hoverMessage, i18n.get('includeDecorationCheckFailed', 'child.k'));
                assert.notEqual(result.missingIndicators[0].hoverMessage, i18n.get('includeDecorationMissingLocal', 'child.k'));
                assert.deepEqual(await collectIncludeDocumentLinks(doc, { mode }), []);
            }
            await assert.rejects(collectIncludeFiles(doc.uri.fsPath), error => error === fault);
            const provider = new LsdynaIncludeTreeProvider({ searchFileFromPaths });
            await assert.rejects(provider._buildItem(doc.uri.fsPath, new Set(), { report() {} }), error => error === fault);
            fs.promises.access = access;
            fs.accessSync = accessSync;
            assert.deepEqual(await collectIncludeFiles(doc.uri.fsPath), [doc.uri.fsPath, child]);
            assert.equal((await provider._buildItem(doc.uri.fsPath, new Set(), { report() {} })).children[0].filePath, child);
            assert.equal((await collectIncludeDecorationSets(doc)).resolved.length, 1);
            assert.equal((await collectIncludeDecorationSets(doc)).missingIndicators.length, 0);
            assert.equal((await collectIncludeDocumentLinks(doc)).length, 1);
        } finally {
            fs.promises.access = access;
            fs.accessSync = accessSync;
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('splits missing path styling around comments but keeps one trailing indicator', async () => {
        const doc = fakeDoc('*INCLUDE\npart_a +\n$ skip me\npart_b.key\n', '/project/main.k');
        doc.languageId = 'lsdyna';

        const { missing, missingIndicators } = await collectIncludeDecorationSets(doc);

        assert.equal(missing.length, 2);
        assert.deepEqual(
            missing.map(item => [item.range.start.line, item.range.end.line]),
            [[1, 1], [3, 3]]
        );
        assert.equal(missingIndicators.length, 1);
        assert.equal(missingIndicators[0].range.start.line, 3);
        assert.equal(missingIndicators[0].range.start.character, 'part_b.key'.length);
    });

    it('creates include decorations without consuming the glyph margin', () => {
        const created = [];
        const vscodeApi = {
            Uri: { parse: value => ({ value, toString: () => value }) },
            ThemeColor: function ThemeColor(id) { this.id = id; },
            window: {
                createTextEditorDecorationType(options) {
                    const type = { options, dispose() {} };
                    created.push(type);
                    return type;
                },
            },
        };

        const types = createIncludeDecorationTypes(vscodeApi);

        assert.equal(created.length, 3);
        for (const type of created) {
            assert.equal(type.options.gutterIconPath, undefined);
        }
        assert.equal(types.missingIndicatorDecoration.options.after.contentText, ' \u26A0\uFE0E');
        assert.equal(types.missingIndicatorDecoration.options.after.color.id, 'editorWarning.foreground');
        assert.equal(types.missingIndicatorDecoration.options.after.margin, '0 0 0 0.35em');
        assert.equal(types.missingPathDecoration.options.fontStyle, 'italic');
        assert.equal(types.missingPathDecoration.options.color.id, 'editorWarning.foreground');
    });

    it('rejects stale asynchronous include decoration results', () => {
        const guard = createLatestDocumentRequestGuard();
        const document = {};
        const first = guard.begin(document);
        const second = guard.begin(document);

        assert.equal(guard.isLatest(document, first), false);
        assert.equal(guard.isLatest(document, second), true);
    });

    it('uses only a document link for an existing include and only a warning attachment for a missing one', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-affordance-'));
        const mainFile = path.join(tempRoot, 'main.k');
        const childFile = path.join(tempRoot, 'child.k');
        fs.writeFileSync(childFile, '*KEYWORD\n');

        {
            const resolvedDoc = fakeDoc('*INCLUDE\nchild.k\n', mainFile);
            resolvedDoc.languageId = 'lsdyna';
            const resolvedDecorations = await collectIncludeDecorationSets(resolvedDoc);
            const resolvedLinks = await collectIncludeDocumentLinks(resolvedDoc);
            assert.equal(resolvedDecorations.resolved.length, 1);
            assert.equal(resolvedDecorations.missing.length, 0);
            assert.equal(resolvedDecorations.missingIndicators.length, 0);
            assert.equal(resolvedLinks.length, 1);

            const missingDoc = fakeDoc('*INCLUDE\nmissing.k\n', mainFile);
            missingDoc.languageId = 'lsdyna';
            const missingDecorations = await collectIncludeDecorationSets(missingDoc);
            const missingLinks = await collectIncludeDocumentLinks(missingDoc);
            assert.equal(missingDecorations.resolved.length, 0);
            assert.equal(missingDecorations.missing.length, 1);
            assert.equal(missingDecorations.missingIndicators.length, 1);
            assert.equal(missingLinks.length, 0);
        }
    });

    it('shares strict decoration lookups per request and observes file creation and deletion', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-refresh-'));
        const file = path.join(root, 'child.k');
        const doc = fakeDoc('*INCLUDE\nchild.k\n*INCLUDE\nchild.k\n', path.join(root, 'main.k'));
        doc.languageId = 'lsdyna'; doc.version = 1;
        let checks = 0;
        const options = { mode: 'strict', resolveIncludeWithCaseCheck: async () => {
            checks++; return { status: 'exact', resolvedPath: file };
        } };
        {
            assert.equal((await collectIncludeDecorationSets(doc, options)).missing.length, 2);
            fs.writeFileSync(file, '*KEYWORD\n');
            assert.equal((await collectIncludeDecorationSets(doc, options)).resolved.length, 2);
            assert.equal(checks, 1);
            fs.unlinkSync(file);
            assert.equal((await collectIncludeDecorationSets(doc, options)).missing.length, 2);
        }
    });

    it('skips automatic include document links for very large documents', async () => {
        assert.deepEqual(await collectIncludeDocumentLinks(createHugeDoc()), []);
    });

    it('splits continued include document links around skipped comment lines', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-links-'));
        const includeFile = path.join(tempRoot, 'part_apart_b.key');
        const mainFile = path.join(tempRoot, 'main.k');

        fs.writeFileSync(includeFile, '*KEYWORD\n');
        fs.writeFileSync(mainFile, '*INCLUDE\npart_a +\n$ skip me\npart_b.key\n');

        {
            const doc = fakeDoc(fs.readFileSync(mainFile, 'utf8'), mainFile);
            const links = await collectIncludeDocumentLinks(doc);

            assert.equal(links.length, 2);
            assert.deepEqual(
                links.map(link => [link.range.start.line, link.range.end.line]),
                [[1, 1], [3, 3]]
            );
        }
    });

    it('creates document links for valid *INCLUDE_PATH directories', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-path-link-'));
        const includeDir = path.join(tempRoot, 'includes');
        const mainFile = path.join(tempRoot, 'main.k');
        fs.mkdirSync(includeDir);
        const mainFileContent = `*INCLUDE_PATH\n${includeDir}\n`;
        fs.writeFileSync(mainFile, mainFileContent);

        {
            const doc = fakeDoc(mainFileContent, mainFile);
            const links = await collectIncludeDocumentLinks(doc);

            assert.equal(links.length, 1);
            const targetText = links[0].target.toString();
            assert.ok(targetText.startsWith('command:extension.revealInExplorer?'));
            assert.equal(path.normalize(decodeCommandUriArgs(links[0].target)[0].resourceUri.fsPath), path.normalize(includeDir));
            assert.equal(links[0].range.start.line, 1);
            assert.equal(links[0].range.start.character, 0);
            assert.equal(links[0].range.end.line, 1);
            assert.equal(links[0].range.end.character, includeDir.length);
        }
    });

    it('creates document links for continued *INCLUDE_PATH directories', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-continued-path-link-'));
        const includeDir = path.join(tempRoot, 'long-' + 'a'.repeat(50), 'includes');
        const mainFile = path.join(tempRoot, 'main.k');
        fs.mkdirSync(includeDir, { recursive: true });

        const part1 = includeDir.slice(0, 78);
        const part2 = includeDir.slice(78);
        const mainFileContent = `*INCLUDE_PATH\n${part1} +\n${part2}\n`;
        fs.writeFileSync(mainFile, mainFileContent);

        {
            const doc = fakeDoc(mainFileContent, mainFile);
            const links = await collectIncludeDocumentLinks(doc);

            assert.equal(links.length, 1);
            const targetText = links[0].target.toString();
            assert.ok(targetText.startsWith('command:extension.revealInExplorer?'));
            assert.equal(path.normalize(decodeCommandUriArgs(links[0].target)[0].resourceUri.fsPath), path.normalize(includeDir));
            assert.equal(links[0].range.start.line, 1);
            assert.equal(links[0].range.end.line, 2);
        }
    });

    it('resolves include document links through continued *INCLUDE_PATH directories', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-path-links-'));
        const includeDir = path.join(tempRoot, 'shared', 'includes');
        const includeFile = path.join(includeDir, 'continued.k');
        const mainFile = path.join(tempRoot, 'main.k');
        fs.mkdirSync(includeDir, { recursive: true });
        fs.writeFileSync(includeFile, '*KEYWORD\n');

        const part1 = includeDir.slice(0, 78);
        const part2 = includeDir.slice(78);
        const mainFileContent = `*INCLUDE_PATH\n${part1} +\n${part2}\n*INCLUDE\ncontinued.k\n`;
        fs.writeFileSync(mainFile, mainFileContent);

        {
            const doc = fakeDoc(mainFileContent, mainFile);
            const links = await collectIncludeDocumentLinks(doc);
            const includeLink = links.find(link => path.normalize(link.target.fsPath) === path.normalize(includeFile));

            assert.ok(includeLink);
            assert.equal(path.normalize(includeLink.target.fsPath), path.normalize(includeFile));
            assert.equal(includeLink.range.start.line, 4);
            assert.equal(includeLink.range.end.line, 4);
        }
    });

    it('blocks include document links for casing mismatches in strict mode', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-strict-case-'));
        const realFile = path.join(tempRoot, 'Part.k');
        const mainFile = path.join(tempRoot, 'main.k');
        fs.writeFileSync(realFile, '*KEYWORD\n');
        fs.writeFileSync(mainFile, '*INCLUDE\npart.k\n');

        setResolveIncludeWithCaseCheckForTesting(async () => ({
            status: 'case-mismatch',
            resolvedPath: realFile,
            realPath: realFile,
            diffs: [{ index: 0, deck: 'part.k', disk: 'Part.k' }],
            deckRelative: 'part.k',
            diskRelative: 'Part.k',
        }));

        try {
            const doc = fakeDoc('*INCLUDE\npart.k\n', mainFile);
            doc.languageId = 'lsdyna';
            const strictLinks = await collectIncludeDocumentLinks(doc, { mode: 'strict' });
            const openLinks = await collectIncludeDocumentLinks(doc, { mode: 'crossPlatform' });
            assert.equal(strictLinks.filter(l => l.target && l.target.fsPath).length, 0);
            const deckPath = path.join(tempRoot, 'part.k');
            const hostResolvesDeckPath = fs.existsSync(deckPath);
            if (hostResolvesDeckPath) {
                assert.ok(openLinks.some(l => l.target && path.normalize(l.target.fsPath) === deckPath));
            } else {
                assert.equal(openLinks.length, 0, 'case-sensitive filesystems cannot open the mismatched path');
            }

            const strictDeco = await collectIncludeDecorationSets(doc, { mode: 'strict' });
            assert.equal(strictDeco.resolved.length, 0);
            assert.ok(strictDeco.missing.length >= 1);
            assert.equal(strictDeco.missingIndicators.length, 1);
            assert.equal(strictDeco.missingIndicators[0].hoverMessage,
                hostResolvesDeckPath
                    ? i18n.get('includePathCaseMismatch', 'part.k', 'Part.k')
                    : i18n.get('includeDecorationMissingLocal', 'part.k'));
        } finally {
            setResolveIncludeWithCaseCheckForTesting(null);
        }
    });


    it('treats very large documents as not being on an include line without scanning', () => {
        assert.equal(isIncludeLine(createHugeDoc(), 10), false);
    });

    it('treats continuation lines as include lines but skips comment gaps', () => {
        const doc = fakeDoc('*INCLUDE\npart_a +\n$ skip me\npart_b.key\n');
        doc.languageId = 'lsdyna';

        assert.equal(isIncludeLine(doc, 1), true);
        assert.equal(isIncludeLine(doc, 2), false);
        assert.equal(isIncludeLine(doc, 3), true);
    });

    it('skips local keyword index refresh for very large documents', async () => {
        const provider = new LsdynaKeywordIndexProvider({ collectIncludeFiles, shouldSkipAutomaticDocumentScan });
        provider.roots = [{ label: 'stale' }];

        await provider.refreshFromDocument(createHugeDoc());

        assert.deepEqual(provider.roots, []);
    });

    it('skips folding ranges for very large documents', () => {
        const provider = new LsDynaFoldingProvider();
        assert.deepEqual(provider.provideFoldingRanges(createHugeDoc()), []);
    });

    it('skips keyword symbols for very large documents', () => {
        const provider = new LsdynaKeywordSymbolProvider();
        assert.deepEqual(provider.provideDocumentSymbols(createHugeDoc()), []);
    });

    it('skips keyword option CodeLens for very large documents', () => {
        const provider = new LsdynaKeywordOptionsCodeLensProvider();
        assert.deepEqual(provider.provideCodeLenses(createHugeDoc()), []);
    });

    it('skips hover work for very large documents', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(createHugeDoc(), { line: 0, character: 0 });
        assert.equal(hover, null);
    });

    it('skips parameter definitions for very large documents', () => {
        assert.equal(findParameterDefinitions(createHugeDoc()).size, 0);
    });

    it('skips parameter references for very large documents', () => {
        assert.deepEqual(findParameterReferences(createHugeDoc()), []);
    });

    it('returns no parameter at cursor for very large documents', () => {
        assert.equal(getParameterAtCursor(createHugeDoc(), { line: 0, character: 0 }), null);
    });
});

// ---------------------------------------------------------------------------
// getParameterAtCursor
// ---------------------------------------------------------------------------

describe('getParameterAtCursor', () => {
    const { Position } = require("../support/vscode-mock");

    it('detects &name reference', () => {
        const doc = fakeDoc('*KEYWORD\n  &tEnd\n');
        const result = getParameterAtCursor(doc, new Position(1, 3));
        assert.ok(result);
        assert.equal(result.name, 'tEnd');
    });

    it('detects parameter definition name', () => {
        const doc = fakeDoc('*PARAMETER\nR   tEnd   5.0\n');
        const result = getParameterAtCursor(doc, new Position(1, 5));
        assert.ok(result);
        assert.equal(result.name, 'tEnd');
    });

    it('detects bare name reference in *PARAMETER_EXPRESSION value', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*PARAMETER_EXPRESSION\nR  dtPlot  tEnd/100.0\n');
        const result = getParameterAtCursor(doc, new Position(3, 11));
        assert.ok(result);
        assert.equal(result.name, 'tEnd');
    });

    it('returns null outside any parameter context', () => {
        const doc = fakeDoc('*KEYWORD\nsome data line\n');
        const result = getParameterAtCursor(doc, new Position(1, 3));
        assert.equal(result, null);
    });
});
