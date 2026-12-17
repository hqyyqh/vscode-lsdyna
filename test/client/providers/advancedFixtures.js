'use strict';

const assert = require('assert');
const fieldData = require("../../../keywords/runtime/schema/field_data.json");
const path = require('path');
const { fakeDoc, vscodeMock } = require("../../support/helpers");
const i18n = require('../../../src/core/i18n');
const { LsdynaIncludeTreeProvider } = require('../../../src/client/providers/includeTreeProvider');
const { LsdynaKeywordIndexProvider } = require('../../../src/client/providers/keywordIndexProvider');
const { publishProjectDiagnostics, LsdynaFieldCompletionProvider, getCardFieldsForLine, generateCommentLine, handleEnterIndentationRemoval, findNextDataLineInKeywordBlock, planAlignedLine, alignLineText, analyzeTabLineInterpretation, formatLineIfNeeded, setFormatLineErrorObserverForTesting, handleTabAlignment, handleCardCellDelete, handleCardCellType, ensureCardCellEditGuard, startInlineEditChoiceSession, applyInlineEditChoice, clearInlineEditChoiceSession, LsdynaEditChoiceCompletionProvider, handleSelectionChange, handleActiveEditorChangeForFormatting, getPathEntryRange, splitIncludePathEntry, formatPathEntryIfNeeded, collectIncludePathLengthDiagnostics } = require('../../../src/extension')._internals;

module.exports = {
    assert,
    path,
    fakeDoc,
    vscodeMock,
    i18n,
    LsdynaIncludeTreeProvider,
    LsdynaKeywordIndexProvider,
    publishProjectDiagnostics,
    LsdynaFieldCompletionProvider,
    generateCommentLine,
    findNextDataLineInKeywordBlock,
    fieldData,
    handleEnterIndentationRemoval,
    planAlignedLine,
    alignLineText,
    analyzeTabLineInterpretation,
    handleTabAlignment,
    ensureCardCellEditGuard,
    applyInlineEditChoice,
    clearInlineEditChoiceSession,
    LsdynaEditChoiceCompletionProvider,
    handleSelectionChange,
    handleActiveEditorChangeForFormatting,
    formatLineIfNeeded,
    setFormatLineErrorObserverForTesting,
    getPathEntryRange,
    splitIncludePathEntry,
    formatPathEntryIfNeeded,
    collectIncludePathLengthDiagnostics,
    getCardFieldsForLine,
    handleCardCellDelete,
    handleCardCellType,
    startInlineEditChoiceSession
};
