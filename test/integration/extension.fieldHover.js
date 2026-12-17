'use strict';
const { makeTemp, createRuntimeManualPack, decodeCommandUriArgs } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const {
    DEFAULT_STRUCTURE_SOURCE_PROFILE_EN
} = require("../../src/core/structure");
const extensionModule = require("../../src/extension");
const {
    handleRebuildCardCommentsCommand,
    planCardCommentRewriteForDocument,
    handleInsertVerifiedMissingRecordsCommand,
    buildKeywordStructureIssueMarkdown,
    keywordStructureRepairRequest,
    documentUriIdentity
} = extensionModule._internals;
const {
    semanticEvidencePageLinks
} = extensionModule._internals;
const {
    getKeywordSemanticAdviceForDocument,
    buildKeywordSemanticAdviceMarkdown,
    cardCommentRewriteRequest,
    handleCheckKeywordStructureCommand,
    analyzeKeywordStructureForDocument,
    keywordStructureAnalysisCacheStatsForTesting,
    handleOpenSemanticEvidenceCommand
} = extensionModule._internals;
const {
    getCardFieldsForLine
} = extensionModule._internals;
const {
    LsdynaFieldHoverProvider,
    setSessionFieldHoverMutedForTesting,
    resetFieldHoverQuietStateForTesting,
    cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting,
    clearReferenceIndexForRoot,
    getMainDeckContextForDocumentPath,
    setMainDeckContextForDocument,
    clearMainDeckContextForDocument,
    handleSelectMainDeckContextCommand,
    setFileIndexForTesting
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// LsdynaFieldHoverProvider
// ---------------------------------------------------------------------------

describe('LsdynaFieldHoverProvider expanded details', () => {
    beforeEach(() => require('../../out/extension')._internals.setReferenceQueryClientForTesting(null));
    it('discards a hover when its document changes during cold schema preparation', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc('*NODE\n       1             0.0\n');
        doc.version = 1;
        const pending = provider.provideDetailedHover(doc, { line: 1, character: 12 });
        doc.version = 2;
        assert.equal(await pending, null);
    });

    afterEach(() => {
        if (typeof clearReferenceIndexCacheForTesting === 'function') {
            clearReferenceIndexCacheForTesting();
        }
        if (typeof resetFieldHoverQuietStateForTesting === 'function') {
            resetFieldHoverQuietStateForTesting();
        }
    });

    it('lets the user choose and clear a main deck without an automatic prompt', async () => {
        const rootA = path.resolve('pick-case', 'condition-a.k');
        const rootB = path.resolve('pick-case', 'condition-b.k');
        const sharedFile = path.resolve('pick-case', 'shared.k');
        const fileIndex = { parameterEvents: [], referenceDefinitions: { curves: [], tables: [] } };
        for (const rootFile of [rootA, rootB]) {
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sharedFile],
                graph: {
                    includeOccurrences: [{
                        occurrenceId: `${rootFile}:shared`,
                        fromFile: rootFile,
                        filePath: sharedFile,
                        fileName: path.basename(sharedFile),
                        keywordLine: 1,
                        lineIndex: 2,
                        keyword: '*INCLUDE',
                    }],
                },
                fileIndexes: new Map([
                    [rootFile, fileIndex],
                    [sharedFile, fileIndex],
                ]),
            });
        }

        const originalShowQuickPick = vscodeMock.window.showQuickPick;
        const originalShowInformationMessage = vscodeMock.window.showInformationMessage;
        let quickPickCalls = 0;
        vscodeMock.window.showInformationMessage = () => Promise.resolve(undefined);
        vscodeMock.window.showQuickPick = async items => {
            quickPickCalls += 1;
            return quickPickCalls === 1
                ? items.find(item => item.rootFile === rootA)
                : items.find(item => item.action === 'clear');
        };
        try {
            assert.equal(
                await handleSelectMainDeckContextCommand({ documentPath: sharedFile }),
                true
            );
            assert.equal(getMainDeckContextForDocumentPath(sharedFile).rootFile, rootA);
            assert.equal(
                await handleSelectMainDeckContextCommand({ documentPath: sharedFile }),
                true
            );
            assert.equal(getMainDeckContextForDocumentPath(sharedFile).state, 'ambiguous');
            assert.equal(quickPickCalls, 2);
        } finally {
            vscodeMock.window.showQuickPick = originalShowQuickPick;
            vscodeMock.window.showInformationMessage = originalShowInformationMessage;
        }
    });

    it('labels a later current-file parameter definition as source information only', async () => {
        const filePath = path.resolve('parameter-hover', 'local-source.k');
        const doc = fakeDoc([
            '*CONTROL_TERMINATION',
            '     &CID',
            '*PARAMETER',
            'I CID 1001',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 1, character: 8 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('Current-file definition'));
        assert.ok(value.includes('`1001`'));
        assert.ok(value.includes('the effective value depends on the main deck'));
        assert.ok(!value.includes('Effective value in current main deck'));
    });

    it('provides the same local parameter hover from declaration, bare, and ampersand positions', async () => {
        const filePath = path.resolve('parameter-hover', 'all-trigger-positions.k');
        const doc = fakeDoc([
            '*PARAMETER',
            'IAB_CD_EF,7',
            '*PARAMETER_EXPRESSION',
            'IRESULT,AB_CD_EF+1',
            '*CONTROL_TERMINATION',
            '  -&AB_CD_EF',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';
        const provider = new LsdynaFieldHoverProvider();

        const cases = [
            { position: { line: 1, character: 3 }, text: 'AB_CD_EF' },
            { position: { line: 3, character: 10 }, text: 'AB_CD_EF' },
            { position: { line: 5, character: 5 }, text: '-&AB_CD_EF' },
        ];
        for (const item of cases) {
            const hover = await provider.provideDetailedHover(doc, item.position);
            assert.ok(hover, JSON.stringify(item.position));
            assert.ok(hover.contents[0].value.includes('Current-file definition'));
            assert.ok(hover.contents[0].value.includes('`7`'));
            assert.equal(doc.getText(hover.range), item.text);
        }
    });

    it('keeps an unresolved parameter hover actionable without inventing a definition', async () => {
        const filePath = path.resolve('parameter-hover', 'unresolved.k');
        const doc = fakeDoc('*CONTROL_TERMINATION\n  &UNKNOWN\n', filePath);
        doc.languageId = 'lsdyna';

        const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            doc,
            { line: 1, character: 5 },
        );
        const value = hover.contents[0].value;

        assert.equal(doc.getText(hover.range), '&UNKNOWN');
        assert.ok(value.includes('UNKNOWN'));
        assert.ok(value.includes('complete project scan is unavailable'));
        assert.ok(!value.includes('Current-file definition'));
    });

    it('shows an inherited parameter as an effective value in a unique main-deck context', async () => {
        const rootFile = path.resolve('parameter-hover', 'main.k');
        const childFile = path.resolve('parameter-hover', 'child.k');
        const parameterEvent = {
            type: 'definition',
            keyword: '*PARAMETER',
            lineIndex: 1,
            sequence: 0,
            name: 'CID',
            rawName: 'CID',
            parameterType: 'I',
            rawValue: '1001',
            value: 1001,
            valueState: 'integer',
            reason: null,
            local: false,
            mutable: false,
            expression: false,
        };
        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, childFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:child',
                    fromFile: rootFile,
                    filePath: childFile,
                    fileName: 'child.k',
                    keywordLine: 3,
                    lineIndex: 4,
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    parameterEvents: [parameterEvent],
                    referenceDefinitions: { curves: [], tables: [] },
                }],
                [childFile, {
                    parameterEvents: [],
                    referenceDefinitions: { curves: [], tables: [] },
                }],
            ]),
        });
        const doc = fakeDoc('*CONTROL_TERMINATION\n     &CID\n', childFile);
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 1, character: 8 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('Effective value in current main deck'));
        assert.ok(value.includes('`1001`'));
        assert.ok(!value.includes('Current-file definition'));
    });

    it('does not present an unresolved parameter expression as an effective numeric value', async () => {
        const filePath = path.resolve('parameter-hover', 'expression.k');
        cacheReferenceIndexFromSnapshot({
            rootFile: filePath,
            files: [filePath],
            graph: { includeOccurrences: [] },
            fileIndexes: new Map([[filePath, {
                parameterEvents: [{
                    type: 'definition',
                    keyword: '*PARAMETER_EXPRESSION',
                    lineIndex: 1,
                    sequence: 0,
                    name: 'CID',
                    rawName: 'CID',
                    parameterType: 'I',
                    rawValue: '&BASE+1',
                    value: null,
                    valueState: 'unknown',
                    reason: 'parameter-expression-unresolved',
                    local: false,
                    mutable: false,
                    expression: true,
                }],
                referenceDefinitions: { curves: [], tables: [] },
            }]]),
        });
        const doc = fakeDoc([
            '*PARAMETER_EXPRESSION',
            'I CID &BASE+1',
            '*CONTROL_TERMINATION',
            '     &CID',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 3, character: 8 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('Current-file definition'));
        assert.ok(value.includes('`&BASE+1`'));
        assert.ok(value.includes('Cannot determine the effective value'));
        assert.ok(!value.includes('Effective value in current main deck:'));
    });

    it('does not borrow a parameter value from either ambiguous main deck', async () => {
        const sharedFile = path.resolve('parameter-hover', 'shared.k');
        for (const [name, parameterValue] of [['a.k', 1001], ['b.k', 2002]]) {
            const rootFile = path.resolve('parameter-hover', name);
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sharedFile],
                graph: {
                    includeOccurrences: [{
                        occurrenceId: `${name}:shared`,
                        fromFile: rootFile,
                        filePath: sharedFile,
                        fileName: 'shared.k',
                        keywordLine: 3,
                        lineIndex: 4,
                    }],
                },
                fileIndexes: new Map([
                    [rootFile, {
                        parameterEvents: [{
                            type: 'definition',
                            keyword: '*PARAMETER',
                            lineIndex: 1,
                            sequence: 0,
                            name: 'CID',
                            rawName: 'CID',
                            parameterType: 'I',
                            rawValue: String(parameterValue),
                            value: parameterValue,
                            valueState: 'integer',
                            reason: null,
                            local: false,
                            mutable: false,
                            expression: false,
                        }],
                        referenceDefinitions: { curves: [], tables: [] },
                    }],
                    [sharedFile, {
                        parameterEvents: [],
                        referenceDefinitions: { curves: [], tables: [] },
                    }],
                ]),
            });
        }
        const doc = fakeDoc([
            '*PARAMETER',
            'I CID 3003',
            '*CONTROL_TERMINATION',
            '     &CID',
        ].join('\n'), sharedFile);
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 3, character: 8 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('Current-file definition'));
        assert.ok(value.includes('`3003`'));
        assert.ok(value.includes('Choose main deck'));
        assert.ok(!value.includes('Effective value in current main deck'));
        assert.ok(!value.includes('`1001`'));
        assert.ok(!value.includes('`2002`'));
    });

    it('appends quiet-switch links on field hover when enabled', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        manualIndexer.getManualLocations = () => [];
        manualIndexer.getManualFilesCount = () => 1;
        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*CONTROL_TERMINATION\n                                                            \n');
            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 45 });
            assert.ok(hover);
            const value = hover.contents[0].value;
            assert.ok(value.includes('command:extension.muteFieldHoverSession'));
            assert.ok(value.includes('command:extension.disableFieldHover'));
            assert.ok(value.includes('$(bell-slash)'), 'session quiet uses bell-slash icon');
            assert.ok(value.includes('$(lock)'), 'persistent quiet uses lock icon');
            assert.ok(value.includes(i18n.get('fieldHoverQuietSessionLink')));
            assert.ok(value.includes(i18n.get('fieldHoverDisableGlobalLink')));
            // Short labels in the action row (not the old long footer sentences as visible link text)
            assert.ok(!value.includes('](command:extension.muteFieldHoverSession "现在先关掉'));
            assert.ok(!value.includes('$(eye-closed)'));
            assert.ok(!value.includes('$(circle-slash)'));
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
        }
    });

    it('suppresses field hover when enableFieldHover is false but keeps keyword hover', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        manualIndexer.getManualLocations = () => [];
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => (key === 'enableFieldHover' ? false : defaultValue),
        });
        try {
            const provider = new LsdynaFieldHoverProvider();
            const fieldDoc = fakeDoc('*CONTROL_TERMINATION\n                                                            \n');
            const fieldHover = await provider.provideDetailedHover(fieldDoc, { line: 1, character: 45 });
            assert.strictEqual(fieldHover, null);

            const kwDoc = fakeDoc('*NODE\n');
            const kwHover = await provider.provideDetailedHover(kwDoc, { line: 0, character: 2 });
            assert.ok(kwHover, 'Known *NODE keyword hover must remain available');
            const value = kwHover.contents[0].value;
            assert.ok(!value.includes('command:extension.muteFieldHoverSession'));
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        }
    });

    it('suppresses field hover when session-muted', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        manualIndexer.getManualLocations = () => [];
        setSessionFieldHoverMutedForTesting(true);
        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*CONTROL_TERMINATION\n                                                            \n');
            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 45 });
            assert.strictEqual(hover, null);
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
            resetFieldHoverQuietStateForTesting();
        }
    });

    it('preserves embedded help newlines as markdown hard breaks', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        manualIndexer.getManualLocations = () => [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*CONTROL_TERMINATION\n                                                            \n');

            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 45 });

            assert.ok(hover);
            const value = hover.contents[0].value;
            assert.ok(value.startsWith('### $(symbol-field) <span style="color:var(--vscode-textLink-foreground);">**ENDMAS**</span> *(Real)*'));
            assert.match(value, /DT2MS\. {2,}\nLT\.0\.0:/);
            assert.ok(!value.includes('$(table) Card Columns'));
            assert.ok(value.includes('<span style="color:var(--vscode-textLink-foreground);">**ENDMAS**</span>'));
            assert.ok(value.includes('<sub>41&#8209;50</sub>'));
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('shows Chinese-primary field help with muted English under zh-cn UI', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        manualIndexer.getManualLocations = () => [];
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'zh-cn' : defaultValue,
        });
        i18n.updateLanguage();

        try {
            assert.strictEqual(i18n.getLanguage(), 'zh-cn');
            const provider = new LsdynaFieldHoverProvider();
            // SID at columns 1-10 of *SET_NODE_LIST card 1
            const doc = fakeDoc([
                '*SET_NODE_LIST',
                '         1',
            ].join('\n'));

            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 5 });
            assert.ok(hover);
            const value = hover.contents[0].value;

            const zhAt = value.indexOf('节点集');
            const originalAt = value.indexOf('[原文](');
            assert.ok(zhAt >= 0, 'expected Chinese help as primary');
            assert.ok(originalAt >= 0, 'expected original English action link');
            assert.ok(originalAt < zhAt, 'original action link should appear before Chinese primary');
            assert.ok(value.includes('command:extension.showFieldHelpEnglish'), 'expected command link to English original');
            assert.ok(!value.includes('Node set ID.\n节点集'), 'should not leave raw stacked bilingual block as primary-only');
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('keeps English-only field help without muted secondary under en UI', async () => {
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        manualIndexer.getManualLocations = () => [];
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'en' : defaultValue,
        });
        i18n.updateLanguage();

        try {
            assert.strictEqual(i18n.getLanguage(), 'en');
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc([
                '*SET_NODE_LIST',
                '         1',
            ].join('\n'));

            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 5 });
            assert.ok(hover);
            const value = hover.contents[0].value;
            assert.ok(value.includes('Node set ID'));
            assert.ok(!value.includes('节点集'));
            assert.ok(!value.includes('opacity:0.72'));
            assert.ok(!value.includes('descriptionForeground'));
        } finally {
            manualIndexer.getManualLocations = originalGetManualLocations;
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('shows a local curve candidate but keeps the result uncertain until the project is scanned', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-hover-curve-'));
        const filePath = path.join(tempRoot, 'main.k');
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      1001         0       0.0',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const fileIndex = {
            filePath,
            referenceDefinitions: {
                curves: [{
                    kind: 'curve',
                    id: 1001,
                    keyword: '*DEFINE_CURVE',
                    filePath,
                    startLine: 10,
                    endLine: 13,
                    points: [
                        { x: 0, y: 400, xRaw: '0', yRaw: '400', lineIndex: 12 },
                        { x: 0.1, y: 450, xRaw: '0.1', yRaw: '450', lineIndex: 13 },
                    ],
                }],
                tables: [],
            },
        };

        try {
            setFileIndexForTesting(filePath, fileIndex);
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
            const value = hover.contents[0].value;

            assert.ok(value.includes('**LCSS**'));
            assert.ok(!value.includes('LCSS reference'));
            assert.ok(!value.includes('*DEFINE\\_CURVE'));
            assert.ok(value.includes('Current-file preview'));
            assert.ok(value.includes('command:extension.openLsdynaReferenceDefinition'));
            assert.ok(value.includes('data:image/svg+xml;base64,'));
            assert.ok(value.includes('Scan Include Tree'));
            assert.ok(!value.includes('Current-file candidate'));
            assert.ok(!value.includes('insufficient to resolve'));
            assert.ok(!value.includes('No matching curve/table definition'));
        } finally {
            setFileIndexForTesting(filePath, null);
        }
    });

    it('suggests scanning the include tree when a reference field has no cached project index', async () => {
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      1001         0       0.0',
        ].join('\n'), '/project/main.k');
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('LCSS reference'));
        assert.ok(value.includes('Scan Include Tree'));
    });

    it('shows parameter-controlled LCSS references as uncertain instead of missing', async () => {
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      &CID         0       0.0',
        ].join('\n'), '/project/parameter-reference.k');
        doc.languageId = 'lsdyna';

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('`&CID`'));
        assert.ok(value.includes('parameter-controlled'));
        assert.ok(!value.includes('No matching curve/table definition'));
    });

    it('resolves cross-file references from cached project snapshots', async () => {
        const rootFile = path.resolve('model', 'main.k');
        const childFile = path.resolve('model', 'curves.k');
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      1001         0       0.0',
        ].join('\n'), rootFile);
        doc.languageId = 'lsdyna';

        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, childFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:curves',
                    fromFile: rootFile,
                    filePath: childFile,
                    fileName: 'curves.k',
                    lineIndex: 1,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([[childFile, {
                referenceDefinitions: {
                    curves: [{
                        kind: 'curve',
                        id: 1001,
                        keyword: '*DEFINE_CURVE',
                        filePath: childFile,
                        startLine: 2,
                        endLine: 4,
                        points: [
                            { x: 0, y: 1, xRaw: '0', yRaw: '1' },
                            { x: 1, y: 2, xRaw: '1', yRaw: '2' },
                        ],
                    }],
                    tables: [],
                },
            }]]),
        });

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const value = hover.contents[0].value;

        const navigation = value.match(/command:extension\.openLsdynaReferenceDefinition\?[^ ]+/g) || [];
        assert.deepEqual(navigation.flatMap(decodeCommandUriArgs), [{ filePath: childFile, lineIndex: 2, character: 0 }]);
        assert.ok(!value.includes('*DEFINE\\_CURVE'));
        assert.ok(!value.includes('Scan Include Tree'));
    });

    it('resolves an integer parameter reference in the selected main deck', async () => {
        const rootFile = path.resolve('parameter-case', 'main.k');
        const curveFile = path.resolve('parameter-case', 'curves.k');
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      &CID         0       0.0',
        ].join('\n'), rootFile);
        doc.languageId = 'lsdyna';

        cacheReferenceIndexFromSnapshot({
            rootFile,
            files: [rootFile, curveFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: 'root:curves',
                    fromFile: rootFile,
                    filePath: curveFile,
                    fileName: 'curves.k',
                    keywordLine: 5,
                    lineIndex: 6,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootFile, {
                    parameterEvents: [{
                        type: 'definition',
                        keyword: '*PARAMETER',
                        lineIndex: 1,
                        sequence: 0,
                        name: 'CID',
                        rawName: 'CID',
                        parameterType: 'I',
                        rawValue: '1001',
                        value: 1001,
                        valueState: 'integer',
                        reason: null,
                        local: false,
                        mutable: false,
                        expression: false,
                    }],
                    referenceDefinitions: { curves: [], tables: [] },
                }],
                [curveFile, {
                    parameterEvents: [],
                    referenceDefinitions: {
                        curves: [{
                            kind: 'curve',
                            id: 1001,
                            keyword: '*DEFINE_CURVE',
                            filePath: curveFile,
                            startLine: 1,
                            endLine: 3,
                            points: [],
                        }],
                        tables: [],
                    },
                }],
            ]),
        });

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('evaluates this to ID `1001`'));
        const navigation = value.match(/command:extension\.openLsdynaReferenceDefinition\?[^ ]+/g) || [];
        assert.deepEqual(navigation.flatMap(decodeCommandUriArgs), [{ filePath: curveFile, lineIndex: 1, character: 0 }]);
        assert.ok(!value.includes('parameter-controlled and parameters have not been evaluated'));
        assert.ok(!value.includes('Scan Include Tree'));
    });

    it('does not borrow definitions from an arbitrary main deck for a shared child file', async () => {
        const rootA = path.resolve('multi-case', 'condition-a.k');
        const rootB = path.resolve('multi-case', 'condition-b.k');
        const sharedFile = path.resolve('multi-case', 'shared-material.k');
        const curveA = path.resolve('multi-case', 'curves-a.k');
        const curveB = path.resolve('multi-case', 'curves-b.k');
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      1001         0       0.0',
        ].join('\n'), sharedFile);
        doc.languageId = 'lsdyna';

        function cacheCondition(rootFile, curveFile, curveId) {
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sharedFile, curveFile],
                graph: {
                    includeOccurrences: [
                        {
                            occurrenceId: `${rootFile}:shared`,
                            fromFile: rootFile,
                            filePath: sharedFile,
                            fileName: path.basename(sharedFile),
                            keywordLine: 1,
                            lineIndex: 2,
                            keyword: '*INCLUDE',
                        },
                        {
                            occurrenceId: `${rootFile}:curves`,
                            fromFile: rootFile,
                            filePath: curveFile,
                            fileName: path.basename(curveFile),
                            keywordLine: 3,
                            lineIndex: 4,
                            keyword: '*INCLUDE',
                        },
                    ],
                },
                fileIndexes: new Map([
                    [rootFile, { parameterEvents: [], referenceDefinitions: { curves: [], tables: [] } }],
                    [sharedFile, { parameterEvents: [], referenceDefinitions: { curves: [], tables: [] } }],
                    [curveFile, {
                        parameterEvents: [],
                        referenceDefinitions: {
                            curves: [{
                                kind: 'curve',
                                id: curveId,
                                keyword: '*DEFINE_CURVE',
                                filePath: curveFile,
                                startLine: 1,
                                endLine: 3,
                                points: [],
                            }],
                            tables: [],
                        },
                    }],
                ]),
            });
        }

        cacheCondition(rootA, curveA, 1001);
        cacheCondition(rootB, curveB, 2002);

        const provider = new LsdynaFieldHoverProvider();
        const hover = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const value = hover.contents[0].value;

        assert.ok(value.includes('multiple main decks'));
        assert.ok(value.includes('Choose main deck'));
        assert.ok(!value.includes(curveA));
        assert.ok(!value.includes(curveB));
        assert.ok(!value.includes('No matching curve/table definition'));

        assert.equal(setMainDeckContextForDocument(sharedFile, rootA), true);
        const selectedA = getMainDeckContextForDocumentPath(sharedFile);
        assert.equal(selectedA.state, 'selected');
        assert.equal(selectedA.rootFile, rootA);
        const hoverA = await provider.provideDetailedHover(doc, { line: 4, character: 24 });
        const valueA = hoverA.contents[0].value;
        assert.ok(valueA.includes('Current main deck'));
        assert.ok(valueA.includes(path.basename(rootA)));
        const navigationA = valueA.match(/command:extension\.openLsdynaReferenceDefinition\?[^ ]+/g) || [];
        assert.deepEqual(navigationA.flatMap(decodeCommandUriArgs).map(target => target.filePath), [curveA]);

        assert.equal(setMainDeckContextForDocument(sharedFile, rootB), true);
        const docB = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0      2002         0       0.0',
        ].join('\n'), sharedFile);
        docB.languageId = 'lsdyna';
        const hoverB = await provider.provideDetailedHover(docB, { line: 4, character: 24 });
        const valueB = hoverB.contents[0].value;
        assert.ok(valueB.includes(path.basename(rootB)));
        const navigationB = valueB.match(/command:extension\.openLsdynaReferenceDefinition\?[^ ]+/g) || [];
        assert.deepEqual(navigationB.flatMap(decodeCommandUriArgs).map(target => target.filePath), [curveB]);

        assert.equal(clearMainDeckContextForDocument(sharedFile), true);
        assert.equal(getMainDeckContextForDocumentPath(sharedFile).state, 'ambiguous');
    });

    it('drops a selected main deck when that root cache is invalidated', () => {
        const rootA = path.resolve('multi-case', 'condition-a.k');
        const rootB = path.resolve('multi-case', 'condition-b.k');
        const sharedFile = path.resolve('multi-case', 'shared-material.k');
        const emptyIndex = { parameterEvents: [], referenceDefinitions: { curves: [], tables: [] } };
        for (const rootFile of [rootA, rootB]) {
            cacheReferenceIndexFromSnapshot({
                rootFile,
                files: [rootFile, sharedFile],
                graph: {
                    includeOccurrences: [{
                        occurrenceId: `${rootFile}:shared`,
                        fromFile: rootFile,
                        filePath: sharedFile,
                        fileName: path.basename(sharedFile),
                        keywordLine: 1,
                        lineIndex: 2,
                        keyword: '*INCLUDE',
                    }],
                },
                fileIndexes: new Map([
                    [rootFile, emptyIndex],
                    [sharedFile, emptyIndex],
                ]),
            });
        }

        assert.equal(setMainDeckContextForDocument(sharedFile, rootA), true);
        assert.equal(getMainDeckContextForDocumentPath(sharedFile).state, 'selected');
        cacheReferenceIndexFromSnapshot({
            rootFile: rootA,
            files: [rootA, sharedFile],
            graph: {
                includeOccurrences: [{
                    occurrenceId: `${rootA}:shared-refreshed`,
                    fromFile: rootA,
                    filePath: sharedFile,
                    fileName: path.basename(sharedFile),
                    keywordLine: 1,
                    lineIndex: 2,
                    keyword: '*INCLUDE',
                }],
            },
            fileIndexes: new Map([
                [rootA, emptyIndex],
                [sharedFile, emptyIndex],
            ]),
        });
        assert.equal(getMainDeckContextForDocumentPath(sharedFile).state, 'selected');
        assert.equal(clearReferenceIndexForRoot(rootA), true);
        const remaining = getMainDeckContextForDocumentPath(sharedFile);
        assert.equal(remaining.state, 'unique');
        assert.equal(remaining.rootFile, rootB);
    });

    it('resolves _TITLE suffix title and data lines through keyword schema', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc('*MAT_001_TITLE\nSteel\n$      MID|       RO|\n    100000    2.7E-9\n');

        const titleHover = await provider.provideDetailedHover(doc, { line: 1, character: 2 });
        assert.ok(titleHover);
        assert.ok(titleHover.contents[0].value.includes('**TITLE**'));
        assert.ok(titleHover.contents[0].value.includes('Enter title for the datacard.'));

        // Hovering on comment line (line 2) should return null
        const commentHover = await provider.provideDetailedHover(doc, { line: 2, character: 2 });
        assert.strictEqual(commentHover, null);

        // Hovering on data line (line 3) for character 5 (MID field, width 10)
        const dataHover = await provider.provideDetailedHover(doc, { line: 3, character: 5 });
        assert.ok(dataHover);
        assert.ok(dataHover.contents[0].value.includes('<span style="color:var(--vscode-textLink-foreground);">**MID**</span>'));
        assert.ok(dataHover.contents[0].value.includes('<sub>1&#8209;10</sub>'));
    });

    it('previews TITLE-variant local LCSS candidates before the project is scanned', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-hover-title-curve-'));
        const filePath = path.join(tempRoot, 'main.k');
        const doc = fakeDoc([
            '*MAT_PIECEWISE_LINEAR_PLASTICITY_TITLE',
            'Material Title',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '         1       7.8     210.0       0.3     400.0       0.0',
            '$#       c         p      lcss      lcsr        vp',
            '       0.0       0.0         1         0       0.0',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const fileIndex = {
            filePath,
            referenceDefinitions: {
                curves: [{
                    kind: 'curve',
                    id: 1,
                    keyword: '*DEFINE_CURVE',
                    filePath,
                    startLine: 10,
                    endLine: 13,
                    points: [
                        { x: 0, y: 400, xRaw: '0', yRaw: '400', lineIndex: 12 },
                        { x: 0.1, y: 450, xRaw: '0.1', yRaw: '450', lineIndex: 13 },
                    ],
                }],
                tables: [],
            },
        };

        try {
            setFileIndexForTesting(filePath, fileIndex);
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideDetailedHover(doc, { line: 5, character: 24 });
            const value = hover.contents[0].value;

            assert.ok(value.includes('**LCSS**'));
            assert.ok(!value.includes('LCSS reference'));
            assert.ok(!value.includes('*DEFINE\\_CURVE'));
            assert.ok(value.includes('Current-file preview'));
            assert.ok(value.includes('command:extension.openLsdynaReferenceDefinition'));
            assert.ok(value.includes('Scan Include Tree'));
            assert.ok(value.includes('data:image/svg+xml;base64,'));
            assert.ok(!value.includes('Current-file candidate'));
        } finally {
            setFileIndexForTesting(filePath, null);
        }
    });

    it('prepends curve definition preview when hovering on *DEFINE_CURVE definition keyword line', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-hover-def-curve-'));
        const filePath = path.join(tempRoot, 'main.k');
        const doc = fakeDoc([
            '*DEFINE_CURVE_TITLE',
            'My Curve Title',
            '      1001         0       1.0       1.0       0.0       0.0',
            '       0.0     400.0',
            '       0.1     450.0',
        ].join('\n'), filePath);
        doc.languageId = 'lsdyna';

        const fileIndex = {
            filePath,
            referenceDefinitions: {
                curves: [{
                    kind: 'curve',
                    id: 1001,
                    keyword: '*DEFINE_CURVE_TITLE',
                    filePath,
                    startLine: 0,
                    endLine: 4,
                    title: 'My Curve Title',
                    points: [
                        { x: 0, y: 400, xRaw: '0.0', yRaw: '400.0', lineIndex: 3 },
                        { x: 0.1, y: 450, xRaw: '0.1', yRaw: '450.0', lineIndex: 4 },
                    ],
                }],
                tables: [],
            },
        };

        try {
            setFileIndexForTesting(filePath, fileIndex);
            const provider = new LsdynaFieldHoverProvider();
            // Hover directly on line 0 (the *DEFINE_CURVE_TITLE keyword line)
            const hover = await provider.provideDetailedHover(doc, { line: 0, character: 5 });
            assert.ok(hover);
            const value = hover.contents[0].value;

            // Assert it contains both the graph preview and the keyword documentation
            assert.ok(value.includes('### $(graph-line) **\\*DEFINE\\_CURVE\\_TITLE (ID: 1001)** - _My Curve Title_'));
            assert.ok(value.includes('data:image/svg+xml;base64,'));
            assert.ok(value.includes('**\\*DEFINE\\_CURVE')); // Manual/help text
        } finally {
            setFileIndexForTesting(filePath, null);
        }
    });

    it('resolves CONTACT optional card fields by data line count', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base card 1',
            'base card 2',
            'base card 3',
            'optional card A',
            'optional card B',
            'optional card C',
            'optional card D',
            'optional card E',
            'optional card F',
            ''
        ].join('\n'));

        const hover = await provider.provideDetailedHover(doc, { line: 9, character: 2 });
        assert.ok(hover);
        assert.ok(hover.contents[0].value.includes('**PSTIFF**'));
    });

    it('adds keyword actions to keyword hovers with their explicit line target', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc([
            '*NODE',
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
        ].join('\n'));
        doc.version = 7;

        const ordinaryHover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
        const optionHover = await provider.provideDetailedHover(doc, { line: 1, character: 3 });

        assert.ok(ordinaryHover);
        assert.ok(optionHover);
        const ordinaryValue = ordinaryHover.contents[0].value;
        const optionValue = optionHover.contents[0].value;
        assert.ok(ordinaryValue.includes('command:extension.selectKeyword?%5B0%5D'));
        assert.ok(ordinaryValue.includes('command:extension.lsdynaFormatSelection?%5B0%5D'));
        const ordinaryTarget = JSON.parse(decodeURIComponent(ordinaryValue.match(/command:extension\.lsdynaChooseKeywordOptions\?([^ ]+)/)[1]));
        assert.deepEqual(ordinaryTarget, [{ uri: extensionModule._internals.documentUriIdentity(doc),
            documentVersion: doc.version, keywordLine: 0 }]);
        assert.ok(optionValue.includes('command:extension.selectKeyword?%5B1%5D'));
        assert.ok(optionValue.includes('command:extension.lsdynaFormatSelection?%5B1%5D'));
        assert.ok(optionValue.includes('command:extension.lsdynaChooseKeywordOptions?'));
        const target = JSON.parse(decodeURIComponent(optionValue.match(/command:extension\.lsdynaChooseKeywordOptions\?([^ ]+)/)[1]));
        assert.equal(target[0].keywordLine, 1);
        assert.equal(target[0].uri, extensionModule._internals.documentUriIdentity(doc));
    });

    it('localizes incomplete include previews outside the unchanged source code block', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-include-copy-'));
        const file = path.join(root, 'child.k'), main = path.join(root, 'main.k');
        const original = vscodeMock.workspace.getConfiguration;
        let language = 'en', maxLines = 2;
        vscodeMock.workspace.getConfiguration = () => ({ get: (key, fallback) => key === 'language' ? language : key === 'hover.previewMaxLines' ? maxLines : fallback });
        try {
            const doc = fakeDoc('*INCLUDE\nchild.k\n', main); doc.languageId = 'lsdyna';
            for (language of ['en', 'zh-cn']) for (const data of ['*KEYWORD\n$ 原始内容 &X\n*NODE\n*END', 'x'.repeat(4100)]) {
                i18n.updateLanguage();fs.writeFileSync(file, data);
                const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(doc, { line: 1, character: 3 });
                const markdown = hover.contents[0].value;
                const notice = language === 'zh-cn' ? '仅显示部分内容' : 'Partial file preview';
                assert.ok(markdown.includes(notice));
                assert.ok(!markdown.includes('File is truncated for preview'));
                const blocks = [...markdown.matchAll(/```lsdyna\n([\s\S]*?)\n```/g)];
                if (data.startsWith('*KEYWORD')) assert.deepEqual(blocks.map(match => match[1]), ['*KEYWORD\n$ 原始内容 &X']);
                else assert.equal(blocks.length, 0, 'An incomplete byte-capped line must not be shown');
                assert.ok(blocks.every(match => !match[1].includes(notice)), 'Product copy belongs outside source text');
                assert.equal(fs.readFileSync(file, 'utf8'), data);
            }
            maxLines = 20;fs.writeFileSync(file, '*KEYWORD\n*END');
            const complete = await new LsdynaFieldHoverProvider().provideDetailedHover(doc, { line: 1, character: 3 });
            assert.ok(!complete.contents[0].value.includes('仅显示部分内容'));
        } finally { vscodeMock.workspace.getConfiguration = original; i18n.updateLanguage();  }
    });

    it('returns custom hover actions for existing include files', async () => {
        const tempRoot = makeTemp(path.join(os.tmpdir(), 'lsdyna-hover-test-'));
        const includeFile = path.join(tempRoot, 'sub.key');
        const mainFile = path.join(tempRoot, 'main.k');

        fs.writeFileSync(includeFile, '*KEYWORD\n');
        fs.writeFileSync(mainFile, '*INCLUDE\nsub.key\n');

        {
            const doc = fakeDoc(fs.readFileSync(mainFile, 'utf8'), mainFile);
            doc.languageId = 'lsdyna';
            const provider = new LsdynaFieldHoverProvider();

            // Hovering over 'sub.key' on line 1, character 3
            const hover = await provider.provideDetailedHover(doc, { line: 1, character: 3 });

            assert.ok(hover);
            assert.strictEqual(hover.contents[0].supportThemeIcons, true);
            assert.ok(hover.contents[0].value.includes('extension.openIncludeNewTab'));
            assert.ok(hover.contents[0].value.includes('extension.openIncludeSplit'));
            assert.ok(hover.contents[0].value.includes('extension.openIncludeFolder'));
            assert.ok(hover.contents[0].value.includes('"' + i18n.get('openNewTab') + '"'));
            assert.ok(hover.contents[0].value.includes('"' + i18n.get('openSplit') + '"'));
            assert.ok(hover.contents[0].value.includes('"' + i18n.get('openFolder') + '"'));
        }
    });

    it('falls back to default field hover for non-existent include files', async () => {
        const doc = fakeDoc('*INCLUDE\nmissing_file.key\n', '/project/main.k');
        doc.languageId = 'lsdyna';
        const provider = new LsdynaFieldHoverProvider();

        const hover = await provider.provideDetailedHover(doc, { line: 1, character: 3 });
        assert.ok(hover);
        assert.ok(hover.contents[0].value.includes('<span style="color:var(--vscode-textLink-foreground);">**FILENAME**</span>'));
        assert.ok(hover.contents[0].value.includes('<sub>1&#8209;80</sub>'));
    });

    it('prefers the structured chapter over live PDF bookmarks on keyword and field hovers', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        const manualId = 'keyword-vol-ii-material-models';
        const tempRoot = createRuntimeManualPack({
            sections: [{
                manualId,
                sectionId: 'control-termination',
                level: 2,
                titleEn: '*CONTROL_TERMINATION',
                titleZh: '终止控制',
                anchors: ['control-termination'],
                pathEn: 'documents/en/vol-ii/control-termination.md',
                pathZh: 'documents/zh/vol-ii/control-termination.md',
                pdfPage: 1881,
            }],
            keywords: {
                '*CONTROL_TERMINATION': {
                    manualId,
                    sectionId: 'control-termination',
                    anchorId: 'control-termination',
                    pdfPage: 1881,
                },
            },
        });
        const noisyPdf = path.join(tempRoot, 'old-version.pdf');
        let liveBookmarkReads = 0;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? tempRoot : undefined
        });
        manualIndexer.getManualFilesCount = () => {
            liveBookmarkReads++;
            return 1;
        };
        manualIndexer.getManualLocations = () => {
            liveBookmarkReads++;
            return [
                { file: noisyPdf, page: 1881 },
                { file: noisyPdf, page: 3998 },
            ];
        };

        try {
            const provider = new LsdynaFieldHoverProvider();

            // Hovering over keyword line *CONTROL_TERMINATION
            const doc = fakeDoc('*CONTROL_TERMINATION\n');
            const kwHover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
            assert.ok(kwHover);
            assert.strictEqual(kwHover.contents[0].supportThemeIcons, true);
            assert.ok(kwHover.contents[0].value.includes('[$(file-pdf) PDF · Vol II · P1881](command:extension.manual.openPackChapter?'));
            assert.ok(kwHover.contents[0].value.includes(`[$(book) ${i18n.get('manualReaderBilingual')}](command:extension.manual.openPackChapter?`));
            assert.ok(kwHover.contents[0].value.includes(
                i18n.get(
                    'openPdfManualLocation',
                    'LS-DYNA dev Keyword Manual Vol II - Material Models',
                    i18n.get('page', 1881),
                )
            ));
            assert.ok(!kwHover.contents[0].value.includes('P3998'));
            assert.ok(!kwHover.contents[0].value.includes('PDF ×'));
            assert.ok(kwHover.contents[0].value.includes('**\\*CONTROL_TERMINATION**'));
            assert.ok(!kwHover.contents[0].value.includes('&nbsp;&nbsp; **\\*CONTROL_TERMINATION**'));

            // Hovering over field line ENDENG under *CONTROL_TERMINATION
            const docField = fakeDoc('*CONTROL_TERMINATION\n                                                            \n');
            const fieldHover = await provider.provideDetailedHover(docField, { line: 1, character: 35 });
            assert.ok(fieldHover);
            assert.strictEqual(fieldHover.contents[0].supportThemeIcons, true);
            assert.ok(fieldHover.contents[0].value.includes('[$(file-pdf) PDF · Vol II · P1881](command:extension.manual.openPackChapter?'));
            assert.ok(fieldHover.contents[0].value.includes(`[$(book) ${i18n.get('manualReaderBilingual')}](command:extension.manual.openPackChapter?`));
            assert.ok(!fieldHover.contents[0].value.includes('**\\*CONTROL_TERMINATION**'));
            // Quiet controls share the manual action row (same line group as PDF)
            const fieldValue = fieldHover.contents[0].value;
            assert.ok(fieldValue.includes('command:extension.muteFieldHoverSession'));
            assert.ok(fieldValue.includes('$(bell-slash)'));
            assert.ok(fieldValue.includes(' &nbsp;·&nbsp; '));
            // Keyword hover must not get field-quiet controls
            assert.ok(!kwHover.contents[0].value.includes('command:extension.muteFieldHoverSession'));
            assert.strictEqual(liveBookmarkReads, 0);

        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('labels approximate manual fallbacks and keeps the original keyword in reader links', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        const manualId = 'keyword-vol-ii-material-models';
        const tempRoot = createRuntimeManualPack({
            sections: [{
                manualId,
                sectionId: 'some',
                level: 2,
                titleEn: '*SOME',
                titleZh: '示例章节',
                anchors: ['some'],
                pathEn: 'documents/en/vol-ii/some.md',
                pathZh: 'documents/zh/vol-ii/some.md',
                pdfPage: 90,
            }],
            keywords: {
                '*SOME': {
                    manualId,
                    sectionId: 'some',
                    anchorId: 'some',
                    pdfPage: 90,
                },
            },
        });
        const pdfFile = path.join(tempRoot, 'legacy.pdf');
        const requestedKeyword = '*SOME_UNUSUAL_KEYWORD';

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? tempRoot : undefined
        });
        manualIndexer.getManualFilesCount = () => 1;
        manualIndexer.getManualLocations = (kw) => kw === requestedKeyword
            ? [{
                file: pdfFile,
                page: 87,
                requestedKeyword,
                matchedKeyword: '*SOME',
                matchKind: 'approximate',
            }]
            : [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideDetailedHover(
                fakeDoc(`${requestedKeyword}\n`),
                { line: 0, character: 3 }
            );
            assert.ok(hover);
            const value = hover.contents[0].value;
            const readerArgs = encodeURIComponent(JSON.stringify([
                requestedKeyword, manualId, 'some', 'reader',
            ]));

            assert.ok(value.includes(i18n.get('manualApproximateMatch', '*SOME')));
            assert.ok(value.includes(`command:extension.manual.openPackChapter?${readerArgs}`));
            assert.ok(value.includes('[$(file-pdf) PDF · Vol II · P90](command:extension.manual.openPackChapter?'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('does not warn for a schema-backed manual section match', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        const requestedKeyword = '*MAT_024_LOG_INTERPOLATION';

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? 'd:/manuals' : undefined
        });
        manualIndexer.getManualFilesCount = () => 1;
        manualIndexer.getManualLocations = (kw) => kw === requestedKeyword
            ? [{
                file: 'd:/manuals/LS-DYNA Keyword Manual Vol II.pdf',
                page: 87,
                requestedKeyword,
                matchedKeyword: '*MAT_024',
                matchKind: 'section',
            }]
            : [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideDetailedHover(
                fakeDoc(`${requestedKeyword}\n`),
                { line: 0, character: 3 }
            );
            assert.ok(hover);
            const value = hover.contents[0].value;
            assert.ok(!value.includes(i18n.get('manualApproximateMatch', '*MAT_024')));
            assert.ok(value.includes('[$(file-pdf) PDF · P87](command:extension.openManual?'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('collapses multiple PDF matches into one picker action', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? 'd:/manuals' : undefined
        });
        manualIndexer.getManualFilesCount = () => 2;
        manualIndexer.getManualLocations = (kw) => kw === '*DEFINE_TRANSFORMATION'
            ? [
                { file: 'd:/manuals/LS-DYNA Keyword Manual Vol I.pdf', page: 2601 },
                { file: 'd:/manuals/LS-DYNA Keyword Manual Vol II.pdf', page: 184 },
            ]
            : [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideDetailedHover(fakeDoc('*DEFINE_TRANSFORMATION\n'), { line: 0, character: 3 });
            const value = hover.contents[0].value;

            assert.ok(value.includes(`[$(file-pdf) ${i18n.get('pdfChooseBookmark')}](command:extension.manual.pickPdfLocation?`));
            assert.ok(!value.includes('command:extension.openManual?'));
            assert.ok(!value.includes('PDF ×'));
            assert.ok(!value.includes('LS-DYNA Keyword Manual Vol I'));
            assert.ok(!value.includes('LS-DYNA Keyword Manual Vol II'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('displays fallback hover with manual links for keywords missing in field_data.json but present in PDF bookmarks', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualLocations = manualIndexer.getManualLocations;
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? 'd:/manuals' : undefined
        });
        manualIndexer.getManualFilesCount = () => 1;
        // Mock a keyword that is NOT in field_data.json but is in the manuals
        manualIndexer.getManualLocations = (kw) => {
            if (kw === '*SOME_UNUSUAL_KEYWORD') {
                return [{ file: 'd:/manuals/Vol III.pdf', page: 99 }];
            }
            return [];
        };

        try {
            const provider = new LsdynaFieldHoverProvider();

            // Hovering over keyword line *SOME_UNUSUAL_KEYWORD.
            // Keyword title is omitted on purpose: diagnosis already shows
            // "未知*… ⓘ" / "Unknown *… ⓘ"; hover only adds manuals + actions.
            const doc = fakeDoc('*SOME_UNUSUAL_KEYWORD\n');
            const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
            assert.ok(hover);
            assert.strictEqual(hover.contents[0].supportThemeIcons, true);
            assert.ok(!hover.contents[0].value.includes('**\\*SOME_UNUSUAL_KEYWORD**'), hover.contents[0].value);
            assert.ok(hover.contents[0].value.includes('command:extension.openManual'));
            assert.ok(hover.contents[0].value.includes('Vol III (' + i18n.get('page', 99) + ')'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('displays configure prompt hover on unrecognized keyword when manualsDir is not configured', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? '' : undefined
        });
        manualIndexer.getManualFilesCount = () => 0;

        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*UNRECOGNIZED_KEYWORD\n');
            const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
            assert.ok(hover);
            assert.ok(hover.contents[0].value.includes(i18n.get('manualDirNotConfigured')));
            assert.ok(hover.contents[0].value.includes('command:extension.configureManualsDir'));
            const expectedGuide = hover.contents[0].value.includes('未设置手册路径')
                ? 'README_zh.md#手册集成设置'
                : 'README.md#manual-integration-setup';
            assert.ok(hover.contents[0].value.includes(expectedGuide), hover.contents[0].value);
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
        }
    });

    it('offers add-to-custom-list hover on unrecognized keyword even when manuals are missing', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        const originalGetManualLocations = manualIndexer.getManualLocations;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? 'some/dir' : undefined
        });
        manualIndexer.getManualFilesCount = () => 1;
        manualIndexer.getManualLocations = () => [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*UNRECOGNIZED_KEYWORD\n');
            const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
            assert.ok(hover);
            const value = hover.contents[0].value;
            assert.ok(!value.includes('**\\*UNRECOGNIZED_KEYWORD**'));
            assert.ok(!value.includes('>$(info)</span>'));
            assert.ok(value.includes('command:extension.addCustomValidKeyword'));
            assert.ok(!value.includes('command:extension.manageCustomValidKeywords'));
            assert.ok(!value.includes('command:extension.lsdynaChooseKeywordOptions'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('shows the actual CONTACT header and cards for a supported option order', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc('*CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET\n');
        const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(!value.includes('command:extension.addCustomValidKeyword'), value);
        assert.ok(value.includes('CONTACT_TIED_SHELL_EDGE_TO_SURFACE_ID_OFFSET'), value);
        assert.ok(value.includes('| Card |') && value.includes('`CID`') && value.includes('`SURFA`'), value);
        assert.ok(!value.includes('CONTACT_TIED_SHELL_EDGE_TO_SURFACE_OFFSET_ID'), value);
    });

    it('embeds closest-keyword help on high-confidence typo hover', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc('*LOAD_BODY_Z1\n');
        const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes('LOAD_BODY_Z'), value);
        assert.ok(value.includes('| Card |'), 'expected embedded help table for LOAD_BODY_Z');
        assert.ok(value.includes('command:extension.addCustomValidKeyword'), value);
        assert.ok(!value.includes('**\\*LOAD_BODY_Z1**'), value);
        assert.ok(!value.includes('>$(info)</span>'), value);
    });

    it('embeds user-picked similar keyword help after medium picker choice', async () => {
        const { rememberSimilarKeywordChoice } = extensionModule._internals;
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc('*ZZZ_NOISE_KEYWORD_QQQ\n');
        // Force a remembered pick even when auto-suggest is empty.
        rememberSimilarKeywordChoice(doc, 0, 'ZZZ_NOISE_KEYWORD_QQQ', 'LOAD_BODY_Z');
        const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes('LOAD_BODY_Z'), value);
        assert.ok(value.includes('| Card |'), value);
        assert.ok(!value.includes('**\\*ZZZ_NOISE_KEYWORD_QQQ**'), value);
    });

    it('resolves field hover from high-confidence similar keyword under a typo block', async () => {
        const provider = new LsdynaFieldHoverProvider();
        // LOAD_BODY_Z1 is unknown; first data card fields match LOAD_BODY_Z (LCID, SF, ...)
        const doc = fakeDoc([
            '*LOAD_BODY_Z1',
            '$#    lcid        sf    lciddr        xc        yc        zc       cid',
            '   1000001 9806.0000',
        ].join('\n'));

        // character ~3 is in LCID (cols 0-9)
        const hover = await provider.provideDetailedHover(doc, { line: 2, character: 3 });
        assert.ok(hover, 'expected field hover via similar keyword');
        const value = hover.contents[0].value;
        assert.ok(value.includes('**LCID**') || value.includes('LCID'), value);
        assert.ok(
            value.includes(i18n.get('unknownKeywordFieldHelpFromSimilar', 'LOAD_BODY_Z', 'LOAD_BODY_Z1')),
            value
        );
        assert.ok(value.includes(i18n.get('unknownKeywordSuggestStillUnknown')), value);
        const infoEnd = value.indexOf('>$(info)</span>');
        assert.ok(infoEnd > 0, value);
        assert.ok(value.indexOf(i18n.get('unknownKeywordHoverHint')) < infoEnd, value);
        assert.ok(value.indexOf(i18n.get('unknownKeywordFieldHelpFromSimilar', 'LOAD_BODY_Z', 'LOAD_BODY_Z1')) < infoEnd, value);
        assert.ok(value.indexOf(i18n.get('unknownKeywordSuggestStillUnknown')) < infoEnd, value);
        assert.ok(!value.includes('$(lightbulb)'), value);
        assert.ok(
            value.includes('<span style="color:var(--vscode-textLink-foreground);">**LCID**</span>') && value.includes('<sub>1&#8209;10</sub>'),
            value
        );
    });

    it('resolves field hover from user-picked similar keyword under an unknown block', async () => {
        const { rememberSimilarKeywordChoice } = extensionModule._internals;
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc([
            '*ZZZ_NOISE_KEYWORD_QQQ',
            '$#    lcid        sf    lciddr        xc        yc        zc       cid',
            '   1000001 9806.0000',
        ].join('\n'));
        rememberSimilarKeywordChoice(doc, 0, 'ZZZ_NOISE_KEYWORD_QQQ', 'LOAD_BODY_Z');

        const hover = await provider.provideDetailedHover(doc, { line: 2, character: 3 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes('LCID'), value);
        assert.ok(value.includes('LOAD_BODY_Z'), value);
        assert.ok(
            value.includes(i18n.get('unknownKeywordFieldHelpFromSimilar', 'LOAD_BODY_Z', 'ZZZ_NOISE_KEYWORD_QQQ')),
            value
        );
        const infoEnd = value.indexOf('>$(info)</span>');
        assert.ok(infoEnd > 0, value);
        assert.ok(value.indexOf(i18n.get('unknownKeywordFieldHelpFromSimilar', 'LOAD_BODY_Z', 'ZZZ_NOISE_KEYWORD_QQQ')) < infoEnd, value);
        assert.ok(!value.includes('$(lightbulb)'), value);
    });

    it('keeps a compact book setup action when no manual is configured', async () => {
        const indexer = require('../../src/core/manualIndexer');
        const originalCount = indexer.getManualFilesCount, originalLocations = indexer.getManualLocations;
        const originalGet = vscodeMock.workspace.getConfiguration;
        try {
            indexer.getManualFilesCount = () => 0; indexer.getManualLocations = () => [];
            vscodeMock.workspace.getConfiguration = () => ({ get: () => undefined });
            const provider = new LsdynaFieldHoverProvider();
            const hover = await provider.provideHover(fakeDoc('*CONTROL_TIMESTEP\n'), { line: 0, character: 2 });
            const text = hover.contents.map(item => item.value).join('');
            assert.ok(text.includes('[$(book)](command:extension.configureManualsDir'));
            assert.ok(!text.includes(i18n.get('manualDirNotConfigured')));
            assert.ok(hover.contents.some(item => item.isTrusted.enabledCommands.includes('extension.configureManualsDir')));
        } finally {
            indexer.getManualFilesCount = originalCount; indexer.getManualLocations = originalLocations;
            vscodeMock.workspace.getConfiguration = originalGet;
        }
    });

    it('keeps manual discovery when the configured PDFs have no keyword match', async () => {
        const workspace = require("../support/vscode-mock").workspace;
        const originalGetConfiguration = workspace.getConfiguration;
        const manualIndexer = require("../../src/core/manualIndexer");
        const originalGetManualFilesCount = manualIndexer.getManualFilesCount;
        const originalGetManualLocations = manualIndexer.getManualLocations;

        workspace.getConfiguration = () => ({
            get: (key) => key === 'manualsDir' ? 'some/dir' : undefined
        });
        manualIndexer.getManualFilesCount = () => 1;
        manualIndexer.getManualLocations = () => [];

        try {
            const provider = new LsdynaFieldHoverProvider();
            const doc = fakeDoc('*CONTROL_TERMINATION\n');
            const hover = await provider.provideDetailedHover(doc, { line: 0, character: 3 });
            assert.ok(hover);
            assert.ok(hover.contents[0].value.includes('command:extension.manual.openCurrentKeyword'));
            assert.ok(!hover.contents[0].value.includes('command:extension.configureManualsDir'));
        } finally {
            workspace.getConfiguration = originalGetConfiguration;
            manualIndexer.getManualFilesCount = originalGetManualFilesCount;
            manualIndexer.getManualLocations = originalGetManualLocations;
        }
    });

    it('keeps field queries out of structural grammar analysis', async () => {
        const { KeywordStructureCatalog } = require("../../src/core/structure/structureCatalog");
        const original = KeywordStructureCatalog.prototype.lookupBinding;
        let lookups = 0;
        KeywordStructureCatalog.prototype.lookupBinding = function (...args) {
            lookups++;
            return original.apply(this, args);
        };
        try {
            const document = fakeDoc('*DATABASE_EXTENT_BINARY\n' + '         1'.repeat(8));
            document.languageId = 'lsdyna';
            document.version = 1;
            const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(document, { line: 1, character: 5 });
            assert.ok(hover);
            assert.ok(getCardFieldsForLine(document, 1));
            assert.equal(lookups, 0, 'field interaction must not expand or align structural grammar paths');
        } finally { KeywordStructureCatalog.prototype.lookupBinding = original; }
    });

    it('keeps TITLE physical order ahead of stale headers without reviving an unverified structure repair', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc([
            '*MAT_DAMAGE_1_TITLE',
            '$#     mid        ro         e        pr      sigy      lcss      lcds',
            ' '.repeat(80),
            '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
            `${' '.repeat(70)}        -1`,
            '$#      vk        vm     r00/f     r45/g     r90/h         l         m         n',
            `${' '.repeat(50)}       1.5       1.5       1.5`,
            '$#    aopt    unused    unused      macf',
            `${' '.repeat(30)}         1`,
            '$#      xp        yp        zp        a1        a2        a3',
            ' '.repeat(80),
            '$#      v1        v2        v3        d1        d2        d3      beta',
            ' '.repeat(80),
            '*END',
        ].join('\n'), path.resolve('title-position-hover', 'damage.k'));
        doc.languageId = 'lsdyna';
        doc.version = 1;

        const keywordHover = await provider.provideDetailedHover(doc, { line: 0, character: 5 });
        assert.ok(keywordHover);
        assert.ok(keywordHover.contents[0].value.includes(i18n.get('keywordHoverOptions')));
        assert.ok(keywordHover.contents[0].value.includes(i18n.get('keywordHoverOptionActive')));
        assert.ok(keywordHover.contents[0].value.includes('| **1** | `TITLE`'));
        assert.ok(keywordHover.contents[0].value.includes('| **2** | `MID`'));
        assert.ok(!keywordHover.contents[0].value.includes('command:extension.insertVerifiedMissingRecords'));

        const titleHover = await provider.provideDetailedHover(doc, { line: 2, character: 5 });
        assert.ok(titleHover);
        const titleValue = titleHover.contents[0].value;
        assert.ok(titleValue.includes('**TITLE**'));
        assert.ok(!titleValue.includes('command:extension.insertVerifiedMissingRecords'));
        assert.ok(!titleValue.includes('command:extension.pickOfficialFieldValue'));

        const shiftedHover = await provider.provideDetailedHover(doc, { line: 4, character: 5 });
        assert.ok(shiftedHover);
        const shiftedValue = shiftedHover.contents[0].value;
        assert.ok(shiftedValue.includes('**MID**'));
        assert.ok(!shiftedValue.includes('**FLAG**'));
        assert.ok(!shiftedValue.includes('command:extension.insertVerifiedMissingRecords'));
    });

    it('accepts pipe-delimited preprocessor field headers without spending hover space', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const header = '$    NEIPH|    NEIPS|   MAXINT|   STRFLG|   SIGFLG|   EPSFLG|   RLTFLG|   ENGFLG';
        const doc = fakeDoc([
            '*DATABASE_EXTENT_BINARY',
            header,
            '         0        16         3         1         1         1         1         1',
        ].join('\n'), path.resolve('card-comments', 'pipe-current.k'));
        doc.languageId = 'lsdyna';
        doc.version = 1;

        const hover = await provider.provideDetailedHover(doc, { line: 2, character: 65 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes('**RLTFLG**'));
        assert.ok(!value.includes(i18n.get('cardCommentVersionHint')));
        assert.ok(!value.includes(i18n.get('cardCommentShiftHint')));
        assert.ok(!value.includes('command:extension.rebuildCardComments'));
        assert.ok(!value.includes(`$(table) ${i18n.get('cardColumns')}`));
        const guide = value.slice(value.indexOf('| <sub>'));
        const rows = guide.split('\n').filter(line => line.startsWith('|'));
        assert.equal(rows.length, 3, 'card guide has one horizontal field row and one range row');
        assert.ok(rows[2].includes('<sub>NEIPH</sub>'));
        assert.ok(rows[2].includes('<span style="color:var(--vscode-textLink-foreground);">RLTFLG</span>'));
        assert.ok(rows[0].includes('<sub>1&#8209;10</sub>'));
        assert.ok(rows[0].includes('<sub>71&#8209;80</sub>'));
    });

    it('adds a comment mismatch reminder without suppressing field help', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const header = '$    NEIPH|    NEIPS|   MAXINT|   STRFLG|   SIGFLG|   EPSFLG|      OLD|     OLD2';
        const doc = fakeDoc([
            '*DATABASE_EXTENT_BINARY',
            header,
            '         0        16         3         1         1         1         1         1',
        ].join('\n'), path.resolve('card-comments', 'pipe-legacy.k'));
        doc.languageId = 'lsdyna';
        doc.version = 7;

        const unchangedHover = await provider.provideDetailedHover(doc, { line: 2, character: 5 });
        assert.ok(unchangedHover);
        assert.ok(unchangedHover.contents[0].value.includes('**NEIPH**'));
        assert.ok(!unchangedHover.contents[0].value.includes(i18n.get('cardCommentVersionHint')));

        const changedHover = await provider.provideDetailedHover(doc, { line: 2, character: 65 });
        assert.ok(changedHover);
        const value = changedHover.contents[0].value;
        assert.ok(value.includes(i18n.get('cardCommentVersionHint')));
        assert.ok(value.includes('command:extension.rebuildCardComments'));
        assert.ok(value.includes('**RLTFLG**'));
        assert.ok(!value.includes(`$(table) ${i18n.get('cardColumns')}`));

        const request = cardCommentRewriteRequest(doc, 0, 2);
        assert.deepEqual(Object.keys(request).sort(), [
            'documentVersion', 'keywordLine', 'line', 'uri',
        ]);
        const plan = planCardCommentRewriteForDocument(doc, 0, { blockIndex: null });
        assert.equal(plan.status, 'ready');
        assert.equal(plan.edits.length, 1);
        assert.equal(plan.edits[0].kind, 'replace-line');
        assert.equal(plan.edits[0].line, 1);
        assert.ok(plan.edits[0].replacementText.includes('RLTFLG'));
        assert.ok(plan.edits[0].replacementText.includes('ENGFLG'));
        assert.ok(!plan.edits[0].replacementText.includes('OLD'));
        assert.equal(plan.edits[0].replacementText[10], '|');

        let appliedEdit;
        const statuses = [];
        const result = await handleRebuildCardCommentsCommand(request, {
            editor: { document: doc },
            blockIndex: null,
            applyEdit: async edit => { appliedEdit = edit; return true; },
            showStatus: (key, ...args) => statuses.push([key, ...args]),
        });
        assert.ok(result);
        assert.equal(result.notice.kind, 'definition-mismatch');
        assert.equal(appliedEdit.edits.length, 1);
        assert.equal(appliedEdit.edits[0].range.start.line, 1);
        assert.equal(appliedEdit.edits[0].range.end.line, 1);
        assert.ok(appliedEdit.edits[0].text.includes('RLTFLG'));
        assert.deepEqual(statuses.at(-1), ['cardCommentRewriteApplied', 1]);

        let staleEditApplied = false;
        const staleStatuses = [];
        const stale = await handleRebuildCardCommentsCommand({ ...request, documentVersion: 6 }, {
            editor: { document: doc },
            blockIndex: null,
            applyEdit: async () => { staleEditApplied = true; return true; },
            showStatus: (key, ...args) => staleStatuses.push([key, ...args]),
        });
        assert.equal(stale, null);
        assert.equal(staleEditApplied, false);
        assert.deepEqual(staleStatuses, [['cardCommentRewriteStale']]);

        let rejectedEditCount = 0;
        const rejectedStatuses = [];
        const rejected = await handleRebuildCardCommentsCommand(request, {
            editor: { document: doc },
            blockIndex: null,
            applyEdit: async () => { rejectedEditCount++; return false; },
            showStatus: (key, ...args) => rejectedStatuses.push([key, ...args]),
        });
        assert.equal(rejected, null);
        assert.equal(rejectedEditCount, 1);
        assert.deepEqual(rejectedStatuses, [['cardCommentRewriteApplyFailed']]);
    });

    it('bounds per-document structure results by both entries and estimated bytes', () => {
        const doc = fakeDoc([
            '*MAT_DAMAGE_1',
            ...Array(6).fill(' '.repeat(80)),
            '*END',
        ].join('\n'), path.resolve('card-comments', 'bounded-cache.k'));
        doc.languageId = 'lsdyna';
        for (let version = 1; version <= 100; version++) {
            doc.version = version;
            assert.equal(analyzeKeywordStructureForDocument(doc, 0, {
                blockIndex: null,
                sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            }).status, 'ambiguous');
        }
        const stats = keywordStructureAnalysisCacheStatsForTesting(doc);
        assert.ok(stats.entries > 0 && stats.entries <= stats.maximumEntries);
        assert.ok(stats.bytes > 0 && stats.bytes <= stats.maximumBytes);
        assert.equal(stats.maximumEntries, 64);
        assert.equal(stats.maximumBytes, 2 * 1024 * 1024);
    });

    it('returns unverified inventory status before reading an oversized keyword body', () => {
        const reads = [];
        const doc = {
            languageId: 'lsdyna',
            version: 1,
            lineCount: 1_000_000,
            uri: { fsPath: path.resolve('card-comments', 'unverified-large.k') },
            lineAt(line) {
                reads.push(line);
                if (line === 0) return { text: '*MAT_DAMAGE_1_TITLE' };
                throw new Error('unverified bindings must not scan their keyword body');
            },
        };
        const result = analyzeKeywordStructureForDocument(doc, 0, {
            blockIndex: null,
            globalInputFormat: 'standard',
        });
        assert.equal(result.status, 'profile-unverified');
        assert.equal(result.reason, 'variant-requires-reviewed-option-expansion');
        assert.equal(result.sourceProfileId, DEFAULT_STRUCTURE_SOURCE_PROFILE_EN);
        assert.equal(result.sourceProfileOrigin, 'builtin-default');
        assert.deepEqual(reads, [0]);
    });

    it('uses a ready block index for command-palette checks near a million-line tail', async () => {
        const keywordLine = 999_990;
        const reads = [];
        const doc = {
            languageId: 'lsdyna',
            version: 3,
            lineCount: 1_000_000,
            uri: { fsPath: path.resolve('card-comments', 'palette-large.k') },
            lineAt(line) {
                reads.push(line);
                if (line === keywordLine) return { text: '*MAT_DAMAGE_1_TITLE' };
                throw new Error(`unexpected line read: ${line}`);
            },
        };
        const messages = [];
        const result = await handleCheckKeywordStructureCommand(null, {
            editor: {
                document: doc,
                selection: { active: { line: 999_999 } },
            },
            blockIndex: {
                lineCount: doc.lineCount,
                findBlockAtLine: () => ({ startLine: keywordLine, endLine: 999_999 }),
            },
            globalInputFormat: 'standard',
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            showInformationMessage: message => messages.push(message),
        });
        assert.equal(result.status, 'profile-unverified');
        assert.ok(messages.length === 1);
        assert.ok(reads.length <= 3, `ready-index command performed ${reads.length} line reads`);
        assert.ok(reads.every(line => line === keywordLine));
    });

    it('keeps structure checks bounded near a million-line tail with a ready block index', () => {
        const keywordLine = 999_900;
        const blockLines = [
            '*MAT_DAMAGE_1',
            '$#     mid        ro         e        pr      sigy      lcss      lcds',
            ' '.repeat(80),
            '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
            `${' '.repeat(70)}        -1`,
            '$#      vk        vm     r00/f     r45/g     r90/h         l         m         n',
            `${' '.repeat(50)}       1.5       1.5       1.5`,
            '$#    aopt    unused    unused      macf',
            `${' '.repeat(30)}         1`,
            '$#      xp        yp        zp        a1        a2        a3',
            ' '.repeat(80),
            '$#      v1        v2        v3        d1        d2        d3      beta',
            ' '.repeat(80),
        ];
        let lineReads = 0;
        const readLines = [];
        const document = {
            version: 1,
            lineCount: 1_000_000,
            lineAt(line) {
                lineReads++;
                readLines.push(line);
                const offset = line - keywordLine;
                return { text: blockLines[offset] ?? '$ untouched' };
            },
        };
        const blockIndex = {
            lineCount: document.lineCount,
            findBlockAtLine: () => ({
                startLine: keywordLine,
                endLine: keywordLine + blockLines.length - 1,
            }),
        };

        const structure = analyzeKeywordStructureForDocument(document, keywordLine, {
            blockIndex,
            globalInputFormat: 'standard',
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
        });

        assert.equal(structure.status, 'ambiguous');
        assert.equal(structure.reason, 'verified-boundary-only-no-record-signatures');
        assert.ok(lineReads <= 16, `expected bounded structure reads, got ${lineReads}`);
        assert.ok(readLines.every(line => line >= keywordLine && line < keywordLine + blockLines.length));

        lineReads = 0;
        const overBudget = analyzeKeywordStructureForDocument(document, keywordLine, {
            globalInputFormat: 'standard',
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            blockIndex: {
                lineCount: document.lineCount,
                findBlockAtLine: () => ({ startLine: keywordLine, endLine: keywordLine + 33 }),
            },
        });
        assert.equal(overBudget.status, 'unsupported-input');
        assert.equal(overBudget.reason, 'block-line-limit');
        assert.ok(lineReads <= 2, `expected over-budget check to stop immediately, got ${lineReads}`);
    });

    it('moves conditional-card details out of keyword hover while keeping manager access', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const flagMinusOne = `${' '.repeat(70)}        -1`;
        const doc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            flagMinusOne,
        ].join('\n'));

        const hover = await provider.provideDetailedHover(doc, { line: 0, character: 4 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(!value.includes(i18n.get('officialConditionalCards')));
        assert.ok(!value.includes('`Anisotropic Damage Card`'));
        assert.ok(value.includes('command:extension.lsdynaChooseKeywordOptions'));
        assert.ok(!value.includes('#### $(book)'));
        assert.ok(!value.includes('diagnostic'));
    });

    it('does not repeat unresolved conditional-card details on keyword hover', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const parameterFlag = `${' '.repeat(70)}     &FLAG`;
        const doc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            parameterFlag,
        ].join('\n'));

        const hover = await provider.provideDetailedHover(doc, { line: 0, character: 4 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(!value.includes(i18n.get('semanticIndeterminateHint')));
        assert.ok(value.includes('command:extension.lsdynaChooseKeywordOptions'));
    });

    it('limits field hover conditions to the selected controller', () => {
        const doc = fakeDoc('*MAT_DAMAGE_1\n' + ' '.repeat(80) + '\n' + ' '.repeat(70) + '        -1');
        const build = extensionModule._internals.buildControlConditionMarkdown;
        assert.ok(build(doc, 0, ['FLAG']).includes('Anisotropic Damage Card'));
        assert.equal(build(doc, 0, ['MID']), '');
    });

    it('renders CONTACT slot evidence without claiming concrete option values', () => {
        const advice = getKeywordSemanticAdviceForDocument(
            fakeDoc('*CONTACT\n'),
            0,
            { canonicalName: 'CONTACT', activeOptions: [], entry: { c: [], o: [] } },
        );
        const markdown = buildKeywordSemanticAdviceMarkdown(advice);

        assert.ok(markdown.includes('`OPTION1`'));
        assert.ok(markdown.includes(i18n.get('semanticRequired')));
        assert.ok(markdown.includes('`OPTION6`'));
        assert.ok(!markdown.includes('AUTOMATIC_SURFACE_TO_SURFACE'));
    });

    it('opens a semantic evidence PDF only after the resolver verifies it', async () => {
        const opened = [];
        const request = { keyword: '*TEST', ruleId: 'rule:one', evidenceId: 'evidence:one' };
        const result = await handleOpenSemanticEvidenceCommand({}, request, {
            resolver: {
                resolve: async (actualRequest, catalog, packRoot) => {
                    assert.deepEqual(actualRequest, request);
                    assert.equal(packRoot, '/verified-pack');
                    assert.deepEqual(catalog, { id: 'catalog' });
                    return {
                        status: 'resolved',
                        pdfPath: '/verified-pack/pdf/vol-i.pdf',
                        page: 42,
                    };
                },
            },
            catalog: { id: 'catalog' },
            manualPackRoot: '/verified-pack',
            openPdf: (context, pdfPath, page) => opened.push({ context, pdfPath, page }),
        });

        assert.equal(result.status, 'resolved');
        assert.deepEqual(opened, [{
            context: {},
            pdfPath: '/verified-pack/pdf/vol-i.pdf',
            page: 42,
        }]);
    });

    it('uses only the generic unavailable message for a stale legacy evidence identity', async () => {
        const originalShowWarningMessage = vscodeMock.window.showWarningMessage;
        let warning = '';
        let opened = false;
        vscodeMock.window.showWarningMessage = message => { warning = message; };
        try {
            const result = await handleOpenSemanticEvidenceCommand({}, {}, {
                resolver: { resolve: async () => ({ status: 'manual-pack-evidence-unavailable' }) },
                catalog: {},
                manualPackRoot: '/different-pack',
                openPdf: () => { opened = true; },
            });
            assert.equal(result.status, 'manual-pack-evidence-unavailable');
            assert.equal(opened, false);
            assert.equal(warning, i18n.get('semanticEvidenceUnavailable'));
        } finally {
            vscodeMock.window.showWarningMessage = originalShowWarningMessage;
        }
    });

    it('silently hides a locked evidence page for an unapproved current profile', () => {
        const lockedProfile = 'a'.repeat(64);
        const lockedIndex = 'b'.repeat(64);
        const links = semanticEvidencePageLinks('*TEST', [{
            ruleId: 'rule:one',
            evidence: [{
                evidenceId: 'evidence:one',
                manualId: 'manual-vol-ii',
                page: 832,
                sourceProfileId: lockedProfile,
            }],
        }], {
            catalogSummary: {
                evidenceAuthority: {
                    sourceProfileId: lockedProfile,
                    indexSha256: lockedIndex,
                    documents: [],
                },
            },
            currentAuthority: {
                sourceProfileId: 'c'.repeat(64),
                indexSha256: 'd'.repeat(64),
                documents: [],
            },
        });
        assert.deepEqual(links, []);
    });

    it('renders the native evidence page selected by the current manual profile', () => {
        const englishProfile = 'a'.repeat(64);
        const englishIndex = 'b'.repeat(64);
        const bilingualProfile = 'c'.repeat(64);
        const bilingualIndex = 'd'.repeat(64);
        const items = [{
            ruleId: 'rule:one',
            evidence: [
                {
                    evidenceId: 'evidence:one',
                    manualId: 'manual-vol-ii',
                    page: 832,
                    sourceProfileId: englishProfile,
                },
                {
                    evidenceId: 'evidence:one',
                    manualId: 'manual-vol-ii',
                    page: 814,
                    sourceProfileId: bilingualProfile,
                },
            ],
        }];
        const catalogSummary = {
            evidenceAuthority: {
                schemaVersion: 2,
                defaultSourceProfileId: englishProfile,
                profiles: [
                    {
                        sourceProfileId: englishProfile,
                        indexSha256: englishIndex,
                        documents: [{ manualId: 'manual-vol-ii', title: 'Vol II' }],
                    },
                    {
                        sourceProfileId: bilingualProfile,
                        indexSha256: bilingualIndex,
                        documents: [{ manualId: 'manual-vol-ii', title: 'Vol II' }],
                    },
                ],
            },
        };
        const bilingualLinks = semanticEvidencePageLinks('*TEST', items, {
            catalogSummary,
            currentAuthority: {
                sourceProfileId: bilingualProfile,
                indexSha256: bilingualIndex,
                documents: [],
            },
        });
        assert.equal(bilingualLinks.length, 1);
        assert.ok(bilingualLinks[0].includes('Vol II · P814'));
        assert.ok(!bilingualLinks[0].includes('P832'));

        const englishLinks = semanticEvidencePageLinks('*TEST', items, {
            catalogSummary,
            currentAuthority: {
                sourceProfileId: englishProfile,
                indexSha256: englishIndex,
                documents: [],
            },
        });
        assert.equal(englishLinks.length, 1);
        assert.ok(englishLinks[0].includes('Vol II · P832'));
    });

