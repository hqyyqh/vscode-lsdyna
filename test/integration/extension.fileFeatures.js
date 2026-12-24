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
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    LsdynaFieldCompletionProvider
} = extensionModule._internals;
const {
    isLsdynaUri
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// isLsdynaUri
// ---------------------------------------------------------------------------

describe('isLsdynaUri', () => {
    it('checks standard and custom file extensions correctly', () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;

        try {
            // 1. Mock default extensions
            workspace.getConfiguration = () => ({
                get: (key) => key === 'additionalExtensions' ? ['.k', '.key', '.dyna', '.asc'] : undefined
            });

            assert.strictEqual(isLsdynaUri({ fsPath: 'model.k' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.key' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.dyna' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.asc' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.txt' }), false);

            // 2. Mock custom extensions (some without leading dots)
            workspace.getConfiguration = () => ({
                get: (key) => key === 'additionalExtensions' ? ['dat', '.incl'] : undefined
            });

            assert.strictEqual(isLsdynaUri({ fsPath: 'model.dat' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.incl' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.k' }), true);
            assert.strictEqual(isLsdynaUri({ fsPath: 'model.asc' }), true);

        } finally { workspace.getConfiguration = originalGetConfiguration; }
    });
});

// ---------------------------------------------------------------------------
// readFileSnippet
// ---------------------------------------------------------------------------

describe('readFileSnippet', () => {
    it('reads a specific range of lines from a file efficiently', async () => {
        const tempFile = path.join(os.tmpdir(), `lsdyna-snippet-test-${Date.now()}.k`);
        fs.writeFileSync(tempFile, 'line0\nline1\nline2\nline3\nline4\nline5\n', 'utf8');
        try {
            const { readFileSnippet } = require("../../src/client/providers/keywordIndexProvider");
            const snippet = await readFileSnippet(tempFile, 2, 3);
            assert.strictEqual(snippet, 'line2\nline3\nline4');
        } finally {
            if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
        }
    });
});

// ---------------------------------------------------------------------------
// formatBytes & formatShortBytes
// ---------------------------------------------------------------------------

describe('formatBytes', () => {
    it('converts byte counts to readable file size strings with appropriate units', () => {
        const { formatBytes, formatShortBytes, formatVividBytes, applyVividDescription } = require("../../src/client/providers/includeTreeProvider");
        assert.strictEqual(formatBytes(0), '0 B');
        assert.strictEqual(formatBytes(512), '512.0 B');
        assert.strictEqual(formatBytes(1024), '1.0 KB');
        assert.strictEqual(formatBytes(1536), '1.5 KB');
        assert.strictEqual(formatBytes(1024 * 1024), '1.0 MB');
        assert.strictEqual(formatBytes(1024 * 1024 * 1024 * 2.5), '2.5 GB');

        assert.strictEqual(formatShortBytes(0), '0');
        assert.strictEqual(formatShortBytes(512), '1k');
        assert.strictEqual(formatShortBytes(1024), '1k');
        assert.strictEqual(formatShortBytes(1536), '2k');
        assert.strictEqual(formatShortBytes(1024 * 45), 'K');
        assert.strictEqual(formatShortBytes(1024 * 1024 * 1.2), '1M');
        assert.strictEqual(formatShortBytes(1024 * 1024 * 1024 * 125), 'G');

        // Test formatVividBytes
        assert.strictEqual(formatVividBytes(0), '0 B');
        assert.strictEqual(formatVividBytes(512), '512.0 B');
        assert.strictEqual(formatVividBytes(1024 * 5), '5.0 KB');
        assert.strictEqual(formatVividBytes(1024 * 45), '45.0 KB');
        assert.strictEqual(formatVividBytes(1024 * 1024 * 1.2), '1.2 MB');

        // Test applyVividDescription
        const mockItem1 = { contextValue: 'file', description: '', fileSizeVal: 1024 * 5 };
        applyVividDescription(mockItem1, 'sub');
        assert.strictEqual(mockItem1.description, '· 5.0 KB');
        assert.strictEqual(mockItem1.relDir, 'sub');
        applyVividDescription(mockItem1, 'sub', false);
        assert.strictEqual(mockItem1.description, '');

        const mockItem2 = { contextValue: 'file-missing', description: 'not found' };
        applyVividDescription(mockItem2, 'sub');
        assert.strictEqual(mockItem2.description, 'not found');
        assert.strictEqual(mockItem2.relDir, 'sub');
    });
});

