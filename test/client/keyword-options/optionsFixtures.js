'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const fieldData = require("../../../keywords/runtime/schema/field_data.json");
const nativeFormatFixtures = {
    standard: path.join(__dirname, "../../fixtures/public-behavior/native-formats/native-standard.k"),
    long: path.join(__dirname, "../../fixtures/public-behavior/native-formats/native-long.k"),
    i10: path.join(__dirname, "../../fixtures/public-behavior/native-formats/native-i10.k"),
    free: path.join(__dirname, "../../fixtures/public-behavior/native-formats/native-free.k"),
};
const {
    loadKeywordOptionGrammarRuntime,
} = require("../../../out/core/options/keywordOptionGrammarCatalog");
const { getCatalogInputFormCatalogV4 } = require("../../../out/core/semantics/catalogInputFormCatalogV4");
const {
    buildKeywordOptionSwitchPlan,
    buildKeywordOptionViewModel,
    keywordManagerCatalogSelectorRule,
    keywordManagerInferCatalogSelectorSelections,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    locateKeywordManagerSource,
    openKeywordManagerManual,
    generateCommentLine,
    optionSwitchReplacement,
    keywordManagerReplacementMatchesTarget,
    keywordManagerHelpState,
    keywordManagerResolveSchemaField,
    keywordManagerEditField,
    prepareKeywordManagerInstances,
} = require("../../../out/extension")._internals;

function fakeDocument(lines, version = 1) {
    return {
        languageId: 'lsdyna', version, lineCount: lines.length, eol: 1,
        uri: vscode.Uri.file('D:/temp/keyword-options.key'),
        lineAt(index) { return { text: lines[index] }; },
        getText(range) {
            if (!range) return lines.join('\n');
            if (range.start.line === range.end.line) {
                return lines[range.start.line].slice(range.start.character, range.end.character);
            }
            return lines.slice(range.start.line, range.end.line + 1).join('\n');
        },
    };
}

function editorFor(document) {
    return { document, selection: { active: new vscode.Position(0, 0) } };
}

function fixedCard(card, values = {}) {
    const characters = Array(80).fill(' ');
    for (const field of card) {
        if (!Object.hasOwn(values, field.n)) continue;
        const value = String(values[field.n]);
        const start = field.p + field.w - value.length;
        for (let index = 0; index < value.length; index++) characters[start + index] = value[index];
    }
    return characters.join('');
}

function longCard(card, values = {}) {
    const characters = Array(160).fill(' ');
    for (const field of card) {
        if (!Object.hasOwn(values, field.n)) continue;
        const value = String(values[field.n]);
        const start = field.p * 2 + field.w * 2 - value.length;
        for (let index = 0; index < value.length; index++) characters[start + index] = value[index];
    }
    return characters.join('');
}

function winfrithDocument({ rate = 8, cards = 2, keyword = '*MAT_WINFRITH_CONCRETE',
    globalHeader = null, comma = false, version = 1 } = {}) {
    const entry = fieldData.MAT_WINFRITH_CONCRETE;
    const records = entry.c.slice(0, cards).map((card, index) => fixedCard(card,
        index === 0 ? { MID: 1 } : index === 1 ? { RATE: rate } : {}));
    if (comma && records[1]) records[1] = `0,0,0,0,${rate}`;
    const lines = [keyword, ...records, '*END'];
    if (globalHeader) lines.unshift(globalHeader);
    return { document: fakeDocument(lines, version), keywordLine: globalHeader ? 1 : 0 };
}

function barlatDocument({ fit = 0, hard = 1, a = 0 } = {}) {
    const cards = fieldData.MAT_BARLAT_YLD2000.c;
    const visible = [0, 1, ...(a < 0 ? [2] : []), ...(fit === 0 ? [3] : [4, 5]),
        ...(hard === 3 ? [9, 10, 11] : []), 6, 7, 8];
    return fakeDocument(['*MAT_BARLAT_YLD2000', ...visible.map(index => fixedCard(cards[index],
        index === 0 ? { MID: 1, FIT: fit } : index === 1 ? { HARD: hard, A: a } : {})), '*END']);
}

function nativeMaterialDocument(keyword, visibleCardIndexes, values = {}) {
    const cards = fieldData[keyword].c;
    return fakeDocument([`*${keyword}`, ...visibleCardIndexes.map(cardIndex =>
        fixedCard(cards[cardIndex - 1] || [], values[cardIndex] || {})), '*END']);
}

module.exports = {
    assert,
    vscode,
    getCatalogInputFormCatalogV4,
    buildKeywordOptionViewModel,
    buildKeywordOptionsViewState,
    applyKeywordOptionViewModel,
    keywordManagerHelpState,
    keywordManagerEditField,
    fakeDocument,
    editorFor,
    fs,
    path,
    fieldData,
    nativeFormatFixtures,
    generateCommentLine,
    optionSwitchReplacement,
    prepareKeywordManagerInstances,
    fixedCard,
    longCard,
    barlatDocument,
    nativeMaterialDocument,
    loadKeywordOptionGrammarRuntime,
    buildKeywordOptionSwitchPlan,
    keywordManagerCatalogSelectorRule,
    keywordManagerInferCatalogSelectorSelections,
    keywordManagerReplacementMatchesTarget,
    locateKeywordManagerSource,
    openKeywordManagerManual,
    winfrithDocument
};