it('keeps the official FLAG hover action for a complete TITLE layout with field headers', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc([
            '*MAT_DAMAGE_1_TITLE',
            'Engineer material title'.padEnd(80),
            '$#     mid        ro         e        pr      sigy      lcss      lcds',
            ' '.repeat(80),
            '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
            `${' '.repeat(70)}        -1`,
            '$#      vk        vm     r00/f     r45/g     r90/h         l         m         n',
            `${' '.repeat(50)}       1.5       1.5       1.5`,
            '$#    aopt    unused    unused      macf',
            `${' '.repeat(30)}         1`,
            '$#      xp        yp        zp        a1        a2        a3',
            ' '.repeat(80),
            '$#      v1        v2        v3        d1        d2        d3      beta',
            ' '.repeat(80),
            '*END',
        ].join('\n'), path.resolve('title-position-hover', 'complete.k'));
        doc.languageId = 'lsdyna';
        doc.version = 1;

        const hover = await provider.provideDetailedHover(doc, { line: 5, character: 75 });
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes('**FLAG**'));
        assert.ok(value.includes('command:extension.pickOfficialFieldValue'));
        assert.ok(!value.includes(i18n.get('cardCommentShiftHint')));
    });

it('blocks comment rewrites and applies one generic verified-full blank-suffix edit', async () => {
        const fixed = values => Array.from(
            { length: 8 },
            (_, index) => String(values[index] ?? '').padStart(10),
        ).join('');
        const doc = fakeDoc([
            '*MAT_WINFRITH_CONCRETE',
            fixed([1, 2, 3, 4, 5, 6, 7, 8]),
            fixed([1, 2, 3, 4, 8, 6, 7, 8]),
            fixed([.1, .2, .3, .4, .5, .6, .7, .8]),
            fixed([1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8]),
            '*END',
        ].join('\n'), path.resolve('card-comments', 'winfrith-missing-suffix.k'));
        doc.languageId = 'lsdyna';
        doc.version = 2;

        const structureOptions = {
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
        };
        const structure = analyzeKeywordStructureForDocument(doc, 0, structureOptions);
        const plan = planCardCommentRewriteForDocument(doc, 0, structureOptions);

        assert.equal(structure.status, 'definite-error');
        assert.equal(structure.reason, 'missing-required-records');
        assert.equal(structure.observedDataRecords, 4);
        assert.equal(structure.expectedDataRecords, 7);
        assert.deepEqual(structure.repairCandidates.map(item => item.cardLabel), [
            'Card 5', 'Card 6', 'Card 7',
        ]);
        assert.equal(plan.status, 'structure-error');
        assert.deepEqual(plan.edits, []);

        const markdown = buildKeywordStructureIssueMarkdown(structure, doc, 0, 2);
        assert.ok(markdown.includes(i18n.get('keywordStructureMissingNamed', 'Card 5, Card 6, Card 7')));
        assert.ok(markdown.includes('command:extension.checkKeywordStructure'));
        assert.ok(markdown.includes('command:extension.insertVerifiedMissingRecords'));
        assert.ok(!markdown.includes('TITLE'));

        const request = keywordStructureRepairRequest(doc, 0, 2, structure);
        assert.deepEqual(Object.keys(request).sort(), [
            'diagnosticIdentity', 'documentVersion', 'grammarId', 'keywordLine', 'line',
            'sourceProfileId', 'uri',
        ]);
        let appliedEdit;
        const statuses = [];
        const result = await handleInsertVerifiedMissingRecordsCommand(request, {
            editor: { document: doc },
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            applyEdit: async edit => { appliedEdit = edit; return true; },
            showStatus: (key, ...args) => statuses.push([key, ...args]),
        });
        assert.ok(result);
        assert.equal(appliedEdit.edits.length, 1, 'all blanks must be one WorkspaceEdit/Undo unit');
        const insertion = appliedEdit.edits[0];
        assert.equal(insertion.range.start.line, 5);
        assert.equal(insertion.range.end.line, 5);
        const insertedLines = insertion.text.split('\n');
        assert.deepEqual(insertedLines.slice(0, 3), Array(3).fill(' '.repeat(80)));
        assert.equal(insertedLines[3], '');
        assert.deepEqual(statuses.at(-1), ['keywordStructureRecordsInserted', 3]);

        for (const [mutation, expectedStatus] of [
            [{ documentVersion: 1 }, 'keywordStructureRepairStale'],
            [{ uri: 'file:///forged-structure-repair.k' }, 'keywordStructureRepairStale'],
            [{ sourceProfileId: 'f'.repeat(64) }, 'keywordStructureRepairStale'],
            [{ diagnosticIdentity: 'forged' }, 'keywordStructureRepairUnavailable'],
            [{ line: doc.lineCount - 1 }, 'keywordStructureRepairUnavailable'],
        ]) {
            let didApply = false;
            const rejectedStatuses = [];
            const rejected = await handleInsertVerifiedMissingRecordsCommand({ ...request, ...mutation }, {
                editor: { document: doc },
                blockIndex: null,
                sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
                applyEdit: async () => { didApply = true; return true; },
                showStatus: (key, ...args) => rejectedStatuses.push([key, ...args]),
            });
            assert.equal(rejected, null);
            assert.equal(didApply, false);
            assert.deepEqual(rejectedStatuses, [[expectedStatus]]);
        }

        let rejectedEditCount = 0;
        const rejectedStatuses = [];
        const rejected = await handleInsertVerifiedMissingRecordsCommand(request, {
            editor: { document: doc },
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            applyEdit: async () => { rejectedEditCount++; return false; },
            showStatus: (key, ...args) => rejectedStatuses.push([key, ...args]),
        });
        assert.equal(rejected, null);
        assert.equal(rejectedEditCount, 1);
        assert.deepEqual(rejectedStatuses, [['keywordStructureRepairApplyFailed']]);

        const warnings = [];
        const checked = await handleCheckKeywordStructureCommand({
            uri: documentUriIdentity(doc), documentVersion: doc.version, keywordLine: 0,
        }, {
            editor: { document: doc },
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            showWarningMessage: message => warnings.push(message),
            showInformationMessage: message => warnings.push(message),
        });
        assert.equal(checked.status, 'definite-error');
        assert.ok(warnings[0].includes('Card 5'));
    });

