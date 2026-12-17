import {
    isStrictManagedCommentForCard, keywordOptionCardCount, keywordOptionCardSkeleton, keywordOptionCards,
    keywordOptionManagedLines, keywordOptionRangeLabel, lookupKeywordInfo, managedCommentLineForCard,
    postKeywordOptions, strictCommentKey, titleKeywordOptions,
} from '../hover/keywordHelp';
import {
    canApplyDocumentEdit, findKeywordLineForLine, getFieldData, isDocumentReadonlyForAutomaticEdit,
    isKeywordLineText, isLsdynaFile, keywordLineNameFromText, normalizeOptionName, parseKeywordOptionOrder,
} from '../workspace';
import {
    isActiveLsdynaSemanticLocation, readyCardEditBlockIndex,
} from '../presentation/documentPresentation';
import {
    addManagedDataLineDeletionRange, buildKeywordLineWithTitleOptions, collectKeywordDataLines,
    confirmRemoveNonEmptyOptionLines, findKeywordBlockEnd, inferCurrentPostOptionCount, insertLinesAt,
    insertionLineForDataIndex, lineWholeRange, removeLineDeletionRanges,
} from '../editing/keywordLineEdits';
import {
    getKeywordSemanticAdviceForDocument,
} from '../diagnostics/keywordStructure';
import {
    cardCommentLabelCase,
} from '../editing/cardMaintenance';
import {
    documentUriIdentity, nativeParameterContextForDocument,
} from '../navigation/parameterContext';
import {
    documentGlobalInputFormat,
} from '../hover/fieldContext';
import {
    supportedKeywordOptions,
} from '../hover/keywordSupport';
const { generateCommentLine, resolveCommentCard } = require('../../../core/completion/fieldComment');
const {
    loadKeywordOptionGrammarRuntime,
    lookupKeywordOptionGrammar,
} = require('../../../core/options/keywordOptionGrammarCatalog');
const keywordSchema = require('../../../core/keywordSchema');
const i18n = require('../../../core/i18n');
const vscode = require('vscode');
const documentEditGuard = require('../../services/documentEditGuard');
const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');

const keywordOptionsState = {
    keywordOptionsViewControllerRef: null,
};

function legacyOptionRecord(card, recordMigrationId, generatedComment = false) {
    return {
        recordMigrationId,
        occurrence: { kind: 'exactly-once' },
        fields: (card || []).map((field, fieldIndex) => ({
            fieldMigrationId: `${recordMigrationId}:field:${fieldIndex}`,
            name: field.n,
            displayType: field.displayType,
            type: field.t,
            position: field.p,
            width: field.w,
        })),
        generatedComment: generatedComment ? generateCommentLine(card) : undefined,
    };
}

