import { pendingField, prepareEditAtCursor, prepareEditLine } from './editContext';
import {
    cellNavigationState, clearInlineEditChoiceSession, ensureCardCellEditGuard, executeNativeTab,
    fixedCellPreview, hasRecentCardCellSelectionGrace, isInlineEditChoiceSessionValid,
    isTabSelectionEligible, startInlineEditChoiceSession,
} from './choiceSession';
import {
    formatLineIfNeeded, lineFormattingState,
} from './lineFormatting';
import {
    findEnclosingKeywordLine, getCardInfoForDocumentLineWithSuggestAsync, getCardInfoForLine,
} from '../hover/fieldContext';
import {
    isActiveLsdynaSemanticLocation, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    documentUsesGlobalLongFormat, getCardFieldsForLine, getReadOnlyNavigationFields,
} from '../hover/completion';
import {
    canApplyDocumentEdit, getFieldData, hoverActionsState, isKeywordLineText, isLsdynaFile, logDebug, workspaceState,
} from '../workspace';
import {
    tabMeaningCandidateDetail,
} from './cardMaintenance';
import {
    inlineEditChoiceSession,
} from './choiceState';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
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
} = require('../../services/cardCellEditSession');
const vscode = require('vscode');
const documentEditGuard = require('../../services/documentEditGuard');
const {
    isValidParameterName, classifyParameterKeyword, parseParameterDataLine,
} = require('../../../core/parser/parameterSyntax');
const {
    extractSmartTokens, planAlignedLine, alignLineText, planAutomaticAlignment, hasDeclaredDefault,
    canOmitTrailingFields, parseTabValueOrder, analyzeTabLineInterpretation, valueOrderFieldIndexAtCaret,
} = require('../../../core/edit/cardLineAlignment');
const i18n = require('../../../core/i18n');
const cardCellModel = require('../../../core/edit/cardCellModel');

/** @type {WeakMap<object, {
 * editor: import('vscode').TextEditor,
 * lineNum: number,
 * fieldIndex: number,
 * mode: 'A'|'Ap',
 * keepSeparator: boolean,
 * originalLine: string,
 * expectedStart: number,
 * expectedEnd: number,
 * phase: 'starting'|'composing'|'finalizing',
 * lastLine: string,
 * lastInsertedText: string|null,
 * sawMetadataEvent: boolean,
 * sawUnattributedSelection: boolean
 * }>} */
const cardCellCompositions = new WeakMap();

const CARD_CELL_A_SELECTION_GRACE_MS = 1000;

async function waitForPendingCardCellPostEdit(document) {
    let barrier = waitForCardCellPostEdit(document);
    let waited = !!barrier;
    if (!barrier && document) {
        const nav = ensureCardCellEditGuard().getNav(document);
        const documentKey = document.uri && document.uri.toString();
        const staleNavigationVersion = nav &&
            nav.uri === documentKey &&
            Number.isInteger(nav.version) &&
            Number.isInteger(document.version) &&
            nav.version !== document.version;
        if (staleNavigationVersion || hasRecentCardCellSelectionGrace(document)) {
            // Native paste/cut can advance the model before its change listener
            // establishes the repair barrier. Let both document and selection
            // notifications settle so the next command cannot consume stale A.
            waited = true;
            await waitForCellSelectionQuietPeriod();
            barrier = waitForCardCellPostEdit(document);
        }
    }
    if (barrier) await barrier;
    return waited;
}

function markCardCellA(guard, document, lineNum, fieldIndex, keepSeparator) {
    guard.markA(document, lineNum, fieldIndex, keepSeparator);
    const nav = guard.getNav(document);
    cellNavigationState.cardCellASelectionGrace = nav
        ? {
            document,
            uri: nav.uri,
            line: nav.line,
            fieldIndex: nav.fieldIndex,
            version: nav.version,
            until: Date.now() + CARD_CELL_A_SELECTION_GRACE_MS,
        }
        : null;
}