it('reports unsupported integers without a definite error, repair link or document edit', async () => {
        const lines = ['*MAT_WINFRITH_CONCRETE', '1,2,3,4,5,6,7,8', '1,2,3,4,8,6,7,8',
            '.1,.2,.3,.4,.5,.6,.7,.8', '1.1,1.2,1.3,1.4,1.5,1.6,1.7,1.8',
            '2.1,2,3,4,,,7,8', '3.1,3.2,3.3,3.4,5,3.6,3.7,8',
            '9007199254740993,4.2,4.3,4.4,4.5,4.6,4.7,8', '*END'];
        const doc = fakeDoc(lines.join('\n'), path.resolve('card-comments', 'integer-unrepresentable.k'));
        doc.languageId = 'lsdyna'; doc.version = 1;
        const before = doc.getText(), messages = [];
        const result = await handleCheckKeywordStructureCommand(null, {
            editor: { document: doc, selection: { active: { line: 0 } } }, blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
            showInformationMessage: message => messages.push(message),
            showWarningMessage: () => assert.fail('unsupported input must not be reported as a definite error'),
        });
        assert.equal(result.status, 'unsupported-input');
        assert.equal(result.reason, 'integer-value-unrepresentable');
        assert.equal(messages[0], i18n.get('keywordStructureCheckIntegerUnsupported'));
        assert.equal(buildKeywordStructureIssueMarkdown(result, doc, 0, 1), '');
        assert.equal(keywordStructureRepairRequest(doc, 0, 1, result), null);
        assert.equal(doc.getText(), before);
    });

