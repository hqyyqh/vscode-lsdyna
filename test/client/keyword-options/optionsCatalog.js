'use strict';

const {
    assert,
    fs,
    path,
    vscode,
    fieldData,
    nativeFormatFixtures,
    getCatalogInputFormCatalogV4,
    buildKeywordOptionViewModel,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    generateCommentLine,
    optionSwitchReplacement,
    prepareKeywordManagerInstances,
    fakeDocument,
    editorFor,
    fixedCard,
    longCard,
    barlatDocument,
    nativeMaterialDocument
} = require('./optionsFixtures');

module.exports = function registerCatalog() {

    it('retains the old GUI-expanded counterexamples as blocked inputs', () => {
        const invalid = [
            fakeDocument(['*MAT_001', '         1'.padEnd(80), ''.padEnd(80)]),
            nativeMaterialDocument('MAT_036', [1,2,3,4,5,6,7], {1:{MID:1},2:{M:1}}),
            nativeMaterialDocument('MAT_ANISOTROPIC_HYPERELASTIC', [1,2,7,12,13,14]),
        ];
        for (const document of invalid) {
            const model = buildKeywordOptionViewModel(editorFor(document), 0, {provisional:true});
            assert.equal(model.plan.status, 'blocked', document.lineAt(0).text);
            assert.equal(buildKeywordOptionsViewState(model).canApply, false);
        }
    });

    it('rejects a staged spelling that belongs to another keyword', async () => {
        const document = barlatDocument();
        const editor = editorFor(document);
        const model = buildKeywordOptionViewModel(editor, 0, { provisional: true, targetKeyword: '*KEYWORD' });
        assert.equal(model.plan.reason, 'lspp-input-form-target-spelling-unavailable');
        assert.equal(buildKeywordOptionsViewState(model).canApply, false);
        assert.equal(await applyKeywordOptionViewModel({ getModel: () => model, markStale() {} }, editor), null);
        assert.equal(document.lineAt(0).text, '*MAT_BARLAT_YLD2000');
    });

    for (const format of ['standard', 'long', 'i10', 'free']) {
        it(`preserves title and repeated native curve rows while editing ${format}`, () => {
            const lines = fs.readFileSync(nativeFormatFixtures[format], 'utf8').split(/\r?\n/);
            const line = lines.indexOf('*DEFINE_CURVE_TITLE');
            const document = fakeDocument(lines);
            const base = buildKeywordOptionViewModel(editorFor(document), line, { provisional: true });
            assert.notEqual(base.plan.status, 'blocked', base.plan.reason);
            assert.equal(base.managerCards[0].fields[0].value, 'format curve');
            const rows = base.managerCards.filter(card => card.occurrenceIndex);
            assert.deepEqual(rows.map(card => card.occurrenceIndex), [1, 2]);
            const ordinate = rows[1].fields.find(field => field.name === 'O1');
            const model = buildKeywordOptionViewModel(editorFor(document), line, {
                provisional: true, fieldDrafts: { [ordinate.fieldId]: '0.75' },
            });
            assert.equal(model.plan.status, 'ready');
            assert.equal(model.plan.replacementRecords.length, 4);
            assert.deepEqual(model.fieldChanges.map(change => [change.name, change.after]), [['O1', '0.75']]);
            assert.equal(model.plan.replacementRecords[0].text, 'format curve');
            assert.equal(model.plan.replacementRecords[2].text, base.block.records[2].text);
        });
    }

    it('resolves a multi-form keyword only from unique source-layout evidence', () => {
        const form = getCatalogInputFormCatalogV4().formForKeyword('*MAT_230');
        const rules = form.reference.formRuleIds.map(id => form.rules[id]);
        const elastic = rules.find(rule => rule.cards[0].fields.some(field => field.name === 'E'));
        const elasticRuleId = form.reference.formRuleIds.find(id => form.rules[id] === elastic);
        const card = elastic.cards[0].fields.map(field => ({
            n: field.name, t: field.type, p: field.position, w: field.width,
        }));
        const ambiguous = buildKeywordOptionViewModel(editorFor(fakeDocument([
            '*MAT_230', fixedCard(card, { MID: 1, RO: 1, E: 2, PR: 0.3 }), '*END',
        ])), 0, { provisional: true });
        assert.equal(ambiguous.plan.reason, 'lspp-input-form-source-layout-ambiguous');
        assert.equal(ambiguous.managerCards.length, 0);
        const ambiguousState = buildKeywordOptionsViewState(ambiguous);
        assert.equal(ambiguousState.status, 'error');
        assert.match(ambiguousState.message, /input-form-\d+.*Card/);
        assert.ok(Array.isArray(ambiguousState.formCandidates));
        assert.ok(ambiguousState.formCandidates.length > 0);
        assert.equal(ambiguousState.selectedFormRuleId, null);

        const selected = buildKeywordOptionViewModel(editorFor(fakeDocument([
            '*MAT_230', fixedCard(card, { MID: 1, RO: 1, E: 2, PR: 0.3 }), '*END',
        ])), 0, { provisional: true, selectedFormRuleId: elasticRuleId });
        assert.equal(selected.plan.status, 'blocked');
        assert.equal(selected.managerCards.length, 0);
        assert.equal(buildKeywordOptionsViewState(selected).canApply, false);

        const header = generateCommentLine(card, 'dollar-hash-fixed', 'upper');
        const resolved = buildKeywordOptionViewModel(editorFor(fakeDocument([
            '*MAT_230', header, fixedCard(card, { MID: 1, RO: 1, E: 2, PR: 0.3 }), '*END',
        ])), 0, { provisional: true });
        assert.equal(resolved.plan.reason, 'lspp-input-form-source-layout-ambiguous');
        assert.equal(resolved.managerCards.length, 0);
    });

    it('recomputes LS-PrePost Barlat cards from FIT, A, and HARD drafts', async () => {
        const document = barlatDocument();
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.deepEqual(base.managerCards.map(card => card.cardIndex), [1, 2, 4, 7, 8, 9]);
        const fit = base.managerCards[0].fields.find(field => field.name === 'FIT');
        const alpha = base.managerCards.find(card => card.cardIndex === 4).fields[0];
        assert.ok(fit.editable);

        const fitted = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            selectedFieldId: alpha.fieldId,
            fieldDrafts: { [fit.fieldId]: '1.0' },
        });
        assert.deepEqual(fitted.managerCards.map(card => card.cardIndex), [1, 2, 5, 6, 7, 8, 9]);
        assert.equal(fitted.selectedFieldId, fitted.managerCards[0].fields[0].fieldId);
        assert.equal(fitted.plan.status, 'ready');
        assert.equal(fitted.plan.replacementRecords.length, 7);
        const sig00 = fitted.managerCards.find(card => card.cardIndex === 5).fields.find(field => field.name === 'SIG00');
        const withNewField = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            fieldDrafts: { [fit.fieldId]: '1.0', [sig00.fieldId]: '123' },
        });
        assert.equal(withNewField.managerCards.find(card => card.cardIndex === 5)
            .fields.find(field => field.name === 'SIG00').draft, '123');
        assert.ok(withNewField.fieldChanges.some(change => change.name === 'SIG00' && change.after === '123'));

        const hard = base.managerCards[1].fields.find(field => field.name === 'HARD');
        const hardened = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            fieldDrafts: { [hard.fieldId]: '3.0' },
        });
        assert.deepEqual(hardened.managerCards.map(card => card.cardIndex), [1, 2, 4, 10, 11, 12, 7, 8, 9]);

        const aField = base.managerCards[1].fields.find(field => field.name === 'A');
        const negativeA = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            fieldDrafts: { [aField.fieldId]: '-1' },
        });
        assert.deepEqual(negativeA.managerCards.map(card => card.cardIndex), [1, 2, 3, 4, 7, 8, 9]);

        const provider = { getModel: () => withNewField, markStale(uri) { this.staleUri = uri; } };
        const originalApplyEdit = vscode.workspace.applyEdit;
        const originalEditor = vscode.window.activeTextEditor;
        let edit;
        vscode.window.activeTextEditor = editorFor(document);
        vscode.workspace.applyEdit = async value => { edit = value; return true; };
        try {
            assert.ok(await applyKeywordOptionViewModel(provider, vscode.window.activeTextEditor));
            const lines = edit.edits[0].text.split(/\r?\n/);
            assert.equal(lines.length, 9, edit.edits[0].text);
            assert.equal(lines[3].slice(0, 10).trim(), '123');
        } finally {
            vscode.workspace.applyEdit = originalApplyEdit;
            vscode.window.activeTextEditor = originalEditor;
        }
    });

    it('uses physical controller identities and native defaults for hidden cards', () => {
        // Fixed manual: ISO=-3 requires its K1/K2 card; ANISO/ACTIVE are absent.
        const visible = [1, 2, 6];
        const row = values => values.map(value => String(value).padStart(10)).join('');
        const document = fakeDocument(['*MAT_ANISOTROPIC_HYPERELASTIC', row([1,1,0]), row(['ISO',-3,0,0.49]), row([1,1]), '*END']);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.deepEqual(base.managerCards.map(card => card.cardIndex), visible);
        assert.equal(base.managerCards.some(card => card.fields.some(field => field.name === 'FTYPE')), false);
        assert.notEqual(base.plan.status, 'blocked');
    });

    it('uses native material predicates beyond Barlat and resolves controllers after hidden cards', () => {
        const fabricDocument = nativeMaterialDocument('MAT_FABRIC', [1, 2, 3, 4, 5], {
            1: { MID: 1 }, 3: { FORM: 0, FVOPT: 0 },
        });
        const fabric = buildKeywordOptionViewModel(editorFor(fabricDocument), 0, { provisional: true });
        assert.deepEqual(fabric.managerCards.map(card => card.cardIndex), [1, 2, 3, 4, 5]);
        const form = fabric.managerCards[2].fields.find(field => field.name === 'FORM');
        const fvopt = fabric.managerCards[2].fields.find(field => field.name === 'FVOPT');
        const fabricChanged = buildKeywordOptionViewModel(editorFor(fabricDocument), 0, {
            provisional: true,
            fieldDrafts: { [form.fieldId]: '14', [fvopt.fieldId]: '-1' },
        });
        assert.deepEqual(fabricChanged.managerCards.map(card => card.cardIndex), [1, 2, 3, 8, 4, 5, 6]);

        const phaseDocument = nativeMaterialDocument('MAT_GENERALIZED_PHASE_CHANGE', [1, 2, 4, 5, 6, 8], {
            1: { MID: 1, N: 8 }, 2: { TASTRT: 0, TEND: 0 }, 6: { NUSHIS: 0 },
        });
        const phase = buildKeywordOptionViewModel(editorFor(phaseDocument), 0, { provisional: true });
        assert.deepEqual(phase.managerCards.map(card => card.cardIndex), [1, 2, 4, 5, 6, 8]);
        const tastrt = phase.managerCards[1].fields.find(field => field.name === 'TASTRT');
        const nushis = phase.managerCards.find(card => card.cardIndex === 6).fields.find(field => field.name === 'NUSHIS');
        const phaseChanged = buildKeywordOptionViewModel(editorFor(phaseDocument), 0, {
            provisional: true,
            fieldDrafts: { [tastrt.fieldId]: '100', [nushis.fieldId]: '1' },
        });
        assert.deepEqual(phaseChanged.managerCards.map(card => card.cardIndex), [1, 2, 3, 4, 5, 6, 7, 8]);

        const compositeBase = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        const compositeDocument = nativeMaterialDocument(
            'MAT_COMPOSITE_TABULATED_PLASTICITY_DAMAGE', compositeBase, {
                1: { MID: 1 }, 2: { VEVP: 0 }, 8: { FTYPE: 0 },
            });
        const composite = buildKeywordOptionViewModel(editorFor(compositeDocument), 0, { provisional: true });
        assert.deepEqual(composite.managerCards.map(card => card.cardIndex), compositeBase);
        const vevp = composite.managerCards[1].fields.find(field => field.name === 'VEVP');
        const ftype = composite.managerCards[7].fields.find(field => field.name === 'FTYPE');
        const compositeChanged = buildKeywordOptionViewModel(editorFor(compositeDocument), 0, {
            provisional: true, fieldDrafts: { [vevp.fieldId]: '1', [ftype.fieldId]: '2' },
        });
        assert.deepEqual(compositeChanged.managerCards.map(card => card.cardIndex),
            [1, 2, 3, 4, 5, 6, 7, 14, 15, 10, 11]);
        assert.equal(compositeChanged.managerCards[7].fields[0].name, 'FTYPE');
    });

    it('creates missing records for an empty catalog-backed form', () => {
        const model = buildKeywordOptionViewModel(editorFor(fakeDocument(['*DEFINE_CURVE'])), 0, {
            provisional: true,
        });
        const state = buildKeywordOptionsViewState(model);
        assert.equal(state.status, 'ready');
        assert.equal(state.mode, 'fields');
        assert.equal(model.managerCards.length, 1);
        assert.equal(model.controls.find(control => control.controlId === 'optional-cards').value, '');
        assert.ok(model.managerCards.every(card => card.editable));
        assert.equal(state.canApply, true);
        assert.equal(state.editLevel, 'editable');
        assert.equal(state.capabilities.find(claim =>
            claim.capabilityId === 'fixed-field-edit').availability, 'available');
    });

    it('expands independently verified native curve point records', () => {
        const cards = fieldData.DEFINE_CURVE.c;
        const document = fakeDocument([
            '*DEFINE_CURVE',
            fixedCard(cards[0], { LCID: 3, SIDR: 0, SFA: 1, SFO: 1, DATTYP: 0, LCINT: 0 }),
            fixedCard(cards[1], { A1: 0, O1: 215 }),
            fixedCard(cards[1], { A1: 1, O1: 216 }),
            fixedCard(cards[1], { A1: 2, O1: 217 }),
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const state = buildKeywordOptionsViewState(model);

        assert.deepEqual(state.targets, [{ targetKeyword: '*DEFINE_CURVE', selected: true }]);
        assert.deepEqual(model.managerCards.map(card => [card.cardIndex, card.occurrenceIndex]), [
            [1, undefined], [2, 1], [2, 2], [2, 3],
        ]);
        assert.ok(model.managerCards.every(card => card.editable));
        assert.notEqual(state.status, 'error');
        assert.equal(state.capabilities.find(claim =>
            claim.capabilityId === 'repeat-card-edit').availability, 'available');

        const ordinate = model.managerCards[2].fields.find(field => field.name === 'O1');
        const staged = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            fieldDrafts: { [ordinate.fieldId]: '999' },
        });
        assert.equal(staged.plan.status, 'ready');
        assert.deepEqual(staged.fieldChanges.map(change => [change.name, change.before, change.after]), [
            ['O1', '216', '999'],
        ]);
        const replacement = optionSwitchReplacement(document, staged, {
            plan: staged.plan,
            block: { blockEnd: document.lineCount, trailingComments: [] },
        });
        const replacementLines = replacement.text.split(/\r?\n/);
        assert.equal(replacementLines[2], document.lineAt(2).text);
        assert.equal(replacementLines[3].slice(20, 40).trim(), '999');
        assert.equal(replacementLines[4], document.lineAt(4).text);
    });

    it('edits long, I10 and comma/free records through the same catalog writer', () => {
        const cards = fieldData.DEFINE_CURVE.c;
        const fixtures = [
            fakeDocument(['*DEFINE_CURVE+', longCard(cards[0], { LCID: 3 }),
                longCard(cards[1], { A1: 0, O1: 215 }), '*END']),
            fakeDocument(['*KEYWORD I10=Y', '*DEFINE_CURVE', fixedCard(cards[0], { LCID: 3 }),
                fixedCard(cards[1], { A1: 0, O1: 215 }), '*END']),
            fakeDocument(['*DEFINE_CURVE', '3,0,1,1,0,0,0,0', '0, 215', '*END']),
        ];
        for (const document of fixtures) {
            const keywordLine = document.lineAt(0).text.startsWith('*KEYWORD') ? 1 : 0;
            const model = buildKeywordOptionViewModel(editorFor(document), keywordLine, { provisional: true });
            const ordinate = model.managerCards.find(card => card.cardIndex === 2)
                .fields.find(field => field.name === 'O1');
            assert.ok(ordinate.editable, ordinate.reason);
            const staged = buildKeywordOptionViewModel(editorFor(document), keywordLine, {
                provisional: true, fieldDrafts: { [ordinate.fieldId]: '999.5' },
            });
            assert.equal(staged.plan.status, 'ready', staged.plan.reason);
            assert.ok(staged.fieldChanges.some(change => change.after === '999.5'));
            const line = staged.plan.replacementRecords[1].text;
            assert.ok(line.includes('999.5'));
            if (document.lineAt(keywordLine + 2).text.includes(',')) assert.ok(line.includes(','));
        }
    });

    it('edits schema-backed fixed fields even when the keyword has no switchable spelling', () => {
        const include = fieldData.INCLUDE_TRANSFORM.c;
        const document = fakeDocument([
            '*INCLUDE_TRANSFORM',
            'test2/wall2.key',
            fixedCard(include[1], {
                IDNOFF: 10000000, IDEOFF: 10000000, IDPOFF: 10000000, IDMOFF: 10000000,
                IDSOFF: 10000000, IDFOFF: 10000000, IDDOFF: 10000000,
            }),
            fixedCard(include[2], { IDROFF: 10000000 }),
            fixedCard(include[3]),
            fixedCard(include[4], { TRANID: 1000001 }),
        ]);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        assert.equal(base.grammar, null);
        assert.equal(base.managerCards.length, 5);
        assert.ok(base.managerCards.every(card => card.editable));
        const baseState = buildKeywordOptionsViewState(base);
        assert.equal(baseState.status, 'configuring');
        assert.equal(baseState.mode, 'fields');
        const fields = base.managerCards.flatMap(card => card.fields);
        assert.equal(fields.find(field => field.name === 'FILENAME').value, 'test2/wall2.key');
        assert.equal(fields.find(field => field.name === 'IDNOFF').value, '10000000');
        assert.equal(fields.find(field => field.name === 'TRANID').value, '1000001');

        const idnoff = fields.find(field => field.name === 'IDNOFF');
        const staged = buildKeywordOptionViewModel(editorFor(document), 0, {
            provisional: true,
            selectedFieldId: idnoff.fieldId,
            fieldDrafts: { [idnoff.fieldId]: '42' },
        });
        assert.equal(staged.plan.status, 'ready');
        const stagedState = buildKeywordOptionsViewState(staged);
        assert.equal(stagedState.preview.changedFields, 1);
        assert.equal(stagedState.preview.reviewLevel, 'field');
        assert.deepEqual(staged.fieldChanges.map(change => [change.name, change.before, change.after]), [
            ['IDNOFF', '10000000', '42'],
        ]);
        assert.equal(staged.help.status, 'ready');
        assert.match(staged.help.english, /Offset to node ID/i);
    });

    it('applies the no-options fixed-field path globally instead of special-casing INCLUDE_TRANSFORM', () => {
        const cards = fieldData.ALE_FSI_LOAD_TO_NODE.c;
        const document = fakeDocument([
            '*ALE_FSI_LOAD_TO_NODE',
            fixedCard(cards[0], { DT: 0.25, NSID: 12, IOPT: 1 }),
            fixedCard(cards[1], { PATH: 'output/db' }),
        ]);
        const model = buildKeywordOptionViewModel(editorFor(document), 0, { provisional: true });
        const state = buildKeywordOptionsViewState(model);
        const fields = model.managerCards.flatMap(card => card.fields);
        assert.ok(model.managerCards.every(card => card.editable));
        assert.equal(state.status, 'configuring');
        assert.equal(state.mode, 'fields');
        assert.equal(fields.find(field => field.name === 'NSID').value, '12');
        assert.equal(fields.find(field => field.name === 'PATH').value, 'output/db');
        assert.deepEqual(fields.find(field => field.name === 'IOPT').choices, ['0', '1', '2', '3', '4']);
    });

    it('bounds large repeat blocks and reports an unavailable directory without a current BlockIndex', async () => {
        const lineCount = 1_000_002;
        const makeDocument = () => {
            let reads = 0;
            const document = fakeDocument(['*NODE']);
            document.lineCount = lineCount;
            document.lineAt = index => {
                reads++;
                return { text: index === 0 ? '*NODE' : index === lineCount - 1 ? '*END' : '1 0 0 0' };
            };
            return { document, reads: () => reads };
        };

        const indexed = makeDocument();
        const block = { keyword: 'NODE', startLine: 0, endLine: lineCount - 2, dataLineCount: lineCount - 2 };
        const blockIndex = {
            lineCount,
            findBlockAtLine: () => block,
            getOccurrences: () => [block],
        };
        const indexedModel = buildKeywordOptionViewModel(editorFor(indexed.document), 0, {
            provisional: true,
            blockIndex,
        });
        assert.equal(indexedModel.managerCards.length, 0);
        assert.notEqual(indexedModel.editLevel, 'editable');
        assert.ok(indexed.reads() < 20, `ready index should keep reads constant, got ${indexed.reads()}`);

        for (const missingIndex of [null, {
            lineCount: lineCount - 1,
            getOccurrences() { throw Error('Do not use a stale index'); },
        }]) {
            const fallback = makeDocument();
            const fallbackModel = buildKeywordOptionViewModel(editorFor(fallback.document), 0, {
                provisional: true, blockIndex: missingIndex, deferInstances: true,
            });
            assert.equal(fallbackModel.managerCards.length, 0);
            assert.notEqual(fallbackModel.editLevel, 'editable');
            assert.equal(fallbackModel.directoryStatus, 'error');
            assert.equal(fallbackModel.selectedInstanceId, null);
            assert.deepEqual(fallbackModel.managerInstances, [], 'do not invent a single-item directory');
            assert.equal(await prepareKeywordManagerInstances(fallback.document, missingIndex), false);
            const state = buildKeywordOptionsViewState(fallbackModel);
            assert.equal(state.directoryStatus, 'error');
            assert.ok(state.labels.selectorError && state.labels.selectorReload);
            assert.ok(fallback.reads() < 300, `fallback should stop at its record budget, got ${fallback.reads()}`);
        }
    });

    it('keeps a header-only joint free of invented fields and option dimensions', () => {
        const model = buildKeywordOptionViewModel(
            editorFor(fakeDocument(['*CONSTRAINED_JOINT_REVOLUTE'])), 0, { provisional: true });
        const state = buildKeywordOptionsViewState(model);
        assert.equal(state.mode, 'none');
        assert.deepEqual(model.managerCards, []);
        assert.deepEqual(state.dimensions, []);
        assert.deepEqual(state.targets, [{
            targetKeyword: '*CONSTRAINED_JOINT_REVOLUTE', selected: true,
        }]);
    });

    it('does not merge distinct EXE forms into a searchable alias family', async () => {
        const document = fakeDocument(['*AIRBAG_FLUID_AND_GAS', '1,2,3,4,5,6,7,8', '9,10,11,12,13,14,15', '*END']);
        const populated = buildKeywordOptionViewModel(editorFor(document), 0, {});
        const fields = buildKeywordOptionsViewState(populated);
        assert.equal(fields.dimensions.length, 0);
        assert.deepEqual(fields.targets, [{ targetKeyword: '*AIRBAG_FLUID_AND_GAS', selected: true }]);
        assert.equal(populated.plan.status, 'blocked');
        assert.equal(populated.plan.reason, 'native-file-write-unverified');
        assert.deepEqual(populated.plan.replacementRecords, []);
        assert.deepEqual(populated.managerCards.map(card => card.fields[0].name), ['XWINI', 'GDIR']);
        assert.ok(populated.managerCards.every(card => card.fields.every(field => !field.editable)));
        assert.equal(fields.mode, 'fields');
        assert.equal(fields.canApply, false);
        const empty = fakeDocument(['*AIRBAG_FLUID_AND_GAS']);
        const model = buildKeywordOptionViewModel(editorFor(empty), 0, {
            provisional: true,
        });
        const state = buildKeywordOptionsViewState(model);
        assert.equal(state.mode, 'none');
        assert.equal(state.dimensions.length, 0);
        assert.deepEqual(state.targets, [{ targetKeyword: '*AIRBAG_FLUID_AND_GAS', selected: true }]);
        assert.deepEqual(model.managerCards, []);
        assert.equal(state.canApply, false);
        const originalApply = vscode.workspace.applyEdit;
        let writes = 0;
        vscode.workspace.applyEdit = async () => { writes++; return true; };
        try {
            for (const [view, source] of [[populated, document], [model, empty]]) {
                assert.equal(await applyKeywordOptionViewModel({ getModel: () => view, markStale() {} }, editorFor(source)), null);
            }
            assert.equal(writes, 0);
        } finally { vscode.workspace.applyEdit = originalApply; }
        assert.equal(document.getText(), '*AIRBAG_FLUID_AND_GAS\n1,2,3,4,5,6,7,8\n9,10,11,12,13,14,15\n*END');
        assert.equal(empty.getText(), '*AIRBAG_FLUID_AND_GAS');
    });
};
