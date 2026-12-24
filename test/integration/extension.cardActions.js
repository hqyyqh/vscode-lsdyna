'use strict';
const assert = require('assert');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    planVerifiedConditionalCardsForDocument,
    handleAddVerifiedConditionalCardsCommand,
    LsdynaFieldCompletionProvider
} = extensionModule._internals;
const {
    LsdynaIncludeTreeProvider
} = require("../../src/client/providers/includeTreeProvider");
const {
    LsdynaFieldHoverProvider,
    setFileIndexForTesting
} = extensionModule._internals;

describe('verified conditional-card hover and command', () => {
    const schema = require("../../keywords/runtime/schema/field_data.json");
    const entry = schema.MAT_WINFRITH_CONCRETE;
    const layoutId = 'card-edit-layout:4834299f92dfa36f81b31fbf';
    const ruleId = 'rule:390df6397d5041459cbd486f';

    function fixedCard(card, values = {}) {
        const width = Math.max(...card.map(field => field.p + field.w));
        const characters = Array(width).fill(' ');
        for (const field of card) {
            if (!Object.hasOwn(values, field.n)) continue;
            const value = String(values[field.n]);
            const start = field.p + field.w - value.length;
            for (let index = 0; index < value.length; index++) characters[start + index] = value[index];
        }
        return characters.join('');
    }

    function winfrithDocument({
        rate = 8,
        cards = 2,
        version = 7,
        filePath = path.resolve('card-edit', 'winfrith.k'),
        keyword = '*MAT_WINFRITH_CONCRETE',
        globalHeader = null,
    } = {}) {
        const cardLines = entry.c.slice(0, cards).map((card, index) => fixedCard(
            card,
            index === 0 ? { MID: 1 } : index === 1 ? { RATE: rate } : {},
        ));
        const lines = [keyword, ...cardLines, '*END'];
        if (globalHeader) lines.unshift(globalHeader);
        const document = fakeDoc(lines.join('\n'), filePath);
        document.languageId = 'lsdyna';
        document.version = version;
        document.eol = 1;
        const uriIdentity = `file:///${filePath.replace(/\\/g, '/')}`;
        document.uri = { fsPath: filePath, toString: () => uriIdentity };
        return { document, keywordLine: globalHeader ? 1 : 0, uriIdentity };
    }

    function requestFor(document, keywordLine) {
        return {
            uri: document.uri.toString(),
            keywordLine,
            documentVersion: document.version,
            layoutId,
            ruleId,
        };
    }

    let originalStatusMessage;

    beforeEach(() => {
        originalStatusMessage = vscodeMock.window.setStatusBarMessage;
        vscodeMock.window.setStatusBarMessage = () => ({ dispose() {} });
    });

    afterEach(() => {
        vscodeMock.window.setStatusBarMessage = originalStatusMessage;
        vscodeMock.window.activeTextEditor = null;
    });

    it('shows one explicit ready-only hover action with identity-only command arguments', async () => {
        const { document, keywordLine } = winfrithDocument();
        const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            document,
            { line: keywordLine, character: 4 },
        );
        assert.ok(hover);
        const value = hover.contents[0].value;
        assert.ok(value.includes(i18n.get('verifiedCardEditSection')));
        assert.ok(value.includes('Cards 3–7'));
        assert.ok(value.includes('Cards 3–4'));
        assert.ok(value.includes('Cards 5–7'));
        assert.ok(value.includes('RATE = 8'));
        assert.ok(value.includes('LCCMP'));
        assert.ok(value.includes(i18n.get('verifiedCardEditBlankOnly')));
        assert.ok(value.includes(i18n.get('verifiedCardEditAction')));

        const match = value.match(/command:extension\.addVerifiedConditionalCards\?([^\s"]+)/);
        assert.ok(match, value);
        const args = JSON.parse(decodeURIComponent(match[1]));
        assert.equal(args.length, 1);
        assert.deepEqual(Object.keys(args[0]).sort(), [
            'documentVersion',
            'keywordLine',
            'layoutId',
            'ruleId',
            'uri',
        ]);
        assert.deepEqual(args[0], requestFor(document, keywordLine));
        for (const forbidden of ['RATE', 'predicateState', 'existingPhysicalCards', 'cardsToAppend', 'insertion']) {
            assert.equal(Object.hasOwn(args[0], forbidden), false);
        }
    });

    it('does not offer two competing repair commands for the same verified suffix', async () => {
        const { document, keywordLine } = winfrithDocument({ cards: 4 });
        const hover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            document,
            { line: keywordLine, character: 4 },
        );
        const value = hover.contents[0].value;
        assert.ok(value.includes('command:extension.addVerifiedConditionalCards'));
        assert.ok(value.includes(i18n.get('keywordStructureMissingNamed', 'Card 5, Card 6, Card 7')));
        assert.ok(!value.includes('command:extension.insertVerifiedMissingRecords'));
    });

    it('does not add hover editing noise for false predicates or alternative layouts', async () => {
        const falseDocument = winfrithDocument({ rate: 2 }).document;
        const falseHover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            falseDocument,
            { line: 0, character: 4 },
        );
        assert.ok(falseHover);
        assert.ok(!falseHover.contents[0].value.includes('extension.addVerifiedConditionalCards'));

        const alternative = fakeDoc('*MAT_DAMAGE_1\n' + ' '.repeat(80) + '\n' + ' '.repeat(70) + '        -1');
        alternative.languageId = 'lsdyna';
        alternative.version = 1;
        const alternativeHover = await new LsdynaFieldHoverProvider().provideDetailedHover(
            alternative,
            { line: 0, character: 4 },
        );
        assert.ok(alternativeHover);
        assert.ok(!alternativeHover.contents[0].value.includes('extension.addVerifiedConditionalCards'));
    });

    it('re-plans from the live document and applies exactly one zero-length edit', async () => {
        const { document, keywordLine } = winfrithDocument();
        const editor = {
            document,
            selection: { active: new vscodeMock.Position(keywordLine, 4) },
        };
        const expected = planVerifiedConditionalCardsForDocument(document, keywordLine, {
            schema,
            blockIndex: null,
        });
        let appliedEdit = null;
        const forged = {
            ...requestFor(document, keywordLine),
            RATE: 2,
            existingPhysicalCards: 99,
            cardsToAppend: [],
            insertion: { line: 0, character: 0, text: '*DELETE' },
        };

        const result = await handleAddVerifiedConditionalCardsCommand(forged, {
            editor,
            schema,
            blockIndex: null,
            applyEdit: async edit => {
                appliedEdit = edit;
                return true;
            },
        });

        assert.ok(result);
        assert.equal(result.plan.status, 'ready');
        assert.strictEqual(result.edit, appliedEdit);
        assert.equal(appliedEdit.edits.length, 1);
        const actual = appliedEdit.edits[0];
        assert.strictEqual(actual.uri, document.uri);
        assert.deepEqual(actual.range.start, actual.range.end);
        assert.deepEqual(actual.range.start, new vscodeMock.Position(
            expected.insertion.line,
            expected.insertion.character,
        ));
        assert.equal(actual.text, expected.insertion.text);
        assert.ok(!actual.text.includes('*DELETE'));
        assert.ok(actual.text.includes('$#'));
        assert.ok(expected.cardsToAppend.every(card => actual.text.includes(card.blankText)));
    });

    it('fails open for stale source identities, forged layout identities, and changed live semantics', async () => {
        const original = winfrithDocument();
        let applyCount = 0;
        const applyEdit = async () => {
            applyCount++;
            return true;
        };
        const editorFor = document => ({
            document,
            selection: { active: new vscodeMock.Position(original.keywordLine, 4) },
        });

        assert.equal(await handleAddVerifiedConditionalCardsCommand({
            ...requestFor(original.document, original.keywordLine),
            documentVersion: 6,
        }, { editor: editorFor(original.document), schema, blockIndex: null, applyEdit }), null);
        assert.equal(await handleAddVerifiedConditionalCardsCommand({
            ...requestFor(original.document, original.keywordLine),
            uri: 'file:///different.k',
        }, { editor: editorFor(original.document), schema, blockIndex: null, applyEdit }), null);
        assert.equal(await handleAddVerifiedConditionalCardsCommand({
            ...requestFor(original.document, original.keywordLine),
            layoutId: 'card-edit-layout:forged',
        }, { editor: editorFor(original.document), schema, blockIndex: null, applyEdit }), null);
        assert.equal(await handleAddVerifiedConditionalCardsCommand({
            ...requestFor(original.document, original.keywordLine),
            ruleId: 'rule:forged',
        }, { editor: editorFor(original.document), schema, blockIndex: null, applyEdit }), null);

        const changedRate = winfrithDocument({ rate: 2 });
        assert.equal(await handleAddVerifiedConditionalCardsCommand(
            requestFor(changedRate.document, changedRate.keywordLine),
            { editor: editorFor(changedRate.document), schema, blockIndex: null, applyEdit },
        ), null);
        const complete = winfrithDocument({ cards: 7 });
        assert.equal(await handleAddVerifiedConditionalCardsCommand(
            requestFor(complete.document, complete.keywordLine),
            { editor: editorFor(complete.document), schema, blockIndex: null, applyEdit },
        ), null);
        const longDeck = winfrithDocument({ globalHeader: '*KEYWORD LONG=Y' });
        assert.equal(await handleAddVerifiedConditionalCardsCommand(
            requestFor(longDeck.document, longDeck.keywordLine),
            { editor: editorFor(longDeck.document), schema, blockIndex: null, applyEdit },
        ), null);
        const changedKeyword = winfrithDocument({ keyword: '*MAT_DAMAGE_1' });
        assert.equal(await handleAddVerifiedConditionalCardsCommand(
            requestFor(changedKeyword.document, changedKeyword.keywordLine),
            { editor: editorFor(changedKeyword.document), schema, blockIndex: null, applyEdit },
        ), null);
        const localLong = winfrithDocument({ keyword: '*MAT_WINFRITH_CONCRETE+' });
        assert.equal(await handleAddVerifiedConditionalCardsCommand(
            requestFor(localLong.document, localLong.keywordLine),
            { editor: editorFor(localLong.document), schema, blockIndex: null, applyEdit },
        ), null);
        assert.equal(applyCount, 0);
    });

    it('keeps applyEdit=false non-destructive and supports command-palette use only on the keyword line', async () => {
        const { document, keywordLine } = winfrithDocument();
        let applyCount = 0;
        const failed = await handleAddVerifiedConditionalCardsCommand(
            requestFor(document, keywordLine),
            {
                editor: { document, selection: { active: new vscodeMock.Position(keywordLine, 2) } },
                schema,
                blockIndex: null,
                applyEdit: async edit => {
                    applyCount++;
                    assert.equal(edit.edits.length, 1);
                    return false;
                },
            },
        );
        assert.equal(failed, null);
        assert.equal(applyCount, 1);

        const dataLine = await handleAddVerifiedConditionalCardsCommand(undefined, {
            editor: { document, selection: { active: new vscodeMock.Position(1, 2) } },
            schema,
            blockIndex: null,
            applyEdit: async () => {
                throw new Error('must not apply from a data line');
            },
        });
        assert.equal(dataLine, null);

        const palette = await handleAddVerifiedConditionalCardsCommand(undefined, {
            editor: { document, selection: { active: new vscodeMock.Position(keywordLine, 2) } },
            schema,
            blockIndex: null,
            applyEdit: async () => true,
        });
        assert.ok(palette);
        assert.equal(palette.plan.status, 'ready');
    });

    it('uses only an already-ready index hint and never asks the provider to build one', () => {
        const { document, keywordLine } = winfrithDocument();
        let reads = 0;
        const provider = {
            getDocumentBlockIndexIfReady(actualDocument) {
                reads++;
                assert.strictEqual(actualDocument, document);
                return null;
            },
            _documentIndex() {
                throw new Error('semantic planning must not build an index');
            },
        };
        const plan = planVerifiedConditionalCardsForDocument(document, keywordLine, {
            schema,
            keywordIndexProvider: provider,
        });
        assert.equal(plan.status, 'ready');
        assert.equal(reads, 1);
    });
});