function cardCellASelectionGraceRemaining(nav, document) {
    if (
        !nav ||
        nav.mode !== 'A' ||
        !document || document.isClosed ||
        !cellNavigationState.cardCellASelectionGrace ||
        cellNavigationState.cardCellASelectionGrace.document !== document ||
        nav.uri !== cellNavigationState.cardCellASelectionGrace.uri ||
        nav.line !== cellNavigationState.cardCellASelectionGrace.line ||
        nav.fieldIndex !== cellNavigationState.cardCellASelectionGrace.fieldIndex ||
        nav.version !== cellNavigationState.cardCellASelectionGrace.version
    ) {
        return 0;
    }
    return Math.max(0, cellNavigationState.cardCellASelectionGrace.until - Date.now());
}

async function handleTabAlignment(editor, direction = 1, resolvedAmbiguity = null) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (!editor) return;
    const requestedDocument = editor.document;
    clearCardCellTypingSession(editor.document);
    const wasActiveEditor = vscode.window.activeTextEditor === editor;
    let requestedDocumentVersion = editor.document?.version;
    let requestedSelection = editor.selection;
    if (editor.selections?.length > 1) return;
    if (!isTabSelectionEligible(editor, requestedSelection)) {
        return direction === 0 ? undefined : executeNativeTab(direction);
    }
    const waitedForPostEdit = await waitForPendingCardCellPostEdit(editor.document);
    if (waitedForPostEdit) {
        if (wasActiveEditor && vscode.window.activeTextEditor !== editor) return;
        if (editor.document?.isClosed) return;
        // The trusted post-edit repair may advance the document version before
        // this queued Tab gets its turn.
        requestedDocumentVersion = editor.document.version;
        const repairedNav = ensureCardCellEditGuard().getNav(editor.document);
        if (repairedNav?.mode === 'Ap' && repairedNav.version === requestedDocumentVersion &&
            repairedNav.line === requestedSelection.start.line &&
            repairedNav.expectedStart === editor.selection.start.character &&
            repairedNav.expectedEnd === editor.selection.end.character &&
            editor.selection.start.line === repairedNav.line && editor.selection.end.line === repairedNav.line) {
            // Native paste repair moves the caret after preserving the cell width.
            // Continue from that verified caret instead of restoring its old offset.
            requestedSelection = editor.selection;
        }
    }
    // A just-completed undo/edit can restore its older caret after this command
    // starts. Wait for a quiet selection window, then reinstate the selection
    // that actually invoked Tab before establishing the newer A navigation.
    if (!waitedForPostEdit) await waitForCellSelectionQuietPeriod();
    if (lineFormattingState.vimOwnsEditorInput || editor.document !== requestedDocument) return;
    if (wasActiveEditor && vscode.window.activeTextEditor !== editor) return;
    if (editor.document?.isClosed) return;
    if (editor.document.version !== requestedDocumentVersion) return;

    if (editor.selections && editor.selections.length > 1) {
        return;
    }
    if (
        requestedSelection &&
        (
            editor.selection.anchor.line !== requestedSelection.anchor.line ||
            editor.selection.anchor.character !== requestedSelection.anchor.character ||
            editor.selection.active.line !== requestedSelection.active.line ||
            editor.selection.active.character !== requestedSelection.active.character
        )
    ) {
        editor.selection = requestedSelection;
    }

    const document = editor.document;
    const selection = requestedSelection || editor.selection;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    const lineNum = selection.start.line;
    const col = selection.start.character;

    const line = document.lineAt(lineNum);
    const text = line.text;
    if (pendingField(document, lineNum) && !await prepareEditAtCursor(editor, lineNum)) return;
    if (!editIsCurrent() || lineFormattingState.vimOwnsEditorInput) return;
    const parameterKeywordLine = findEnclosingKeywordLine(document, lineNum);
    const parameterKeyword = parameterKeywordLine !== null && parameterKeywordLine !== lineNum
        ? classifyParameterKeyword(document.lineAt(parameterKeywordLine).text) : null;
    if (parameterKeyword && ['definition', 'parameter-type'].includes(parameterKeyword.kind) &&
        !text.trimStart().startsWith('$') && isActiveLsdynaSemanticLocation(document, selection.start)) {
        // Navigation only: preserve comma input, expression bodies and continuation prefixes.
        const parsed = parseParameterDataLine(text, lineNum, parameterKeyword, documentUsesGlobalLongFormat(document));
        const stops = parsed.isContinuation ? parsed.expressionSegments.map(segment => segment.startChar)
            : parsed.definitions.flatMap(definition => {
                const width = definition.format === 'long-fixed' ? 20 : 10;
                const start = ['fixed', 'long-fixed'].includes(definition.format) ? definition.sequence * width * 2
                    : definition.format === 'comma' ? text.lastIndexOf(',', definition.startChar - 1) + 1
                    : text.slice(0, definition.startChar).search(/[RICric]\s*$/);
                const usage = definition.parameterUsageType
                    ? text.indexOf(definition.parameterUsageType, definition.valueStartChar + definition.valueLength) : -1;
                return [Math.max(0, start), definition.valueStartChar, ...(usage >= 0 ? [usage] : [])];
            });
        const target = direction < 0 ? [...stops].reverse().find(stop => stop < col) ?? stops[stops.length - 1]
            : stops.find(stop => stop > col) ?? stops[0];
        ensureCardCellEditGuard().clearNav();
        if (target !== undefined && direction !== 0) {
            editor.selection = new vscode.Selection(new vscode.Position(lineNum, target), new vscode.Position(lineNum, target));
            editor.revealRange?.(new vscode.Range(lineNum, target, lineNum, target));
        }
        return;
    }
    if (workspaceState.referenceQueryClient) {
        await getCardInfoForDocumentLineWithSuggestAsync(document, lineNum, getFieldData());
        if (!editIsCurrent() || lineFormattingState.vimOwnsEditorInput ||
            (selection !== editor.selection && !selection.isEqual?.(editor.selection))) return;
    }
    if (getCardInfoForLine(document, lineNum)?.isTextCard) return executeNativeTab(direction);

    const card = getCardFieldsForLine(document, lineNum);
    if (!card) {
        const readable = getReadOnlyNavigationFields(document, lineNum);
        if (readable) {
            const found = readable.findIndex(field => col < field.nativeRange.end);
            const current = found < 0 ? readable.length - 1 : found;
            const index = (current + direction + readable.length) % readable.length;
            const { selectionStart, nativeRange } = readable[index];
            ensureCardCellEditGuard().clearNav();
            editor.selection = new vscode.Selection(lineNum, selectionStart, lineNum, nativeRange.end);
            editor.revealRange?.(editor.selection);
            return;
        }
    }
    if (!card?.length) return executeNativeTab(direction);

    // Skip alignment for title/filename fields (single wide field)
    if (card.length === 1 && card[0].w >= 40) {
        return executeNativeTab(direction);
    }

    const interpretation = analyzeTabLineInterpretation(text, card);
    let chosenCandidate = null;

    if (interpretation.status !== 'intact') {
        if (interpretation.status === 'unsafe') {
            try {
                ensureCardCellEditGuard().clearNav();
                vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
            } catch (_) {
                /* ignore context failures in tests */
            }
            // Once a line cannot be mapped losslessly, neither alignment nor a
            // native Tab/outdent is safe: both may shift fixed engineering
            // columns.  Consume the key and preserve every source byte.
            vscode.window.setStatusBarMessage(i18n.get('tabMeaningUnsafe'), 2500);
            return;
        }

        // Shift+Tab on a non-grid line remains ordinary outdent; prompting while
        // moving backwards is disproportionately disruptive.
        if (direction === -1) return executeNativeTab(direction);

        if (interpretation.status === 'ambiguous') {
            if (resolvedAmbiguity?.semantic === 'native') {
                return executeNativeTab(direction);
            }
            if (resolvedAmbiguity?.semantic === 'valueOrder') {
                chosenCandidate = resolvedAmbiguity.candidate || null;
            } else {
                const candidate = interpretation.candidates[0];
                return startInlineEditChoiceSession(editor, lineNum, text, [
                    {
                        id: 'keep-original',
                        label: i18n.get('tabMeaningKeepOriginal'),
                        preview: `→ ${fixedCellPreview(text, card, 0, card.length)}`,
                        detail: i18n.get('tabMeaningKeepOriginalDetail'),
                        preselect: true,
                        apply: () => undefined,
                    },
                    {
                        id: 'value-order',
                        label: i18n.get('tabMeaningValueOrder'),
                        preview: `→ ${fixedCellPreview(candidate.text, card, 0, card.length)}`,
                        detail: `${i18n.get('tabMeaningValueOrderDetail')} ${tabMeaningCandidateDetail(candidate, card)}`,
                        apply: () => handleTabAlignment(editor, direction, {
                            semantic: 'valueOrder',
                            candidate,
                        }),
                    },
                ]);
            }
        } else {
            chosenCandidate = interpretation.candidate || null;
        }
        if (!chosenCandidate) return executeNativeTab(direction);
    }

    const nav = ensureCardCellEditGuard().getNav(document);
    const continuingNav = nav && nav.line === lineNum && nav.version === document.version &&
        nav.expectedStart === selection.start.character && nav.expectedEnd === selection.end.character;
    // A new caret selects its own cell first; an established selection or edit
    // continues in the requested direction, including a caret at the cell end.
    let currentFieldIndex = continuingNav ? nav.fieldIndex : chosenCandidate
        ? valueOrderFieldIndexAtCaret(text, col, chosenCandidate.delimiter)
        : cardCellModel.fieldIndexAt(text, card, col);
    if (currentFieldIndex < 0) currentFieldIndex = 0;
    currentFieldIndex = Math.min(currentFieldIndex, card.length - 1);

    let targetIndex;
    if (continuingNav && direction === 1) {
        targetIndex = currentFieldIndex + 1;
    } else if (continuingNav && direction === -1) {
        targetIndex = currentFieldIndex - 1;
    } else {
        targetIndex = currentFieldIndex;
    }

    let alignedText = chosenCandidate
        ? chosenCandidate.text
        : cardCellModel.alignLineInPlace(text, card);

    const resolvedTargetIndex = (targetIndex + card.length) % card.length;
    const target = card[resolvedTargetIndex];
    const targetEnd = target.p + target.w;
    if (alignedText.length < targetEnd) {
        alignedText = alignedText.padEnd(targetEnd, ' ');
    }

    // 3. Edit current line when text changed
    if (alignedText !== text) {
        if (!await canApplyDocumentEdit(document, editIsCurrent) || lineFormattingState.vimOwnsEditorInput) return;
        if (wasActiveEditor && vscode.window.activeTextEditor !== editor) return;
        const applied = await editor.edit(editBuilder => {
            const range = new vscode.Range(
                new vscode.Position(lineNum, 0),
                new vscode.Position(lineNum, text.length)
            );
            editBuilder.replace(range, alignedText);
        }, chosenCandidate
            ? { undoStopBefore: true, undoStopAfter: true }
            : { undoStopBefore: false, undoStopAfter: false });
        if (applied === false || lineFormattingState.vimOwnsEditorInput || document.isClosed || editor.document !== document) return;
    }

    // 4. Handle cursor movement
    const start = cardCellModel.navSelectionStart(alignedText, target.p, targetEnd, resolvedTargetIndex > 0);
    editor.selection = new vscode.Selection(new vscode.Position(lineNum, targetEnd), new vscode.Position(lineNum, start));

    // Mark nav A for cell clear/type protect (design §5.7 / §7)
    try {
        const guard = ensureCardCellEditGuard();
        markCardCellA(guard, document, lineNum, resolvedTargetIndex, start > target.p);
        vscode.commands.executeCommand(
            'setContext',
            'lsdyna.cellEditActive',
            guard.shouldCellEditActive(editor),
        );
    } catch (_) {
        /* ignore context failures in tests */
    }
}