it('bypasses cached hover results before every explicit check and repair', async () => {
        const fixed = values => Array.from(
            { length: 8 },
            (_, index) => String(values[index] ?? '').padStart(10),
        ).join('');
        const mutableLines = [
            '*MAT_WINFRITH_CONCRETE',
            fixed([1, 2, 3, 4, 5, 6, 7, 8]),
            fixed([1, 2, 3, 4, 8, 6, 7, 8]),
            fixed([.1, .2, .3, .4, .5, .6, .7, .8]),
            fixed([1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8]),
            '$ initially a comment',
            '$ initially a comment',
            '$ initially a comment',
            '*END',
        ];
        const doc = fakeDoc(mutableLines.join('\n'), path.resolve('card-comments', 'cache-revalidation.k'));
        doc.languageId = 'lsdyna';
        doc.version = 9;
        doc.lineAt = line => ({
            text: mutableLines[line],
            range: new vscodeMock.Range(line, 0, line, mutableLines[line].length),
        });
        const options = {
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
        };
        const cachedMissing = analyzeKeywordStructureForDocument(doc, 0, options);
        assert.equal(cachedMissing.status, 'definite-error');
        const request = keywordStructureRepairRequest(doc, 0, 2, cachedMissing);

        mutableLines.splice(5, 3,
            fixed([2.1, 2, 3, 4, '', '', 7, 8]),
            fixed([3.1, 3.2, 3.3, 3.4, 5, 3.6, 3.7, 8]),
            fixed([7, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 8]));
        assert.equal(
            analyzeKeywordStructureForDocument(doc, 0, options).status,
            'definite-error',
            'the passive same-version path intentionally remains cached',
        );

        const messages = [];
        const checked = await handleCheckKeywordStructureCommand({
            uri: documentUriIdentity(doc), documentVersion: doc.version, keywordLine: 0,
        }, {
            editor: { document: doc },
            ...options,
            showInformationMessage: message => messages.push(message),
            showWarningMessage: message => messages.push(message),
        });
        assert.equal(checked.status, 'valid');

        let applied = false;
        const statuses = [];
        const repaired = await handleInsertVerifiedMissingRecordsCommand(request, {
            editor: { document: doc },
            ...options,
            applyEdit: async () => { applied = true; return true; },
            showStatus: key => statuses.push(key),
        });
        assert.equal(repaired, null);
        assert.equal(applied, false);
        assert.deepEqual(statuses, ['keywordStructureRepairUnavailable']);
    });

