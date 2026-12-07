'use strict';
const assert = require('node:assert/strict');
const { fakeDoc } = require('../../support/helpers');
const { fieldTypeLabel } = require('../../../out/shared/fieldDisplayType');
const { schemaFieldsForDisplay, displayTypeOf } = require('../../../scripts/build/compile-field-display-types.cjs');
const api = require('../../../out/extension')._internals;

describe('engineering field type presentation', function () {
    this.timeout(20000);
    it('keeps descriptor and editing types independent of the hover and manager type', async () => {
        for (const [keyword, name, column] of [['CONTROL_TIMESTEP', 'TSSFAC', 10], ['CONTROL_IMPLICIT_AUTO', 'DTMAX', 40]]) {
            const row = ' '.repeat(column) + '1'.padEnd(80 - column);
            const doc = { ...fakeDoc('*' + keyword + '\n' + row + '\n*END'), version: 1 };
            const position = { line: 1, character: column };
            const field = api.getCardInfoForDocumentLineWithSuggest(doc, 1).cardInfo.card.find(f => f.n === name);
            assert.equal(field.nativeTypeCode, -2);
            assert.equal(field.displayType, 'real');
            const fixed = api.cardCellModel.alignLineInPlace(row, api.getCardInfoForDocumentLineWithSuggest(doc, 1).cardInfo.card);
            const menu = api.planAlignedLine(row, api.getCardInfoForDocumentLineWithSuggest(doc, 1).cardInfo.card);
            assert.equal(fixed.slice(column, column + 10), '         1');
            assert.equal(menu.text, fixed.trimEnd());
            const manager = api.buildKeywordOptionViewModel({ document: doc, selection: { active: position } }, 1, {});
            const cell = manager.managerCards[0].fields.find(f => f.name === name);
            assert.equal(cell.type, '-2');
            assert.equal(cell.displayType, 'real');
            const provider = new api.LsdynaFieldHoverProvider();
            for (const hover of [await provider.provideHover(doc, position), await provider.provideDetailedHover(doc, position)]) {
                const title = hover.contents[0].value.split('\n')[0].replace(/<[^>]+>/g, '');
                assert.match(title, new RegExp('\\*\\*' + name + '\\*\\* \\*\\((Real|实数)\\)\\*'));
            }
            const items = await new api.LsdynaFieldCompletionProvider().provideCompletionItems(doc, { line: 1, character: 0 });
            assert.match(items.find(item => item.sortText === '1_' + String(column).padStart(3, '0')).detail, /Real|实数/);
            assert.equal(doc.lineAt(1).text, row);
        }
    });

    it('writes identical fixed-width cells through Tab, format-selection and the record writer', () => {
        const { writeRecordField } = require('../../../out/core/edit/keywordRecordSerializer');
        const card = [
            { n: 'LABEL', p: 0, w: 10, t: 'integer', displayType: 'string' },
            { n: 'FACTOR', p: 10, w: 10, t: 'string', displayType: 'real' },
            { n: 'EMPTY', p: 20, w: 10, t: 'integer', displayType: 'integer' },
            { n: 'CHOICE', p: 30, w: 10, t: 'string', displayType: 'integer/string' },
        ];
        const fields = card.map(f => ({ name: f.n, type: f.t, displayType: f.displayType, position: f.p, width: f.w }));
        for (const [choice, expectedChoice] of [['23', '        23'], ['NSET', 'NSET      ']]) {
            const values = ['001', '&step', '', choice];
            const input = values.map(v => v.padStart(10)).join('');
            const expected = '001       ' + '     &step' + ' '.repeat(10) + expectedChoice;
            assert.equal(api.cardCellModel.alignLineInPlace(input, card), expected);
            assert.equal(api.planAlignedLine(input, card).text, expected.trimEnd());
            assert.equal(api.planAlignedLine(values.join(','), card).text, expected.trimEnd());
            assert.equal(values.reduce((text, value, i) => writeRecordField(text, fields, i, value, 'standard'), ''), expected);
            assert.equal(api.cardCellModel.writeCellR1(input, card, 1, '&step').slice(10, 20), '     &step');
        }
        const numeric = [{ ...card[1], p: 0, w: 40 }];
        assert.equal(api.cardCellModel.alignLineInPlace('2', numeric), '2'.padStart(40));
    });

    it('uses agreeing field declarations, then the input format, and skips placeholders', () => {
        const card = [{ n: 'VALUE', p: 0, w: 10, t: 'real' }];
        const fields = [{ name: 'VALUE', position: 0, width: 10, type: -2 }];
        const lookup = { entry: { c: [card] }, activeOptions: [] };
        assert.equal(schemaFieldsForDisplay(lookup, fields)[0].t, 'real');
        lookup.entry.c.push([{ ...card[0], t: 'integer' }]);
        assert.equal(schemaFieldsForDisplay(lookup, fields)[0], undefined);
        lookup.entry.c.pop();
        assert.equal(schemaFieldsForDisplay(lookup, [...fields, { name: 'EXTRA', position: 10, width: 10 }])[0].t, 'real');
        assert.equal(displayTypeOf({ n: 'VALUE', t: 'string', displayType: null }), 'string');
        assert.equal(displayTypeOf({ name: 'MODE', type: 0 }), 'string');
        assert.equal(displayTypeOf({ name: 'MODE', type: '-1' }), 'integer');
        assert.equal(displayTypeOf({ name: 'VALUE', type: -2 }, 'real'), 'real');
        assert.equal(displayTypeOf({ n: 'NOT USED', t: 'integer' }), '');
        const { fieldDefinition } = require("../../../src/shared/catalogFieldTypeContract");
        assert.deepEqual(fieldDefinition({name: 'MODE', type: 17}), {
            nativeTypeCode: 17, engineeringType: 'string', source: 'automatic',
        });
        assert.equal(fieldTypeLabel('-2', false), '');
        assert.equal(fieldTypeLabel('string', true), '文本');
        assert.equal(fieldTypeLabel('real/integer', true), '实数或整数');
        assert.equal(fieldTypeLabel('integer/string', false), 'Integer or Text');
    });

    it('keeps named fields and placeholders aligned in supplemental reader and grammar layouts', () => {
        const { nativeSpellingBinding } = require("../../../out/core/semantics/catalogNativeFileLayout");
        const { supplementalTypes } = require('../../../out/core/fieldDisplayCatalog');
        const { getSemanticRuntimeCatalogV2 } = require('../../../out/core/semantics/semanticRuntimeV2');
        const fields = nativeSpellingBinding('ALE_STRUCTURED_MESH_VOLUME_FILLING_ID', true).fileCards[0].fields;
        assert.equal(fields[0].name, 'MSHID');
        assert.equal(fields[0].displayType, 'integer');
        assert.equal(fields[1].name, '-');
        assert.equal(fields[1].displayType, '');
        const grammar = getSemanticRuntimeCatalogV2().optionGrammarForSpelling('EOS_004');
        const target = grammar.targets.find(item => item.spelling === '*EOS_004');
        const record = target.layouts[0].layout.records[0];
        assert.equal(record.fields[1].name, 'C');
        assert.equal(supplementalTypes(target.spelling, 'grammar/' + record.recordMigrationId)[1], 'real');
    });

});
