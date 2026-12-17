'use strict';

const {
    assert,
    path,
    vscode,
    fieldData,
    loadKeywordOptionGrammarRuntime,
    buildKeywordOptionSwitchPlan,
    buildKeywordOptionViewModel,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    generateCommentLine,
    optionSwitchReplacement,
    fakeDocument,
    editorFor,
    fixedCard
} = require('./optionsFixtures');

module.exports = function registerSpellings() {
    it('projects the native TITLE form state without using legacy grammar', () => {
        const core = fieldData.MAT_001.c;
        const lines = [
            '*MAT_001',
            generateCommentLine(core[0]),
            fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }),
            generateCommentLine(core[1]),
            ''.padEnd(80),
        ];
        const document = fakeDocument(lines);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const titleId = base.controls.find(control =>
            control.choices.some(choice => choice.value === 'TITLE')).controlId;
        const model = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [titleId]: 'TITLE' },
        });
        assert.ok(model);
        assert.equal(model.plan.status, 'ready');
        assert.equal(model.targetKeyword, '*MAT_001_TITLE');
        assert.equal(model.managerCards[0].fields[0].name, 'TITLE');
    });

    it('does not add field comments when the original block has none', () => {
        const document = fakeDocument(['*MAT_001', fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const titleId = base.controls.find(control =>
            control.choices.some(choice => choice.value === 'TITLE')).controlId;
        const model = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [titleId]: 'TITLE' },
        });
        assert.equal(model.plan.status, 'ready');
        assert.ok(model.plan.replacementRecords.every(record => record.comments.length === 0));
    });

    it('preserves a trailing standard-input override while switching the official spelling', () => {
        const document = fakeDocument(['*MAT_001-', fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const titleId = base.controls.find(control =>
            control.choices.some(choice => choice.value === 'TITLE')).controlId;
        const model = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true, draftControlState: { [titleId]: 'TITLE' },
        });
        assert.equal(model.plan.status, 'ready');
        const result = buildKeywordOptionSwitchPlan(document, 0, '*MAT_001_TITLE', null, {
            provisional: true, draftControlState: { [titleId]: 'TITLE' },
        });
        const replacement = optionSwitchReplacement(document, model, result);
        assert.match(replacement.text, /^\*MAT_001_TITLE-/);
    });

    it('switches I10, long, comma and marked spellings without rewriting the data block', () => {
        for (const [keywordLine, dataLine] of [
            ['*AIRBAG_FLUID_AND_GAS+', '1,2,3'],
            ['*AIRBAG_FLUID_AND_GAS%', 'free form data'],
            ['*AIRBAG_FLUID_AND_GAS-', '         1'],
            ['*AIRBAG_FLUID_AND_GAS', '1,2,3'],
        ]) {
            const document = fakeDocument([keywordLine, '$ user comment', dataLine, '', '*END']);
            const model = buildKeywordOptionViewModel(editorFor(document), 0, {
                targetKeyword: '*AIRBAG_FLUID_AND_GAS_ID',
                provisional: true,
            });
            const result = buildKeywordOptionSwitchPlan(document, 0, '*AIRBAG_FLUID_AND_GAS_ID', null,
                { provisional: true });
            assert.equal(result.plan.status, 'ready');
            assert.equal(result.plan.applicationMode, 'keyword-only-preserve-block');
            const replacement = optionSwitchReplacement(document, model, result);
            assert.equal(replacement.range.start.line, 0);
            assert.equal(replacement.range.end.line, 0);
            const marker = /[+%\-]$/.test(keywordLine) ? keywordLine.slice(-1) : '';
            assert.equal(replacement.text, `*AIRBAG_FLUID_AND_GAS_ID${marker}`);
            assert.equal(document.lineAt(1).text, '$ user comment');
            assert.equal(document.lineAt(2).text, dataLine);
            assert.equal(document.lineAt(4).text, '*END');
        }
    });

    it('uses only EXE-catalog form spellings instead of schema aliases', () => {
        const document = fakeDocument(['*MAT_001', fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.ok(model.choices.length >= 1);
        assert.ok(model.choices.some(choice => choice.enabled === true));
        assert.ok(model.choices.every(choice => choice.enabled === true));
        assert.ok(model.choices.some(choice => choice.targetKeyword === '*MAT_001'));
        assert.equal(model.choices.some(choice => choice.targetKeyword === '*MAT_ELASTIC'), true);
        assert.equal(model.grammarKind, 'lspp-input-form');
        assert.equal(buildKeywordOptionsViewState(model).capabilities.find(claim =>
            claim.capabilityId === 'spelling-switch').availability, 'available');
    });

    it('retains a verified native alias through default selectors and still honors TITLE controls', () => {
        for (const [source, target] of [['MAT_001', 'MAT_ELASTIC'], ['MAT_ELASTIC', 'MAT_001']]) {
            const document = fakeDocument([`*${source}`, fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
            const editor = editorFor(document);
            const opened = buildKeywordOptionViewModel(editor, 0, { provisional: true });
            assert.equal(opened.targetKeyword, `*${source}`, 'Opening must not silently select another spelling');
            const staged = buildKeywordOptionViewModel(editor, 0, { provisional: true, targetKeyword: `*${target}` });
            assert.equal(staged.targetKeyword, `*${target}`);
            assert.equal(staged.plan.status, 'ready');
            assert.ok(staged.choices.find(choice => choice.targetKeyword === `*${target}`).selected);
            const title = opened.controls.find(control => control.choices.some(choice => choice.value === 'TITLE'));
            const titled = buildKeywordOptionViewModel(editor, 0, { provisional: true,
                targetKeyword: `*${target}`, draftControlState: { [title.controlId]: 'TITLE' } });
            assert.ok(titled.targetKeyword.endsWith('_TITLE'));
            assert.equal(titled.plan.status, 'ready');
            assert.equal(titled.managerCards[0].fields[0].name, 'TITLE');
        }
    });

    it('keeps a singleton catalog form without inventing an alternative', () => {
        const spelling = '*BATTERY_DATABASE_HISTORY_NODELIST_ON_ELESET';
        const model = buildKeywordOptionViewModel(editorFor(fakeDocument([spelling])), 0,
            { provisional: true });
        const state = buildKeywordOptionsViewState(model);

        assert.equal(model.grammar, null);
        assert.ok(model.inputFormSource);
        assert.equal(model.choices.length, 1);
        assert.equal(state.status, 'ready');
        assert.equal(state.canApply, true);
        assert.equal(state.capabilities.find(claim =>
            claim.capabilityId === 'layout-migration').availability, 'available');
    });

    it('packages every concrete target as writable', function () {
        const runtime = loadKeywordOptionGrammarRuntime();
        const targets = runtime.grammars.flatMap(grammar => grammar.targets);
        assert.equal(targets.length, 4475);
        assert.equal(targets.filter(target => target.writePermission === true).length, 4475);
        const document = fakeDocument(['*MAT_001', fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
        const result = buildKeywordOptionSwitchPlan(document, 0, '*MAT_ELASTIC');
        assert.equal(result.plan.status, 'ready');
    });

    it('applies an EXE-extracted provisional TITLE form', async () => {
        const core = fieldData.MAT_001.c;
        const document = fakeDocument([
            '*MAT_001',
            generateCommentLine(core[0]),
            fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }),
            generateCommentLine(core[1]),
            ''.padEnd(80),
        ], 1);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const titleId = base.controls.find(control =>
            control.choices.some(choice => choice.value === 'TITLE')).controlId;
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            draftControlState: { [titleId]: 'TITLE' },
        });
        assert.ok(model);
        assert.ok(model.choices.every(choice => choice.enabled));
        assert.equal(model.plan.status, 'ready');
        assert.equal(model.managerCards[0].fields[0].name, 'TITLE');
        const provider = {
            getModel: () => model,
            markStale(uri) { this.staleUri = uri; },
        };
        const originalEditor = vscode.window.activeTextEditor;
        const originalApplyEdit = vscode.workspace.applyEdit;
        let appliedEdit = null;
        vscode.window.activeTextEditor = editor;
        vscode.workspace.applyEdit = async edit => {
            appliedEdit = edit;
            return true;
        };
        try {
            const result = await applyKeywordOptionViewModel(provider, editor);
            assert.ok(result);
            assert.ok(appliedEdit);
            assert.match(provider.staleUri, /keyword-options\.key$/);
        } finally {
            vscode.window.activeTextEditor = originalEditor;
            vscode.workspace.applyEdit = originalApplyEdit;
        }
    });

    it('does not expose the legacy post-count path when EXE selectors exist', () => {
        const document = fakeDocument([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            '$#   surfa     surfb  surfatyp  surfbtyp   saboxid   sbboxid      sapr      sbpr',
            'base 1', 'base 2', 'base 3', '$ engineer comment must stay',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const state = buildKeywordOptionsViewState(model);
        assert.deepEqual(state.postChoices, []);
        assert.equal(state.controls.filter(control => control.kind === 'selector').length, 4);
    });
};
