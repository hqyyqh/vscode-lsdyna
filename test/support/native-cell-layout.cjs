'use strict';
const assert = require('node:assert/strict');
const { alignLineInPlace } = require('../../out/core/edit/cardCellModel');

// The reader fixtures independently check field identity and ranges. Exercise
// those same source values through the editor whenever the row has fixed cells.
module.exports = function assertNativeCellLayout(document, line, description) {
    const api = require('../../out/extension')._internals;
    const info = api.getCardInfoForDocumentLineWithSuggest(document, line).cardInfo;
    const fields = api.getCardFieldsForLine(document, line);
    if (!info?.fixedCellLayout) {
        assert.equal(fields, null, description);
        return;
    }
    assert.deepEqual(fields.map(f => [f.n, f.p, f.w]), info.card.map(f => [f.n, f.p, f.w]), description);
    const aligned = alignLineInPlace(document.lineAt(line).text, fields);
    for (const field of fields) {
        assert.equal(aligned.slice(field.p, field.p + field.w).trim(), field.rawValue.trim(), description);
    }
};
