'use strict';

const {
    assert,
    path,
    fakeDoc,
    vscodeMock,
    i18n,
    LsdynaIncludeTreeProvider,
    LsdynaKeywordIndexProvider,
    publishProjectDiagnostics,
    LsdynaFieldCompletionProvider,
    generateCommentLine,
    findNextDataLineInKeywordBlock
} = require('./advancedFixtures');

module.exports = function registerProviders() {
    describe('LsdynaIncludeTreeProvider Markers', () => {
        it('marks circular include nodes as circular with a sync icon and no children', () => {
            const provider = new LsdynaIncludeTreeProvider();
            const treeNode = {
                filePath: '/project/main.k',
                children: [
                    {
                        filePath: '/project/cycle.k',
                        children: [],
                        cycle: true,
                    }
                ]
            };
            const item = provider._buildItemFromTreeNode(treeNode);
            assert.equal(item.children.length, 1);

            const childItem = item.children[0];
            assert.equal(childItem.filePath, '/project/cycle.k');
            assert.equal(childItem.description, i18n.get('circular'));
            assert.equal(childItem.collapsibleState, vscodeMock.TreeItemCollapsibleState.None);
            assert.deepEqual(childItem.iconPath, new vscodeMock.ThemeIcon('sync'));
        });

        it('marks missing include nodes as missing with a warning icon and no children', () => {
            const provider = new LsdynaIncludeTreeProvider();
            const treeNode = {
                filePath: '/project/main.k',
                children: [
                    {
                        filePath: '/project/missing.k',
                        fileName: 'missing.k',
                        missing: true,
                        children: [],
                    }
                ]
            };
            const item = provider._buildItemFromTreeNode(treeNode);
            assert.equal(item.children.length, 1);

            const childItem = item.children[0];
            assert.equal(childItem.filePath, '/project/missing.k');
            assert.equal(childItem.description, 'missing');
            assert.equal(childItem.collapsibleState, vscodeMock.TreeItemCollapsibleState.None);
            assert.deepEqual(childItem.iconPath, new vscodeMock.ThemeIcon('warning'));
        });

        it('listSearchEntries returns unique include nodes with missing flags', () => {
            const provider = new LsdynaIncludeTreeProvider();
            provider.root = provider._buildRootFromSnapshot({
                graph: {
                    toTree: () => ({
                        filePath: '/project/main.k',
                        children: [
                            {
                                filePath: '/project/parts.k',
                                children: [],
                            },
                            {
                                filePath: '/project/missing.k',
                                missing: true,
                                children: [],
                            },
                            {
                                // duplicate path should be de-duplicated in search entries
                                filePath: '/project/parts.k',
                                children: [],
                            },
                        ],
                    }),
                },
            }, '/project/main.k');

            const entries = provider.listSearchEntries();
            assert.equal(entries.length, 3);
            assert.equal(entries[0].label, 'main.k');
            assert.equal(entries[1].label, 'parts.k');
            assert.equal(entries[2].label, 'missing.k');
            // Graph-marked missing and on-disk-absent fixtures both surface as missing for search.
            assert.equal(entries[2].missing, true);
            assert.equal(provider.getParent(entries[1].treeItem), provider.root);
            assert.equal(entries[1].treeItem, provider.root.children[0]);
        });

        it('listSearchEntries returns empty list when tree is not scanned', () => {
            const provider = new LsdynaIncludeTreeProvider();
            assert.deepEqual(provider.listSearchEntries(), []);
        });

        it('getLastScanRootName returns root basename after scan tree is built', () => {
            const provider = new LsdynaIncludeTreeProvider();
            assert.strictEqual(provider.getLastScanRootName(), null);

            provider.root = provider._buildRootFromSnapshot({
                graph: {
                    toTree: () => ({
                        filePath: '/project/jobs/front_lh.k',
                        children: [],
                    }),
                },
            }, '/project/jobs/front_lh.k');

            assert.strictEqual(provider.getLastScanRootName(), 'front_lh.k');
        });
    });

    describe('LsdynaKeywordIndexProvider Folding', () => {
        it('does not fold when total usages are below threshold', () => {
            const provider = new LsdynaKeywordIndexProvider({
                shouldSkipAutomaticDocumentScan: () => false,
            });
            const keywordMap = new Map([
                ['PART', [
                    { filePath: '/project/a.key', lineIndex: 10 },
                    { filePath: '/project/b.key', lineIndex: 20 },
                ]]
            ]);
            const roots = provider._buildRootsFromKeywordMap(keywordMap, '/project');
            assert.equal(roots.length, 1);
            assert.equal(roots[0].label, 'PART');
            assert.equal(roots[0].children.length, 2);
            assert.equal(roots[0].children[0].label, 'a.key');
            assert.equal(roots[0].children[0].description, ':line 11');
            assert.equal(roots[0].children[1].label, 'b.key');
            assert.equal(roots[0].children[1].description, ':line 21');
        });

        it('folds and groups by file when total usages are above KEYWORD_FOLDING_THRESHOLD', () => {
            const provider = new LsdynaKeywordIndexProvider({
                shouldSkipAutomaticDocumentScan: () => false,
            });

            // Create 110 usages (above 100 threshold)
            // 60 in file a.key (above 50 threshold -> aggregated)
            // 50 in file b.key (exactly 50 threshold -> not aggregated)
            const usages = [];
            for (let i = 0; i < 60; i++) {
                usages.push({ filePath: '/project/a.key', lineIndex: i });
            }
            for (let i = 0; i < 50; i++) {
                usages.push({ filePath: '/project/b.key', lineIndex: i });
            }

            const keywordMap = new Map([['PART', usages]]);
            const roots = provider._buildRootsFromKeywordMap(keywordMap, '/project');

            assert.equal(roots.length, 1);
            assert.equal(roots[0].label, 'PART');

            // a.key should be 1 aggregated item
            // b.key should be 50 individual items
            // total children: 1 + 50 = 51
            assert.equal(roots[0].children.length, 51);

            // First item should be the aggregated node for a.key
            const aggItem = roots[0].children[0];
            assert.equal(aggItem.label, 'a.key');
            assert.equal(aggItem.description, '60 occurrences');
            assert.equal(aggItem.resourceUri.fsPath, '/project/a.key');
            assert.equal(aggItem.command.arguments[0], '/project/a.key');
            assert.equal(aggItem.command.arguments[1], 0); // first line index

            // Next items should be individual b.key items
            assert.equal(roots[0].children[1].label, 'b.key');
            assert.equal(roots[0].children[1].description, ':line 1');
        });

        it('uses blockIndex for local incremental updates on edits', () => {
            const provider = new LsdynaKeywordIndexProvider({
                initialLayout: 'alphabetical',
                shouldSkipAutomaticDocumentScan: () => false,
            });

            const document = fakeDoc('*NODE\n1,2,3\n', '/project/main.k');
            document.languageId = 'lsdyna';
            provider.refreshFromDocument(document);

            assert.equal(provider.roots.length, 1);
            assert.equal(provider.roots[0].label, 'NODE');

            // Apply incremental update: change line 1 (1,2,3) to '*ELEMENT_SHELL\n999'
            // line count is now 3
            const updatedDocument = fakeDoc('*NODE\n*ELEMENT_SHELL\n999', '/project/main.k');
            updatedDocument.languageId = 'lsdyna';
            const event = {
                contentChanges: [
                    {
                        range: new vscodeMock.Range(1, 0, 1, 5),
                        text: '*ELEMENT_SHELL\n999'
                    }
                ]
            };

            provider.updateDocumentIndex(updatedDocument, event);
            provider.refreshFromDocument(updatedDocument);

            assert.equal(provider.roots.length, 2);
            assert.equal(provider.roots[0].label, 'ELEMENT_SHELL');
            assert.equal(provider.roots[1].label, 'NODE');
        });

        it('listSearchEntries exposes keyword names and usages for QuickPick', () => {
            const provider = new LsdynaKeywordIndexProvider({
                shouldSkipAutomaticDocumentScan: () => false,
            });
            const keywordMap = new Map([
                ['PART', [
                    { filePath: '/project/a.key', lineIndex: 10 },
                    { filePath: '/project/b.key', lineIndex: 20 },
                ]],
                ['NODE', [
                    { filePath: '/project/a.key', lineIndex: 0 },
                ]],
            ]);
            provider.roots = provider._buildRootsFromKeywordMap(keywordMap, '/project');
            const entries = provider.listSearchEntries();
            assert.equal(entries.length, 2);
            assert.equal(entries[0].keyword, 'NODE');
            assert.equal(entries[0].usages.length, 1);
            assert.equal(entries[1].keyword, 'PART');
            assert.equal(entries[1].usages.length, 2);
            assert.equal(entries[1].treeItem.label, 'PART');
        });

        it('listSearchEntries returns empty list when index is empty', () => {
            const provider = new LsdynaKeywordIndexProvider();
            assert.deepEqual(provider.listSearchEntries(), []);
        });
    });

    describe('publishProjectDiagnostics', () => {
        it('publishes warnings for missing files and errors for cycles at exact source ranges', () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'language' ? 'zh-cn' : defaultValue
            });
            i18n.updateLanguage();

            const diagnosticsCollection = {
                deletedFiles: [],
                sets: new Map(),
                delete(uri) {
                    this.deletedFiles.push(uri.fsPath);
                },
                set(uri, diagnostics) {
                    this.sets.set(uri.fsPath, diagnostics);
                }
            };

            const snapshot = {
                files: ['/project/main.k', '/project/child.k'],
                missingFiles: [
                    {
                        fromFile: '/project/main.k',
                        fileName: 'missing.k',
                        lineIndex: 2,
                        startChar: 5,
                        endChar: 15,
                    }
                ],
                cycles: [
                    {
                        fromFile: '/project/child.k',
                        path: ['/project/main.k', '/project/child.k', '/project/main.k'],
                        lineIndex: 4,
                        startChar: 10,
                        endChar: 25,
                    }
                ]
            };

            try {
                publishProjectDiagnostics(snapshot, diagnosticsCollection);

                // Verified both files were cleared first
                assert.deepEqual(diagnosticsCollection.deletedFiles.sort(), ['/project/main.k', '/project/child.k'].sort());

                // Check diagnostics set
                const mainDiags = diagnosticsCollection.sets.get('/project/main.k');
                assert.equal(mainDiags.length, 1);
                assert.equal(mainDiags[0].message, i18n.get('includedFileNotFound', 'missing.k'));
                assert.equal(mainDiags[0].severity, vscodeMock.DiagnosticSeverity.Warning);
                assert.equal(mainDiags[0].range.start.line, 2);
                assert.equal(mainDiags[0].range.start.character, 5);
                assert.equal(mainDiags[0].range.end.character, 15);

                const childDiags = diagnosticsCollection.sets.get('/project/child.k');
                assert.equal(childDiags.length, 1);
                assert.equal(childDiags[0].message, i18n.get('circularIncludeDependency', 'main.k -> child.k -> main.k'));
                assert.equal(childDiags[0].severity, vscodeMock.DiagnosticSeverity.Error);
                assert.equal(childDiags[0].range.start.line, 4);
                assert.equal(childDiags[0].range.start.character, 10);
                assert.equal(childDiags[0].range.end.character, 25);
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                i18n.updateLanguage();
            }
        });
    });

    describe('LsdynaFieldCompletionProvider', () => {
        it('skips keywords and comment lines', async () => {
            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc('*NODE\n$ This is a comment\n', '/project/main.k');
            document.languageId = 'lsdyna';

            const pos1 = new vscodeMock.Position(0, 2); // on *NODE
            const items1 = await provider.provideCompletionItems(document, pos1);
            assert.deepEqual(items1, []);

            const pos2 = new vscodeMock.Position(1, 4); // on comment
            const items2 = await provider.provideCompletionItems(document, pos2);
            assert.deepEqual(items2, []);
        });

        it('returns full row template and individual fields on empty line', async () => {
            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc('*NODE\n\n', '/project/main.k');
            document.languageId = 'lsdyna';

            const pos = new vscodeMock.Position(1, 0); // start of empty line
            const items = await provider.provideCompletionItems(document, pos);

            assert.ok(items.length > 0);
            const templateItem = items[0];
            assert.equal(templateItem.label, i18n.get('rowTemplateLabel', 1));
            assert.strictEqual(templateItem.detail, undefined);
            assert.equal(templateItem.insertText.value.length, 102); // 102 chars with snippet wrappers

            const fieldItem1 = items[1];
            assert.ok(fieldItem1.label.includes('NID'));
            assert.equal(fieldItem1.detail, i18n.getLanguage() === 'zh-cn' ? '整数' : 'Integer');
            assert.equal(fieldItem1.insertText.value, '${1:        }'); // Native NID has no declared default.
        });

        it('calculates smart padding on a non-empty line with existing content', async () => {
            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc('*NODE\n12345\n', '/project/main.k'); // "12345" on line 1
            document.languageId = 'lsdyna';

            const pos = new vscodeMock.Position(1, 5); // cursor at column 5
            const items = await provider.provideCompletionItems(document, pos);

            // Row template should NOT be returned
            const templates = items.filter(item => item.label === i18n.get('rowTemplateLabel', 1));
            assert.equal(templates.length, 0);

            // The next field is X (p=8). Spacing should be 8 - 5 = 3 spaces.
            const xItem = items.find(item => item.label.includes('X'));
            assert.ok(xItem);
            assert.equal(xItem.insertText.value, '   ${1:             0.0}'); // 3 spaces padding + X placeholder
        });

        describe('generateCommentLine', () => {
            it('should align field names based on field offsets and width', () => {
                const { generateCommentLine } = require('../../../src/extension')._internals;
                const card = [
                    { n: 'SECID', p: 0, w: 10 },
                    { n: 'MID', p: 10, w: 10 },
                    { n: 'ELFORM', p: 20, w: 10 }
                ];
                const result = generateCommentLine(card);
                const expected = '$#   secid       mid    elform';
                assert.strictEqual(result, expected);
            });

            it('should not pad single wide path comment fields beyond 80 characters', () => {
                const { generateCommentLine } = require('../../../src/extension')._internals;
                const result = generateCommentLine([{ n: 'PATH', p: 0, w: 512 }]);

                assert.strictEqual(result, '$# path');
                assert.ok(result.length <= 80);
            });
        });

        it('should return $# completion item with documentation when typing $ under a keyword block', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'language' ? 'en' : defaultValue
            });
            i18n.updateLanguage();

            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc('*SECTION_SHELL\n$ some extra trailing space and text\n', '/project/main.k');
            document.languageId = 'lsdyna';

            try {
                const pos = new vscodeMock.Position(1, 1); // cursor after '$'
                const items = await provider.provideCompletionItems(document, pos);

                assert.strictEqual(items.length, 1);
                const item = items[0];
                assert.strictEqual(item.label, item.insertText.trimEnd());
                assert.strictEqual(item.detail, undefined);
                assert.ok(item.label.includes('secid'));
                assert.ok(item.insertText.includes('$#   secid'));
                assert.ok(item.documentation.value.includes(i18n.get('fieldCommentCompletionTitle')));
                assert.ok(item.documentation.value.includes(i18n.get('fieldCommentCompletionInsertHint')));
                assert.ok(item.documentation.value.includes('$#   secid'));

                // The range should cover the entire line to wipe out trailing spaces and text
                assert.strictEqual(item.range.start.line, 1);
                assert.strictEqual(item.range.start.character, 0);
                assert.strictEqual(item.range.end.line, 1);
                assert.strictEqual(item.range.end.character, 36);
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                i18n.updateLanguage();
            }
        });

        it('does not resolve a field-header completion across the next keyword boundary', async () => {
            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc(
                '*NODE\n' +
                '       1             0.0             0.0             0.0\n' +
                '$#\n' +
                '*SECTION_SHELL\n' +
                '\n',
                '/project/main.k'
            );
            document.languageId = 'lsdyna';

            const items = await provider.provideCompletionItems(
                document,
                new vscodeMock.Position(2, 2)
            );

            assert.deepEqual(items, []);
        });

        it('skips native indented dollar comments when locating a data record', async () => {
            const document = fakeDoc(
                '*SECTION_SHELL\n' +
                '$#\n' +
                '   $ ordinary comment\n' +
                '         1         2\n',
                '/project/main.k'
            );

            assert.equal(await findNextDataLineInKeywordBlock(document, 2), 3);
        });

        it('localizes row template completion documentation in Chinese', async () => {
            const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
            vscodeMock.workspace.getConfiguration = () => ({
                get: (key, defaultValue) => key === 'language' ? 'zh-cn' : defaultValue
            });
            i18n.updateLanguage();

            try {
                const provider = new LsdynaFieldCompletionProvider();
                const document = fakeDoc('*NODE\n\n', '/project/main.k');
                document.languageId = 'lsdyna';

                const items = await provider.provideCompletionItems(document, new vscodeMock.Position(1, 0));
                const templateItem = items[0];

                assert.equal(templateItem.documentation.value, i18n.get('rowTemplateDocumentation'));
            } finally {
                vscodeMock.workspace.getConfiguration = originalGetConfiguration;
                i18n.updateLanguage();
            }
        });

        it('should return CONTACT optional card comment completion based on data line count', async () => {
            const provider = new LsdynaFieldCompletionProvider();
            const document = fakeDoc([
                '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
                'base card 1',
                'base card 2',
                'base card 3',
                'optional card A',
                'optional card B',
                'optional card C',
                'optional card D',
                'optional card E',
                '$',
                ''
            ].join('\n'), '/project/main.k');
            document.languageId = 'lsdyna';

            const pos = new vscodeMock.Position(9, 1);
            const items = await provider.provideCompletionItems(document, pos);

            assert.strictEqual(items.length, 1);
            assert.strictEqual(items[0].label, items[0].insertText.trimEnd());
            assert.ok(items[0].label.includes('pstiff'));
            assert.ok(items[0].insertText.includes('pstiff'));
            assert.ok(items[0].documentation.value.includes('pstiff'));
        });
    });
};
