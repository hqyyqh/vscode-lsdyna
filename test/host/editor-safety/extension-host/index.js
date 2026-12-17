'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const vscode = require('vscode');
const {
    workspaceRoot,
    writeClipboardText,
} = require('./fixtures');
const {
    assertInteractiveLatencyBaseline,
    assertPassiveOperationsDoNotWrite,
    assertFunctionalHoverMatrix,
} = require('./responsiveness');
const {
    assertCompletionAcceptCancelIsLocalAndUndoable,
    assertCompletionMixedCursorsFailClosed,
} = require('./completion');
const {
    assertMultiCursorNavigationCommandsFailClosed,
    assertMultiCursorDeleteCommandsFailClosed,
    assertRendererMultiCursorKeysStayNativeAndUndoable,
} = require('./multiCursor');
const {
    assertRendererAltClickMultiCursorActionsAreAtomic,
    assertRendererMouseDragSelectionsAreScopedAndUndoable,
    assertRendererContextMenuPasteAndCutAreScopedAndUndoable,
} = require('./mouse');
const {
    assertCellDeleteCannotModifyReadonlyDeck,
    assertCellDeleteAndEnterUseCurrentExternalVersion,
    assertTypeAfterExternalReloadCannotCollapseColumns,
    assertCellDeleteAndBackspaceAreLocalAndUndoable,
    assertAdjacentFieldMergeIsChosenAndUndoable,
    assertRendererInlineChoiceCancelKeysPreserveSource,
    assertRendererCompletionBackspaceKeepsFixedColumns,
    assertEmptyFieldTypingAlignsWithoutTab,
    assertLargeNodeBlockKeepsSchemaAfterEdit,
    assertOverlappingSchemaTabAndFormatAreByteStable,
    assertRendererTabKeepsSnippetPlaceholderNavigation,
    assertRendererMultiLineSelectionUsesNativeTab,
    assertEmptyCellBackspaceMovesWithoutWriting,
    assertSecondDeleteRemovesNowEmptyCardRow,
    assertCommaDeleteUsesNativeUndoableEditing,
    assertEnterIsAtomicAndUndoable,
} = require('./cellEditing');
const {
    assertVerifiedKeywordAliasIsTransactional,
    assertKeywordOptionsCannotModifyReadonlyDeck,
    assertKeywordManagerRemainsBoundWhenEditorFocusChanges,
    assertContactOptionsDoNotDuplicateOrRemoveComments,
} = require('./keywordOptions');
const {
    assertParameterRenameIsDocumentLocalAndUndoable,
    assertParameterRenameKeepsFixedColumns,
    assertParameterRenameRendererCancelAndAcceptAreScoped,
} = require('./parameters');
const {
    assertCaseSensitiveIncludeRemainsUnresolved,
    assertIncludeCaseQuickFixIsLocalAndUndoable,
    assertIncludeCaseQuickFixMouseClickIsLocalAndUndoable,
    assertStaleIncludeCaseQuickFixFailsClosed,
    assertIncludeCaseQuickFixCancelIsNoOp,
    assertIncludeCaseQuickFixPreviewIsNonMutating,
    assertIncludeCaseActionRevalidatesAfterMenuWait,
    assertIncludeCaseActionRevalidatesAfterCaseOnlyRename,
    assertIncludeCaseQuickFixCannotModifyReadonlyDeck,
    assertIncludeCaseActionDoesNotOverwriteMenuTimeEdit,
} = require('./includeCase');
const {
    assertCellTypeIsLocalAndUndoable,
    assertCommaTabRequiresExplicitConversionAndUndo,
    assertOverWidthTypeIsRejectedAtomically,
    assertFormatOnSaveScopeAndUndo,
    assertStandardFormattingEntrypointsAreUnclaimed,
    assertSaveAllDoesNotFormatInactiveDocuments,
    assertExplicitFormattingIsScopedAndUndoable,
    assertOverlappingFormatSelectionsAreAtomicAndUndoable,
    assertOnBlurFormattingTracksOnlyTheActiveCondition,
    assertOnBlurFormattingCannotModifyReadonlyDeck,
    assertOnBlurFormattingCannotModifyOsReadonlyDeck,
    assertOnBlurFormattingUsesCurrentExternalVersion,
    assertRapidCloseDuringOnBlurCheckIsNonMutating,
    assertAutoSaveFormatIsLocalAndUndoable,
} = require('./formatting');
const {
    assertCommittedImeTextIsEditorLocalAndUndoable,
    assertRendererImeCompositionIsLocalAndUndoable,
    assertRendererImeCompositionCancelRestoresCell,
    assertRendererImeCompositionOverWidthIsRejected,
} = require('./ime');
const {
    assertOfficialFormatCorpusFailsClosedInRealHost,
    assertPasteIntoSelectedCellKeepsColumns,
} = require('./paste');
const {
    assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly,
    assertLineCommentEmptyLineIsNoop,
    assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo,
    assertLineCommentMultiCursorIsAtomicAndSingleUndo,
    assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode,
    assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody,
    assertCommentOpaqueProvidersAndToggleAreScoped,
    assertLineCommentFallsThroughForNonLsdynaDocument,
    assertRendererCtrlSlashFiresColumnZeroComment,
    assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck,
    assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged,
    assertRendererCtrlSlashFiresColumnZeroCommentWhileSuggestVisible,
} = require('./comments');
const {
    assertOfficialFieldChoiceMouseFlowIsDiscoverableAndUndoable,
    assertHoneycombCurvePreview,
    assertFieldCommentsAreDiscoverableAndUndoable,
    assertKeywordStructureRepairMouseFlowIsRevalidatedAndUndoable,
} = require('./fieldActions');
const {
    assertEntityReferencesWebviewActivatesAndQueries,
    assertLargeFileCustomEditorOpensReadonly,
    assertCellNavigationBelongsToTheOpenDocument,
} = require('./viewers');
const {
    assertSemanticEvidenceGatesInTheActualHost,
    assertCustomKeywordOwnershipInTheActualHost,
} = require('./semantics');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
    getRendererEditorPositionPoint,
    dispatchRendererMouseClick,
} = require('./renderer');