// ---------------------------------------------------------------------------
// LsdynaFileDecorationProvider
// ---------------------------------------------------------------------------

describe('LsdynaFileDecorationProvider', () => {
    it('decorates only missing files and leaves resolved files to normal link styling', () => {
        const { LsdynaFileDecorationProvider, normalizePathKey } = extensionModule._internals;
        const includeTreeProvider = {
            resolvedPaths: new Map([
                [normalizePathKey('some/file.k'), '']
            ]),
            missingPaths: new Set([
                normalizePathKey('some/missing.k')
            ])
        };
        const provider = new LsdynaFileDecorationProvider(includeTreeProvider);

        // Test resolved
        const resolvedUri = { scheme: 'file', fsPath: 'some/file.k' };
        const resolvedDec = provider.provideFileDecoration(resolvedUri);
        assert.strictEqual(resolvedDec, undefined);

        // Test missing
        const missingUri = { scheme: 'file', fsPath: 'some/missing.k' };
        const missingDec = provider.provideFileDecoration(missingUri);
        assert.ok(missingDec);
        assert.strictEqual(missingDec.badge, '!');
        assert.strictEqual(missingDec.tooltip, i18n.get('includeDecorationMissing'));
        assert.strictEqual(missingDec.color.id, 'list.warningForeground');

        // Test untracked
        const untrackedUri = { scheme: 'file', fsPath: 'some/other.k' };
        const untrackedDec = provider.provideFileDecoration(untrackedUri);
        assert.strictEqual(untrackedDec, undefined);
    });
});

// ---------------------------------------------------------------------------
// LsdynaIncludeCompletionProvider (browse-by-level + bare-name search)
// ---------------------------------------------------------------------------

