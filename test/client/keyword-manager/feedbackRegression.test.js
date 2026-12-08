'use strict';
const assert = require('node:assert/strict');
const vscode = require('vscode');
const api = require('../../../out/extension')._internals;
const { documentFor, editorFor } = require('../../support/keyword-manager/conditional-fixtures.cjs')({ vscode, generateCommentLine: api.generateCommentLine });
const row = (...values) => values.map(value => String(value).padStart(10)).join('');

describe('reported keyword manager layouts', () => {
    it('uses the same fixed cells for Tab and block formatting across the single-card repeat catalog', function () {
        this.timeout(30000);
        const schemaApi = require('../../../out/core/keywordSchema');
        const { isSafeCardGeometry } = require('../../../out/core/edit/cardCellModel');
        const { bindings } = require('../../../keywords/runtime/native-readers/lspp-single-card-readers.json');
        const schema = schemaApi.loadKeywordSchema();
        let checked = 0;
        for (const [keyword, binding] of Object.entries(bindings)) {
            const template = schema[keyword]?.c?.[0];
            if (binding.kind !== 'fixed-instances' || binding.cardCount !== 1 || !isSafeCardGeometry(template)) continue;
            const line = template.reduce((text, f) => text.padEnd(f.p) + '1'.padStart(f.w), '');
            const doc = documentFor(['*' + keyword, line, '$ repeat', line]);
            const info = schemaApi.getCardInfoForDocumentLine(doc, 3, schema);
            const signature = card => card.map(f => [f.n, f.t, f.p, f.w]);
            if (!info || JSON.stringify(signature(info.card)) !== JSON.stringify(signature(template))) continue;
            const batch = schemaApi.getCardInfoForDocumentLine(doc, 3, schema, {
                keywordLine: 0, dataLineOrdinal: 2, observedDataLines: [line, line], cellEdit: true,
            });
            assert.deepEqual(signature(batch.card), signature(template), keyword);
            assert.deepEqual(signature(api.getCardFieldsForLine(doc, 3)), signature(template), keyword);
            checked++;
        }
        assert.ok(checked >= 214, 'Existing single-card fixtures lost coverage: ' + checked);
    });
    it('aligns repeated fixed records using the current reader in standard, LONG and I10', () => {
        for (const [keyword, widths] of Object.entries({
            ELEMENT_MASS: [8, 8, 16, 8], ELEMENT_MASS_NODE_SET: [8, 8, 16, 8],
            ELEMENT_MASS_PART_SET: [8, 16, 16, 16, 8], DATABASE_HISTORY_NODE_SET: Array(8).fill(10),
        })) {
            for (const [suffix, expected] of [['', widths], [' +', widths.map(() => 20)], [' %', widths.map(w => Math.max(10, w))]]) {
                const compact = widths.map((_w, i) => String(i + 1)).join(' ');
                const doc = documentFor(['*' + keyword + suffix, compact, '$ repeat', compact]);
                const card = api.getCardFieldsForLine(doc, 3);
                assert.deepEqual(card.map(f => f.w), expected, keyword + suffix);
                assert.equal(api.analyzeTabLineInterpretation(compact, card).candidate.text,
                    expected.map((w, i) => String(i + 1).padStart(w)).join(''));
                assert.equal(api.getCardFieldsForLine(doc, 3, 'completion'), null);
            }
            const comma = documentFor(['*' + keyword, '1,2']);
            assert.equal(api.getCardFieldsForLine(comma, 1), null);
            assert.ok(api.getReadOnlyNavigationFields(comma, 1)?.length);
        }
    });
    it('uses resolved file columns even when the help schema has no entry for the keyword', () => {
        const { getCardInfoForDocumentLine } = require('../../../out/core/keywordSchema');
        const doc = documentFor(['*ELEMENT_MASS_NODE_SET', '1 2 7.39E-2 0']);
        const info = getCardInfoForDocumentLine(doc, 1, {}, { cellEdit: true });
        assert.deepEqual(info.card.map(f => f.w), [8, 8, 16, 8]);
        assert.equal(api.analyzeTabLineInterpretation(doc.lineAt(1).text, info.card).candidate.text,
            '       1       2         7.39E-2       0');
    });
    it('edits one transformation without losing the following operation or comments', () => {
        const lines = ['*DEFINE_TRANSFORMATION', row(1), '$ translation', row('TRANSL', '1161.', '-741.6', '-262.57'),
            '$ rotation', row('ROTATE', 0, 0, 1, '1161.', 0, 0, 180), '*END'];
        const doc = documentFor(lines), editor = editorFor(doc);
        const original = api.buildKeywordOptionViewModel(editor, 0, {});
        assert.notEqual(original.plan.status, 'blocked', original.plan.reason);
        assert.deepEqual(original.managerCards.map(card => card.cardIndex), [1, 2, 2]);
        const field = original.managerCards[1].fields.find(field => field.name === 'A1');
        assert.equal(field.editable, true);
        const edited = api.buildKeywordOptionViewModel(editor, 0, { fieldDrafts: { [field.fieldId]: '1200.' } });
        assert.notEqual(edited.plan.status, 'blocked', edited.plan.reason);
        const records = edited.plan.replacementRecords;
        assert.equal(records.length, 3);
        assert.equal(records[2].text, lines[5]);
        assert.match(records[1].text, /1200\./);
        assert.equal(doc.getText(), lines.join('\n'));
    });
    it('keeps MATRIX rows attached to their operation before a following translation', () => {
        const lines = ['*DEFINE_TRANSFORMATION', row(2), row('MATRIX'), row(1,0,0,0,0,1,0,0), row(0,0,1,0,0,0,0,1), row('TRANSL',1,2,3), '*END'];
        const model = api.buildKeywordOptionViewModel(editorFor(documentFor(lines)), 0, {});
        assert.notEqual(model.plan.status, 'blocked', model.plan.reason);
        assert.deepEqual(model.managerCards.map(card => card.cardIndex), [1,2,3,4,2]);
    });
});
