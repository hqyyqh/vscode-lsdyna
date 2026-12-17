import {
    OPTION_SWITCH_MAX_DATA_RECORDS, OPTION_SWITCH_MAX_PHYSICAL_LINES, applyKeywordOptionViewModel,
    blockedKeywordOptionSwitchPlan, buildKeywordManagerCatalogPlan, buildKeywordOptionSwitchPlan,
    buildKeywordOptionViewModel, buildKeywordOptionsViewState, chooseKeywordOptionsQuickPickLegacy,
    collectOptionSwitchBlock, completeKeywordManagerInstances, isKeywordManagerUnauditedCatalogAllowed,
    keywordCardsManagedLines, keywordLineWithTargetSpelling, keywordManagerCapabilityProjection,
    keywordManagerDisplayName, keywordManagerEditField, keywordManagerExpandNativeInstances,
    keywordManagerFieldProjection, keywordManagerHasStaging, keywordManagerHelpState,
    keywordManagerInferCatalogSelectorSelections, keywordManagerInstanceDirectories,
    keywordManagerInstanceFileState, keywordManagerInstances, getCatalogFailure,
    keywordManagerCatalogCatalogForm, keywordManagerCatalogEffectiveFormRules,
    keywordManagerCatalogEquivalentSpellings, keywordManagerCatalogExplicitSpellingSelections,
    keywordManagerCatalogFormFingerprint, keywordManagerCatalogNativeFormRule, keywordManagerCatalogNativeFormRules,
    keywordManagerCatalogRules, keywordManagerCatalogSelectorRule, keywordManagerCatalogSelectorSpelling,
    keywordManagerCatalogSourceRecordCompatible, keywordManagerNativeFileSelection,
    keywordManagerNativeInstanceCounts, keywordManagerPrepareCatalogInputFormLayout,
    keywordManagerPrepareCatalogInputFormLayoutForRule, keywordManagerPrepareCatalogSelectorLayout,
    keywordManagerReadFieldHelp, keywordManagerReadonlyUri, keywordManagerReplacementMatchesTarget,
    keywordManagerResolveCatalogSelectorState, keywordManagerResolveSchemaField,
    keywordManagerStageFieldDrafts, keywordManagerTypeKey, keywordOptionBlockSha256,
    keywordOptionEmptyViewState, keywordOptionLayoutCandidate, keywordOptionLayoutProfile,
    keywordOptionPlanDetails, keywordOptionProductLabels, keywordOptionTarget,
    keywordOptionsEditorForModel, keywordOptionsState, keywordSpellingFromLine, legacyOptionRecord,
    legacyPrefixOptionCards, locateKeywordManagerSource, lookupOperationalKeywordOptionGrammar,
    lookupWithActiveTitleOptions, managedPrefixCommentReplacements, managerHelpLookups,
    nativeBatchFixedBinding, nativeFileLayoutCards, nativeFileLayoutKind, openKeywordManagerManual,
    optionSwitchCardFromRecord, optionSwitchCommentAnalysis, optionSwitchCommentLine,
    optionSwitchReplacement, prepareKeywordManagerInstances, readNativeFileField,
    selectVerifiedSourceRecords, verifiedPrefixCardsForSelection,
} from './keywordOptions/keywordOptions';
import {
    handleLineCommentToggle, planLineCommentToggle,
} from './editing/lineComments';
import {
    HOVER_TRUST, cacheLimitBytes, cacheLimitMilliseconds, getFileIndexForDocument,
    isDocumentReadonlyForAutomaticEdit, isLsdynaUri, setFileIndexForTesting, startLanguageClient,
} from './workspace';
import {
    clearSumatraPathCache,
} from './presentation/manualReader';
import {
    collectIncludeDecorationSets, collectIncludeDocumentLinks, collectKeywordDecorationRanges,
    createIncludeDecorationTypes, createLatestDocumentRequestGuard, findIncludeFileLines, isIncludeLine,
    updateDocumentPresentationAfterChange,
} from './presentation/documentLinks';
import {
    collectLineLengthDiagnostics,
} from './project/includeDirectives';
import {
    chooseKeywordOptionsForEditor, collectIncludePathCaseDiagnostics, collectIncludePathLengthDiagnostics,
    setResolveIncludeWithCaseCheckForTesting, updateDocumentDiagnostics,
} from './diagnostics/includeDiagnostics';
import {
    cacheEffectiveSearchPathsFromSnapshot, cacheFileIndexesFromSnapshot, cacheReferenceIndexFromSnapshot,
    clearEffectiveSearchPathCacheForTesting, clearMainDeckContextForDocument,
    clearReferenceIndexCacheForTesting, clearReferenceIndexForRoot, getMainDeckContextForDocumentPath,
    handleSelectMainDeckContextCommand, refreshScannedProjectStructure, setMainDeckContextForDocument,
    setReferenceQueryClientForTesting, setReferenceSnapshotLoaderForTesting,
} from './project/projectIndexes';
import {
    buildMainDeckContextHoverMarkdown, getReferenceIndexForDocument,
} from './hover/referenceHover';
import {
    getEffectiveSearchPaths, getSearchPath,
} from './project/includeSearchPaths';
import {
    LsdynaParameterCodeLensProvider, LsdynaParameterCompletionProvider, collectIncludeFiles,
    createActiveDocumentDebouncer, endLineOfCurrentKeyword, findNextKeyword, findNextKeywordInDocument,
    findPreviousKeyword, findPreviousKeywordInDocument, getFilenameFromDocument, getFilenameFromKeyword,
    searchFileFromPaths, startLineOfCurrentKeyword,
} from './navigation/parameterCompletion';
import {
    findParameterDefinitions,
} from './navigation/parameterDefinitions';
import {
    LsdynaDefinitionProvider, LsdynaReferenceProvider, LsdynaRenameProvider, findParameterReferences,
    getParameterAtCursor,
} from './navigation/parameterNavigation';
import {
    LsdynaFieldHoverProvider,
} from './hover/fieldHover';
import {
    LsdynaKeywordOptionsCodeLensProvider, appendManualLinks, beginHoverRequest,
    buildManualChapterPickItems, buildUnknownKeywordHoverMarkdown, compactHoverCard,
    getCardInfoForDocumentLineWithSuggest, getFieldHoverMenuState, handleDisableFieldHover,
    handleHoverAction, handleMuteFieldHoverSession, handlePickSimilarKeywordHelpCommand,
    handleToggleFieldHover, isFieldHoverEffective, pickManualChapter, pickManualLocation,
    rememberSimilarKeywordChoice, resetFieldHoverQuietStateForTesting, resolveKeywordLookupWithSuggest,
    setSessionFieldHoverMutedForTesting, toggleCurveHover,
} from './hover/hoverActions';
import {
    LsDynaFoldingProvider, LsdynaKeywordSymbolProvider,
} from './activation';
import {
    getOpaqueCommentLocation, isActiveLsdynaSemanticLocation, keywordStructureState,
    parseKeywordBlocksFromDocumentAsync, prepareDocumentPresentation, readyCardEditBlockIndex,
    shouldSkipAutomaticDocumentScan,
} from './presentation/documentPresentation';
import {
    getManualChapterPresentation, getStructuredManualContext,
} from './hover/manualContext';
import {
    LsdynaFileDecorationProvider, LsdynaIncludePathCaseCodeActionProvider,
    LsdynaUnknownKeywordCodeActionProvider, collectUnknownKeywordsFromDocument,
    handleAddAllUnknownKeywordsInFileCommand, handleAddCustomValidKeywordCommand,
    isIncludeFilenameCompletionContext, resolveCustomValidKeywordArg,
} from './presentation/fileActions';
import {
    LsdynaFieldCompletionProvider, LsdynaIncludeCompletionProvider, LsdynaKeywordCompletionProvider,
    findNextDataLineInKeywordBlock, getCardFieldsForLine, getReadOnlyNavigationFields,
} from './hover/completion';
import {
    createPathEntryFormatEdit, formatLineErrorObserverForTesting, formatLineIfNeeded,
    formatPathEntryIfNeeded, getPathEntryRange, handleEnterIndentationRemoval, isFormattingLine,
    isIncludeFileKeyword, isSingleEightyColumnCard, matchesConfiguredReadonlyPattern,
    setFormatLineErrorObserverForTesting, splitIncludePathEntry,
} from './editing/lineFormatting';
import {
    CARD_CELL_A_SELECTION_GRACE_MS, CARD_IME_CANCEL_SETTLE_MS, CARD_NATIVE_EDIT_SETTLE_MS,
    CELL_SELECTION_QUIET_MS, activeEditorWasUndefined, cardCellASelectionGraceRemaining,
    cardCellCompositions, cellSelectionSyncTimer, handleActiveEditorChangeForFormatting,
    handleSelectionChange, handleTabAlignment, isDocumentStillOpenInTextTab, markCardCellA,
    waitForCellSelectionQuietPeriod, waitForPendingCardCellPostEdit,
} from './editing/cellNavigation';
import {
    applyCardCellLineDelete, cancelCardCellComposition, handleCardCellDelete, handleCardCellPostEdit,
    handleCardCellType,
} from './editing/cellEditing';
import {
    applyCardCellLineEdit, finalizeCardCellComposition, planCardCellComposition,
} from './editing/compositionEdits';
import {
    cardCellEditGuard, cellNavigationState, clearInlineEditChoiceSession, compactLinePreview,
    ensureCardCellEditGuard, executeNativeTab, fixedCellPreview, hasRecentCardCellSelectionGrace,
    inlineEditChoiceSequence, isInlineEditChoiceSessionValid, isTabSelectionEligible,
    startInlineEditChoiceSession,
} from './editing/choiceSession';
import {
    buildStatusDashboardDiagnosticItems,
} from './presentation/statusDashboard';
import {
    clientProjectCacheStats,
} from './project/projectEviction';
import {
    buildTablePreviewReferenceKey, cacheRemovalTotals, clearClientProjectSemanticCaches,
    clearTablePreviewViewsForTesting, getTablePreviewViewForReference,
    handleClearProjectIndexCachesCommand, handleSetTablePreviewViewCommand, keywordManagerRefreshLine,
    prepareReferenceDirectory, releaseLiveFileIndexForClosedDocument, setTablePreviewViewForReference,
    trackKeywordManagerSourceChange, updateActiveFileIndexForDocumentChange,
} from './project/projectCache';
import {
    activeLargeFileViewerUri, activeUnsynchronizedLargeFileUri, fieldReferenceAtPosition,
    resolveFieldReferenceNavigation, resolveRegistryReferenceNetwork,
    shouldResolveParameterDefinitionAtPosition,
} from './navigation/referenceNavigation';
import {
    handleIndexedEntityIdQueryCommand, handleWorkspaceReferenceSearchCommand, indexedEntityResultItems,
    inferIndexedEntityQueryTarget, isEntityReferenceNavigationPosition, prepareIndexedEntityQuerySnapshot,
    presentIndexedEntityQueryResult, refreshCurrentEntityQueryAfterProjectScan,
    refreshCurrentEntityReferenceQuery, refreshStoredEntityReferenceQuery,
    resolveEntityReferenceCursorEditor, resolveIndexedEntityQueryScope, resolveWorkspaceReferenceSearch,
    workspaceReferenceSearchPosition,
} from './navigation/entityQueries';
import {
    documentUriIdentity, keywordStructureCatalog,
} from './navigation/parameterContext';
import {
    buildLiveRegistryReferenceFileIndex,
} from './project/liveReferenceFiles';
import {
    MAXIMUM_PREFIX_CARD_POSITION_LINES, buildCardCommentNoticeMarkdown, buildControlConditionMarkdown,
    buildKeywordSemanticAdviceMarkdown, buildKeywordStructureIssueMarkdown, buildPrefixLayoutIssueMarkdown,
    cardCommentNoticeAppliesToField, cardCommentRewriteRequest, collectBoundedPrefixDataRecords,
    getKeywordSemanticAdviceForDocument, handleCheckKeywordStructureCommand, keywordSemanticAdviceCache,
    keywordStructureCheckLink, keywordStructureCheckMessage, keywordStructureCheckRequest,
    keywordStructureDefiniteLabel, keywordStructureRepairRequest, semanticApplicabilityPresentation,
} from './diagnostics/keywordStructure';
import {
    buildFieldHelpMarkdown, keywordHoverMarkdown,
} from './hover/keywordHelp';
import {
    buildProvisionalManualContext, inlineSemanticLabel, keywordOptionIsSupported, supportedKeywordOptions,
} from './hover/keywordSupport';
import {
    CARD_COMMENT_REWRITE_MAX_DATA_LINES, CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
    KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument,
    boundedCardCommentRewriteEnd, cacheKeywordStructureAnalysis, estimateKeywordStructureAnalysisBytes,
    getCachedKeywordStructureAnalysis, handleOpenSemanticEvidenceCommand, keywordStructureAnalysisCache,
    keywordStructureDiagnosticIdentity, semanticEvidenceFailureMessage,
    semanticEvidenceLocationPresentation, semanticEvidencePageLinks,
} from './diagnostics/structureAnalysis';
import {
    KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES, KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES,
    semanticEvidenceResolver,
} from './hover/fieldContext';
import {
    CARD_COMMENT_REWRITE_MAX_EDITS, CARD_COMMENT_REWRITE_MAX_TEXT_BYTES,
    LsdynaKeywordCardsCodeActionProvider, buildOfficialFieldChoiceCompletionItems,
    buildOfficialFieldChoiceHoverMarkdown, buildVerifiedConditionalCardEditMarkdown, cardCommentLabelCase,
    cardNumbersLabel, editorQuickSuggestionsOtherEnabled, handleAddVerifiedConditionalCardsCommand,
    handleInsertVerifiedMissingRecordsCommand, handlePickOfficialFieldValueCommand,
    handleRebuildCardCommentsCommand, handleUpdateKeywordCardsCommand, keywordCardMaintenanceAction,
    mostCommonCardCommentValue, officialChoiceRoleLabel, planCardCommentRewriteForDocument,
    planKeywordCardMaintenance, planOfficialFieldChoicesForDocument, planPreparedOfficialFieldChoices,
    planVerifiedConditionalCardsForDocument, prepareFieldInteraction, shouldPreserveTextCardLine,
    showCardCommentRewriteStatus, showOfficialFieldChoiceStatus, showVerifiedCardEditStatus,
    tabMeaningCandidateDetail,
} from './editing/cardMaintenance';
import {
    inlineEditChoiceSession,
} from './editing/choiceState';
import {
    LsdynaEditChoiceCompletionProvider, applyInlineEditChoice, cancelInlineEditChoiceSession,
    handleCardCellTypeWithNavigation, startEmptyCellBoundaryTypeChoice,
} from './editing/editChoices';
const {
    createProjectDiagnosticStore, collectProjectDiagnostics, publishProjectDiagnostics,
} = require('../services/projectDiagnosticStore');
const { LsdynaIncludeTreeProvider, normalizePathKey, formatBytes } = require('../providers/includeTreeProvider');
const { LsdynaKeywordIndexProvider } = require('../providers/keywordIndexProvider');
const { createProjectIndexLoader } = require('../../worker/projectIndexLoader');
const { createIncludePathSuggestTrigger } = require('../services/includePathSuggestTrigger');
const { generateCommentLine, resolveCommentCard } = require('../../core/completion/fieldComment');
const {
    extractSmartTokens, planAlignedLine, alignLineText, planAutomaticAlignment, hasDeclaredDefault,
    canOmitTrailingFields, parseTabValueOrder, analyzeTabLineInterpretation, valueOrderFieldIndexAtCaret,
} = require('../../core/edit/cardLineAlignment');
const {
    cardCellOwnedEditDepth,
    cardCellPostEditBarriers,
    beginCardCellOwnedEdit,
    endCardCellOwnedEdit,
    isCardCellOwnedEdit,
    beginCardCellPostEditBarrier,
    waitForCardCellPostEdit,
    cardCellTypingSessions,
    clearCardCellTypingSession,
    canContinueCardCellTypingSession,
    rememberCardCellTypingSession,
} = require('../services/cardCellEditSession');
const cardCellModel = require('../../core/edit/cardCellModel');
const { countInsertedLineBreaks, updateKeywordBlocksAfterDocumentChange } = require('../services/documentBlockChanges');
const {
    getRelaxedModelEvidenceV1Catalog,
} = require('../../core/semantics/relaxedModelEvidenceV1');
const {
    resolveProvisionalFieldHelp,
} = require('../../core/semantics/provisionalFieldHelp');
const {
    getKeywordSemanticAdvice,
    predicateFieldsForCardAdvice,
} = require('../../core/semantics/manualSemanticAdvisor');
const {
    buildSemanticDocumentContext,
} = require('../../core/semantics/semanticDocumentContext');
const {
    getManualSemanticCatalog,
} = require('../../core/semantics/manualSemanticCatalog');
const {
    semanticEvidenceTargets,
    semanticEvidenceTargetLabel,
} = require('../../core/semantics/semanticEvidencePresentation');
const {
    SemanticEvidenceResolver,
} = require('../../core/semantics/semanticEvidenceResolver');
const {
    DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
    KeywordStructureCatalog,
    analyzeKeywordStructureLines,
} = require('../../core/structure');
const {
    createActiveFieldChoiceController,
    officialFieldChoiceCommandRequest,
} = require('../services/activeFieldChoiceController');
const {
    planLsdynaFormatting,
    mapPositionThroughFormattingEdits,
} = require('../services/lsdynaFormatting');
const {
    planVerifiedConditionalCards,
} = require('../../core/semantics/cardEditPlanner');
const { createOfficialFieldChoicePicker } = require('../services/officialFieldChoicePicker');
const {
    planOfficialFieldChoices,
} = require('../../core/semantics/officialFieldChoicePlanner');
const { readCardCellCompositionText, planCompositionForCard } = require('../../core/edit/cardCellComposition');
const {
    LINE_COMMENT_TOGGLE_LIMITS,
} = require('../../core/edit/lineCommentToggle');
const {
    OPTION_SWITCH_MAX_BYTES,
    planOptionSwitch,
    planProvisionalOptionSwitch,
} = require('../../core/options/optionSwitchPlanner');
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
const {
    getCatalogInputFormCatalogV4,
} = require("../../core/semantics/catalogInputFormCatalogV4");
const {
    loadKeywordOptionGrammarRuntime,
    lookupKeywordOptionGrammar,
} = require('../../core/options/keywordOptionGrammarCatalog');
const { evaluateOptionGrammar } = require('../../core/options/optionGrammarEvaluator');