describe('official field value completions', () => {
    const { LsdynaFieldCompletionProvider } = extensionModule._internals;

    function officialChoices(result) {
        const items = Array.isArray(result) ? result : (result?.items || []);
        return items.filter(item => item.kind === vscodeMock.CompletionItemKind.EnumMember);
    }

    it('uses the LSPP MAT_DAMAGE_1 FLAG domain when manual values disagree', async () => {
        const { ManualPackManager } = require("../../src/manual/ManualPackManager");
        const priorAuthority = ManualPackManager.prototype.peekCurrentAuthority;
        const authority = extensionModule._internals.getManualSemanticCatalog().summary().evidenceAuthority;
        const profile = authority.profiles?.find(p => p.sourceProfileId === authority.defaultSourceProfileId) || authority;
        ManualPackManager.prototype.peekCurrentAuthority = () => profile;
        try {

        const provider = new LsdynaFieldCompletionProvider();
        const line = `${' '.repeat(70)}         0`;
        const doc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            line,
        ].join('\n'));

        const choices = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 2, character: 75 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
        ));
        assert.deepEqual(choices.map(item => item.label), ['0', '-1', '1']);

        const lsPrePostValues = require("../../keywords/runtime/schema/field_data.json")
            .MAT_DAMAGE_1.c[1].find(field => field.n === 'FLAG').e;
        assert.ok(!lsPrePostValues.includes('10'));
        assert.ok(!lsPrePostValues.includes('11'));

        const ten = choices.find(item => item.label === '1');
        assert.equal(ten.insertText, '         1');
        assert.equal(ten.insertText.length, 10);
        assert.equal(ten.range.start.character, 70);
        assert.equal(ten.range.end.character, 80);
        assert.ok(!ten.documentation.value.includes('command:extension.openSemanticEvidence'));
        assert.ok(ten.documentation.value.includes(i18n.get('officialDocumentedValue')));
        assert.ok(ten.documentation.value.includes('Anisotropic damage'));

        } finally { ManualPackManager.prototype.peekCurrentAuthority = priorAuthority; }
});

    it('maps the same official choices to a TITLE alias only through its shifted physical card', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const doc = fakeDoc([
            '*MAT_DAMAGE_1_TITLE',
            'Engineer material title',
            ' '.repeat(80),
            ' '.repeat(80),
        ].join('\n'));

        const choices = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 3, character: 75 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
        ));
        assert.deepEqual(choices.map(item => item.label), ['0', '-1', '1']);
    });

    it('does not offer official choices when TITLE order conflicts with stale field headers', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const doc = fakeDoc([
            '*MAT_DAMAGE_1_TITLE',
            '$#     mid        ro         e        pr      sigy      lcss      lcds',
            ' '.repeat(80),
            '$#      q1        c1        q2        c2      epsd    espr/s        dc      flag',
            `${' '.repeat(70)}        -1`,
        ].join('\n'));

        const choices = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 4, character: 75 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
        ));
        assert.deepEqual(choices, []);
    });

    it('does not offer value replacements for parameterized, free-format, or long-format cards', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const invoke = { triggerKind: vscodeMock.CompletionTriggerKind.Invoke };
        const parameterDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            `${' '.repeat(70)}     &FLAG`,
        ].join('\n'));
        const signedParameterDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            ' '.repeat(80),
            `${' '.repeat(70)}    -&FLAG`,
        ].join('\n'));
        const freeFormatDoc = fakeDoc([
            '*MAT_DAMAGE_1',
            '0,0,0,0,0,0,0',
            '0,0,0,0,0,0,0,0',
        ].join('\n'));
        const longFormatDoc = fakeDoc([
            '*MAT_DAMAGE_1+',
            ' '.repeat(160),
            ' '.repeat(160),
        ].join('\n'));

        assert.equal(officialChoices(await provider.provideCompletionItems(
            parameterDoc, { line: 2, character: 78 }, undefined, invoke,
        )).length, 0);
        assert.equal(officialChoices(await provider.provideCompletionItems(
            signedParameterDoc, { line: 2, character: 78 }, undefined, invoke,
        )).length, 0);
        assert.equal(officialChoices(await provider.provideCompletionItems(
            freeFormatDoc, { line: 2, character: 7 }, undefined, invoke,
        )).length, 0);
        assert.equal(officialChoices(await provider.provideCompletionItems(
            longFormatDoc, { line: 2, character: 75 }, undefined, invoke,
        )).length, 0);
    });

    it('offers reviewed special values only on explicit invocation when native enums are absent', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const doc = fakeDoc([
            '*DAMPING_GLOBAL',
            ' '.repeat(80),
        ].join('\n'));

        const automatic = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 1, character: 5 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.TriggerCharacter },
        ));
        const explicit = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 1, character: 5 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
        ));

        assert.deepEqual(automatic, []);
        assert.deepEqual(explicit.map(item => item.label), ['0']);
        assert.equal(explicit[0].insertText, '         0');
        assert.equal(explicit[0].range.start.character, 0);
        assert.equal(explicit[0].range.end.character, 10);
    });

    it('rejects explicit official value completion for display-only CONTROL_THERMAL_TIMESTEP', async () => {
        const doc = fakeDoc(['*CONTROL_THERMAL_TIMESTEP', ' '.repeat(80)].join('\n'));
        const choices = officialChoices(await new LsdynaFieldCompletionProvider().provideCompletionItems(
            doc, { line: 1, character: 45 }, undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke }));
        assert.deepEqual(choices, []);
    });

    it('keeps mixed domains hidden when automatic quick suggestions make Invoke ambiguous', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const doc = fakeDoc([
            '*CONTROL_THERMAL_TIMESTEP',
            ' '.repeat(80),
        ].join('\n'));
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = (section) => ({
            get: (key, defaultValue) => section === 'editor' && key === 'quickSuggestions'
                ? { other: true, comments: false, strings: false }
                : defaultValue,
        });

        try {
            const choices = officialChoices(await provider.provideCompletionItems(
                doc,
                { line: 1, character: 45 },
                undefined,
                { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
            ));
            assert.deepEqual(choices, []);
            const closedEnumDoc = fakeDoc([
                '*MAT_DAMAGE_1',
                ' '.repeat(80),
                ' '.repeat(80),
            ].join('\n'));
            assert.deepEqual(officialChoices(await provider.provideCompletionItems(
                closedEnumDoc,
                { line: 2, character: 75 },
                undefined,
                { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
            )).map(item => item.label), ['0', '-1', '1']);
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        }
    });

    it('replaces only the selected fixed-width cell and preserves adjacent fields', async () => {
        const provider = new LsdynaFieldCompletionProvider();
        const original = `${'1'.repeat(20)}         9${'Z'.repeat(50)}`;
        const doc = fakeDoc([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
            original,
        ].join('\n'));
        const choices = officialChoices(await provider.provideCompletionItems(
            doc,
            { line: 1, character: 25 },
            undefined,
            { triggerKind: vscodeMock.CompletionTriggerKind.Invoke },
        ));
        const axisTwo = choices.find(item => item.label === '2');
        const applied = original.slice(0, axisTwo.range.start.character) +
            axisTwo.insertText + original.slice(axisTwo.range.end.character);

        assert.equal(applied.length, original.length);
        assert.equal(applied.slice(0, 20), original.slice(0, 20));
        assert.equal(applied.slice(30), original.slice(30));
        assert.equal(applied.slice(20, 30), '         2');
    });

    it('keeps warm official value completion bounded near the end of a million-line indexed deck', async () => {
        const functionalOnly = process.env.LSDYNA_CI_FUNCTIONAL_ONLY === '1';
        const provider = new LsdynaFieldCompletionProvider();
        const filePath = '/project/million-line-field-choice.k';
        const lineCount = 1_000_000;
        const keywordLine = lineCount - 3;
        let lineAtCalls = 0;
        const document = {
            languageId: 'lsdyna',
            lineCount,
            version: 1,
            uri: { fsPath: filePath },
            lineAt(line) {
                lineAtCalls += 1;
                return {
                    text: line === 0 ? '*KEYWORD' : line === keywordLine ? '*MAT_DAMAGE_1' : ' '.repeat(80),
                };
            },
        };
        setFileIndexForTesting(filePath, {
            documentVersion: document.version,
            keywordBlocks: [{
                keyword: '*MAT_DAMAGE_1',
                startLine: keywordLine,
                endLine: lineCount - 1,
            }],
        });

        try {
            const position = { line: lineCount - 1, character: 75 };
            const context = { triggerKind: vscodeMock.CompletionTriggerKind.Invoke };
            for (let index = 0; index < (functionalOnly ? 1 : 10); index++) {
                await provider.provideCompletionItems(document, position, undefined, context);
            }

            lineAtCalls = 0;
            const samples = [];
            for (let index = 0; index < (functionalOnly ? 3 : 200); index++) {
                const started = performance.now();
                const choices = officialChoices(await provider.provideCompletionItems(
                    document, position, undefined, context,
                ));
                samples.push(performance.now() - started);
                assert.equal(choices.length, 3);
            }
            samples.sort((left, right) => left - right);
            const p95 = samples[Math.floor(samples.length * 0.95)];

            assert.ok(lineAtCalls < samples.length * 20, `expected bounded line reads, got ${lineAtCalls}`);
            if (!functionalOnly) assert.ok(p95 < 2, `expected warm completion P95 <2 ms, got ${p95.toFixed(3)} ms`);
        } finally {
            setFileIndexForTesting(filePath, null);
        }
    });
});