describe('LsdynaIncludeCompletionProvider', () => {
    it('browses one level on / and inserts full relative paths', async () => {
        const { LsdynaIncludeCompletionProvider } = extensionModule._internals;
        const provider = new LsdynaIncludeCompletionProvider();

        const tempDir = makeTemp(path.join(os.tmpdir(), 'lsdyna-completion-test-'));
        const subDir = path.join(tempDir, 'submodels');
        fs.mkdirSync(subDir);
        for (const name of ['1', '2', '10', '100', 'materials', 'mats_common', 'unrelated']) {
            fs.mkdirSync(path.join(tempDir, name));
        }
        const invalidDir = path.join(os.tmpdir(), 'non_existent_folder_xyz_12345');
        fs.writeFileSync(path.join(tempDir, 'file1.k'), '');
        fs.writeFileSync(path.join(tempDir, 'file2.k'), '');
        fs.writeFileSync(path.join(tempDir, 'file10.k'), '');
        fs.writeFileSync(path.join(tempDir, 'mass.k'), '');
        fs.writeFileSync(path.join(subDir, 'file2.k'), '');
        fs.writeFileSync(path.join(tempDir, 'unrelated', 'material_deep.k'), '');

        const mainFileContent = `*INCLUDE_PATH_RELATIVE\nsubmodels\n*INCLUDE_PATH\n${invalidDir}\n*INCLUDE\n`;
        const mainFile = path.join(tempDir, 'main.k');
        fs.writeFileSync(mainFile, mainFileContent);
        const doc = fakeDoc(mainFileContent, mainFile);

        {
            // Empty card: Mode A empty query → no dump of entire tree
            const emptyList = await provider.provideCompletionItems(doc, { line: 5, character: 0 });
            assert.ok(emptyList);
            assert.strictEqual(emptyList.isIncomplete, true);
            assert.strictEqual(emptyList.items.length, 0);

            const slashDoc = fakeDoc(`*INCLUDE_PATH_RELATIVE\nsubmodels\n*INCLUDE\n/`, mainFile);
            const slashList = await provider.provideCompletionItems(slashDoc, { line: 3, character: 1 });
            const labels = slashList.items.map(item => item.label);
            const directory = slashList.items.find(item => item.label === 'submodels/');
            assert.ok(slashList.items.every(item => item.detail === undefined));
            assert.strictEqual(directory.documentation, tempDir);
            assert.strictEqual(directory.insertText, 'submodels');
            assert.deepStrictEqual(directory.commitCharacters, ['/']);
            assert.deepStrictEqual(directory.command, { command: 'lsdyna.enterIncludeDirectory', title: '' });
            assert.strictEqual(slashList.items.find(item => item.label === 'file1.k').command, undefined);
            // Search roots include deck dir + submodels → root-level entries from both
            assert.ok(labels.includes('file1.k') || labels.includes('file2.k'));
            // Must not flatten nested paths at root browse of deck when only / typed:
            // file2 is inside submodels search root as bare file2.k
            assert.ok(labels.includes('file2.k'), 'submodels root lists file2.k');
            assert.ok(!labels.includes('submodels/file2.k'), 'browse is one level, not flat walk');
            assert.deepStrictEqual(
                labels.filter(label => /^\d+\/$/.test(label)),
                ['1/', '2/', '10/', '100/'],
            );
            assert.deepStrictEqual(
                labels.filter(label => /^file\d+\.k$/.test(label)),
                ['file1.k', 'file2.k', 'file10.k'],
            );
            const firstFileIndex = slashList.items.findIndex(item => item.kind === vscodeMock.CompletionItemKind.File);
            const lastFolderIndex = slashList.items.map(item => item.kind).lastIndexOf(vscodeMock.CompletionItemKind.Folder);
            assert.ok(firstFileIndex > lastFolderIndex, 'folders must stay before files');

            const file1 = slashList.items.find(item => item.label === 'file1.k');
            if (file1) {
                assert.strictEqual(file1.insertText, 'file1.k');
                assert.ok(file1.range);
            }

            // Backslash same as slash (insert still uses /)
            const backslashDoc = fakeDoc(`*INCLUDE_PATH_RELATIVE\nsubmodels\n*INCLUDE\n\\`, mainFile);
            const backslashList = await provider.provideCompletionItems(backslashDoc, { line: 3, character: 1 });
            assert.ok(backslashList);
            assert.ok(backslashList.items.some(i => i.label === 'file2.k' || i.label === 'file1.k'));

            // Explicit root browse remains browse while typing a name. It filters only
            // the current level and never returns the matching file in unrelated/.
            for (const prefix of ['/ma', '\\ma', './ma', '.\\ma']) {
                const filteredDoc = fakeDoc(`*INCLUDE\n${prefix}`, mainFile);
                const filteredList = await provider.provideCompletionItems(
                    filteredDoc,
                    { line: 1, character: prefix.length },
                );
                assert.deepStrictEqual(
                    filteredList.items.map(item => item.label),
                    ['materials/', 'mats_common/', 'main.k', 'mass.k'],
                    prefix,
                );
                assert.ok(
                    filteredList.items.every(item => item.filterText === prefix),
                    `browse filterText must match typed prefix: ${prefix}`,
                );
                assert.ok(
                    !filteredList.items.some(item => item.label === 'unrelated/material_deep.k'),
                    prefix,
                );
                assert.deepStrictEqual(
                    filteredList.items.map(item => item.sortText),
                    ['0_00000000', '0_00000001', '0_00000002', '0_00000003'],
                    prefix,
                );
            }

            // Browse into submodels/ via deck-relative path from deck search root
            // Put layout under tempDir only (deck dir is a search root)
            const nestedDoc = fakeDoc(`*INCLUDE\nsubmodels/`, mainFile);
            const nestedList = await provider.provideCompletionItems(nestedDoc, { line: 1, character: 10 });
            assert.ok(nestedList);
            const nestedLabels = nestedList.items.map(i => i.label);
            assert.ok(nestedLabels.includes('submodels/file2.k'));
            assert.ok(nestedList.items.every(i => String(i.insertText || i.label).includes('/')));

            // Partial segment filter
            const partialDoc = fakeDoc(`*INCLUDE\nsubmodels/fi`, mainFile);
            const partialList = await provider.provideCompletionItems(partialDoc, { line: 1, character: 12 });
            assert.ok(partialList.items.some(i => i.label === 'submodels/file2.k'));

            // Range with leading spaces
            const prefixDoc = fakeDoc(`*INCLUDE\n  submodels/fi`, mainFile);
            const prefixList = await provider.provideCompletionItems(prefixDoc, { line: 1, character: 14 });
            assert.ok(prefixList);
            for (const item of prefixList.items) {
                assert.strictEqual(item.range.start.line, 1);
                assert.strictEqual(item.range.start.character, 2);
                assert.strictEqual(item.range.end.character, 14);
            }

            // Bare name search (Mode A) — full relPath
            const searchDoc = fakeDoc(`*INCLUDE\nfile2`, mainFile);
            const searchList = await provider.provideCompletionItems(searchDoc, { line: 1, character: 5 });
            assert.ok(searchList.items.some(i => i.label === 'file2.k' || i.label === 'submodels/file2.k'));

            // Keyword line / INCLUDE_PATH card / comment → empty
            assert.strictEqual(
                ((await provider.provideCompletionItems(doc, { line: 4, character: 0 })).items || []).length,
                0
            );
            assert.strictEqual(
                ((await provider.provideCompletionItems(doc, { line: 1, character: 0 })).length
                    || (await provider.provideCompletionItems(doc, { line: 1, character: 0 })).items?.length
                    || 0),
                0
            );
            const docWithComment = fakeDoc(`*INCLUDE\n$ this is a comment\n`, mainFile);
            assert.strictEqual(
                ((await provider.provideCompletionItems(docWithComment, { line: 1, character: 0 })).items || []).length,
                0
            );
        }
    });

    it('provides browse items from continued *INCLUDE_PATH directories', async () => {
        const { LsdynaIncludeCompletionProvider } = extensionModule._internals;
        const provider = new LsdynaIncludeCompletionProvider();

        const tempDir = makeTemp(path.join(os.tmpdir(), 'lsdyna-completion-continued-'));
        const includeDir = path.join(tempDir, 'shared', 'includes');
        const mainFile = path.join(tempDir, 'main.k');
        fs.mkdirSync(includeDir, { recursive: true });
        fs.writeFileSync(path.join(includeDir, 'continued.k'), '');

        const part1 = includeDir.slice(0, 78);
        const part2 = includeDir.slice(78);
        const mainFileContent = `*INCLUDE_PATH\n${part1} +\n${part2}\n*INCLUDE\n/`;
        fs.writeFileSync(mainFile, mainFileContent);
        const doc = fakeDoc(mainFileContent, mainFile);

        {
            const list = await provider.provideCompletionItems(doc, { line: 4, character: 1 });
            assert.ok(list);
            const labels = list.items.map(item => item.label);
            assert.ok(labels.includes('continued.k'));
            const item = list.items.find(i => i.label === 'continued.k');
            assert.strictEqual(item.insertText, 'continued.k');
        }
    });

    it('does not truncate large browse levels while retaining the search top-N limit', async () => {
        const { LsdynaIncludeCompletionProvider } = extensionModule._internals;
        const provider = new LsdynaIncludeCompletionProvider();
        const tempDir = makeTemp(path.join(os.tmpdir(), 'lsdyna-completion-count-'));
        const mainFile = path.join(tempDir, 'main.k');

        {
            for (let i = 0; i < 75; i++) {
                fs.mkdirSync(path.join(tempDir, `dir_${String(i).padStart(2, '0')}`));
            }
            for (let i = 0; i < 50; i++) {
                fs.writeFileSync(path.join(tempDir, `mat_${String(i).padStart(2, '0')}.k`), '');
            }
            fs.writeFileSync(mainFile, '*INCLUDE\n/');

            const browseDoc = fakeDoc('*INCLUDE\n/', mainFile);
            const browseList = await provider.provideCompletionItems(browseDoc, { line: 1, character: 1 });
            assert.strictEqual(
                browseList.items.filter(item => item.kind === vscodeMock.CompletionItemKind.Folder).length,
                75,
            );

            const searchDoc = fakeDoc('*INCLUDE\nmat', mainFile);
            const searchList = await provider.provideCompletionItems(searchDoc, { line: 1, character: 3 });
            assert.strictEqual(searchList.items.length, 40);
        }
    });

    it('fails closed across all completion providers when the active document has multiple selections', async () => {
        const {
            LsdynaIncludeCompletionProvider,
            LsdynaFieldCompletionProvider,
            LsdynaKeywordCompletionProvider,
        } = extensionModule._internals;
        const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
        const tempDir = makeTemp(path.join(os.tmpdir(), 'lsdyna-completion-multicursor-'));
        const mainFile = path.join(tempDir, 'main.k');
        fs.writeFileSync(path.join(tempDir, 'part.k'), '');

        const cases = [
            {
                provider: new LsdynaIncludeCompletionProvider(),
                document: fakeDoc('*INCLUDE\n/', mainFile),
                position: { line: 1, character: 1 },
            },
            {
                provider: new LsdynaFieldCompletionProvider(),
                document: fakeDoc('*NODE\n\n', mainFile),
                position: { line: 1, character: 0 },
            },
            {
                provider: new LsdynaKeywordCompletionProvider(),
                document: fakeDoc('*N', mainFile),
                position: { line: 0, character: 2 },
            },
        ];

        try {
            for (const { provider, document, position } of cases) {
                vscodeMock.window.activeTextEditor = {
                    document,
                    selections: [{}],
                };
                const single = await provider.provideCompletionItems(document, position);
                const singleItems = Array.isArray(single) ? single : single.items;
                assert.ok(singleItems.length > 0);

                vscodeMock.window.activeTextEditor.selections = [{}, {}];
                const multiple = await provider.provideCompletionItems(document, position);
                const multipleItems = Array.isArray(multiple) ? multiple : multiple.items;
                assert.strictEqual(multipleItems.length, 0);
            }
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveTextEditor;
        }
    });
});