function lookupOperationalKeywordOptionGrammar(spelling) {
    const runtimeGrammar = lookupKeywordOptionGrammar(spelling);
    if (runtimeGrammar) return runtimeGrammar;
    const lookup = lookupKeywordInfo(String(spelling || '').replace(/^\*/, ''));
    const postOptions = lookup ? postKeywordOptions(lookup.entry) : [];
    if (!lookup || postOptions.length === 0) return null;
    const keyword = `*${lookup.canonicalName}`.toUpperCase();
    const prefix = keywordSchema.getVerifiedPrefixLayout(lookup);
    if (prefix.status !== 'verified' && prefix.status !== 'none') return null;
    const canonical = String(lookup.canonicalName || '').toUpperCase();
    const prefixOptions = titleKeywordOptions(lookup.entry, canonical);
    const variants = [{ spelling: canonical, active: [] }, ...Object.entries(lookup.entry.v || {}).map(([spelling, value]: any) => ({
        spelling: String(spelling).toUpperCase(),
        active: Array.isArray(value?.active) ? value.active.map(normalizeOptionName) : [],
    }))];
    const targets = variants.map(variant => {
        const activePrefix = prefixOptions.filter(option => variant.active.includes(normalizeOptionName(option.n)));
        const prefixRecords = activePrefix.slice().sort((left, right) =>
            parseKeywordOptionOrder(right).index - parseKeywordOptionOrder(left).index).flatMap(option =>
            (option.c || []).map((card, index) => legacyOptionRecord(
                card, `legacy-option:${canonical}:pre:${normalizeOptionName(option.n)}:${index}`)));
        const baseRecords = (lookup.entry.c || []).map((card, index) =>
            legacyOptionRecord(card, `legacy-option:${canonical}:base:${index}`));
        const layouts = [];
        for (let count = 0; count <= postOptions.length; count++) {
            const postRecords = postOptions.slice(0, count).flatMap(option =>
                (option.c || []).map((card, cardIndex) => legacyOptionRecord(
                    card,
                    `legacy-option:${canonical}:post:${normalizeOptionName(option.n)}:${cardIndex}`,
                    true,
                )));
            layouts.push({
                postCount: count,
                layout: {
                    profileId: `legacy-option-layout:${variant.spelling}:${count}`,
                    keyword: `*${variant.spelling}`,
                    inputFormat: 'standard-fixed',
                    sourceIdentity: { canonicalKeyword: canonical, fieldSchema: 'field-data-runtime' },
                    records: [...prefixRecords, ...baseRecords, ...postRecords],
                },
                bindings: [],
            });
        }
        return {
            spelling: `*${variant.spelling}`,
            selection: { slots: { 'official-prefix-options': variant.active } },
            writePermission: true,
            applicationMode: 'layout-migration',
            layouts,
        };
    });
    return {
        grammarId: `legacy-option-grammar:${canonical}`,
        manualId: 'field-data-runtime',
        canonicalSectionId: canonical,
        grammarKind: 'ordered-subset',
        status: 'editable',
        permissions: { evaluate: true, mutate: true },
        slots: [{
            slotId: 'continuous-optional-cards',
            label: i18n.get('chooseConsecutiveOptionalCards'),
            selectionMode: 'ordered',
        }],
        targets,
    };
}

function legacyPrefixOptionCards(options) {
    return options
        .filter(option => parseKeywordOptionOrder(option).position === 'pre')
        .slice()
        .sort((a, b) => parseKeywordOptionOrder(b).index - parseKeywordOptionOrder(a).index)
        .flatMap(option => option.c || []);
}

function keywordCardsManagedLines(cards, startCardIndex = 0) {
    const lines = [];
    for (const card of cards.slice(startCardIndex)) {
        lines.push(managedCommentLineForCard(card));
        lines.push(keywordOptionCardSkeleton(card));
    }
    return lines;
}

function lookupWithActiveTitleOptions(lookup, titleOptions, selectedTitleNames) {
    const titleNameSet = new Set(titleOptions.map(option => normalizeOptionName(option.n)));
    const retained = (lookup.activeOptions || [])
        .map(normalizeOptionName)
        .filter(name => !titleNameSet.has(name));
    return {
        ...lookup,
        activeOptions: [...retained, ...selectedTitleNames.map(normalizeOptionName)],
    };
}

function verifiedPrefixCardsForSelection(lookup, preserveConditionalMarker = false) {
    const required = keywordSchema.getVerifiedPrefixLayout(lookup);
    if (required.status !== 'verified' || !preserveConditionalMarker) return required;
    const syntheticRecords = Array(required.requiredCardCount + 1).fill('');
    syntheticRecords[required.requiredCardCount] = '&';
    return keywordSchema.getVerifiedPrefixLayout(lookup, syntheticRecords);
}