it('withholds all repairs at boundary-only and unverified variant boundaries', () => {
        const titleDoc = fakeDoc([
            '*MAT_DAMAGE_1_TITLE',
            ...Array(6).fill(' '.repeat(80)),
            '*END',
        ].join('\n'), path.resolve('card-comments', 'damage-title-unverified.k'));
        titleDoc.languageId = 'lsdyna';
        titleDoc.version = 1;
        const title = analyzeKeywordStructureForDocument(titleDoc, 0, {
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
        });
        assert.equal(title.status, 'profile-unverified');
        assert.equal(title.reason, 'variant-requires-reviewed-option-expansion');
        assert.equal(title.repairCandidates.length, 0);
        assert.equal(buildKeywordStructureIssueMarkdown(title, titleDoc, 0, 2), '');

        const boundaryDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            ...Array(6).fill(' '.repeat(80)),
            '*END',
        ].join('\n'), path.resolve('card-comments', 'damage-boundary.k'));
        boundaryDoc.languageId = 'lsdyna';
        boundaryDoc.version = 1;
        const boundary = analyzeKeywordStructureForDocument(boundaryDoc, 0, {
            blockIndex: null,
            sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
        });
        const markdown = buildKeywordStructureIssueMarkdown(boundary, boundaryDoc, 0, 2);
        assert.equal(boundary.status, 'ambiguous');
        assert.equal(boundary.reason, 'verified-boundary-only-no-record-signatures');
        assert.equal(boundary.repairCandidates.length, 0);
        assert.ok(markdown.includes(i18n.get('keywordStructureAmbiguous')));
        assert.ok(markdown.includes('command:extension.checkKeywordStructure'));
        assert.ok(!markdown.includes('command:extension.insertVerifiedMissingRecords'));
    });