async function runScenarios() {
    if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
        throw new Error('LSDYNA_EDITOR_SAFETY_WORKSPACE is missing');
    }

    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    assert.ok(extension, 'development extension was not loaded');
    if (process.env.LSDYNA_EDITOR_SAFETY_REPORT_ENVIRONMENT_GAPS === '1') {
        const original = await vscode.env.clipboard.readText();
        let writableBeforeActivation = false;
        try {
            await writeClipboardText('DynaSense isolated clipboard preflight');
            writableBeforeActivation = true;
        } catch (error) {
            if (error.code !== 'LSDYNA_CLIPBOARD_UNAVAILABLE') throw error;
        } finally { await vscode.env.clipboard.writeText(original); }
        fs.writeFileSync(path.join(workspaceRoot, 'clipboard-environment.json'), JSON.stringify({
            extensionActiveAtProbe: extension.isActive, writableBeforeActivation,
        }, null, 2));
        console.log(`Clipboard preflight before DynaSense activation: ${writableBeforeActivation}`);
    }
    await extension.activate();
    assert.strictEqual(extension.isActive, true);
    // The suite's Enter scenarios exercise the explicit opt-in cleanup mode;
    // default-off preservation is covered by the provider regression tests.
    await vscode.workspace.getConfiguration('lsdyna').update(
        'clearAutoIndentOnEnter',
        true,
        vscode.ConfigurationTarget.Global,
    );

    const focusedScenario = process.env.LSDYNA_EDITOR_SAFETY_ONLY;
    if (focusedScenario) {
        const scenarios = {
            functional: async () => {
                const results = [];
                try {
                    for (const scenario of [
                        assertPassiveOperationsDoNotWrite,
                        assertCellNavigationBelongsToTheOpenDocument,
                        assertPasteIntoSelectedCellKeepsColumns,
                        assertCellTypeIsLocalAndUndoable,
                        assertCellDeleteAndBackspaceAreLocalAndUndoable,
                        assertEnterIsAtomicAndUndoable,
                        assertOverWidthTypeIsRejectedAtomically,
                        assertEmptyFieldTypingAlignsWithoutTab,
                        assertEmptyCellBackspaceMovesWithoutWriting,
                        assertSecondDeleteRemovesNowEmptyCardRow,
                        assertCommaDeleteUsesNativeUndoableEditing,
                        assertCommaTabRequiresExplicitConversionAndUndo,
                        assertMultiCursorNavigationCommandsFailClosed,
                        assertMultiCursorDeleteCommandsFailClosed,
                        assertRendererMultiCursorKeysStayNativeAndUndoable,
                        assertCellDeleteCannotModifyReadonlyDeck,
                        assertCellDeleteAndEnterUseCurrentExternalVersion,
                        assertTypeAfterExternalReloadCannotCollapseColumns,
                        assertLargeNodeBlockKeepsSchemaAfterEdit,
                        assertOverlappingSchemaTabAndFormatAreByteStable,
                        assertFormatOnSaveScopeAndUndo,
                        assertSaveAllDoesNotFormatInactiveDocuments,
                        assertExplicitFormattingIsScopedAndUndoable,
                        assertOnBlurFormattingCannotModifyReadonlyDeck,
                        assertOnBlurFormattingCannotModifyOsReadonlyDeck,
                        assertOnBlurFormattingUsesCurrentExternalVersion,
                        assertRapidCloseDuringOnBlurCheckIsNonMutating,
                        assertAutoSaveFormatIsLocalAndUndoable,
                        assertCommittedImeTextIsEditorLocalAndUndoable,
                        assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo,
                        assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck,
                        assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged,
                    ]) {
                        if (scenario === assertOnBlurFormattingCannotModifyOsReadonlyDeck && process.platform !== 'win32') {
                            results.push({ name: scenario.name, status: 'unverified', reason: 'Windows read-only attribute check; not applicable on this platform' });
                            continue;
                        }
                        try {
                            await scenario();
                            results.push({ name: scenario.name, status: 'passed' });
                        } catch (error) {
                            results.push({ name: scenario.name, status: 'failed', reason: error.message });
                            throw error;
                        }
                        console.log(JSON.stringify(results[results.length - 1]));
                    }
                } finally {
                    fs.writeFileSync(path.join(workspaceRoot, 'host-results.json'), JSON.stringify({
                        scope: 'editing-functional-only', performance: 'unverified', nativeMenu: 'unverified',
                        cases: results,
                    }, null, 2));
                }
            },
            'parameter-rename': async () => {
                await assertParameterRenameIsDocumentLocalAndUndoable();
                await assertParameterRenameRendererCancelAndAcceptAreScoped();
                await assertParameterRenameKeepsFixedColumns();
            },
            'enter': assertEnterIsAtomicAndUndoable,
            'cell-navigation-identity': assertCellNavigationBelongsToTheOpenDocument,
            'semantic-evidence-integrity': assertSemanticEvidenceGatesInTheActualHost,
            'custom-keyword-owner': assertCustomKeywordOwnershipInTheActualHost,
            'cell-navigation-regression': async () => {
                for (const scenario of [
                    assertCellNavigationBelongsToTheOpenDocument,
                    assertPasteIntoSelectedCellKeepsColumns,
                    assertCellTypeIsLocalAndUndoable,
                    assertCommaTabRequiresExplicitConversionAndUndo,
                ]) {
                    await scenario();
                    console.log(`Cell navigation host passed: ${scenario.name}`);
                }
            },
            'release-b05': async () => {
                await assertPassiveOperationsDoNotWrite();
                console.log('B05 host passed: assertPassiveOperationsDoNotWrite');
                await assertCompletionAcceptCancelIsLocalAndUndoable();
                console.log('B05 host passed: assertCompletionAcceptCancelIsLocalAndUndoable');
                await assertCompletionMixedCursorsFailClosed();
                console.log('B05 host passed: assertCompletionMixedCursorsFailClosed');
                await assertMultiCursorNavigationCommandsFailClosed();
                console.log('B05 host passed: assertMultiCursorNavigationCommandsFailClosed');
                await assertMultiCursorDeleteCommandsFailClosed();
                console.log('B05 host passed: assertMultiCursorDeleteCommandsFailClosed');
                await assertCellDeleteCannotModifyReadonlyDeck();
                console.log('B05 host passed: assertCellDeleteCannotModifyReadonlyDeck');
                await assertCellDeleteAndEnterUseCurrentExternalVersion();
                console.log('B05 host passed: assertCellDeleteAndEnterUseCurrentExternalVersion');
                await assertTypeAfterExternalReloadCannotCollapseColumns();
                console.log('B05 host passed: assertTypeAfterExternalReloadCannotCollapseColumns');
                await assertCellDeleteAndBackspaceAreLocalAndUndoable();
                console.log('B05 host passed: assertCellDeleteAndBackspaceAreLocalAndUndoable');
                await assertAdjacentFieldMergeIsChosenAndUndoable();
                console.log('B05 host passed: assertAdjacentFieldMergeIsChosenAndUndoable');
                await assertEmptyFieldTypingAlignsWithoutTab();
                console.log('B05 host passed: assertEmptyFieldTypingAlignsWithoutTab');
                await assertLargeNodeBlockKeepsSchemaAfterEdit();
                console.log('B05 host passed: assertLargeNodeBlockKeepsSchemaAfterEdit');
                await assertOverlappingSchemaTabAndFormatAreByteStable();
                console.log('B05 host passed: assertOverlappingSchemaTabAndFormatAreByteStable');
                await assertEmptyCellBackspaceMovesWithoutWriting();
                console.log('B05 host passed: assertEmptyCellBackspaceMovesWithoutWriting');
                await assertSecondDeleteRemovesNowEmptyCardRow();
                console.log('B05 host passed: assertSecondDeleteRemovesNowEmptyCardRow');
                await assertCommaDeleteUsesNativeUndoableEditing();
                console.log('B05 host passed: assertCommaDeleteUsesNativeUndoableEditing');
                await assertEnterIsAtomicAndUndoable();
                console.log('B05 host passed: assertEnterIsAtomicAndUndoable');
                await assertCellTypeIsLocalAndUndoable();
                console.log('B05 host passed: assertCellTypeIsLocalAndUndoable');
                await assertCommaTabRequiresExplicitConversionAndUndo();
                console.log('B05 host passed: assertCommaTabRequiresExplicitConversionAndUndo');
                await assertOverWidthTypeIsRejectedAtomically();
                console.log('B05 host passed: assertOverWidthTypeIsRejectedAtomically');
                await assertFormatOnSaveScopeAndUndo();
                console.log('B05 host passed: assertFormatOnSaveScopeAndUndo');
                await assertStandardFormattingEntrypointsAreUnclaimed();
                console.log('B05 host passed: assertStandardFormattingEntrypointsAreUnclaimed');
                await assertSaveAllDoesNotFormatInactiveDocuments();
                console.log('B05 host passed: assertSaveAllDoesNotFormatInactiveDocuments');
                await assertExplicitFormattingIsScopedAndUndoable();
                console.log('B05 host passed: assertExplicitFormattingIsScopedAndUndoable');
                await assertOverlappingFormatSelectionsAreAtomicAndUndoable();
                console.log('B05 host passed: assertOverlappingFormatSelectionsAreAtomicAndUndoable');
                await assertOnBlurFormattingTracksOnlyTheActiveCondition();
                console.log('B05 host passed: assertOnBlurFormattingTracksOnlyTheActiveCondition');
                await assertOnBlurFormattingCannotModifyReadonlyDeck();
                console.log('B05 host passed: assertOnBlurFormattingCannotModifyReadonlyDeck');
                await assertOnBlurFormattingCannotModifyOsReadonlyDeck();
                console.log('B05 host passed: assertOnBlurFormattingCannotModifyOsReadonlyDeck');
                await assertOnBlurFormattingUsesCurrentExternalVersion();
                console.log('B05 host passed: assertOnBlurFormattingUsesCurrentExternalVersion');
                await assertRapidCloseDuringOnBlurCheckIsNonMutating();
                console.log('B05 host passed: assertRapidCloseDuringOnBlurCheckIsNonMutating');
                await assertAutoSaveFormatIsLocalAndUndoable();
                console.log('B05 host passed: assertAutoSaveFormatIsLocalAndUndoable');
                await assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly();
                console.log('B05 host passed: assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly');
                await assertLineCommentEmptyLineIsNoop();
                console.log('B05 host passed: assertLineCommentEmptyLineIsNoop');
                await assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo();
                console.log('B05 host passed: assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo');
                await assertLineCommentMultiCursorIsAtomicAndSingleUndo();
                console.log('B05 host passed: assertLineCommentMultiCursorIsAtomicAndSingleUndo');
                await assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode();
                console.log('B05 host passed: assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode');
                await assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody();
                console.log('B05 host passed: assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody');
                await assertCommentOpaqueProvidersAndToggleAreScoped();
                console.log('B05 host passed: assertCommentOpaqueProvidersAndToggleAreScoped');
                await assertLineCommentFallsThroughForNonLsdynaDocument();
                console.log('B05 host passed: assertLineCommentFallsThroughForNonLsdynaDocument');
                await assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck();
                console.log('B05 host passed: assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck');
                await assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged();
                console.log('B05 host passed: assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged');
                await assertOnBlurFormattingCannotModifyOsReadonlyDeck(true);
            },
            'entity-references-webview': assertEntityReferencesWebviewActivatesAndQueries,
            'large-file-viewer': assertLargeFileCustomEditorOpensReadonly,
            'committed-ime': assertCommittedImeTextIsEditorLocalAndUndoable,
            'autosave-committed-ime': async () => {
                await assertAutoSaveFormatIsLocalAndUndoable();
                await assertCommittedImeTextIsEditorLocalAndUndoable();
            },
            composition: assertRendererImeCompositionIsLocalAndUndoable,
            'composition-cancel': assertRendererImeCompositionCancelRestoresCell,
            'composition-overwidth': assertRendererImeCompositionOverWidthIsRejected,
            latency: assertInteractiveLatencyBaseline,
            paste: assertPasteIntoSelectedCellKeepsColumns,
            'standard-formatting': assertStandardFormattingEntrypointsAreUnclaimed,
            'mouse-multicursor': assertRendererAltClickMultiCursorActionsAreAtomic,
            'mouse-drag': assertRendererMouseDragSelectionsAreScopedAndUndoable,
            'mouse-context-menu': assertRendererContextMenuPasteAndCutAreScopedAndUndoable,
            'include-preview-sequence': async () => {
                await assertStaleIncludeCaseQuickFixFailsClosed();
                await assertIncludeCaseQuickFixCancelIsNoOp();
                await assertIncludeCaseQuickFixPreviewIsNonMutating();
                await assertIncludeCaseActionRevalidatesAfterMenuWait();
                await assertIncludeCaseActionRevalidatesAfterCaseOnlyRename();
            },
            'include-stale': assertStaleIncludeCaseQuickFixFailsClosed,
            'include-filesystem': async () => {
                if (fs.existsSync(path.join(workspaceRoot, 'sub/part.key'))) await assertIncludeCaseQuickFixIsLocalAndUndoable();
                else await assertCaseSensitiveIncludeRemainsUnresolved();
            },
            'mouse-code-action': assertIncludeCaseQuickFixMouseClickIsLocalAndUndoable,
            'line-comment': assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly,
            'comment-roundtrip': assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody,
            'comment-opaque': assertCommentOpaqueProvidersAndToggleAreScoped,
            'line-comment-readonly': assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck,
            'ctrl-slash': assertRendererCtrlSlashFiresColumnZeroComment,
            'ctrl-slash-suggest': assertRendererCtrlSlashFiresColumnZeroCommentWhileSuggestVisible,
            'inline-choice-cancel': assertRendererInlineChoiceCancelKeysPreserveSource,
            'completion-backspace': assertRendererCompletionBackspaceKeepsFixedColumns,
            'merge-choice': assertAdjacentFieldMergeIsChosenAndUndoable,
            'empty-field-input': assertEmptyFieldTypingAlignsWithoutTab,
            'keyword-title': assertVerifiedKeywordAliasIsTransactional,
            'keyword-alias': assertVerifiedKeywordAliasIsTransactional,
            'keyword-contact': assertContactOptionsDoNotDuplicateOrRemoveComments,
            'large-node-edit': assertLargeNodeBlockKeepsSchemaAfterEdit,
            'overlapping-schema': assertOverlappingSchemaTabAndFormatAreByteStable,
            'snippet-tab': assertRendererTabKeepsSnippetPlaceholderNavigation,
            'multiline-tab': assertRendererMultiLineSelectionUsesNativeTab,
            'comma-tab': assertCommaTabRequiresExplicitConversionAndUndo,
            'official-corpus': assertOfficialFormatCorpusFailsClosedInRealHost,
            'hover-functional': assertFunctionalHoverMatrix,
            'hover-language-switch': async () => {
                const config = vscode.workspace.getConfiguration('lsdyna');
                const previous = config.inspect('language').globalValue;
                try {
                    for (const language of ['auto', 'en', 'zh-cn']) {
                        await config.update('language', language, vscode.ConfigurationTarget.Global);
                        await assertFunctionalHoverMatrix();
                    }
                } finally {
                    await config.update('language', previous, vscode.ConfigurationTarget.Global);
                }
            },
            'official-choice': assertOfficialFieldChoiceMouseFlowIsDiscoverableAndUndoable,
            'keyword-structure': assertKeywordStructureRepairMouseFlowIsRevalidatedAndUndoable,
            'field-comments': assertFieldCommentsAreDiscoverableAndUndoable,
            'curve-preview': assertHoneycombCurvePreview,
        };
        assert.ok(scenarios[focusedScenario], `Unknown focused scenario: ${focusedScenario}`);
        await scenarios[focusedScenario]();
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        console.log(`Editor safety focused Extension Host: ${focusedScenario} passed`);
        return;
    }

    const caseInsensitiveIncludes = fs.existsSync(path.join(workspaceRoot, 'sub/part.key'));
    assert.ok(fs.existsSync(path.join(workspaceRoot, 'Sub/Part.key')), 'Include case fixture must exist');
    const caseResults = [];
    const scenarios = [
        assertPassiveOperationsDoNotWrite,
        assertSemanticEvidenceGatesInTheActualHost,
        assertCustomKeywordOwnershipInTheActualHost,
        assertCellNavigationBelongsToTheOpenDocument,
        assertEntityReferencesWebviewActivatesAndQueries,
        assertLargeFileCustomEditorOpensReadonly,
        assertFunctionalHoverMatrix,
        assertKeywordStructureRepairMouseFlowIsRevalidatedAndUndoable,
        assertOfficialFieldChoiceMouseFlowIsDiscoverableAndUndoable,
        assertCompletionAcceptCancelIsLocalAndUndoable,
        assertCompletionMixedCursorsFailClosed,
        assertMultiCursorNavigationCommandsFailClosed,
        assertMultiCursorDeleteCommandsFailClosed,
        assertRendererMultiCursorKeysStayNativeAndUndoable,
        assertRendererAltClickMultiCursorActionsAreAtomic,
        assertRendererMouseDragSelectionsAreScopedAndUndoable,
        assertRendererContextMenuPasteAndCutAreScopedAndUndoable,
        assertCellDeleteCannotModifyReadonlyDeck,
        assertCellDeleteAndEnterUseCurrentExternalVersion,
        assertTypeAfterExternalReloadCannotCollapseColumns,
        assertCellDeleteAndBackspaceAreLocalAndUndoable,
        assertAdjacentFieldMergeIsChosenAndUndoable,
        assertRendererInlineChoiceCancelKeysPreserveSource,
        assertRendererCompletionBackspaceKeepsFixedColumns,
        assertEmptyFieldTypingAlignsWithoutTab,
        assertLargeNodeBlockKeepsSchemaAfterEdit,
        assertOverlappingSchemaTabAndFormatAreByteStable,
        assertRendererTabKeepsSnippetPlaceholderNavigation,
        assertRendererMultiLineSelectionUsesNativeTab,
        assertEmptyCellBackspaceMovesWithoutWriting,
        assertSecondDeleteRemovesNowEmptyCardRow,
        assertCommaDeleteUsesNativeUndoableEditing,
        assertEnterIsAtomicAndUndoable,
        assertVerifiedKeywordAliasIsTransactional,
        assertKeywordOptionsCannotModifyReadonlyDeck,
        assertKeywordManagerRemainsBoundWhenEditorFocusChanges,
        assertContactOptionsDoNotDuplicateOrRemoveComments,
        assertParameterRenameIsDocumentLocalAndUndoable,
        assertParameterRenameKeepsFixedColumns,
        assertParameterRenameRendererCancelAndAcceptAreScoped,
        ...(caseInsensitiveIncludes ? [assertIncludeCaseQuickFixIsLocalAndUndoable,
        assertIncludeCaseQuickFixMouseClickIsLocalAndUndoable,
        assertStaleIncludeCaseQuickFixFailsClosed,
        assertIncludeCaseQuickFixCancelIsNoOp,
        assertIncludeCaseQuickFixPreviewIsNonMutating,
        assertIncludeCaseActionRevalidatesAfterMenuWait,
        assertIncludeCaseActionRevalidatesAfterCaseOnlyRename,
        assertIncludeCaseQuickFixCannotModifyReadonlyDeck,
        assertIncludeCaseActionDoesNotOverwriteMenuTimeEdit] : [assertCaseSensitiveIncludeRemainsUnresolved]),
        assertCellTypeIsLocalAndUndoable,
        assertCommaTabRequiresExplicitConversionAndUndo,
        assertOverWidthTypeIsRejectedAtomically,
        assertFormatOnSaveScopeAndUndo,
        assertStandardFormattingEntrypointsAreUnclaimed,
        assertSaveAllDoesNotFormatInactiveDocuments,
        assertExplicitFormattingIsScopedAndUndoable,
        assertOverlappingFormatSelectionsAreAtomicAndUndoable,
        assertOnBlurFormattingTracksOnlyTheActiveCondition,
        assertOnBlurFormattingCannotModifyReadonlyDeck,
        assertOnBlurFormattingCannotModifyOsReadonlyDeck,
        assertOnBlurFormattingUsesCurrentExternalVersion,
        assertRapidCloseDuringOnBlurCheckIsNonMutating,
        assertAutoSaveFormatIsLocalAndUndoable,
        assertCommittedImeTextIsEditorLocalAndUndoable,
        assertRendererImeCompositionIsLocalAndUndoable,
        assertRendererImeCompositionCancelRestoresCell,
        assertRendererImeCompositionOverWidthIsRejected,
        assertOfficialFormatCorpusFailsClosedInRealHost,
        assertInteractiveLatencyBaseline,
        assertPasteIntoSelectedCellKeepsColumns,
        assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly,
        assertLineCommentEmptyLineIsNoop,
        assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo,
        assertLineCommentMultiCursorIsAtomicAndSingleUndo,
        assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode,
        assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody,
        assertCommentOpaqueProvidersAndToggleAreScoped,
        assertLineCommentFallsThroughForNonLsdynaDocument,
        assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck,
        assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged,
        assertRendererCtrlSlashFiresColumnZeroComment,
        assertRendererCtrlSlashFiresColumnZeroCommentWhileSuggestVisible,
        assertFieldCommentsAreDiscoverableAndUndoable,
        assertHoneycombCurvePreview,
    ];
    const remaining = process.env.LSDYNA_EDITOR_SAFETY_AFTER_IME === '1';
    const resumed = process.env.LSDYNA_EDITOR_SAFETY_RESUME
        ? JSON.parse(fs.readFileSync(process.env.LSDYNA_EDITOR_SAFETY_RESUME, 'utf8')) : null;
    const required = scenarios.filter(item => item !== assertInteractiveLatencyBaseline && item !== assertRendererContextMenuPasteAndCutAreScopedAndUndoable).map(item => item.name);
    if (resumed) {
        assert.ok(resumed.reused.every(name => required.includes(name)));
        assert.strictEqual(resumed.target, `${process.platform}-${process.arch}`);
        assert.strictEqual(resumed.version, vscode.version);
        assert.strictEqual(resumed.vsixSha256, require('node:crypto').createHash('sha256').update(fs.readFileSync(process.env.LSDYNA_TEST_VSIX)).digest('hex'));
    }
    const selected = remaining ? scenarios.slice(scenarios.indexOf(assertCommittedImeTextIsEditorLocalAndUndoable) + 1) : scenarios;
    for (const scenario of selected) {
        if (resumed?.reused.includes(scenario.name)) {
            caseResults.push({ name: scenario.name, status: 'passed', reused: true, sourceRun: resumed.sourceRun });
            console.log(JSON.stringify(caseResults[caseResults.length - 1]));
            continue;
        }
        if (scenario === assertInteractiveLatencyBaseline && process.env.LSDYNA_CI_FUNCTIONAL_ONLY === '1') {
            const excluded = { name: scenario.name, status: 'unverified', required: false, reason: 'Performance is outside CI acceptance' };
            caseResults.push(excluded);
            console.log(JSON.stringify(excluded));
            continue;
        }
        // Native system menus are optional desktop checks, available through the focused entry.
        if (scenario === assertRendererContextMenuPasteAndCutAreScopedAndUndoable) {
            const optional = { name: scenario.name, status: 'unverified', required: false,
                reason: 'Optional desktop check: run LSDYNA_EDITOR_SAFETY_ONLY=mouse-context-menu explicitly' };
            caseResults.push(optional);
            console.log(JSON.stringify(optional));
            continue;
        }
        try {
            await scenario();
            caseResults.push({ name: scenario.name, status: 'passed' });
        } catch (error) {
            if (error.code !== 'LSDYNA_CLIPBOARD_UNAVAILABLE' ||
                process.env.LSDYNA_EDITOR_SAFETY_REPORT_ENVIRONMENT_GAPS !== '1') throw error;
            caseResults.push({ name: scenario.name, status: 'unverified', reason: error.message });
        }
        console.log(JSON.stringify(caseResults[caseResults.length - 1]));
    }
    fs.writeFileSync(path.join(workspaceRoot, 'host-results.json'), JSON.stringify(caseResults, null, 2));
    if (resumed && process.env.LSDYNA_TEST_VSIX_EVIDENCE) {
        fs.writeFileSync(path.join(process.env.LSDYNA_TEST_VSIX_EVIDENCE, 'editor-recovery.json'),
            JSON.stringify({ ...resumed, cases: caseResults }, null, 2));
    }
    if (remaining && process.env.LSDYNA_TEST_VSIX_EVIDENCE) {
        fs.writeFileSync(path.join(process.env.LSDYNA_TEST_VSIX_EVIDENCE, 'editor-remaining.json'), JSON.stringify({
            required: scenarios.filter(item => item !== assertInteractiveLatencyBaseline && item !== assertRendererContextMenuPasteAndCutAreScopedAndUndoable).map(item => item.name),
            cases: caseResults,
        }, null, 2));
    }
    const gaps = caseResults.filter(item => item.required !== false && item.status !== 'passed');
    if (gaps.length) throw new Error('Host acceptance incomplete: ' + gaps.map(item => item.name).join(', '));
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    console.log(`Editor safety Extension Host: ${caseResults.filter(item => item.status === 'passed').length} scenarios passed; 1 optional desktop scenario unverified`);
}

async function run() {
    const originalClipboardText = await vscode.env.clipboard.readText();
    try { return await runScenarios(); }
    finally { await writeClipboardText(originalClipboardText); }
}

module.exports = { run, connectWorkbenchDevTools, dispatchRendererKey, waitForRendererEditorFocus,
    getRendererEditorPositionPoint, dispatchRendererMouseClick };