function managedPrefixCommentReplacements(
    document,
    keywordLine,
    dataLines,
    currentCards,
    selectedCards,
    legacyCurrentCards,
) {
    const replacements = [];
    const retained = Math.min(currentCards.length, selectedCards.length, dataLines.length);
    for (let index = 0; index < retained; index++) {
        const dataLine = dataLines[index];
        const commentLine = dataLine.line - 1;
        if (commentLine <= keywordLine) continue;
        const source = document.lineAt(commentLine).text;
        if (!source.trimStart().startsWith('$#')) continue;
        const acceptedCards = [currentCards[index], legacyCurrentCards[index]].filter(Boolean);
        if (!acceptedCards.some(card => isStrictManagedCommentForCard(source, card))) continue;
        const replacementText = managedCommentLineForCard(selectedCards[index]);
        if (strictCommentKey(source) === strictCommentKey(replacementText)) continue;
        replacements.push({ line: commentLine, replacementText });
    }
    return replacements;
}

async function chooseKeywordOptionsQuickPickLegacy(editor = vscode.window.activeTextEditor, requestedLine = null) {
    if (!editor || !editor.document) return;
    const document = editor.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    const requireSameActiveEditor = vscode.window.activeTextEditor === editor;
    const activeLine = Number.isInteger(requestedLine)
        ? requestedLine
        : (editor.selection && editor.selection.active ? editor.selection.active.line : 0);
    if (!isActiveLsdynaSemanticLocation(
        document,
        { line: activeLine, character: 0 },
        { requireLiveSnapshot: true },
    )) return;
    const keywordLine = findKeywordLineForLine(document, activeLine);
    if (keywordLine === null) {
        vscode.window.showInformationMessage(i18n.get('noKeywordAtCursor'));
        return;
    }

    const keywordText = document.lineAt(keywordLine).text;
    if (classifyOpaqueCommentDirective(keywordText)) return;
    const initialDocumentVersion = Number.isInteger(document.version) ? document.version : null;
    const sessionIsCurrent = () => {
        if (!editIsCurrent()) return false;
        if (editor.document !== document) return false;
        if (requireSameActiveEditor && vscode.window.activeTextEditor !== editor) return false;
        if (initialDocumentVersion !== null && document.version !== initialDocumentVersion) return false;
        if (keywordLine < 0 || keywordLine >= document.lineCount) return false;
        return document.lineAt(keywordLine).text === keywordText;
    };
    const lookup = lookupKeywordInfo(keywordLineNameFromText(keywordText));
    if (!lookup || !lookup.entry.o || lookup.entry.o.length === 0) {
        vscode.window.showInformationMessage(i18n.get('noKeywordOptionsAvailable'));
        return;
    }

    const entry = lookup.entry;
    const activeOptionSet = new Set((lookup.activeOptions || []).map(normalizeOptionName));
    const deniedActiveOptions = (entry.o || [])
        .filter(option => activeOptionSet.has(normalizeOptionName(option.n)))
        .filter(option => parseKeywordOptionOrder(option).position === 'pre')
        .filter(option => keywordSchema.keywordPrefixOptionDecision(
            lookup.canonicalName,
            normalizeOptionName(option.n),
        ) === 'deny')
        .map(option => normalizeOptionName(option.n));
    if (deniedActiveOptions.length) {
        vscode.window.showInformationMessage(i18n.get(
            'keywordPrefixOptionUnsupported',
            deniedActiveOptions.join(', '),
        ));
        return;
    }

    const nonWritableActiveOptions = (entry.o || [])
        .filter(option => activeOptionSet.has(normalizeOptionName(option.n)))
        .filter(option => (option.to || 0) > 0 && (option.c || []).length > 0)
        .filter(option => !writableKeywordOptions(entry, lookup.canonicalName).includes(option));
    if (nonWritableActiveOptions.length) {
        vscode.window.showInformationMessage(i18n.get('keywordPrefixLayoutUnavailable'));
        return;
    }
    if (writableKeywordOptions(entry, lookup.canonicalName).length === 0) {
        vscode.window.showInformationMessage(i18n.get('noKeywordOptionsAvailable'));
        return;
    }

    const titleOptions = titleKeywordOptions(entry, lookup.canonicalName);
    const postOptions = postKeywordOptions(entry);
    const currentTitleNames = lookup.activeOptions
        .filter(name => titleOptions.some(option => normalizeOptionName(option.n) === name));

    const blockEnd = findKeywordBlockEnd(document, keywordLine);
    const dataLines = collectKeywordDataLines(document, keywordLine, blockEnd);
    const currentLookup = lookupWithActiveTitleOptions(lookup, titleOptions, currentTitleNames);
    const currentPrefixLayout = keywordSchema.getVerifiedPrefixLayout(
        currentLookup,
        dataLines.map(line => line.text),
    );
    if (currentPrefixLayout.status === 'unsupported-option') {
        vscode.window.showInformationMessage(i18n.get(
            'keywordPrefixOptionUnsupported',
            currentPrefixLayout.unsupportedOptions.join(', '),
        ));
        return;
    }
    if (currentPrefixLayout.status === 'unverified') {
        vscode.window.showInformationMessage(i18n.get('keywordPrefixLayoutUnavailable'));
        return;
    }
    const currentPreCards = currentPrefixLayout.status === 'verified'
        ? currentPrefixLayout.cards
        : [];
    const currentPreLineCount = currentPreCards.length;

    let selectedTitleNames = currentTitleNames;
    if (titleOptions.length) {
        const currentSet = new Set(currentTitleNames);
        const titleItems = titleOptions.map(option => {
            const name = normalizeOptionName(option.n);
            return {
                label: name,
                picked: currentSet.has(name),
                optionName: name,
            };
        });
        const picked = await vscode.window.showQuickPick(titleItems, {
            canPickMany: true,
            placeHolder: i18n.get('chooseKeywordTitleOptions'),
        });
        if (!picked) return;
        if (!sessionIsCurrent()) return;
        selectedTitleNames = picked.map(item => item.optionName || normalizeOptionName(item.label));
    }

    const selectedLookup = lookupWithActiveTitleOptions(lookup, titleOptions, selectedTitleNames);
    const keepConditionalMarker = currentPrefixLayout.status === 'verified'
        && currentPrefixLayout.conditionalMarkerPresent
        && currentPrefixLayout.activePreOptions.includes('MPP')
        && selectedLookup.activeOptions.includes('MPP');
    const selectedPrefixLayout = verifiedPrefixCardsForSelection(
        selectedLookup,
        keepConditionalMarker,
    );
    if (selectedPrefixLayout.status === 'unsupported-option') {
        vscode.window.showInformationMessage(i18n.get(
            'keywordPrefixOptionUnsupported',
            selectedPrefixLayout.unsupportedOptions.join(', '),
        ));
        return;
    }
    if (selectedPrefixLayout.status === 'unverified') {
        vscode.window.showInformationMessage(i18n.get('keywordPrefixLayoutUnavailable'));
        return;
    }
    const selectedPreCards = selectedPrefixLayout.status === 'verified'
        ? selectedPrefixLayout.cards
        : [];
    const selectedPreLineCount = selectedPreCards.length;

    const currentPostCount = inferCurrentPostOptionCount(
        entry,
        currentPreLineCount,
        dataLines.length,
    );
    let selectedPostCount = currentPostCount;
    if (postOptions.length) {
        const postItems = [{ label: keywordOptionRangeLabel(postOptions, 0), postCount: 0, picked: currentPostCount === 0 }];
        for (let index = 0; index < postOptions.length; index++) {
            postItems.push({
                label: keywordOptionRangeLabel(postOptions, index + 1),
                postCount: index + 1,
                picked: currentPostCount === index + 1,
            });
        }
        const picked = await vscode.window.showQuickPick(postItems, {
            placeHolder: i18n.get('chooseConsecutiveOptionalCards'),
        });
        if (!picked) return;
        if (!sessionIsCurrent()) return;
        selectedPostCount = picked.postCount || 0;
    }

    const currentTitleOptions = titleOptions.filter(option => currentTitleNames.includes(normalizeOptionName(option.n)));
    const selectedTitleOptions = titleOptions.filter(option => selectedTitleNames.includes(normalizeOptionName(option.n)));
    const currentPostLineCount = keywordOptionCardCount(postOptions.slice(0, currentPostCount));
    const selectedPostLineCount = keywordOptionCardCount(postOptions.slice(0, selectedPostCount));
    const currentPostCards = keywordOptionCards(postOptions.slice(0, currentPostCount));

    const removedLines = [];
    if (selectedPreLineCount < currentPreLineCount) {
        removedLines.push(...dataLines.slice(selectedPreLineCount, currentPreLineCount));
    }
    if (selectedPostLineCount < currentPostLineCount) {
        removedLines.push(...dataLines.slice(dataLines.length - (currentPostLineCount - selectedPostLineCount)));
    }
    if (!(await confirmRemoveNonEmptyOptionLines(removedLines))) return;
    if (!sessionIsCurrent()) return;

    const selectedTitleNamesInOrder = titleOptions
        .map(option => normalizeOptionName(option.n))
        .filter(name => selectedTitleNames.includes(name));
    const nextKeywordLine = buildKeywordLineWithTitleOptions(keywordText, lookup.canonicalName, selectedTitleNamesInOrder);
    const preLinesToInsert = keywordCardsManagedLines(selectedPreCards, currentPreLineCount);
    const postLinesToInsert = keywordOptionManagedLines(postOptions.slice(0, selectedPostCount), currentPostLineCount);
    const deletionRanges = [];
    const legacyCurrentPreCards = legacyPrefixOptionCards(currentTitleOptions);
    const prefixCommentReplacements = managedPrefixCommentReplacements(
        document,
        keywordLine,
        dataLines,
        currentPreCards,
        selectedPreCards,
        legacyCurrentPreCards,
    );

    if (selectedPreLineCount < currentPreLineCount) {
        const removedDataLines = dataLines.slice(selectedPreLineCount, currentPreLineCount);
        const removedCards = currentPreCards.slice(selectedPreLineCount, currentPreLineCount);
        removedDataLines.forEach((line, index) => {
            addManagedDataLineDeletionRange(deletionRanges, document, keywordLine, line, removedCards[index]);
        });
    }
    if (selectedPostLineCount < currentPostLineCount) {
        const count = currentPostLineCount - selectedPostLineCount;
        const removedDataLines = dataLines.slice(dataLines.length - count);
        const removedCards = currentPostCards.slice(selectedPostLineCount);
        removedDataLines.forEach((line, index) => {
            addManagedDataLineDeletionRange(deletionRanges, document, keywordLine, line, removedCards[index]);
        });
    }

    if (!await canApplyDocumentEdit(document, sessionIsCurrent)) return;
    await editor.edit(editBuilder => {
        if (nextKeywordLine !== keywordText) {
            editBuilder.replace(lineWholeRange(document, keywordLine), nextKeywordLine);
        }
        for (const replacement of prefixCommentReplacements) {
            editBuilder.replace(
                lineWholeRange(document, replacement.line),
                replacement.replacementText,
            );
        }
        removeLineDeletionRanges(editBuilder, document, deletionRanges);
        if (postLinesToInsert.length) {
            insertLinesAt(editBuilder, document, blockEnd, postLinesToInsert);
        }
        if (preLinesToInsert.length) {
            const insertAt = insertionLineForDataIndex(document, keywordLine, dataLines, currentPreLineCount, keywordLine + 1);
            insertLinesAt(editBuilder, document, insertAt, preLinesToInsert);
        }
    });
}