// Exported for unit testing
function keywordStructureAnalysisCacheStatsForTesting(document) {
    const cache = keywordStructureAnalysisCache.get(document);
    return {
        entries: cache?.values?.size || 0,
        bytes: cache?.bytes || 0,
        maximumEntries: KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES,
        maximumBytes: KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES,
    };
}

// Functions stay writable for host tests that replace a dependency.
export const _internals: any = {
    prepareKeywordManagerInstances, completeKeywordManagerInstances, planLineCommentToggle,
    handleLineCommentToggle, startLanguageClient, clearSumatraPathCache, publishProjectDiagnostics,
    collectProjectDiagnostics, collectIncludeDecorationSets, createIncludeDecorationTypes,
    createLatestDocumentRequestGuard, collectKeywordDecorationRanges, collectIncludeDocumentLinks,
    collectLineLengthDiagnostics, collectIncludePathLengthDiagnostics, collectIncludePathCaseDiagnostics,
    updateDocumentDiagnostics, setResolveIncludeWithCaseCheckForTesting, cacheFileIndexesFromSnapshot,
    cacheEffectiveSearchPathsFromSnapshot, cacheReferenceIndexFromSnapshot,
    clearReferenceIndexCacheForTesting, clearReferenceIndexForRoot, getMainDeckContextForDocumentPath,
    refreshScannedProjectStructure, setMainDeckContextForDocument, clearMainDeckContextForDocument,
    handleSelectMainDeckContextCommand, buildMainDeckContextHoverMarkdown,
    clearEffectiveSearchPathCacheForTesting, getEffectiveSearchPaths, createActiveDocumentDebouncer,
    collectIncludeFiles, findParameterDefinitions, findParameterReferences, LsdynaDefinitionProvider,
    LsdynaReferenceProvider, LsdynaRenameProvider, findIncludeFileLines, LsdynaIncludeTreeProvider,
    LsdynaFieldHoverProvider, isFieldHoverEffective, getFieldHoverMenuState,
    setSessionFieldHoverMutedForTesting, resetFieldHoverQuietStateForTesting,
    handleMuteFieldHoverSession, handleDisableFieldHover, handleToggleFieldHover,
    LsdynaParameterCodeLensProvider, LsdynaKeywordOptionsCodeLensProvider, LsdynaKeywordIndexProvider,
    LsdynaKeywordSymbolProvider, LsDynaFoldingProvider, getFilenameFromDocument, getSearchPath,
    getParameterAtCursor, isIncludeLine, isLsdynaUri, findNextKeywordInDocument,
    findPreviousKeywordInDocument, shouldSkipAutomaticDocumentScan, setFileIndexForTesting,
    startLineOfCurrentKeyword, endLineOfCurrentKeyword, getStructuredManualContext,
    getManualChapterPresentation, buildManualChapterPickItems, pickManualChapter, appendManualLinks,
    pickManualLocation, getFilenameFromKeyword, searchFileFromPaths, findNextKeyword,
    findPreviousKeyword, createProjectIndexLoader, chooseKeywordOptionsForEditor,
    LsdynaFileDecorationProvider, normalizePathKey, LsdynaIncludeCompletionProvider,
    isIncludeFilenameCompletionContext, createIncludePathSuggestTrigger,
    LsdynaIncludePathCaseCodeActionProvider, LsdynaUnknownKeywordCodeActionProvider,
    handleAddCustomValidKeywordCommand, handleAddAllUnknownKeywordsInFileCommand,
    handlePickSimilarKeywordHelpCommand, buildUnknownKeywordHoverMarkdown, rememberSimilarKeywordChoice,
    getCardInfoForDocumentLineWithSuggest, resolveKeywordLookupWithSuggest,
    collectUnknownKeywordsFromDocument, resolveCustomValidKeywordArg, LsdynaFieldCompletionProvider,
    LsdynaParameterCompletionProvider, getCardFieldsForLine, getReadOnlyNavigationFields,
    generateCommentLine, handleEnterIndentationRemoval, findNextDataLineInKeywordBlock, planAlignedLine,
    alignLineText, formatLineIfNeeded, setFormatLineErrorObserverForTesting, handleTabAlignment,
    handleSelectionChange, handleActiveEditorChangeForFormatting, handleCardCellDelete,
    handleCardCellType, waitForCardCellPostEdit, applyCardCellLineEdit, ensureCardCellEditGuard,
    cardCellModel, getPathEntryRange, splitIncludePathEntry, formatPathEntryIfNeeded,
    LsdynaKeywordCompletionProvider, buildStatusDashboardDiagnosticItems, getOpaqueCommentLocation,
    isActiveLsdynaSemanticLocation, clientProjectCacheStats, getFileIndexForDocument,
    clearClientProjectSemanticCaches, cacheRemovalTotals, handleClearProjectIndexCachesCommand,
    cacheLimitBytes, cacheLimitMilliseconds, fieldReferenceAtPosition, resolveFieldReferenceNavigation,
    resolveRegistryReferenceNetwork, resolveWorkspaceReferenceSearch,
    handleWorkspaceReferenceSearchCommand, workspaceReferenceSearchPosition,
    resolveIndexedEntityQueryScope, indexedEntityResultItems, inferIndexedEntityQueryTarget,
    isEntityReferenceNavigationPosition, resolveEntityReferenceCursorEditor,
    activeUnsynchronizedLargeFileUri, activeLargeFileViewerUri, presentIndexedEntityQueryResult,
    handleIndexedEntityIdQueryCommand, refreshCurrentEntityReferenceQuery,
    refreshStoredEntityReferenceQuery, prepareIndexedEntityQuerySnapshot,
    refreshCurrentEntityQueryAfterProjectScan, shouldResolveParameterDefinitionAtPosition,
    documentUriIdentity, buildTablePreviewReferenceKey, getTablePreviewViewForReference,
    setTablePreviewViewForReference, clearTablePreviewViewsForTesting, handleSetTablePreviewViewCommand,
    updateKeywordBlocksAfterDocumentChange, updateActiveFileIndexForDocumentChange,
    releaseLiveFileIndexForClosedDocument, HOVER_TRUST, prepareReferenceDirectory,
    setReferenceSnapshotLoaderForTesting, setReferenceQueryClientForTesting,
    getReferenceIndexForDocument, parseKeywordBlocksFromDocumentAsync,
    buildLiveRegistryReferenceFileIndex, buildControlConditionMarkdown, buildFieldHelpMarkdown,
    getRelaxedModelEvidenceV1Catalog, buildProvisionalManualContext, resolveProvisionalFieldHelp,
    getKeywordSemanticAdviceForDocument, keywordSemanticAdviceCache, getKeywordSemanticAdvice,
    predicateFieldsForCardAdvice, buildSemanticDocumentContext, inlineSemanticLabel,
    semanticApplicabilityPresentation, semanticEvidencePageLinks, getManualSemanticCatalog,
    semanticEvidenceTargets, semanticEvidenceTargetLabel, semanticEvidenceLocationPresentation,
    buildKeywordSemanticAdviceMarkdown, semanticEvidenceFailureMessage,
    handleOpenSemanticEvidenceCommand, semanticEvidenceResolver, SemanticEvidenceResolver,
    keywordHoverMarkdown, supportedKeywordOptions, keywordOptionIsSupported,
    cardCommentNoticeAppliesToField, buildCardCommentNoticeMarkdown, cardCommentRewriteRequest,
    analyzeKeywordStructureForDocument, DEFAULT_STRUCTURE_SOURCE_PROFILE_EN, KeywordStructureCatalog,
    analyzeKeywordStructureLines, keywordStructureCatalog, KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES,
    boundedCardCommentRewriteEnd, CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES, readyCardEditBlockIndex,
    getCachedKeywordStructureAnalysis, keywordStructureAnalysisCache,
    CARD_COMMENT_REWRITE_MAX_DATA_LINES, cacheKeywordStructureAnalysis,
    estimateKeywordStructureAnalysisBytes, KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES,
    KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES, buildKeywordStructureIssueMarkdown,
    keywordStructureCheckLink, keywordStructureCheckRequest, keywordStructureDefiniteLabel,
    keywordStructureRepairRequest, keywordStructureDiagnosticIdentity, keywordStructureCheckMessage,
    handleCheckKeywordStructureCommand, buildPrefixLayoutIssueMarkdown, collectBoundedPrefixDataRecords,
    MAXIMUM_PREFIX_CARD_POSITION_LINES, keywordStructureAnalysisCacheStatsForTesting,
    createActiveFieldChoiceController, officialFieldChoiceCommandRequest, planLsdynaFormatting,
    mapPositionThroughFormattingEdits, buildOfficialFieldChoiceHoverMarkdown,
    buildVerifiedConditionalCardEditMarkdown, cardNumbersLabel, planVerifiedConditionalCardsForDocument,
    planVerifiedConditionalCards, showVerifiedCardEditStatus, handleAddVerifiedConditionalCardsCommand,
    showOfficialFieldChoiceStatus, handlePickOfficialFieldValueCommand, createOfficialFieldChoicePicker,
    planOfficialFieldChoicesForDocument, planOfficialFieldChoices, planCardCommentRewriteForDocument,
    cardCommentLabelCase, mostCommonCardCommentValue, CARD_COMMENT_REWRITE_MAX_EDITS,
    CARD_COMMENT_REWRITE_MAX_TEXT_BYTES, showCardCommentRewriteStatus, handleRebuildCardCommentsCommand,
    handleInsertVerifiedMissingRecordsCommand, buildOfficialFieldChoiceCompletionItems,
    editorQuickSuggestionsOtherEnabled, officialChoiceRoleLabel, extractSmartTokens, hasDeclaredDefault,
    canOmitTrailingFields, parseTabValueOrder, analyzeTabLineInterpretation, valueOrderFieldIndexAtCaret,
    tabMeaningCandidateDetail, clearInlineEditChoiceSession, cancelInlineEditChoiceSession,
    isInlineEditChoiceSessionValid, compactLinePreview, fixedCellPreview, startInlineEditChoiceSession,
    LsdynaEditChoiceCompletionProvider, applyInlineEditChoice, isIncludeFileKeyword,
    isSingleEightyColumnCard, createPathEntryFormatEdit, isFormattingLine,
    matchesConfiguredReadonlyPattern, isDocumentReadonlyForAutomaticEdit, shouldPreserveTextCardLine,
    cardCellOwnedEditDepth, cardCellPostEditBarriers, cardCellTypingSessions, cardCellCompositions,
    CARD_CELL_A_SELECTION_GRACE_MS, clearCardCellTypingSession, canContinueCardCellTypingSession,
    rememberCardCellTypingSession, beginCardCellOwnedEdit, endCardCellOwnedEdit, isCardCellOwnedEdit,
    beginCardCellPostEditBarrier, hasRecentCardCellSelectionGrace, waitForPendingCardCellPostEdit,
    markCardCellA, cardCellASelectionGraceRemaining, executeNativeTab, isTabSelectionEligible,
    CELL_SELECTION_QUIET_MS, CARD_NATIVE_EDIT_SETTLE_MS, CARD_IME_CANCEL_SETTLE_MS,
    waitForCellSelectionQuietPeriod, isDocumentStillOpenInTextTab, applyCardCellLineDelete,
    readCardCellCompositionText, planCardCellComposition, finalizeCardCellComposition,
    cancelCardCellComposition, startEmptyCellBoundaryTypeChoice, handleCardCellTypeWithNavigation,
    handleCardCellPostEdit, LINE_COMMENT_TOGGLE_LIMITS, optionSwitchReplacement,
    keywordLineWithTargetSpelling, keywordManagerReplacementMatchesTarget,
    chooseKeywordOptionsQuickPickLegacy, lookupWithActiveTitleOptions, verifiedPrefixCardsForSelection,
    keywordCardsManagedLines, legacyPrefixOptionCards, managedPrefixCommentReplacements,
    blockedKeywordOptionSwitchPlan, OPTION_SWITCH_MAX_PHYSICAL_LINES, OPTION_SWITCH_MAX_DATA_RECORDS,
    collectOptionSwitchBlock, OPTION_SWITCH_MAX_BYTES, planOptionSwitch, planProvisionalOptionSwitch,
    keywordOptionTarget, keywordOptionLayoutProfile, keywordOptionLayoutCandidate,
    optionSwitchCardFromRecord, optionSwitchCommentAnalysis, optionSwitchCommentLine,
    keywordSpellingFromLine, keywordOptionBlockSha256, keywordOptionsEditorForModel,
    locateKeywordManagerSource, openKeywordManagerManual, keywordManagerDisplayName,
    keywordManagerReadonlyUri, keywordManagerInstanceFileState, nativeFileLayoutKind,
    nativeFileLayoutCards, readNativeFileField, selectVerifiedSourceRecords, nativeBatchFixedBinding,
    keywordManagerNativeFileSelection, keywordRecordSerializer, keywordManagerNativeInstanceCounts,
    keywordManagerExpandNativeInstances, keywordManagerCatalogNativeFormRules, keywordManagerCatalogRules,
    keywordManagerCatalogCatalogForm, isKeywordManagerUnauditedCatalogAllowed, getCatalogInputFormCatalogV4,
    keywordManagerInstanceDirectories, keywordManagerInstances, keywordManagerTypeKey,
    keywordManagerCatalogFormFingerprint, keywordManagerCatalogNativeFormRule,
    keywordManagerCatalogEffectiveFormRules, keywordManagerCatalogEquivalentSpellings,
    keywordManagerCatalogSelectorRule, keywordManagerCatalogSelectorSpelling,
    keywordManagerCatalogSourceRecordCompatible, keywordManagerResolveCatalogSelectorState, legacyOptionRecord,
    keywordManagerInferCatalogSelectorSelections, keywordManagerCatalogExplicitSpellingSelections,
    keywordManagerPrepareCatalogSelectorLayout, keywordManagerPrepareCatalogInputFormLayout,
    keywordManagerPrepareCatalogInputFormLayoutForRule, keywordManagerFieldProjection,
    keywordManagerResolveSchemaField, managerHelpLookups, keywordManagerReadFieldHelp,
    keywordManagerHelpState, keywordManagerHasStaging, keywordManagerCapabilityProjection,
    keywordManagerEditField, keywordManagerStageFieldDrafts, buildKeywordOptionSwitchPlan,
    loadKeywordOptionGrammarRuntime, lookupKeywordOptionGrammar, lookupOperationalKeywordOptionGrammar,
    buildKeywordManagerCatalogPlan, buildKeywordOptionViewModel, keywordOptionProductLabels,
    keywordOptionEmptyViewState, keywordOptionPlanDetails, buildKeywordOptionsViewState,
    evaluateOptionGrammar, applyKeywordOptionViewModel, trackKeywordManagerSourceChange,
    keywordManagerRefreshLine, prepareDocumentPresentation, updateDocumentPresentationAfterChange,
    prepareFieldInteraction, planPreparedOfficialFieldChoices, beginHoverRequest, handleHoverAction,
    compactHoverCard, toggleCurveHover, planKeywordCardMaintenance, keywordCardMaintenanceAction,
    LsdynaKeywordCardsCodeActionProvider, handleUpdateKeywordCardsCommand,
};