it('contributes the optional readonly LS-DYNA large-file editor', async () => {
        const manifest = require("../../package.json");
        const editor = manifest.contributes.customEditors.find(item =>
            item.viewType === 'lsdyna.largeFileViewer');
        assert.ok(editor);
        assert.equal(editor.priority, 'option');
        assert.deepEqual(editor.selector.map(item => item.filenamePattern), ['*.key', '*.k', '*.dyna', '*.asc', '*.dyn', '*.dynain', 'dynain']);
        assert.ok(manifest.activationEvents.includes('onCustomEditor:lsdyna.largeFileViewer'));
        assert.ok(manifest.contributes.commands.some(command =>
            command.command === 'extension.openLsdynaLargeFileViewer'));
    });


describe('staged Include tree publication', () => {
    it('shows the structure before the loader finishes and discards it after a document version change', async () => {
        const rootFile=path.resolve('stage-main.k');let finish;
        const snapshot={rootFile,graph:{toTree:()=>({filePath:rootFile,children:[]})}};
        const provider=new LsdynaIncludeTreeProvider({loadProjectSnapshot:async(_root,_options,progress)=>{
            progress({type:'structureReady',rootFile,snapshot});
            return new Promise(resolve=>finish=()=>resolve(snapshot));
        }});
        const originalEditor=vscodeMock.window.activeTextEditor,originalProgress=vscodeMock.window.withProgress;
        const originalLocation=vscodeMock.ProgressLocation;
        vscodeMock.ProgressLocation={Window:10,Notification:15};
        const document={version:1,isClosed:false,languageId:'lsdyna',uri:{fsPath:rootFile}};
        vscodeMock.window.activeTextEditor={document};
        vscodeMock.window.withProgress=async(_options,task)=>task({report(){}},{isCancellationRequested:false});
        try {
            const pending=provider.scan();
            assert.equal(provider.root.filePath,rootFile);assert.equal(provider.scanPhase,'references');
            document.version++;finish();
            assert.equal(await pending,null);assert.equal(provider.root,null);
        } finally {vscodeMock.window.activeTextEditor=originalEditor;vscodeMock.window.withProgress=originalProgress;vscodeMock.ProgressLocation=originalLocation;}
    });
});