const {
    blockedKeywordOptionSwitchPlan,
    OPTION_SWITCH_MAX_PHYSICAL_LINES,
    OPTION_SWITCH_MAX_DATA_RECORDS,
    collectOptionSwitchBlock,
    keywordOptionTarget,
    keywordOptionLayoutProfile,
    keywordOptionLayoutCandidate,
    optionSwitchCardFromRecord,
    optionSwitchCommentAnalysis,
    optionSwitchCommentLine,
    keywordSpellingFromLine,
    keywordOptionBlockSha256,
    keywordOptionsEditorForModel,
    locateKeywordManagerSource,
    openKeywordManagerManual,
    keywordManagerDisplayName,
    keywordManagerReadonlyUri,
    keywordManagerInstanceFileState,
    nativeFileLayoutKind,
    nativeFileLayoutCards,
    readNativeFileField,
    selectVerifiedSourceRecords,
    nativeBatchFixedBinding,
    keywordManagerNativeFileSelection,
    keywordManagerNativeInstanceCounts,
    keywordManagerExpandNativeInstances,
    keywordManagerInstanceDirectories,
    keywordManagerInstances, keywordManagerTypeKey,
    prepareKeywordManagerInstances,
    completeKeywordManagerInstances,
    getCatalogFailure,
    isKeywordManagerUnauditedCatalogAllowed,
    keywordManagerCatalogCatalogForm,
    keywordManagerCatalogRules,
    keywordManagerCatalogFormFingerprint,
    keywordManagerCatalogNativeFormRules,
    keywordManagerCatalogNativeFormRule,
    keywordManagerCatalogEffectiveFormRules,
    keywordManagerCatalogEquivalentSpellings,
    keywordManagerCatalogSelectorRule,
    keywordManagerCatalogSelectorSpelling,
    keywordManagerCatalogSourceRecordCompatible,
    keywordManagerCatalogHeaderEvidence,
    keywordManagerResolveCatalogSelectorState,
    keywordManagerInferCatalogSelectorSelections,
    keywordManagerCatalogExplicitSpellingSelections,
    keywordManagerPrepareCatalogSelectorLayout,
    keywordManagerPrepareCatalogInputFormLayout,
    keywordManagerPrepareCatalogInputFormLayoutForRule,
    keywordManagerFieldProjection,
    keywordManagerResolveSchemaField,
    managerHelpLookups,
    keywordManagerReadFieldHelp,
    keywordManagerHelpState,
    keywordManagerHasStaging,
    keywordManagerCapabilityProjection,
    keywordManagerEditField,
    keywordManagerStageFieldDrafts,
    buildKeywordOptionSwitchPlan,
    buildKeywordManagerCatalogPlan,
    buildKeywordOptionViewModel,
    keywordOptionProductLabels,
    keywordOptionEmptyViewState,
    keywordOptionPlanDetails,
    buildKeywordOptionsViewState,
    keywordLineWithTargetSpelling,
    optionSwitchReplacement,
    keywordManagerCatalogAllowsWrite,
    keywordManagerReplacementMatchesTarget,
} = require('../../services/keywordManager').createKeywordManagerServices({
    getKeywordSemanticAdviceForDocument,
    readyCardEditBlockIndex,
    isKeywordLineText,
    cardCommentLabelCase,
    documentUriIdentity,
    nativeParameterContextForDocument,
    documentGlobalInputFormat,
    legacyOptionRecord,
    getFieldData,
    lookupOperationalKeywordOptionGrammar,
    isLsdynaFile,
    isActiveLsdynaSemanticLocation,
    findKeywordLineForLine,
});

const {
    applyKeywordOptionViewModel,
} = require('../../services/keywordManagerApply').createKeywordManagerApply({
    keywordManagerCatalogAllowsWrite,
    keywordOptionsEditorForModel,
    documentUriIdentity,
    isDocumentReadonlyForAutomaticEdit,
    buildKeywordManagerCatalogPlan,
    keywordManagerPrepareCatalogInputFormLayout,
    keywordManagerPrepareCatalogSelectorLayout,
    keywordManagerStageFieldDrafts,
    keywordOptionBlockSha256,
    optionSwitchReplacement,
    keywordManagerReplacementMatchesTarget,
});

export function writableKeywordOptions(entry, canonicalName) {
    return supportedKeywordOptions(entry, canonicalName).filter(option => {
        const order = parseKeywordOptionOrder(option);
        if (order.position === 'post') return true;
        if (order.position !== 'pre') return false;
        return keywordSchema.keywordPrefixOptionDecision(
            canonicalName,
            normalizeOptionName(option.n),
        ) === 'allow';
    });
}

export {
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
};