let activeEditorWasUndefined = false;

let cellSelectionSyncTimer = null;

const CELL_SELECTION_QUIET_MS = 20;

const CARD_NATIVE_EDIT_SETTLE_MS = 10;

const CARD_IME_CANCEL_SETTLE_MS = 100;

async function waitForCellSelectionQuietPeriod() {
    let observedGeneration;
    do {
        observedGeneration = cellNavigationState.cellSelectionSyncGeneration;
        await new Promise(resolve => setTimeout(resolve, CELL_SELECTION_QUIET_MS));
    } while (observedGeneration !== cellNavigationState.cellSelectionSyncGeneration);
}

function handleSelectionChange(e) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    const editor = e && e.textEditor ? e.textEditor : e;
    const typingDocument = editor?.document;
    const typingSession = typingDocument
        ? cardCellTypingSessions.get(typingDocument)
        : null;
    if (typingSession) {
        const selection = editor.selection;
        const anchor = selection?.anchor || selection?.start;
        const active = selection?.active || selection?.end;
        const exactProgrammaticCaret =
            typingSession.editor === editor &&
            anchor && active &&
            anchor.line === typingSession.lineNum &&
            active.line === typingSession.lineNum &&
            anchor.character === typingSession.caret &&
            active.character === typingSession.caret &&
            (
                !Number.isInteger(typingSession.version) ||
                !Number.isInteger(typingDocument.version) ||
                typingSession.version === typingDocument.version
            );
        if (!exactProgrammaticCaret) clearCardCellTypingSession(typingDocument);
    }
    if (
        inlineEditChoiceSession &&
        inlineEditChoiceSession.editor === editor &&
        !isInlineEditChoiceSessionValid(inlineEditChoiceSession)
    ) {
        clearInlineEditChoiceSession(inlineEditChoiceSession.id);
    }
    const composition = editor?.document
        ? cardCellCompositions.get(editor.document)
        : null;
    if (composition && e?.kind === undefined) {
        composition.sawUnattributedSelection = true;
    }
    // onDidChangeTextEditorSelection identifies the editor whose selection changed;
    // in a split view that editor need not be the active one. Never let an inactive
    // condition/version retarget the global onBlur or cell-navigation state.
    if (e && e.textEditor && vscode.window.activeTextEditor !== editor) return;
    if (!editor || !isLsdynaFile(editor.document)) {
        cellNavigationState.cellSelectionSyncGeneration++;
        if (cellSelectionSyncTimer) {
            clearTimeout(cellSelectionSyncTimer);
            cellSelectionSyncTimer = null;
        }
        cellNavigationState.lastActiveLineNum = null;
        cellNavigationState.lastActiveDoc = null;
        cellNavigationState.lastActiveDocumentVersion = null;
        vscode.commands.executeCommand('setContext', 'lsdyna.shouldAlignTab', false);
        vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
        try {
            ensureCardCellEditGuard().clearNav();
        } catch (_) { /* ignore */ }
        return;
    }

    const currentLineNum = editor.selection.active.line;
    const currentDoc = editor.document;
    const currentDocumentVersion = Number.isInteger(currentDoc.version)
        ? currentDoc.version
        : null;
    const activeEditorTransitionPending = !!(
        e &&
        e.textEditor &&
        cellNavigationState.lastActiveDoc &&
        cellNavigationState.lastActiveDoc !== currentDoc
    );
    const unattributedVersionChange = !!(
        e &&
        e.textEditor &&
        e.kind === undefined &&
        cellNavigationState.lastActiveDoc === currentDoc &&
        cellNavigationState.lastActiveDocumentVersion !== null &&
        currentDocumentVersion !== null &&
        currentDocumentVersion !== cellNavigationState.lastActiveDocumentVersion
    );

    const line = currentDoc.lineAt(currentLineNum);
    const text = line.text;
    const trimmed = text.trimStart();
    const isCardLine = !isKeywordLineText(text) && !trimmed.startsWith('$');
    const selectionSyncGeneration = ++cellNavigationState.cellSelectionSyncGeneration;
    let pending = isCardLine && pendingField(currentDoc, currentLineNum);
    const updateKeys = () => {
        const fields = isCardLine && (getCardFieldsForLine(currentDoc, currentLineNum) ||
            getReadOnlyNavigationFields(currentDoc, currentLineNum));
        const hasCard = !!fields?.length && !(fields.length === 1 && fields[0].w >= 40);
        vscode.commands.executeCommand('setContext', 'lsdyna.shouldAlignTab', pending || hasCard);
        vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive',
            pending || !!(editor.selection.start && editor.selection.end && ensureCardCellEditGuard().shouldCellEditActive(editor)));
        return hasCard;
    };
    const current = () => selectionSyncGeneration === cellNavigationState.cellSelectionSyncGeneration &&
        !currentDoc.isClosed && currentDoc.version === currentDocumentVersion &&
        vscode.window.activeTextEditor === editor && editor.selection.active.line === currentLineNum;
    const hasCard = updateKeys();
    if (!shouldSkipAutomaticDocumentScan(currentDoc) && (pending || (!hasCard && isCardLine && workspaceState.referenceQueryClient))) {
        const cancellationToken = { get isCancellationRequested() { return !current(); } };
        const prepare = pending ? prepareEditLine(currentDoc, currentLineNum, current)
            : getCardInfoForDocumentLineWithSuggestAsync(currentDoc, currentLineNum, getFieldData(), { cancellationToken });
        void prepare.then(ok => {
            if (!current()) return;
            pending = pending && !ok;
            updateKeys();
            hoverActionsState.statusDashboardRef?.scheduleRefresh?.();
        }).catch(error => logDebug(`Field navigation preparation failed: ${error?.message || error}`));
    }

    // VS Code can deliver queued programmatic selection events after Tab has already
    // established a newer A selection. Coalesce them so an older caret snapshot
    // cannot erase the fresh navigation mark during rapid input or automation.
    if (cellSelectionSyncTimer) clearTimeout(cellSelectionSyncTimer);
    const syncCellSelection = () => {
        if (selectionSyncGeneration !== cellNavigationState.cellSelectionSyncGeneration) return;
        cellSelectionSyncTimer = null;
        const latestEditor = vscode.window.activeTextEditor;
        if (!latestEditor || latestEditor.document !== currentDoc) return;
        try {
            const guard = ensureCardCellEditGuard();
            // VS Code labels both the queued old caret and this extension's new
            // selection as Command (3). Only direct keyboard/mouse gestures
            // should bypass the short command-selection grace immediately.
            const graceRemaining = e && e.textEditor && e.kind !== 1 && e.kind !== 2
                ? cardCellASelectionGraceRemaining(guard.getNav(currentDoc), currentDoc)
                : 0;
            if (graceRemaining > 0) {
                cellSelectionSyncTimer = setTimeout(syncCellSelection, graceRemaining);
                return;
            }
            guard.onSelectionChange(latestEditor);
            vscode.commands.executeCommand(
                'setContext',
                'lsdyna.cellEditActive',
                pending || guard.shouldCellEditActive(latestEditor),
            );
        } catch (_) {
            vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
        }
    };
    cellSelectionSyncTimer = setTimeout(syncCellSelection, 20);

    // Event ordering is not fixed across VS Code editor switches: the new
    // editor's selection event can arrive before onDidChangeActiveTextEditor.
    // Preserve the prior onBlur target until the active-editor listener has
    // captured and processed that transition.
    if (activeEditorTransitionPending) return;

    // External reloads and other unattributed model resets can move the selection
    // without an engineer action. Invalidate the pending onBlur target until a
    // keyboard, mouse, or command selection event explicitly re-arms it.
    if (unattributedVersionChange) {
        cellNavigationState.lastActiveLineNum = null;
        cellNavigationState.lastActiveDoc = currentDoc;
        cellNavigationState.lastActiveDocumentVersion = currentDocumentVersion;
        return;
    }

    if (getLsdynaConfigurationValue('autoFormat', 'disabled', currentDoc.uri) === 'onBlur') {
        if (cellNavigationState.lastActiveDoc === currentDoc && cellNavigationState.lastActiveLineNum !== null && cellNavigationState.lastActiveLineNum !== currentLineNum) {
            void formatLineIfNeeded(currentDoc, cellNavigationState.lastActiveLineNum);
        }
    }

    cellNavigationState.lastActiveLineNum = currentLineNum;
    cellNavigationState.lastActiveDoc = currentDoc;
    cellNavigationState.lastActiveDocumentVersion = currentDocumentVersion;
}