it('removes only a surplus recognized header before the same data record', () => {
        const legacyHeader = '$    NEIPH|    NEIPS|   MAXINT|   STRFLG|   SIGFLG|   EPSFLG|      OLD|     OLD2';
        const currentHeader = '$    NEIPH|    NEIPS|   MAXINT|   STRFLG|   SIGFLG|   EPSFLG|   RLTFLG|   ENGFLG';
        const doc = fakeDoc([
            '*DATABASE_EXTENT_BINARY',
            legacyHeader,
            currentHeader,
            '         0        16         3         1         1         1         1         1',
            '*END',
        ].join('\n'), path.resolve('card-comments', 'surplus-header.k'));
        doc.languageId = 'lsdyna';
        doc.version = 1;

        const plan = planCardCommentRewriteForDocument(doc, 0, { blockIndex: null });

        assert.equal(plan.status, 'ready');
        assert.deepEqual(plan.edits.map(edit => [edit.kind, edit.line]), [
            ['delete-line', 1],
        ]);
        assert.equal(plan.edits[0].sourceText, legacyHeader);
        assert.ok(plan.edits.every(edit => edit.line !== 2 && edit.line !== 3));
    });

it('inserts a missing finite-card header while preserving preprocessor metadata', () => {
        const legacyHeader = '$    NEIPH|    NEIPS|   MAXINT|   STRFLG|   SIGFLG|   EPSFLG|      OLD|     OLD2';
        const doc = fakeDoc([
            '*DATABASE_EXTENT_BINARY',
            legacyHeader,
            '         0        16         3         1         1         1         1         1',
            '$HMNAME DATABASE 1',
            ' '.repeat(80),
            '*END',
        ].join('\n'), path.resolve('card-comments', 'metadata.k'));
        doc.languageId = 'lsdyna';
        doc.version = 3;

        const plan = planCardCommentRewriteForDocument(doc, 0, { blockIndex: null });

        assert.equal(plan.status, 'ready');
        assert.deepEqual(plan.edits.map(edit => [edit.kind, edit.line]), [
            ['replace-line', 1],
            ['insert-before-line', 4],
        ]);
        assert.ok(plan.edits[1].replacementText.startsWith('$'));
        assert.ok(plan.edits.every(edit => edit.line !== 2 && edit.line !== 3));
    });

