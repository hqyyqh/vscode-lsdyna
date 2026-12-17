'use strict';

const {
    assert,
    vscode,
    getCatalogInputFormCatalogV4,
    buildKeywordOptionViewModel,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    keywordManagerHelpState,
    keywordManagerEditField,
    fakeDocument,
    editorFor
} = require('./optionsFixtures');

describe('native field states with unchanged spelling selectors', () => {
    it('keeps each file spelling and M branch instead of substituting the GUI NLP form', () => {
        for (const [keyword, pool, fieldName] of [['MAT_036',"record:e33060cfb3db352b1c00e0fe:19676e89920f625312d39e04",'HTA'],
            ['MAT_3-PARAMETER_BARLAT_NLP',"record:e33060cfb3db352b1c00e0fe:ffa1f10215793311c1e4833f",'NLP']]) {
        const form = getCatalogInputFormCatalogV4().formForKeyword(keyword);
        const native = form.reference.formRuleIds.map(id => form.rules[id])
            .find(rule => rule.cardSetId === pool);
        const rows = native.cards.flatMap((card, index) => [
            '$#' + card.fields.map((field, i) => field.name.toLowerCase().padStart(i ? 10 : 8)).join(''),
            (index === 0 ? '         1' : index === 1 ? '        -1' : '').padEnd(80),
        ]);
        const document = fakeDocument(['*' + keyword, ...rows, '*END']);
        const base = buildKeywordOptionViewModel(editorFor(document), 0, {});
        const controller = base.managerCards.flatMap(card => card.fields).find(field => field.name === 'M');
        const changed = buildKeywordOptionViewModel(editorFor(document), 0, {
            fieldDrafts: { [controller.fieldId]: '2' },
        });
        assert.equal(changed.plan.status, 'ready');
        assert.equal(changed.helpContext.nativeForm.cardSetId, pool);
        assert.equal(changed.helpContext.branchEvidence, 'native-file-reader');
        assert.deepEqual(changed.targetLayout.records.map(record => record.lsppCardIndex), [1, 2, 4, 5, 6, 7]);
        const nlp = changed.managerCards.flatMap(card => card.fields).find(field => field.name === fieldName);
        assert.ok(nlp);
        assert.equal(keywordManagerHelpState({ ...changed, selectedFieldId: nlp.fieldId }).schemaName, fieldName);
        const reset = buildKeywordOptionViewModel(editorFor(document), 0, {});
        assert.equal(reset.managerCards.length, 7);
        const title = base.controls.find(control => control.choices.some(choice => choice.value === 'TITLE'));
        const combined = buildKeywordOptionViewModel(editorFor(document), 0, {
            fieldDrafts: { [controller.fieldId]: '2' }, draftControlState: { [title.controlId]: 'TITLE' },
        });
        assert.equal(combined.plan.status, 'ready');
        assert.deepEqual(combined.targetLayout.records.map(record => record.lsppCardIndex), [0, 1, 2, 4, 5, 6, 7]);
        const combinedNlp = combined.managerCards.flatMap(card => card.fields).find(field => field.name === fieldName);
        assert.equal(keywordManagerHelpState({ ...combined, selectedFieldId: combinedNlp.fieldId }).schemaName, fieldName);
        const saved = fakeDocument([combined.targetKeyword,
            ...combined.plan.replacementRecords.flatMap(record => [...record.comments, record.text]), '*END']);
        const reopened = buildKeywordOptionViewModel(editorFor(saved), 0, {});
        assert.equal(reopened.plan.status, 'no-change', reopened.plan.reason);
        assert.deepEqual(reopened.targetLayout.records.map(record => record.lsppCardIndex), [0, 1, 2, 4, 5, 6, 7]);
        const reopenedM = reopened.managerCards.flatMap(card => card.fields).find(field => field.name === 'M');
        assert.equal(reopenedM.value, '2');
        const reopenedTitle = reopened.controls.find(control => control.choices.some(choice => choice.value === 'TITLE'));
        assert.equal(reopenedTitle.value, 'TITLE');
        const reverse = buildKeywordOptionViewModel(editorFor(saved), 0, {
            fieldDrafts: { [reopenedM.fieldId]: '-1' }, draftControlState: { [reopenedTitle.controlId]: '' },
        });
        assert.equal(reverse.plan.status, 'ready', reverse.plan.reason);
        assert.deepEqual(reverse.targetLayout.records.map(record => record.lsppCardIndex), [1, 2, 3, 4, 5, 6, 7]);
        assert.equal(document.getText(), ['*' + keyword, ...rows, '*END'].join('\n'));
        }
    });
});

