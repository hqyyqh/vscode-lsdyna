'use strict';

const {
    assert,
    fs,
    path,
    vscode,
    fieldData,
    buildKeywordOptionViewModel,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    locateKeywordManagerSource,
    openKeywordManagerManual,
    keywordManagerHelpState,
    fakeDocument,
    editorFor,
    fixedCard,
    winfrithDocument
} = require('./optionsFixtures');

module.exports = function registerMaterials() {
    it('consumes the independently discovered ICFD form selector without a keyword branch', () => {
        const cards = fieldData.ICFD_MAT.c;
        const document = fakeDocument([
            '*ICFD_MAT',
            fixedCard(cards[0], { MID: 1, FLG: 2 }),
            '*END',
        ]);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const selector = base.controls.find(control =>
            control.choices.map(choice => choice.value).join(',') === 'A,AB');
        assert.ok(selector);
        const controlId = selector.controlId;
        const a = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            draftControlState: { [controlId]: 'A' },
        });
        assert.equal(a.plan.status, 'ready');
        assert.equal(a.plan.replacementRecords.length, 2);
        assert.equal(a.managerCards.at(-1).fields[0].name, 'HC');
        const ab = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            draftControlState: { [controlId]: 'AB' },
        });
        assert.equal(ab.plan.status, 'ready');
        assert.equal(ab.plan.replacementRecords.length, 3);
        assert.equal(ab.managerCards.at(-1).fields[0].name, 'NNMOID');
    });

    it('projects safe fixed-width fields with schema choices and a field-identity help pane', () => {
        const document = fakeDocument([
            '*SET_NODE',
            ''.padEnd(80),
            ''.padEnd(80),
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.equal(model.managerCards.length, 2);
        assert.ok(model.managerCards.every(card => card.editable));
        const solver = model.managerCards[0].fields.find(field => field.name === 'SOLVER');
        assert.ok(solver);
        assert.deepEqual(solver.choices, ['MECH', 'CESE', 'ICFD']);
        assert.equal(solver.defaultValue, 'MECH');
        const selected = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            selectedFieldId: solver.fieldId,
        });
        assert.equal(selected.help.status, 'ready');
        assert.equal(selected.help.fieldId, solver.fieldId);
        assert.match(`${selected.help.english} ${selected.help.localized}`, /solver|求解器/i);
        assert.equal(selected.help.defaultValue, 'MECH');
        assert.deepEqual(selected.help.choices, ['MECH', 'CESE', 'ICFD']);
        const selectedState = buildKeywordOptionsViewState(selected);
        assert.equal(selectedState.editLevel, 'editable');
        assert.equal(selectedState.capabilities.find(claim =>
            claim.capabilityId === 'fixed-field-edit').availability, 'available');
        assert.equal(selectedState.capabilities.find(claim =>
            claim.capabilityId === 'field-help').availability, 'available');
        const choiceCapability = selectedState.capabilities.find(claim => claim.capabilityId === 'field-choice');
        assert.equal(choiceCapability.availability, 'available');
        assert.ok(choiceCapability.evidenceIds.includes(solver.fieldId));
        assert.deepEqual(selectedState.capabilities.filter(claim =>
            ['repeat-card-edit', 'special-form'].includes(claim.capabilityId)), []);

        const unused = model.managerCards[0].fields.find(field => field.name === 'UNUSED');
        const unavailable = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            selectedFieldId: unused.fieldId,
        });
        assert.equal(unavailable.help.status, 'unavailable');
        assert.equal(unavailable.help.fieldId, unused.fieldId);
    });

    it('lists current-file instances with category metadata and repeated-keyword counts', () => {
        const document = fakeDocument([
            '*SET_NODE', ''.padEnd(80), ''.padEnd(80),
            '*MAT_001', ''.padEnd(80), ''.padEnd(80),
            '*SET_NODE', ''.padEnd(80), ''.padEnd(80),
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.equal(model.managerInstances.length, 2);
        const sets = model.managerInstances.filter(instance => instance.keyword === '*SET_NODE');
        assert.equal(sets.length, 2);
        assert.ok(sets.every(instance => instance.occurrenceCount === 2));
        assert.ok(sets.every(instance => instance.category));
        assert.equal(sets[0].selected, true);
        assert.equal(sets[1].reason, 'select-instance-to-evaluate');
        assert.match(sets[1].message, /select|选择/i);
    });

    it('groups confirmed title aliases, keeps unknown spellings separate and ignores target drafts', () => {
        const fixed = values => values.map(value => String(value).padStart(10)).join('');
        const document = fakeDocument(['*MAT_ELASTIC', fixed([1,7.85,210000,0.3,0,0,0,0]),
            '*MAT_ELASTIC_TITLE', 'Steel', fixed([2,2.7,70000,0.33,0,0,0,0]), '*MAT_002', ''.padEnd(80),
            '*PRIVATE_A', '1,2', '*PRIVATE_A_TITLE', 'A', '*DATABASE_SLEOUT', '0.01,1,12,0', '*END']);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.deepEqual(base.managerInstances.map(item => item.keyword), ['*MAT_ELASTIC', '*MAT_ELASTIC_TITLE']);
        assert.equal(base.managerInstances[1].title, 'Steel');
        assert.deepEqual(base.managerInstances[1].identity, { field: 'MID', value: '2' });
        const staged = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true, targetKeyword: '*MAT_002' });
        assert.deepEqual(staged.managerInstances.map(item => item.instanceId), base.managerInstances.map(item => item.instanceId));
        const unknown = buildKeywordOptionViewModel(editorFor(document), 7, { provisional: true });
        assert.deepEqual(unknown.managerInstances.map(item => item.keyword), ['*PRIVATE_A']);
        const sleout = buildKeywordOptionViewModel(editorFor(document), 11, { provisional: true });
        assert.equal(sleout.managerInstances.length, 1);
        assert.equal(sleout.managerInstances[0].identity, undefined, 'LCUR is a reference');
        assert.deepEqual(sleout.managerInstances[0].summary, [{ field: 'DT', value: '0.01' }, { field: 'BINARY', value: '1' }]);
        const comma = fakeDocument(['*MAT_ELASTIC', '1,7.85,210000,0.3', '*END']);
        assert.deepEqual(buildKeywordOptionViewModel(editorFor(comma), 0).managerInstances[0].identity,
            { field: 'MID', value: '1' }, 'confirmed source reads do not require write support');
        const unverified = fakeDocument(['*MAT_DAMAGE_1', '         1', '', '', '', '', '', 'unassigned record', '*END']);
        assert.equal(buildKeywordOptionViewModel(editorFor(unverified), 0).managerInstances[0].identity, undefined);
        assert.deepEqual(buildKeywordOptionViewModel(editorFor(unverified), 0).managerInstances[0].summary, []);
    });

    it('ignores retired project injection and preserves readonly file boundaries', () => {
        const originalFs = vscode.workspace.fs;
        vscode.workspace.fs = { isWritableFileSystem: scheme => scheme !== 'locked' };
        try {
            const document = fakeDocument(['*MAT_001', fixedCard(fieldData.MAT_001.c[0], { MID: 1, E: -1 }), ''.padEnd(80)]);
            document.uri = { scheme: 'locked', fsPath: path.resolve('project', 'locked.k'), toString: () => 'locked:///locked.k' };
            document.isDirty = true;
            const model = buildKeywordOptionViewModel(editorFor(document), 0, {
                provisional: true, targetKeyword: '*MAT_001_TITLE', scope: 'project',
                managerInstances: [{ instanceId: 'foreign:0', uri: 'file:///other.k', keyword: '*MAT_001', line: 0 }],
            });
            assert.equal(model.managerInstances.length, 1);
            assert.equal(model.managerInstances[0].uri, document.uri.toString());
            assert.equal(model.managerInstances[0].dirty, true);
            assert.equal(model.managerInstances[0].readonly, true);
            const view = buildKeywordOptionsViewState(model);
            assert.equal(view.canApply, false);
            assert.ok(view.cards.flatMap(card => card.fields).every(field => field.editable === false));
            assert.ok(view.capabilities.filter(capability => capability.write)
                .every(capability => capability.availability === 'recovery'));
        } finally { vscode.workspace.fs = originalFs; }
    });

    it('locates the selected source line and opens the selected target manual chapter', async () => {
        const document = fakeDocument([
            '*SET_NODE', ''.padEnd(80), ''.padEnd(80),
            '*MAT_001', ''.padEnd(80), ''.padEnd(80),
        ]);
        const base = buildKeywordOptionViewModel(editorFor(document), 3, { provisional: true });
        const titleId = base.controls.find(control =>
            control.choices.some(choice => choice.value === 'TITLE')).controlId;
        const model = buildKeywordOptionViewModel(editorFor(document), 3, {
            provisional: true,
            draftControlState: { [titleId]: 'TITLE' },
        });
        const sourceEditor = editorFor(document);
        sourceEditor.viewColumn = vscode.ViewColumn.Two;
        let shown = null;
        let revealed = null;
        const commands = [];
        const originalShowTextDocument = vscode.window.showTextDocument;
        const originalVisibleTextEditors = vscode.window.visibleTextEditors;
        const originalExecuteCommand = vscode.commands.executeCommand;
        const originalRevealType = vscode.TextEditorRevealType;
        vscode.TextEditorRevealType = { InCenterIfOutsideViewport: 1 };
        vscode.window.visibleTextEditors = [sourceEditor];
        vscode.window.showTextDocument = async (target, options) => {
            shown = { target, options };
            return sourceEditor;
        };
        sourceEditor.revealRange = (range, revealType) => { revealed = { range, revealType }; };
        vscode.commands.executeCommand = async (...args) => { commands.push(args); };
        try {
            assert.equal(await locateKeywordManagerSource(model, sourceEditor), true);
            assert.strictEqual(shown.target, document);
            assert.equal(shown.options.viewColumn, vscode.ViewColumn.Two);
            assert.equal(sourceEditor.selection.active.line, model.structureDiagnostic?.line ?? 3);
            assert.equal(revealed.range.start.line, model.structureDiagnostic?.line ?? 3);
            assert.equal(await openKeywordManagerManual(model), true);
            assert.deepEqual(commands, [[
                'extension.manual.pickPackChapter', '*MAT_001_TITLE', 'reader',
            ]]);
            assert.equal(await locateKeywordManagerSource(null, sourceEditor), false);
            assert.equal(await openKeywordManagerManual(null), false);
        } finally {
            vscode.window.showTextDocument = originalShowTextDocument;
            vscode.window.visibleTextEditors = originalVisibleTextEditors;
            vscode.commands.executeCommand = originalExecuteCommand;
            vscode.TextEditorRevealType = originalRevealType;
        }
    });

    it('applies a fixed-field draft as one undoable WorkspaceEdit without changing the keyword', async () => {
        const document = fakeDocument([
            '*SET_NODE',
            ''.padEnd(80),
            ''.padEnd(80),
        ]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SID');
        assert.ok(field?.editable);
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            selectedFieldId: field.fieldId,
            fieldDrafts: { [field.fieldId]: '42' },
        });
        assert.equal(model.plan.status, 'ready');
        assert.deepEqual(model.fieldChanges.map(change => change.after), ['42']);
        const state = buildKeywordOptionsViewState(model);
        assert.equal(state.canApply, true);
        assert.deepEqual(state.preview.details.fields, ['SID:  → 42']);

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
            assert.ok(await applyKeywordOptionViewModel(provider, editor));
            assert.equal(appliedEdit.edits.length, 1);
            assert.match(appliedEdit.edits[0].text, /\s+42/);
            assert.match(appliedEdit.edits[0].text, /^\*SET_NODE/);
        } finally {
            vscode.window.activeTextEditor = originalEditor;
            vscode.workspace.applyEdit = originalApplyEdit;
        }
    });

    it('rejects unsafe fixed-field drafts and does not enable apply', () => {
        const document = fakeDocument([
            '*SET_NODE',
            ''.padEnd(80),
            ''.padEnd(80),
        ]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SID');
        assert.ok(field);
        for (const value of ['12345678901', '12\n34', '12\u0000']) {
            const model = buildKeywordOptionViewModel(editor, 0, {
                provisional: true,
                fieldDrafts: { [field.fieldId]: value },
                selectedFieldId: field.fieldId,
            });
            assert.equal(model.fieldChanges.length, 0);
            assert.equal(model.fieldDrafts[field.fieldId], value);
            const view = buildKeywordOptionsViewState(model);
            assert.equal(view.hasDrafts, true);
            assert.equal(view.canApply, false);
        }
    });

    it('keeps a changed source draft visible but stale and non-applicable', () => {
        const document = fakeDocument(['*SET_NODE', '        42'.padEnd(80), ''.padEnd(80)]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SID');
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            fieldDrafts: { [field.fieldId]: '99' },
        });
        model.stale = true;
        const view = buildKeywordOptionsViewState(model);
        assert.equal(view.status, 'stale');
        assert.equal(view.hasDrafts, true);
        assert.equal(view.canApply, false);
        assert.match(view.message, /源文件内容已变化|source changed/i);
        const relocated = buildKeywordOptionsViewState({ ...model, sourceAnchorInvalid: true });
        assert.match(relocated.message, /无法确认原关键字位置|original keyword location can no longer be confirmed/i);
        assert.match(relocated.message, /未应用的修改未写入|Unapplied changes were not written/i);
        assert.equal(relocated.status, 'stale');
        assert.equal(relocated.hasDrafts, true);
        assert.equal(relocated.canApply, false);
    });

    it('drops a normalized no-op field draft so it does not pin the manager session', () => {
        const document = fakeDocument(['*SET_NODE', '        42'.padEnd(80), ''.padEnd(80)]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SID');
        assert.equal(field.value, '42');
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            fieldDrafts: { [field.fieldId]: ' 42 ' },
            selectedFieldId: field.fieldId,
        });
        assert.deepEqual(model.fieldDrafts, {});
        assert.equal(model.managerCards[0].fields.find(candidate => candidate.fieldId === field.fieldId).draft, undefined);
        assert.equal(model.fieldChanges.length, 0);
        assert.equal(buildKeywordOptionsViewState(model).canApply, false);
    });

    it('enforces schema enum choices in the host staging path', () => {
        const document = fakeDocument(['*SET_NODE', ''.padEnd(80), ''.padEnd(80)]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SOLVER');
        assert.deepEqual(field.choices, ['MECH', 'CESE', 'ICFD']);
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            fieldDrafts: { [field.fieldId]: 'NOT_A_SOLVER' },
            selectedFieldId: field.fieldId,
        });
        assert.equal(model.fieldChanges.length, 0);
        assert.equal(buildKeywordOptionsViewState(model).canApply, false);
    });

    it('blocks a field apply when the document block changes after the manager snapshot', async () => {
        const document = fakeDocument(['*SET_NODE', ''.padEnd(80), ''.padEnd(80)]);
        const editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, { provisional: true });
        const field = base.managerCards[0].fields.find(candidate => candidate.name === 'SID');
        const model = buildKeywordOptionViewModel(editor, 0, {
            provisional: true,
            fieldDrafts: { [field.fieldId]: '42' },
            selectedFieldId: field.fieldId,
        });
        const originalLineAt = document.lineAt.bind(document);
        document.lineAt = index => ({ text: index === 1 ? 'external edit'.padEnd(80) : originalLineAt(index).text });
        const provider = { getModel: () => model, markStale(uri) { this.staleUri = uri; } };
        const originalApplyEdit = vscode.workspace.applyEdit;
        let called = false;
        vscode.workspace.applyEdit = async () => { called = true; return true; };
        try {
            assert.equal(await applyKeywordOptionViewModel(provider, editor), null);
            assert.equal(called, false);
            assert.equal(provider.staleUri, document.uri.fsPath);
        } finally {
            vscode.workspace.applyEdit = originalApplyEdit;
        }
    });

    it('uses the EXE form instead of the former manual WINFRITH suffix rule', () => {
        const ready = winfrithDocument();
        const base = buildKeywordOptionViewModel(editorFor(ready.document), ready.keywordLine, { provisional: true });
        assert.equal(base.dynamicCards, undefined);
        assert.equal(base.plan.status, 'ready');
        assert.equal(base.plan.replacementRecords.length, 7);
        assert.equal(buildKeywordOptionsViewState(base).canApply, true);
    });

    it('applies a catalog field edit without merging manual dynamic-card state', async () => {
        const fixture = winfrithDocument();
        const editor = editorFor(fixture.document);
        const base = buildKeywordOptionViewModel(editor, fixture.keywordLine, { provisional: true });
        assert.equal(base.dynamicCards, undefined);
        const mid = base.managerCards[0].fields.find(field => field.name === 'MID');
        assert.ok(mid?.editable);
        const model = buildKeywordOptionViewModel(editor, fixture.keywordLine, {
            provisional: true,
            dynamicCardsSelected: true,
            fieldDrafts: { [mid.fieldId]: '42' },
            selectedFieldId: mid.fieldId,
        });
        assert.equal(model.dynamicCards, undefined);
        assert.equal(model.plan.dynamicCardChanges, undefined);
        assert.equal(model.fieldChanges.length, 1);
        assert.equal(model.plan.replacementRecords.length, 7);

        const provider = { getModel: () => model, markStale(uri) { this.staleUri = uri; } };
        const originalApplyEdit = vscode.workspace.applyEdit;
        const originalEditor = vscode.window.activeTextEditor;
        let appliedEdit = null;
        vscode.window.activeTextEditor = editor;
        vscode.workspace.applyEdit = async edit => { appliedEdit = edit; return true; };
        try {
            const applied = await applyKeywordOptionViewModel(provider, editor);
            assert.ok(applied);
            assert.strictEqual(applied.edit, appliedEdit);
            assert.equal(appliedEdit.edits.length, 1, 'one WorkspaceEdit preserves one Undo unit');
            assert.equal(applied.plan.fieldChanges[0].after, '42');
        } finally {
            vscode.window.activeTextEditor = originalEditor;
            vscode.workspace.applyEdit = originalApplyEdit;
        }
    });

    it('ignores retired dynamic-card request state', () => {
        const fixture = winfrithDocument();
        const model = buildKeywordOptionViewModel(editorFor(fixture.document), fixture.keywordLine, {
            provisional: true,
            dynamicCardsSelected: true,
        });
        assert.equal(model.dynamicCards, undefined);
        assert.equal(model.dynamicCardsSelected, false);
        assert.equal(model.session.dynamicLayoutId, null);
        assert.equal(model.plan.status, 'ready');
    });

    it('opens CONTACT_AUTOMATIC_SINGLE_SURFACE_ID with pipe comments ($ and |) and resolves all 7 cards without blocking', () => {
        const userDocument = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '$       ID|                                                                 NAME|',
            '   8000001SingleSurface',
            '$     SSID|     MSID|     STYP|   MSTYPE|   SBOXID|   MBOXID|      SPR|     MPR|',
            '   8000001         2         0         2         0         0         0',
            '$       FS|       FD|       DC|       VC|      VDC|   PENCHK|       BT|       DT|',
            '        10        12        56      12.3       985       222        12        0.',
            '$      SFS|      SFM|      SST|      MST|     SFST|     SFMT|      FSF|      VSF|',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '$     SOFT|   SOFSCL|   LCIDAB|   MAXPAR|    SBOPT|    DEPTH|    BSORT|   FRCFRQ|',
            '         2       0.1               1.025        0.         2         0         1',
            '$   PENMAX|   THKOPT|   SHLTHK|    SNLOG|     ISYM|    I2D3D|   SLDTHK|   SLDSTF|',
            '        0.         0         0         0         0         0        0.         2',
            '$     IGAP|   IGNORE|   DPRFAC|   DTSTIF|         |         |   FLANGL|  CID_RCF|',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(userDocument), 0, {});
        assert.ok(model, 'model should be created');
        assert.notEqual(model.plan.status, 'blocked', `plan should not be blocked: ${model.plan.reason}`);
        assert.ok(['ready', 'no-change'].includes(model.plan.status));
        assert.equal(model.managerCards.length, 7, 'all 7 cards (ID + 3 base + 3 optional) should be resolved');

        // Check cards
        assert.equal(model.managerCards[0].fields[0].name, 'CID');
        assert.equal(model.managerCards[0].fields[1].name, 'TITLE');
        assert.equal(model.managerCards[1].fields[0].name, 'SURFA');
        const contactHelp = keywordManagerHelpState({ ...model,
            selectedFieldId: model.managerCards[1].fields[0].fieldId });
        assert.equal(contactHelp.schemaName, 'SURFA');
        assert.equal(contactHelp.schemaKeyword, 'CONTACT_AUTOMATIC_SINGLE_SURFACE');
        assert.equal(contactHelp.status, 'ready');
        const contactField = model.managerCards[1].fields[0];
        assert.equal(contactHelp.fieldId, contactField.fieldId);
        assert.deepEqual([contactField.line, contactField.position, contactField.width, contactField.value],
            [4, 0, 10, '8000001']);
        assert.equal(contactHelp.english, fieldData.CONTACT_AUTOMATIC_SINGLE_SURFACE.c[0][0].h);
        assert.ok(contactHelp.localized?.includes('从段集 ID'));

        assert.equal(model.managerCards[2].fields[0].name, 'FS');
        assert.equal(model.managerCards[3].fields[0].name, 'SFSA');
        assert.equal(model.managerCards[4].fields[0].name, 'SOFT');
        assert.equal(model.managerCards[5].fields[0].name, 'PENMAX');
        assert.equal(model.managerCards[6].fields[0].name, 'IGAP');

        // Check selectors
        const controls = model.controls || [];
        const optControl = controls.find(c => (c.choices || []).some(v => v.value === 'ABC'));
        assert.ok(optControl, 'A/ABCDEFG selector control should exist');
        assert.equal(optControl.value, 'ABC');

        const spellingControl = controls.find(c => (c.choices || []).some(v => v.value === 'ID'));
        assert.ok(spellingControl, 'ID/TITLE selector control should exist');
        assert.equal(spellingControl.value, 'ID');

        // All fields should be editable
        for (const card of model.managerCards) {
            for (const field of card.fields) {
                assert.ok(field.editable, `field ${field.name} on card ${card.cardIndex} should be editable`);
            }
        }
    });

    it('infers native Contact selectors for 7-line records with ZERO comments via domain structural precedence', () => {
        const zeroCommentsDoc = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '   8000001SingleSurface',
            '   8000001         2         0         2         0         0         0',
            '        10        12        56      12.3       985       222        12        0.',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '         2       0.1               1.025        0.         2         0         1',
            '        0.         0         0         0         0         0        0.         2',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(zeroCommentsDoc), 0, {});
        assert.ok(model);
        assert.notEqual(model.plan.status, 'blocked', `plan should not be blocked: ${model.plan.reason}`);
        assert.equal(model.managerCards.length, 7, 'all 7 cards should be inferred even without comments');
        assert.equal(model.managerCards[4].fields[0].name, 'SOFT');
        assert.equal(model.currentControlState['native-selector-143e5a2be'], 'ABC');
    });

    it('edits and applies fixed fields on 7-line Contact without destroying existing pipe comments', async () => {
        const userDocument = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '$       ID|                                                                 NAME|',
            '   8000001SingleSurface',
            '$     SSID|     MSID|     STYP|   MSTYPE|   SBOXID|   MBOXID|      SPR|     MPR|',
            '   8000001         2         0         2         0         0         0',
            '$       FS|       FD|       DC|       VC|      VDC|   PENCHK|       BT|       DT|',
            '        10        12        56      12.3       985       222        12        0.',
            '$      SFS|      SFM|      SST|      MST|     SFST|     SFMT|      FSF|      VSF|',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '$     SOFT|   SOFSCL|   LCIDAB|   MAXPAR|    SBOPT|    DEPTH|    BSORT|   FRCFRQ|',
            '         2       0.1               1.025        0.         2         0         1',
            '$   PENMAX|   THKOPT|   SHLTHK|    SNLOG|     ISYM|    I2D3D|   SLDTHK|   SLDSTF|',
            '        0.         0         0         0         0         0        0.         2',
            '$     IGAP|   IGNORE|   DPRFAC|   DTSTIF|         |         |   FLANGL|  CID_RCF|',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const editor = editorFor(userDocument);
        const base = buildKeywordOptionViewModel(editor, 0, {});
        const softField = base.managerCards[4].fields.find(f => f.name === 'SOFT');
        assert.ok(softField);

        const edited = buildKeywordOptionViewModel(editor, 0, {
            fieldDrafts: { [softField.fieldId]: '1' },
        });
        assert.equal(edited.plan.status, 'ready');
        assert.equal(edited.plan.commentChanges.length, 0, 'existing comments should be preserved intact');

        const replacement = edited.plan.replacementRecords.map(r => r.text);
        assert.equal(replacement.length, 7);
        assert.equal(replacement[4], '         1       0.1               1.025        0.         2         0         1');

        const provider = { getModel: () => edited, markStale() {} };
        const originalApplyEdit = vscode.workspace.applyEdit;
        const originalEditor = vscode.window.activeTextEditor;
        let appliedEdit = null;
        vscode.window.activeTextEditor = editor;
        vscode.workspace.applyEdit = async edit => { appliedEdit = edit; return true; };
        try {
            const applied = await applyKeywordOptionViewModel(provider, editor);
            assert.ok(applied);
            assert.strictEqual(applied.edit, appliedEdit);
        } finally {
            vscode.window.activeTextEditor = originalEditor;
            vscode.workspace.applyEdit = originalApplyEdit;
        }
    });

    it('reopens edited 7-line Contact document and verifies stable round-trip identification', () => {
        const modifiedDocument = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '$       ID|                                                                 NAME|',
            '   8000001SingleSurface',
            '$     SSID|     MSID|     STYP|   MSTYPE|   SBOXID|   MBOXID|      SPR|     MPR|',
            '   8000001         2         0         2         0         0         0',
            '$       FS|       FD|       DC|       VC|      VDC|   PENCHK|       BT|       DT|',
            '        10        12        56      12.3       985       222        12        0.',
            '$      SFS|      SFM|      SST|      MST|     SFST|     SFMT|      FSF|      VSF|',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '$     SOFT|   SOFSCL|   LCIDAB|   MAXPAR|    SBOPT|    DEPTH|    BSORT|   FRCFRQ|',
            '         1       0.1               1.025        0.         2         0         1',
            '$   PENMAX|   THKOPT|   SHLTHK|    SNLOG|     ISYM|    I2D3D|   SLDTHK|   SLDSTF|',
            '        0.         0         0         0         0         0        0.         2',
            '$     IGAP|   IGNORE|   DPRFAC|   DTSTIF|         |         |   FLANGL|  CID_RCF|',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(modifiedDocument), 0, {});
        assert.ok(model);
        assert.notEqual(model.plan.status, 'blocked');
        assert.equal(model.managerCards.length, 7);
        assert.equal(model.managerCards[4].fields.find(f => f.name === 'SOFT')?.value, '1');
        assert.equal(model.currentControlState['native-selector-143e5a2be'], 'ABC');
    });

    it('deterministically resolves full ladder of Contact optional cards (4, 5, 6, 7, 8, 11 lines) with ZERO comments', () => {
        const baseLines = [
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '   8000001SingleSurface',
            '   8000001         2         0         2         0         0         0',
            '        10        12        56      12.3       985       222        12        0.',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
        ];
        const optionalCards = [
            '         2       0.1               1.025        0.         2         0         1', // Card A (SOFT=2)
            '        0.         0         0         0         0         0        0.         2', // Card B (SLDSTF=2)
            '         2         1        0.        0.                            0.',          // Card C (IGAP=2)
            '         1        0.        0.        0.        0.         0         0         0', // Card D (Q2TRI=1)
            '         0         0         0         0        0.         0        0.         0', // Card E
            '         0         0         0        0.         0         0        0.        0.', // Card F
            '                  0.',                                                               // Card G (SHLOFF in col 10-20)
        ];

        const testCases = [
            { count: 4, expectedCards: 4, expectedSelector: '' },
            { count: 5, expectedCards: 5, expectedSelector: 'A' },
            { count: 6, expectedCards: 6, expectedSelector: 'AB' },
            { count: 7, expectedCards: 7, expectedSelector: 'ABC' },
            { count: 8, expectedCards: 8, expectedSelector: 'ABCD' },
            { count: 11, expectedCards: 11, expectedSelector: 'ABCDEFG' },
        ];

        for (const tc of testCases) {
            const extra = tc.count - 4;
            const lines = [...baseLines, ...optionalCards.slice(0, extra), '*END'];
            const doc = fakeDocument(lines);
            const model = buildKeywordOptionViewModel(editorFor(doc), 0, {});
            assert.ok(model, `model should be built for count=${tc.count}`);
            assert.notEqual(model.plan.status, 'blocked', `plan should not be blocked for count=${tc.count}`);
            assert.equal(model.managerCards.length, tc.expectedCards, `cards length mismatch for count=${tc.count}`);
            assert.equal(model.currentControlState['native-selector-143e5a2be'], tc.expectedSelector,
                `selector mismatch for count=${tc.count}`);
        }
    });

    it('remains 100% robust against adversarial / misleading comments and resolves purely by data geometry', () => {
        const adversarialDoc = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '$ MISLEADING COMMENT: MID RO E PR SIGY ETAN FAIL TDEL',
            '   8000001SingleSurface',
            '$ ANOTHER FAKE HEADER: K FRAD H0 LCH G1 BCID ALGO UNUSED',
            '   8000001         2         0         2         0         0         0',
            '$ WRONG ORDER HEADER: PENMAX THKOPT SHLTHK SNLOG ISYM I2D3D SLDTHK SLDSTF',
            '        10        12        56      12.3       985       222        12        0.',
            '$ RANDOM NOISE: 1234567890 !@#$%^&*()',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '$ HELLO WORLD: FOO BAR BAZ',
            '         2       0.1               1.025        0.         2         0         1',
            '$ WRONG COMMENT: FS FD DC VC VDC PENCHK BT DT',
            '        0.         0         0         0         0         0        0.         2',
            '$ COMPLETELY UNRELATED: A B C D E F G H',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(adversarialDoc), 0, {});
        assert.ok(model);
        assert.notEqual(model.plan.status, 'blocked');
        assert.equal(model.managerCards.length, 7, 'all 7 cards must be resolved despite adversarial comments');
        assert.equal(model.managerCards[4].fields[0].name, 'SOFT');
        assert.equal(model.currentControlState['native-selector-143e5a2be'], 'ABC');
        assert.equal(model.currentControlState['native-selector-143e5a495'], '', 'thermal must remain unselected');
    });

    it('isolates non-thermal keywords and refuses thermal false positives even with misleading thermal comments', () => {
        const fakeThermalDoc = fakeDocument([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE_ID',
            '   8000001SingleSurface',
            '   8000001         2         0         2         0         0         0',
            '        10        12        56      12.3       985       222        12        0.',
            '        1.        1.        0.        0.       0.9       0.9        0.        0.',
            '$#       k      frad        h0       lch        g1      bcid      algo',
            '         2       0.1               1.025        0.         2         0         1',
            '$#   lcfst     lcfdt   formula',
            '        0.         0         0         0         0         0        0.         2',
            '$#    soft    sofscl    lcidab    maxpar     sbopt     depth     bsort    frcfrq',
            '         2         1        0.        0.                            0.',
            '*END',
        ]);
        const model = buildKeywordOptionViewModel(editorFor(fakeThermalDoc), 0, {});
        assert.ok(model);
        assert.notEqual(model.plan.status, 'blocked');
        assert.equal(model.managerCards.length, 7);
        // Non-thermal keyword *CONTACT_AUTOMATIC_SINGLE_SURFACE_ID must NOT map to Thermal/T_Friction
        assert.equal(model.currentControlState['native-selector-143e5a2be'], 'ABC');
        assert.equal(model.currentControlState['native-selector-143e5a495'], '');
    });
};