function isDocumentStillOpenInTextTab(document) {
    const groups = vscode.window.tabGroups && vscode.window.tabGroups.all;
    if (!Array.isArray(groups)) return true;
    const target = document && document.uri && document.uri.toString();
    if (!target) return false;

    return groups.some(group => (group.tabs || []).some(tab => {
        const input = tab && tab.input;
        const uri = input && (
            input.uri ||
            input.resource ||
            input.modified ||
            input.original
        );
        return uri && uri.toString() === target;
    }));
}

async function handleActiveEditorChangeForFormatting(editor) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (
        inlineEditChoiceSession &&
        (!editor || inlineEditChoiceSession.editor !== editor)
    ) {
        clearInlineEditChoiceSession(inlineEditChoiceSession.id);
    }
    const previousDoc = cellNavigationState.lastActiveDoc;
    if (previousDoc && (!editor || editor.document !== previousDoc)) {
        clearCardCellTypingSession(previousDoc);
    }
    const previousLineNum = cellNavigationState.lastActiveLineNum;
    const previousDocumentVersion = cellNavigationState.lastActiveDocumentVersion;

    if (!editor) {
        activeEditorWasUndefined = true;
        // Closing the last editor is a passive action. Formatting the document
        // after VS Code has removed its active editor can make a clean deck dirty
        // mid-close and cause the close operation to be refused. Keep the prior
        // target because VS Code can also emit a transient undefined event while
        // switching editor groups; the following real editor event revalidates the
        // old document against the authoritative open Tab set.
        return;
    }

    const resumedSameDocument = activeEditorWasUndefined && previousDoc === editor.document;
    activeEditorWasUndefined = false;
    cellNavigationState.lastActiveLineNum = editor.selection.active.line;
    cellNavigationState.lastActiveDoc = editor.document;
    cellNavigationState.lastActiveDocumentVersion = Number.isInteger(editor.document.version)
        ? editor.document.version
        : null;

    if (resumedSameDocument) return;

    if (
        previousDoc &&
        previousLineNum !== null &&
        isDocumentStillOpenInTextTab(previousDoc) &&
        (
            previousDocumentVersion === null ||
            previousDoc.version === previousDocumentVersion
        ) &&
        getLsdynaConfigurationValue('autoFormat', 'disabled', previousDoc.uri) === 'onBlur'
    ) {
        await formatLineIfNeeded(previousDoc, previousLineNum);
    }
}

export {
    CARD_CELL_A_SELECTION_GRACE_MS, CARD_IME_CANCEL_SETTLE_MS, CARD_NATIVE_EDIT_SETTLE_MS,
    CELL_SELECTION_QUIET_MS, activeEditorWasUndefined, cardCellASelectionGraceRemaining,
    cardCellCompositions, cellSelectionSyncTimer, handleActiveEditorChangeForFormatting,
    handleSelectionChange, handleTabAlignment, isDocumentStillOpenInTextTab, markCardCellA,
    waitForCellSelectionQuietPeriod, waitForPendingCardCellPostEdit,
};