// Object.assign would capture these values before activation and editor changes.
Object.defineProperties(_internals, {
    keywordManagerCatalogCatalogFailure: { enumerable: true, get: getCatalogFailure },
    cardCellEditGuard: { enumerable: true, get: () => cardCellEditGuard },
    inlineEditChoiceSession: { enumerable: true, get: () => inlineEditChoiceSession },
    inlineEditChoiceSequence: { enumerable: true, get: () => inlineEditChoiceSequence },
    formatLineErrorObserverForTesting: { enumerable: true, get: () => formatLineErrorObserverForTesting },
    activeEditorWasUndefined: { enumerable: true, get: () => activeEditorWasUndefined },
    cellSelectionSyncTimer: { enumerable: true, get: () => cellSelectionSyncTimer },
    cardCellASelectionGrace: { enumerable: true, get: () => cellNavigationState.cardCellASelectionGrace },
    lastActiveDoc: { enumerable: true, get: () => cellNavigationState.lastActiveDoc },
    lastActiveLineNum: { enumerable: true, get: () => cellNavigationState.lastActiveLineNum },
    lastActiveDocumentVersion: { enumerable: true, get: () => cellNavigationState.lastActiveDocumentVersion },
    cellSelectionSyncGeneration: { enumerable: true, get: () => cellNavigationState.cellSelectionSyncGeneration },
    keywordOptionsViewControllerRef: { enumerable: true, get: () => keywordOptionsState.keywordOptionsViewControllerRef },
    cardEditKeywordIndexProviderRef: { enumerable: true, get: () => keywordStructureState.cardEditKeywordIndexProviderRef },
});