describe('file reveal commands', () => {
    it('observes rejected include commands and retains their existing localized errors', async () => {
        const originalRegisterCommand = vscodeMock.commands.registerCommand;
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const originalShowError = vscodeMock.window.showErrorMessage;
        const commands = new Map(), errors = [], failure = Error('fixture open failed');
        vscodeMock.commands.registerCommand = (id, callback) => {
            commands.set(id, callback);
            return { dispose() {} };
        };
        vscodeMock.commands.executeCommand = id => ['vscode.open', 'revealFileInOS'].includes(id)
            ? Promise.reject(failure) : Promise.resolve();
        vscodeMock.window.showErrorMessage = async message => { errors.push(message); };
        try {
            await extensionModule.activate({ subscriptions: [], asAbsolutePath: value => value });
            for (const [command, key] of [['extension.openIncludeNewTab', 'failedToOpenFile'],
                ['extension.openIncludeSplit', 'failedToSplitOpenFile'], ['extension.openIncludeFolder', 'failedToRevealFolder']]) {
                await commands.get(command)('/project/main.k');
                assert.equal(errors.at(-1), require('../../src/core/i18n').get(key, failure.message));
            }
            assert.equal(await commands.get('extension.openToSide')({ filePath: '/project/main.k' }), false);
            for (const command of ['extension.revealInExplorer']) {
                await assert.rejects(commands.get(command)({ filePath: '/project/main.k' }), error => error === failure);
            }
        } finally {
            vscodeMock.commands.registerCommand = originalRegisterCommand;
            vscodeMock.commands.executeCommand = originalExecuteCommand;
            vscodeMock.window.showErrorMessage = originalShowError;
        }
    });

    it('send hostile paths only through the VS Code reveal API', async () => {
        const originalPlatform = process.platform;
        const originalRegisterCommand = vscodeMock.commands.registerCommand;
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const originalExec = require('child_process').exec;
        const commands = new Map();
        const executions = [];
        let execCount = 0;
        vscodeMock.commands.registerCommand = (id, callback) => {
            commands.set(id, callback);
            return { dispose() {} };
        };
        vscodeMock.commands.executeCommand = (id, ...args) => {
            executions.push([id, ...args]);
            return Promise.resolve();
        };
        require('child_process').exec = () => { execCount++; };
        Object.defineProperty(process, 'platform', { value: 'win32' });

        try {
            await extensionModule.activate({ subscriptions: [], asAbsolutePath: value => value });
            const filePath = 'C:\\模型 (2026) & data\\part.key';
            commands.get('extension.openIncludeFolder')(filePath);
            commands.get('extension.revealInExplorer')({ filePath });

            const revealCalls = executions.filter(([id]) => id === 'revealFileInOS');
            assert.deepStrictEqual(revealCalls.map(call => call[1].fsPath), [filePath, filePath]);
            assert.equal(execCount, 0);
        } finally {
            Object.defineProperty(process, 'platform', { value: originalPlatform });
            vscodeMock.commands.registerCommand = originalRegisterCommand;
            vscodeMock.commands.executeCommand = originalExecuteCommand;
            require('child_process').exec = originalExec;
        }
    });
});