describe("keyword catalog native ALE TRIM record selection", () => {
    const handoff = require("../../fixtures/public-behavior/trim-record-selection.json");
    const nativeCases = handoff.recordSelection.cases.filter(item =>
        !['SLDSET', 'SHLSET', 'BEAMSET'].includes(item.value));
    let catalog, original, sourceDrift;
    beforeEach(() => { sourceDrift = false; });
    before(() => {
        catalog = getCatalogInputFormCatalogV4();
        original = catalog.formForKeyword;
        catalog.formForKeyword = function(keyword) {
            const form = original.call(this, keyword);
            if (String(keyword).replace(/^\*/, '') !== handoff.keyword || !form || !sourceDrift) return form;
            const copy = structuredClone(form);
            for (const id of copy.reference.formRuleIds) {
                const rule = copy.rules[id];
                rule.catalogSource.datasetSha256 = '0'.repeat(64);
            }
            return copy;
        };
    });
    after(() => { catalog.formForKeyword = original; });
    const source = rows => fakeDocument([`*${handoff.keyword}`, ...rows, '*END']);
    const modelFor = (document, options = {}) => buildKeywordOptionViewModel(editorFor(document), 0, options);
    function change(document, model, row, index, value) {
        const staged = keywordManagerEditField(model, model.managerCards[row].fields[index].fieldId, value);
        assert.ok(staged);
        const next = modelFor(document, { ...staged, selectedFieldId: model.managerCards[row].fields[index].fieldId });
        assert.notEqual(next.plan.status, 'blocked', next.plan.reason);
        return next;
    }
    it('projects every supported file option independently in a mixed source and uses native help', () => {
        const rows = nativeCases.map((item, i) => `${i+1},${item.value},,,${101+i},${201+i},${301+i},${401+i}`);
        const document = source(rows), model = modelFor(document);
        assert.notEqual(model.plan.status, 'blocked', model.plan.reason);
        assert.equal(model.managerCards.length, rows.length);
        for (const [i, item] of nativeCases.entries()) {
            const expected = handoff.cards.find(card => card.cardIndex === item.cardIndex);
            const card = model.managerCards[i];
            assert.deepEqual(card.fields.map(field => field.name), expected.fields.map((field, index) =>
                index === 3 && item.cardIndex > 1 ? 'OUT/IN' : field.name));
            assert.equal(card.fields[1].value, item.value);
            assert.equal(card.fields[4].value, String(101+i));
            const help = keywordManagerHelpState({ ...model, selectedFieldId: card.fields[4].fieldId });
            assert.equal(help.english, expected.fields[4].help.trim(), JSON.stringify({ i, help, cardIndex: card.cardIndex, field: card.fields[4], record: model.targetLayout.records[i] }));
        }
        assert.equal(new Set(model.managerCards.flatMap(card => card.fields.map(field => field.fieldId))).size, rows.length*8);
        assert.equal(document.getText(), [`*${handoff.keyword}`, ...rows, '*END'].join('\n'));
    });
    it('rejects A → B migration without losing tail drafts, restores A, resets and reopens a supported edit', async () => {
        const document = source(['1,PARTSET,,,101,201,301,401', '2,SEGSET,,,102,202,302,402']);
        const base = modelFor(document);
        const before = document.getText(), edited = change(document, base, 0, 4, '42');
        const psidId = base.managerCards[0].fields[4].fieldId;
        const sphereDraft = keywordManagerEditField(edited, base.managerCards[0].fields[1].fieldId, 'SPHERE');
        const sphere = modelFor(document, sphereDraft);
        assert.equal(sphere.plan.status, 'blocked');
        assert.equal(sphere.plan.reason, 'lspp-input-form-field-draft-invalid');
        assert.deepEqual(sphere.plan.replacementRecords, []);
        assert.equal(sphere.fieldDrafts[psidId], '42');
        assert.equal(buildKeywordOptionsViewState(sphere).canApply, false);
        assert.equal(buildKeywordOptionsViewState(sphere).preview, null);
        const originalApply = vscode.workspace.applyEdit;
        let writes = 0;
        vscode.workspace.applyEdit = async () => { writes++; return true; };
        try {
            assert.equal(await applyKeywordOptionViewModel({ getModel: () => sphere, markStale() {} }, editorFor(document)), null);
            assert.equal(writes, 0);
        } finally { vscode.workspace.applyEdit = originalApply; }
        const back = change(document, sphere, 0, 1, 'PARTSET');
        assert.equal(back.fieldDrafts[psidId], '42');
        assert.deepEqual(back.managerCards[0].fields.slice(4).map(field => field.value), ['101', '201', '301', '401']);
        assert.equal(back.managerCards[0].fields[4].draft, '42');
        assert.equal(back.plan.replacementRecords[0].text, '1,PARTSET,,,42,201,301,401');
        assert.equal(back.plan.replacementRecords[1].text, document.lineAt(2).text);
        const reset = modelFor(document);
        assert.deepEqual(reset.fieldDrafts, {});
        assert.deepEqual(reset.managerCards[0].fields.slice(4).map(field => field.value), ['101', '201', '301', '401']);
        const reopened = modelFor(source(back.plan.replacementRecords.map(record => record.text)));
        assert.equal(reopened.managerCards[0].fields[4].name, 'PSID');
        assert.equal(reopened.managerCards[0].fields[4].value, '42');
        assert.deepEqual(reopened.managerCards[0].fields.slice(5).map(field => field.value), ['201', '301', '401']);
        assert.deepEqual(reopened.managerCards[1].fields.slice(4).map(field => field.value), ['102', '202', '302', '402']);
        assert.equal(document.getText(), before);
    });
    it('preserves values for native choices sharing a card and accepts extracted case-insensitive matching', () => {
        const document = source(['2,SEGSET,,,102,202,302,402']);
        const next = change(document, modelFor(document), 0, 1, 'segset');
        assert.deepEqual(next.managerCards[0].fields.slice(4).map(field => field.value), ['102', '202', '302', '402']);
        assert.equal(Object.keys(next.fieldDrafts).length, 1);
    });
    it('rejects unknown and GUI-only choices during preparation without inventing a branch', async () => {
        const document = source(['1,PARTSET,,,101']);
        const base = modelFor(document);
        const before = document.getText(), optionId = base.managerCards[0].fields[1].fieldId;
        const originalApply = vscode.workspace.applyEdit;
        let writes = 0;
        vscode.workspace.applyEdit = async () => { writes++; return true; };
        try {
            for (const value of ['UNKNOWN', 'SLDSET', 'SHLSET', 'BEAMSET']) {
                const staged = keywordManagerEditField(base, optionId, value);
                assert.equal(staged.fieldDrafts[optionId], value);
                const draft = modelFor(document, staged);
                assert.equal(draft.plan.status, 'blocked');
                assert.equal(draft.plan.reason, 'lspp-input-form-field-draft-invalid');
                assert.deepEqual(draft.plan.replacementRecords, []);
                assert.equal(buildKeywordOptionsViewState(draft).canApply, false);
                assert.equal(buildKeywordOptionsViewState(draft).preview, null);
                assert.equal(await applyKeywordOptionViewModel({ getModel: () => draft, markStale() {} }, editorFor(document)), null);
                const unreadable = modelFor(source([`1,${value},,,101`]));
                assert.equal(unreadable.plan.status, 'blocked');
                assert.equal(unreadable.plan.reason, 'lspp-input-form-source-layout-unresolved');
                assert.deepEqual(unreadable.plan.replacementRecords, []);
                assert.deepEqual(unreadable.managerCards, []);
            }
            assert.equal(writes, 0);
        } finally { vscode.workspace.applyEdit = originalApply; }
        assert.equal(document.getText(), before);
    });
    it('rejects source identity drift even when the static spelling layout fits', () => {
        sourceDrift = true;
        const rows = nativeCases.map((item, i) => `${i+1},${item.value}`);
        const model = modelFor(source(rows));
        assert.equal(model.plan.status, 'blocked');
        assert.deepEqual(model.plan.replacementRecords, []);
    });
    it('shows no fabricated cards or help for an empty block', () => {
        const model = modelFor(source([]));
        assert.deepEqual(model.managerCards, []);
        assert.equal(model.help.status, 'none');
    });
    it('reads same-position help from each actual source branch and keeps missing native descriptions empty', () => {
        const document = source(['1,PARTSET,,,101']);
        const base = modelFor(document), id = base.managerCards[0].fields[4].fieldId;
        const before = keywordManagerHelpState({ ...base, selectedFieldId: id });
        const sphere = modelFor(source(['1,SPHERE,,,101']));
        const after = keywordManagerHelpState({ ...sphere, selectedFieldId: id });
        assert.equal(after.schemaName, 'NID');
        assert.notEqual(after.contextKey, before.contextKey);
        const absent = keywordManagerHelpState({ ...sphere, selectedFieldId: sphere.managerCards[0].fields[6].fieldId });
        assert.equal(absent.english, undefined);
        assert.equal(absent.reason, 'description-missing');
    });
    it('preserves native exported comments and all other records when editing a mixed file', () => {
        const exported = handoff.deck.trimEnd().split(/\r?\n/);
        const lines = exported.filter((text, index) => !/,(SLDSET|SHLSET|BEAMSET),/.test(text) &&
            !(text.startsWith('$') && /,(SLDSET|SHLSET|BEAMSET),/.test(exported[index + 1] || '')));
        const line = lines.indexOf(`*${handoff.keyword}`), document = fakeDocument(lines);
        const base = buildKeywordOptionViewModel(editorFor(document), line, {});
        assert.equal(base.plan.status, 'no-change', base.plan.reason);
        const id = base.managerCards[6].fields[4].fieldId;
        const staged = keywordManagerEditField(base, id, '43');
        const edited = buildKeywordOptionViewModel(editorFor(document), line, staged);
        assert.equal(edited.plan.status, 'ready');
        for (let index = 0; index < 6; index++) {
            assert.equal(edited.plan.replacementRecords[index].text, base.block.records[index].text);
            assert.deepEqual(edited.plan.replacementRecords[index].comments, base.block.records[index].comments);
        }
        assert.deepEqual(edited.plan.replacementRecords[6].comments, base.block.records[6].comments);
        assert.equal(edited.plan.replacementRecords[6].text, '10,SPHERE,,,43');
        assert.equal(document.getText(), lines.join('\n'));
    });
});
