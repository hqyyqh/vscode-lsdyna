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

describe('branch-aware keyword manager help', () => {
    const fixtures = require("../../support/keyword-manager/help-branch-fixtures.cjs");
    function sourceFor(fixture) {
        const header = fixture.header ? ['$#' + fixture.header.map((name, index) =>
            name.padStart(index === 0 ? 8 : 10)).join('')] : [];
        return fakeDocument([`*${fixture.keyword}`, ...header, ...fixture.lines, '*END']);
    }
    for (const fixture of fixtures) it(`classifies ${fixture.id} without borrowing another branch's help`, () => {
        const document = sourceFor(fixture), before = document.getText();
        const model = buildKeywordOptionViewModel(editorFor(document), 0, {});
        if (fixture.keyword === 'MAT_230') {
            assert.equal(model.plan.reason, 'lspp-input-form-source-layout-ambiguous');
            assert.equal(model.managerCards.length, 0);
            assert.equal(model.help.reason, 'form-unresolved');
            assert.equal(document.getText(), before);
            return;
        }
        const field = model.managerCards.flatMap(card => card.fields).find(field => field.name === fixture.field);
        assert.ok(field, fixture.id);
        const help = keywordManagerHelpState({ ...model, selectedFieldId: field.fieldId });
        assert.equal(help.reason, fixture.reason, fixture.id);
        if (fixture.source) assert.equal(help.schemaKeyword, fixture.source);
        if (fixture.reason) { assert.equal(help.english, undefined); assert.equal(help.localized, undefined); }
        else assert.ok(help.english || help.localized);
        assert.ok(help.contextKey);
        assert.equal(model.selectedFormRuleId, null, 'auto-resolution must use its actual rule, not the staged selection');
        assert.equal(document.getText(), before);
        assert.ok(!Object.hasOwn(buildKeywordOptionsViewState(model), 'helpContext'));
        assert.ok(!Object.hasOwn(buildKeywordOptionsViewState(model), 'inputFormSource'));
        assert.ok(!Object.hasOwn(buildKeywordOptionsViewState(model), 'inputFormSourceError'));
    });
    it('keeps ambiguous forms unresolved even after explicit choices or comment changes', () => {
        const document = fakeDocument(['*MAT_230', fixtures[0].lines[0], '*END']);
        const initial = buildKeywordOptionViewModel(editorFor(document), 0, {});
        assert.equal(initial.help.reason, 'form-unresolved');
        const catalog = getCatalogInputFormCatalogV4().formForKeyword('MAT_230');
        const sources = [];
        for (const ruleId of catalog.reference.formRuleIds) {
            const model = buildKeywordOptionViewModel(editorFor(document), 0, { selectedFormRuleId: ruleId });
            assert.equal(model.managerCards.length, 0);
            assert.equal(model.help.reason, 'form-unresolved');
            assert.equal(buildKeywordOptionsViewState(model).canApply, false);
        }
        assert.equal(buildKeywordOptionViewModel(editorFor(document), 0, {}).help.reason, 'form-unresolved');
    });
    it('rejects unverified OPTION branch drafts without borrowing help or writing, and restores help on reset', async () => {
        const document = sourceFor(fixtures.find(f => f.id === 'trim-partset'));
        const base = buildKeywordOptionViewModel(editorFor(document), 0, {});
        const fields = base.managerCards[0].fields, field = fields.find(f => f.name === 'PSID'), option = fields.find(f => f.name === 'OPTION');
        const baseHelp = keywordManagerHelpState({ ...base, selectedFieldId: field.fieldId });
        const before = document.getText(), originalApply = vscode.workspace.applyEdit;
        let writes = 0;
        vscode.workspace.applyEdit = async () => { writes++; return true; };
        try {
            const record = base.targetLayout.records[0];
            const sphereLine = fixtures.find(f => f.id === 'trim-sphere').lines[0];
            for (const staged of [keywordManagerEditField(base, option.fieldId, 'SPHERE'),
                { recordDrafts: { [record.recordMigrationId]: sphereLine } }]) {
                assert.ok(staged);
                const draft = buildKeywordOptionViewModel(editorFor(document), 0, { ...staged, selectedFieldId: field.fieldId });
                assert.equal(draft.plan.status, 'blocked');
                assert.equal(draft.plan.reason, 'lspp-input-form-field-draft-invalid');
                assert.deepEqual(draft.plan.replacementRecords, []);
                assert.equal(buildKeywordOptionsViewState(draft).canApply, false);
                assert.equal(draft.help.schemaName, baseHelp.schemaName);
                assert.equal(draft.help.english, baseHelp.english);
                assert.equal(await applyKeywordOptionViewModel({ getModel: () => draft, markStale() {} }, editorFor(document)), null);
                assert.equal(writes, 0);
                assert.equal(document.getText(), before);
            }
        } finally { vscode.workspace.applyEdit = originalApply; }
        const reset = buildKeywordOptionViewModel(editorFor(document), 0, { selectedFieldId: field.fieldId });
        assert.equal(reset.help.contextKey, baseHelp.contextKey);
        const sphere = buildKeywordOptionViewModel(editorFor(sourceFor(fixtures.find(f => f.id === 'trim-sphere'))), 0,
            { selectedFieldId: field.fieldId });
        assert.equal(sphere.help.schemaName, 'NID');
        assert.equal(sphere.help.status, 'ready');
        assert.notEqual(sphere.help.contextKey, baseHelp.contextKey);
        assert.equal(document.getText(), before);
    });
    it('explains unavailable draft layouts in both languages and rechecks forged ready plans without writing', async () => {
        const i18n = require('../../../out/core/i18n');
        const document = sourceFor(fixtures.find(f => f.id === 'trim-partset')), editor = editorFor(document);
        const before = document.getText(), originalConfiguration = vscode.workspace.getConfiguration;
        const originalApply = vscode.workspace.applyEdit, originalMessage = vscode.window.showInformationMessage;
        const originalEditor = vscode.window.activeTextEditor;
        let writes = 0, lastMessage;
        vscode.workspace.applyEdit = async () => { writes++; return true; };
        vscode.window.showInformationMessage = async message => { lastMessage = message; };
        vscode.window.activeTextEditor = editor;
        try {
            for (const [language, message, invalidMessage] of [
                ['zh-cn', '当前字段布局不支持这些修改，请还原修改后重试。',
                    '本次修改包含无效字段，请修正标记项后再应用。'],
                ['en', 'These changes cannot be applied to the current field layout. Revert and try again.',
                    'Some changes are invalid. Correct the marked fields before applying.'],
            ]) {
                vscode.workspace.getConfiguration = (...args) => {
                    const config = originalConfiguration(...args);
                    return { ...config, get: (key, ...rest) => key === 'language' ? language : config.get(key, ...rest) };
                };
                i18n.updateLanguage();
                const base = buildKeywordOptionViewModel(editor, 0, {});
                const option = base.managerCards[0].fields.find(field => field.name === 'OPTION');
                const psid = base.managerCards[0].fields.find(field => field.name === 'PSID');
                assert.ok(option.choices.includes('SPHERE'), 'SPHERE is a valid option, not an invalid field value');
                const staged = keywordManagerEditField(base, option.fieldId, 'SPHERE');
                assert.ok(staged);
                const draft = buildKeywordOptionViewModel(editor, 0, staged);
                assert.equal(draft.plan.status, 'blocked');
                assert.equal(draft.plan.reason, 'lspp-input-form-field-draft-invalid');
                assert.ok(draft.managerCards[0].fields.every(field => !field.diagnostic?.blocksApply));
                const view = buildKeywordOptionsViewState(draft);
                assert.equal(view.status, 'error');
                assert.equal(view.message, message);
                assert.equal(view.canApply, false);
                assert.equal(view.preview, null);
                const readonly = { ...draft, readonly: true };
                for (const model of [draft, { ...draft, plan: { ...draft.plan, status: 'ready', reason: 'forged-ready' } }, readonly]) {
                    let staleCalls = 0;
                    lastMessage = undefined;
                    assert.equal(await applyKeywordOptionViewModel({ getModel: () => model, markStale() { staleCalls++; } }, editor), null);
                    assert.equal(lastMessage, model === readonly ? i18n.get('keywordManagerApplyUnavailable') : message);
                    assert.equal(staleCalls, model.plan.status === 'ready' ? 1 : 0, 'a ready claim must be re-prepared and rejected');
                    assert.equal(writes, 0);
                    assert.equal(document.getText(), before);
                }
                const invalid = buildKeywordOptionViewModel(editor, 0, { fieldDrafts: { [psid.fieldId]: '12345678901' } });
                assert.ok(invalid.managerCards[0].fields.find(field => field.fieldId === psid.fieldId).diagnostic.blocksApply);
                assert.equal(buildKeywordOptionsViewState(invalid).message, invalidMessage, 'actual field errors keep their specific message');
                assert.equal(buildKeywordOptionsViewState(invalid).canApply, false);
            }
        } finally {
            vscode.workspace.getConfiguration = originalConfiguration;
            vscode.workspace.applyEdit = originalApply;
            vscode.window.showInformationMessage = originalMessage;
            vscode.window.activeTextEditor = originalEditor;
            i18n.updateLanguage();
        }
        assert.equal(writes, 0);
        assert.equal(document.getText(), before);
    });
    it('edits and reopens values within the same native TRIM branch without changing adjacent records', async () => {
        const fixture = fixtures.find(f => f.id === 'trim-partset'), sibling = fixtures.find(f => f.id === 'trim-sphere').lines[0];
        const lines = ['*' + fixture.keyword, fixture.lines[0], sibling, '*END'];
        const document = fakeDocument(lines), editor = editorFor(document);
        const base = buildKeywordOptionViewModel(editor, 0, {}), field = base.managerCards[0].fields.find(f => f.name === 'PSID');
        const draft = buildKeywordOptionViewModel(editor, 0, keywordManagerEditField(base, field.fieldId, '7'));
        assert.equal(draft.plan.status, 'ready');
        assert.equal(buildKeywordOptionsViewState(draft).canApply, true);
        assert.equal(draft.plan.replacementRecords[1].text, sibling);
        const originalApply = vscode.workspace.applyEdit, originalEditor = vscode.window.activeTextEditor;
        let writes = 0, applied;
        vscode.window.activeTextEditor = editor;
        vscode.workspace.applyEdit = async edit => { writes++; applied = edit; return true; };
        try { assert.ok(await applyKeywordOptionViewModel({ getModel: () => draft, markStale() {} }, editor)); }
        finally { vscode.workspace.applyEdit = originalApply; vscode.window.activeTextEditor = originalEditor; }
        assert.equal(writes, 1);
        assert.equal(applied.edits.length, 1);
        const expected = lines.slice(0, -1);
        expected[1] = expected[1].slice(0, 40) + '7'.padStart(10) + expected[1].slice(50);
        assert.equal(applied.edits[0].text, expected.join('\n') + '\n');
        const reopened = buildKeywordOptionViewModel(editorFor(fakeDocument([...expected, '*END'])), 0, {});
        assert.equal(reopened.plan.status, 'no-change');
        assert.equal(reopened.managerCards[0].fields.find(f => f.name === 'PSID').value, '7');
        assert.equal(document.getText(), lines.join('\n'));
    });
    it('keeps incomplete ALE instances, changed native sources and unsupported LONG selector windows unresolved', () => {
        const fixture = fixtures.find(f => f.id === 'ale-reference-source');
        const incomplete = fakeDocument(['*' + fixture.keyword, fixture.lines[0], '*END']);
        const model = buildKeywordOptionViewModel(editorFor(incomplete), 0, {});
        assert.equal(model.plan.status, 'blocked');
        assert.deepEqual(model.managerCards, []);
        assert.equal(model.help.reason, 'form-unresolved');
        assert.equal(buildKeywordOptionsViewState(model).canApply, false);
        assert.equal(incomplete.getText(), ['*' + fixture.keyword, fixture.lines[0], '*END'].join('\n'));
        const { nativeFileReadContext } = require('../../../out/core/semantics/nativeFileReadContext');
        const trim = fixtures.find(f => f.id === 'trim-partset');
        const form = getCatalogInputFormCatalogV4().formForKeyword(trim.keyword, false);
        const rule = { ...form.rules[form.reference.formRuleIds[0]], catalogSource: form.source };
        const wrong = nativeFileReadContext({ ...rule, catalogSource: { ...form.source, datasetSha256: '0'.repeat(64) } },
            '*' + trim.keyword, trim.lines, 'standard');
        assert.equal(wrong.kind, 'unsupported-source');
        assert.equal(wrong.select(), null);
        const longRow = [1, 'SEGSET', 0, 0, 1, 2, 0, 0].map(value => String(value).padStart(20)).join('');
        const unsupported = nativeFileReadContext(rule, '*' + trim.keyword + ' +', [longRow], 'standard');
        assert.equal(unsupported.select(), null);
        const longDocument = fakeDocument(['*' + trim.keyword + ' +', longRow, '*END']);
        const longModel = buildKeywordOptionViewModel(editorFor(longDocument), 0, {});
        assert.equal(longModel.plan.status, 'blocked');
        assert.equal(buildKeywordOptionsViewState(longModel).canApply, false);
        assert.equal(longDocument.getText(), ['*' + trim.keyword + ' +', longRow, '*END'].join('\n'));
    });
});