it('refuses repeated and over-budget blocks instead of synthesizing bulk comments', () => {
        const repeated = fakeDoc([
            '*NODE',
            '$#     nid               x               y               z      tc      rc',
            '       1             0.0             0.0             0.0',
            '       2             1.0             0.0             0.0',
            '*END',
        ].join('\n'));
        repeated.version = 1;
        assert.equal(
            planCardCommentRewriteForDocument(repeated, 0, { blockIndex: null }).reason,
            'repeat-or-extra-data',
        );

        let lineReads = 0;
        const millionLineDocument = {
            version: 1,
            lineCount: 1_000_000,
            lineAt(line) {
                lineReads++;
                if (line === 999_000) return { text: '*DATABASE_EXTENT_BINARY' };
                return { text: '$ metadata' };
            },
        };
        const overBudget = planCardCommentRewriteForDocument(
            millionLineDocument,
            999_000,
            {
                globalInputFormat: 'standard',
                blockIndex: {
                    lineCount: 1_000_000,
                    findBlockAtLine: () => ({ startLine: 999_000, endLine: 999_500 }),
                },
            },
        );
        assert.equal(overBudget.reason, 'block-line-limit');
        assert.ok(lineReads <= 2, `expected bounded planning, got ${lineReads} reads`);
    });

it('shows native TITLE and base-field help without treating read support as a value-edit permission', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const doc = fakeDoc(['*DEFINE_FUNCTION_TITLE', 'Function description'.padEnd(80), '         1', 'x+y'].join('\n'));
        const keywordHover = await provider.provideDetailedHover(doc, { line: 0, character: 5 });
        assert.ok(keywordHover);
        assert.ok(!keywordHover.contents[0].value.includes(i18n.get('keywordPrefixOptionUnsupported', 'TITLE')));
        for (const [line, name] of [[1, 'TITLE'], [2, 'FID']]) {
            const hover = await provider.provideDetailedHover(doc, { line, character: 5 });
            assert.ok(hover?.contents[0].value.includes('**' + name + '**'));
            assert.ok(!hover.contents[0].value.includes('command:extension.pickOfficialFieldValue'));
        }
    });

it('adds an identity-only official-value action to a ready fixed-width field hover', async () => {
        const { ManualPackManager } = require("../../src/manual/ManualPackManager");
        const priorAuthority = ManualPackManager.prototype.peekCurrentAuthority;
        const authority = extensionModule._internals.getManualSemanticCatalog().summary().evidenceAuthority;
        const profile = authority.profiles?.find(p => p.sourceProfileId === authority.defaultSourceProfileId) || authority;
        ManualPackManager.prototype.peekCurrentAuthority = () => profile;
        try {

        const doc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
            ' '.repeat(80),
        ].join('\n'), path.resolve('official-choice-hover', 'damage.k'));
        doc.languageId = 'lsdyna';
        doc.version = 1;

        const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            doc,
            { line: 2, character: 75 },
        );
        const value = hover.contents[0].value;
        assert.ok(value.includes('command:extension.pickOfficialFieldValue'));
        assert.ok(value.includes(i18n.get('officialFieldChoiceHoverClosedAction')));
        const actionLine = value.split('\n')
            .find(line => line.includes('command:extension.pickOfficialFieldValue'));
        assert.ok(actionLine);
        assert.ok(!actionLine.includes('command:extension.openSemanticEvidence'));
        assert.ok(!actionLine.includes(`${i18n.get('semanticEvidencePages')}:`));
        assert.ok(!actionLine.includes('---'));
        const actionLabel = /\[\$\(list-selection\) ([^\]]+)\]\(command:extension\.pickOfficialFieldValue/.exec(actionLine);
        assert.ok(actionLabel);
        assert.equal(actionLabel[1], i18n.get('officialFieldChoiceHoverClosedAction'));
        const match = /command:extension\.pickOfficialFieldValue\?([^\s"\)]+)/.exec(value);
        assert.ok(match);
        const payload = JSON.parse(decodeURIComponent(match[1]))[0];
        assert.deepEqual(Object.keys(payload).sort(), [
            'character', 'documentVersion', 'line', 'uri',
        ]);
        assert.equal(payload.line, 2);
        assert.equal(payload.character, 70);
        assert.equal(payload.documentVersion, doc.version);
        assert.equal(payload.keyword, undefined);
        assert.equal(payload.choices, undefined);

        } finally { ManualPackManager.prototype.peekCurrentAuthority = priorAuthority; }
});

it('offers a reviewed special value where native enum coverage is absent', async () => {
    const doc = fakeDoc('*DAMPING_GLOBAL\n' + ' '.repeat(80));
    doc.languageId = 'lsdyna'; doc.version = 1;
    const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(doc, { line: 1, character: 5 });
    assert.ok(hover.contents[0].value.includes('command:extension.pickOfficialFieldValue'));
    const plan = extensionModule._internals.planOfficialFieldChoicesForDocument(doc, { line: 1, character: 5 }, { keywordLine: 0 });
    assert.equal(plan.status, 'ready');
    assert.deepEqual(plan.choices.map(choice => [choice.valueText, choice.role]), [['0', 'sentinel']]);
    assert.notEqual(plan.domainKind, 'closed');
});

it('keeps display-only CONTROL_THERMAL_TIMESTEP hover free of writable value actions', async () => {
        const doc = fakeDoc(['*CONTROL_THERMAL_TIMESTEP', ' '.repeat(80)].join('\n'));
        doc.languageId = 'lsdyna'; doc.version = 1;
        const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(doc, { line: 1, character: 45 });
        assert.ok(hover, 'display-only field remains viewable');
        assert.ok(hover.contents.every(content => !String(content.value || content).includes('command:extension.pickOfficialFieldValue')));
    });

it('uses compact engineer-facing field-choice wording in Chinese and English', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        try {
            const cases = [
                {
                    language: 'zh-cn',
                    closed: '选择取值…',
                    mixed: '查看特殊情况…',
                    incomplete: '非完整列表',
                    optionSlots: '关键字选项',
                    applicable: '适用',
                    closedStatus: 'FLAG · 5 个取值',
                    mixedStatus: 'TMAX · 1 个特殊情况',
                },
                {
                    language: 'en',
                    closed: 'Select value…',
                    mixed: 'View special cases…',
                    incomplete: 'Not exhaustive',
                    optionSlots: 'Keyword options',
                    applicable: 'applies',
                    closedStatus: 'FLAG · values (5)',
                    mixedStatus: 'TMAX · special cases (1)',
                },
            ];
            for (const expected of cases) {
                vscodeMock.workspace.getConfiguration = () => ({
                    get: (key, defaultValue) => key === 'language' ? expected.language : defaultValue,
                });
                i18n.updateLanguage();
                assert.equal(i18n.get('officialFieldChoiceHoverClosedAction'), expected.closed);
                assert.equal(i18n.get('officialFieldChoiceHoverMixedAction'), expected.mixed);
                assert.equal(i18n.get('officialFieldChoiceHoverMixedIncomplete'), expected.incomplete);
                assert.equal(i18n.get('officialKeywordOptionSlots'), expected.optionSlots);
                assert.equal(i18n.get('semanticApplicable'), expected.applicable);
                assert.equal(i18n.get('officialFieldChoiceStatusClosedLabel', 'FLAG', 5), expected.closedStatus);
                assert.equal(i18n.get('officialFieldChoiceStatusMixedLabel', 'TMAX', 1), expected.mixedStatus);
                assert.ok(!i18n.get('officialFieldChoiceHoverClosedAction').includes('official'));
                assert.ok(!i18n.get('officialFieldChoiceHoverMixedAction').includes('branch'));
            }
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

it('does not add a writable official-value hover action for expressions or free format', async () => {
        const provider = new LsdynaFieldHoverProvider();
        const expressionDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            `${' '.repeat(70)}  <FLAG+1>`,
        ].join('\n'), path.resolve('official-choice-hover', 'expression.k'));
        expressionDoc.languageId = 'lsdyna';
        expressionDoc.version = 1;
        const expressionHover = await provider.provideDetailedHover(
            expressionDoc,
            { line: 2, character: 75 },
        );
        assert.ok(expressionHover);
        assert.ok(!expressionHover.contents[0].value.includes('command:extension.pickOfficialFieldValue'));

        const freeDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            '0,0,0,0,0,0,0',
            '0,0,0,0,0,0,0,0',
        ].join('\n'), path.resolve('official-choice-hover', 'free.k'));
        freeDoc.languageId = 'lsdyna';
        freeDoc.version = 1;
        const freeHover = await provider.provideDetailedHover(freeDoc, { line: 2, character: 7 });
        assert.ok(!freeHover || !freeHover.contents[0].value.includes('command:extension.pickOfficialFieldValue'));
    });
});
