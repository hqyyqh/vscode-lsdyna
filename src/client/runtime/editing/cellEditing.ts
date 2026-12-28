import { pendingField, prepareEditAtCursor } from './editContext';
import {
    canApplyDocumentEdit, hoverActionsState, isLsdynaFile,
} from '../workspace';
import {
    lineFormattingState,
} from './lineFormatting';
import {
    inlineEditChoiceSession,
} from './choiceState';
import {
    cancelInlineEditChoiceSession, handleCardCellTypeWithNavigation,
} from './editChoices';
import {
    CARD_IME_CANCEL_SETTLE_MS, CARD_NATIVE_EDIT_SETTLE_MS, cardCellCompositions, markCardCellA,
    waitForPendingCardCellPostEdit,
} from './cellNavigation';
import {
    isActiveLsdynaSemanticLocation,
} from '../presentation/documentPresentation';
import {
    clearInlineEditChoiceSession, ensureCardCellEditGuard, isInlineEditChoiceSessionValid,
    startInlineEditChoiceSession,
} from './choiceSession';
import {
    applyCardCellLineEdit, finalizeCardCellComposition, undoOrRecoverMergedCellEdit,
} from './compositionEdits';
import {
    autoIndentEditBarriers, getCardFieldsForLine,
} from '../hover/completion';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
const cardCellModel = require('../../../core/edit/cardCellModel');
const documentEditGuard = require('../../services/documentEditGuard');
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
const i18n = require('../../../core/i18n');
const { readCardCellCompositionText, planCompositionForCard } = require('../../../core/edit/cardCellComposition');

/**
 * A+D empty-row delete: remove the line (including its line break) and place
 * the selection on the previous line (usually last field).
 */
async function applyCardCellLineDelete(editor, lineNum, targetLine, selStart, selEnd, undoOpts) {
    const document = editor.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    if (!await canApplyDocumentEdit(document, editIsCurrent) || lineFormattingState.vimOwnsEditorInput) return false;
    if (lineNum < 0 || lineNum >= document.lineCount) return;
    const line = document.lineAt(lineNum);
    // Prefer rangeIncludingLineBreak so the blank card row actually disappears.
    // On the last line there may be no trailing break — fall back to line.range.
    const range =
        line.rangeIncludingLineBreak && !line.rangeIncludingLineBreak.isEmpty
            ? line.rangeIncludingLineBreak
            : line.range;
    beginCardCellOwnedEdit(document);
    try {
        const applied = await editor.edit(editBuilder => {
            editBuilder.delete(range);
        }, {
            undoStopBefore: undoOpts?.undoStopBefore !== false,
            undoStopAfter: undoOpts?.undoStopAfter !== false,
        });
        if (!applied || lineFormattingState.vimOwnsEditorInput) return false;
    } finally {
        endCardCellOwnedEdit(document);
    }
    const safeLine = Math.max(0, Math.min(targetLine, editor.document.lineCount - 1));
    const maxCol = editor.document.lineAt(safeLine).text.length;
    const a = Math.max(0, Math.min(selStart, maxCol));
    const b = Math.max(0, Math.min(selEnd, maxCol));
    editor.selection = new vscode.Selection(
        new vscode.Position(safeLine, b),
        new vscode.Position(safeLine, a),
    );
}

async function handleCardCellDelete(direction) {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document) clearCardCellTypingSession(editor.document);
    if (
        inlineEditChoiceSession &&
        editor &&
        inlineEditChoiceSession.editor === editor
    ) {
        cancelInlineEditChoiceSession(inlineEditChoiceSession.id);
        return;
    }
    const waitedForPostEdit = editor?.document
        ? await waitForPendingCardCellPostEdit(editor.document)
        : false;
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (waitedForPostEdit) {
        if (vscode.window.activeTextEditor !== editor || editor.document.isClosed) return;
    }
    if (!editor || !isLsdynaFile(editor.document)) {
        return vscode.commands.executeCommand(direction === 'left' ? 'deleteLeft' : 'deleteRight');
    }
    if (pendingField(editor.document, editor.selection.active.line) &&
        !await prepareEditAtCursor(editor, editor.selection.active.line)) return;
    if (!isActiveLsdynaSemanticLocation(
        editor.document,
        editor.selection.active,
        { requireLiveSnapshot: true },
    )) {
        ensureCardCellEditGuard().clearNav();
        return vscode.commands.executeCommand(direction === 'left' ? 'deleteLeft' : 'deleteRight');
    }
    if (editor.selections?.length !== 1) return;
    const guard = ensureCardCellEditGuard();
    const plan = guard.planDelete(editor.document, editor.selection, direction);
    if (!plan) {
        return vscode.commands.executeCommand(direction === 'left' ? 'deleteLeft' : 'deleteRight');
    }
    if (plan.mergeLeft) {
        const sourceText = editor.document.lineAt(plan.lineNum).text;
        const merge = plan.mergeLeft;
        return startInlineEditChoiceSession(editor, plan.lineNum, sourceText, [
            {
                id: 'keep-separate',
                label: i18n.get('cellMergeKeepSeparate'),
                preview: `→ [${merge.leftValue}][${merge.rightValue}]`,
                detail: i18n.get('cellMergeKeepSeparateDetail'),
                preselect: true,
                apply: () => vscode.commands.executeCommand(
                    'setContext',
                    'lsdyna.cellEditActive',
                    guard.shouldCellEditActive(editor),
                ),
            },
            {
                id: 'merge-left',
                label: i18n.get('cellMergeLeft'),
                preview: `→ [${merge.mergedValue}][∅]`,
                detail: `${merge.leftValue} + ${merge.rightValue} → ${merge.mergedValue} · ${i18n.get('cellMergeLeftDetail')}`,
                apply: async () => {
                    if (
                        editor.document.isClosed ||
                        editor.document.lineAt(plan.lineNum).text !== sourceText
                    ) return;
                    const applied = await applyCardCellLineEdit(
                        editor,
                        plan.lineNum,
                        merge.line,
                        merge.caretCol,
                        merge.caretCol,
                        { undoStopBefore: true, undoStopAfter: true },
                    );
                    if (applied === false) return;
                    guard.markAp(
                        editor.document,
                        plan.lineNum,
                        merge.leftFieldIndex,
                        merge.caretCol,
                    );
                    vscode.commands.executeCommand(
                        'setContext',
                        'lsdyna.cellEditActive',
                        guard.shouldCellEditActive(editor),
                    );
                },
            },
        ]);
    }
    if (plan.deleteLine) {
        const targetLine = typeof plan.targetLine === 'number' ? plan.targetLine : Math.max(0, plan.lineNum - 1);
        const applied = await applyCardCellLineDelete(editor, plan.lineNum, targetLine, plan.selStart, plan.selEnd, {
            undoStopBefore: true,
            undoStopAfter: true,
        });
        if (applied === false) return;
        if (plan.clearNav) {
            guard.clearNav();
        } else if (plan.markA) {
            markCardCellA(guard, editor.document, targetLine, plan.markA.fieldIndex, plan.markA.keepSeparator);
        }
        vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', guard.shouldCellEditActive(editor));
        return;
    }
    const applied = await applyCardCellLineEdit(editor, plan.lineNum, plan.newText, plan.selStart, plan.selEnd, {
        undoStopBefore: true,
        undoStopAfter: true,
    });
    if (applied === false) return;
    if (plan.clearNav) {
        guard.clearNav();
    } else if (plan.markA) {
        markCardCellA(guard, editor.document, plan.lineNum, plan.markA.fieldIndex, plan.markA.keepSeparator);
    } else if (plan.markAp) {
        // Prefer plan.fieldIndex — caret may sit on exclusive cell end (next field start)
        const fi =
            typeof plan.fieldIndex === 'number' && plan.fieldIndex >= 0
                ? plan.fieldIndex
                : (guard.getNav(editor.document)?.fieldIndex ?? 0);
        if (fi >= 0) guard.markAp(editor.document, plan.lineNum, fi, plan.selStart);
    }
    vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', guard.shouldCellEditActive(editor));
    return true;
}

async function cancelCardCellComposition(document, state) {
    if (
        cardCellCompositions.get(document) !== state ||
        state.phase === 'finalizing'
    ) {
        return;
    }
    state.phase = 'finalizing';
    cardCellCompositions.delete(document);
    const guard = ensureCardCellEditGuard();
    guard.clearNav();
    vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);

    const releaseBarrier = beginCardCellPostEditBarrier(document);
    try {
        if (
            vscode.window.activeTextEditor !== state.editor ||
            state.editor.document !== document ||
            document.isClosed ||
            state.lineNum < 0 ||
            state.lineNum >= document.lineCount
        ) {
            return;
        }
        // A real Windows IME can publish the empty preedit change before TSF
        // has closed the native composition transaction. Let that transaction
        // settle before asking Monaco to undo it; commands for this document
        // remain behind the post-edit barrier during the wait.
        await new Promise(resolve => setTimeout(resolve, CARD_IME_CANCEL_SETTLE_MS));
        if (
            lineFormattingState.vimOwnsEditorInput ||
            vscode.window.activeTextEditor !== state.editor ||
            state.editor.document !== document ||
            document.isClosed ||
            state.lineNum >= document.lineCount
        ) {
            return;
        }
        const settledLine = document.lineAt(state.lineNum).text;
        if (settledLine !== state.originalLine) {
            beginCardCellOwnedEdit(document);
            try {
                await vscode.commands.executeCommand('undo');
            } finally {
                endCardCellOwnedEdit(document);
            }
        }
        if (
            lineFormattingState.vimOwnsEditorInput ||
            vscode.window.activeTextEditor !== state.editor ||
            state.editor.document !== document ||
            document.isClosed
        ) {
            return;
        }
        if (
            document.isClosed ||
            state.lineNum >= document.lineCount ||
            document.lineAt(state.lineNum).text !== state.originalLine
        ) {
            beginCardCellOwnedEdit(document);
            try {
                await vscode.commands.executeCommand('redo');
            } finally {
                endCardCellOwnedEdit(document);
            }
            return;
        }

        if (vscode.window.activeTextEditor === state.editor) {
            const start = new vscode.Position(state.lineNum, state.expectedStart);
            const end = new vscode.Position(state.lineNum, state.expectedEnd);
            state.editor.selection = new vscode.Selection(end, start);
            if (state.mode === 'A') {
                markCardCellA(
                    guard,
                    document,
                    state.lineNum,
                    state.fieldIndex,
                    state.keepSeparator,
                );
            } else {
                guard.markAp(
                    document,
                    state.lineNum,
                    state.fieldIndex,
                    state.expectedStart,
                );
            }
            vscode.commands.executeCommand(
                'setContext',
                'lsdyna.cellEditActive',
                guard.shouldCellEditActive(state.editor),
            );
        }
    } finally {
        releaseBarrier();
    }
}

function handleCellSpace(editor, guard, activeNav) {
    const { document, selection } = editor;
    if (!isActiveLsdynaSemanticLocation(document, selection.active, { requireLiveSnapshot: true })) return false;
    const target = activeNav || guard.getEmptyCellTypeTarget(document, selection, ' ');
    if (!target) return false;
    const { line, character } = selection.active;
    const card = getCardFieldsForLine(document, line);
    const move = card && cardCellModel.planCellSpace(document.lineAt(line).text, card, target.fieldIndex, character);
    if (!move) return false;
    if (move.blocked) {
        vscode.window.setStatusBarMessage(i18n.get(move.blocked), 3000);
        return true;
    }
    guard.markAp(document, line, move.fieldIndex, move.caret);
    rememberCardCellTypingSession(editor, line, move.fieldIndex, move.caret, true);
    editor.selection = new vscode.Selection(line, move.caret, line, move.caret);
    hoverActionsState.statusDashboardRef?.scheduleRefresh();
    return true;
}

async function handleCardCellType(args) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    const text = args && args.text != null ? String(args.text) : '';
    const editor = vscode.window.activeTextEditor;
    const pendingIndent = editor?.document && autoIndentEditBarriers.get(editor.document);
    if (pendingIndent) {
        const document = editor.document;
        return pendingIndent.then(() => {
            if (vscode.window.activeTextEditor !== editor || editor.document !== document || document.isClosed) return;
            return handleCardCellType(args);
        });
    }
    const document = editor?.document;
    const waitedForPostEdit = document
        ? await waitForPendingCardCellPostEdit(document)
        : false;
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (waitedForPostEdit && (
        vscode.window.activeTextEditor !== editor ||
        editor.document !== document || document.isClosed
    )) return;
    if (
        inlineEditChoiceSession &&
        editor &&
        inlineEditChoiceSession.editor === editor
    ) {
        cancelInlineEditChoiceSession(inlineEditChoiceSession.id);
    }
    const composition = editor?.document
        ? cardCellCompositions.get(editor.document)
        : null;
    if (editor?.document && (!text || text.includes('\n') || text.includes('\r'))) {
        clearCardCellTypingSession(editor.document);
    }
    if (
        composition ||
        !editor ||
        !isLsdynaFile(editor.document) ||
        !text ||
        text.includes('\n') ||
        text.includes('\r') ||
        getLsdynaConfigurationValue('enableCellEditProtect', true, editor.document.uri) === false
    ) {
        return vscode.commands.executeCommand('default:type', args);
    }
    if (editor.selections?.length === 1 && pendingField(document, editor.selection.active.line) &&
        !await prepareEditAtCursor(editor, editor.selection.active.line)) return;
    const guard = ensureCardCellEditGuard();
    const nav = guard.getNav(editor.document);
    const documentKey = editor.document.uri?.toString?.();
    const navMatchesDocument = !!nav && (!nav.uri || !documentKey || nav.uri === documentKey);
    const selection = editor.selection;
    const selectionStart = selection?.start || selection?.anchor;
    const selectionEnd = selection?.end || selection?.active;
    const navMatchesVersion = navMatchesDocument && (
        !Number.isInteger(nav.version) ||
        !Number.isInteger(editor.document.version) ||
        nav.version === editor.document.version
    );
    const navSelectionIsA = navMatchesVersion && nav.mode === 'A' &&
        selectionStart?.line === nav.line && selectionEnd?.line === nav.line &&
        selectionStart.character === nav.expectedStart &&
        selectionEnd.character === nav.expectedEnd;
    const navContinuesTyping = navMatchesVersion && nav.mode === 'Ap' &&
        selection?.isEmpty && selection.active?.line === nav.line &&
        canContinueCardCellTypingSession(
            editor,
            nav.line,
            nav.fieldIndex,
            selection.active.character,
        );
    // A Tab selection is a replacement target. Space alone must not erase it.
    if (text === ' ' && navSelectionIsA && editor.selections?.length === 1) return;
    if (text === ' ' && selection?.isEmpty && editor.selections?.length === 1 &&
        handleCellSpace(editor, guard, navContinuesTyping ? nav : null)) return;
    if (!navSelectionIsA && !navContinuesTyping) {
        const canStartCellInput = text.trim().length > 0 &&
            !text.startsWith('*') && !text.startsWith('$') &&
            (!editor.selections || editor.selections.length === 1);
        const target = canStartCellInput ? guard.getEmptyCellTypeTarget(
            editor.document,
            editor.selection,
            text,
        ) : null;
        if (!target) {
            clearCardCellTypingSession(editor.document);
            guard.clearNav();
            return vscode.commands.executeCommand('default:type', args);
        }
        guard.markAp(
            editor.document,
            target.lineNum,
            target.fieldIndex,
            target.caretCol,
            editor.selection.isEmpty
                ? undefined
                : {
                    start: editor.selection.start.character,
                    end: editor.selection.end.character,
                },
        );
    }
    if (!isActiveLsdynaSemanticLocation(
        editor.document,
        editor.selection.active,
        { requireLiveSnapshot: true },
    )) {
        guard.clearNav();
        return vscode.commands.executeCommand('default:type', args);
    }
    return handleCardCellTypeWithNavigation(args, text, editor, guard);
}

/**
 * Native paste/cut does not route through the global `type` command. When it
 * exactly replaces a Tab-established fixed-width cell selection, repair the
 * resulting line from the captured pre-edit text. Ambiguous changes only clear
 * navigation state; they are never guessed or rewritten.
 */
async function handleCardCellPostEdit(event) {
    if (lineFormattingState.vimOwnsEditorInput) return;
    const document = event?.document;
    if (
        inlineEditChoiceSession &&
        inlineEditChoiceSession.document === document &&
        !isInlineEditChoiceSessionValid(inlineEditChoiceSession)
    ) {
        clearInlineEditChoiceSession(inlineEditChoiceSession.id);
    }
    if (!document || isCardCellOwnedEdit(document)) return;
    const composition = cardCellCompositions.get(document);
    if (composition) {
        if (event.reason !== undefined && event.reason !== null) {
            cardCellCompositions.delete(document);
            return;
        }
        if (!Array.isArray(event.contentChanges) || event.contentChanges.length === 0) {
            composition.sawMetadataEvent = true;
            return;
        }
        if (
            document.isClosed ||
            composition.lineNum < 0 ||
            composition.lineNum >= document.lineCount
        ) {
            cardCellCompositions.delete(document);
            return;
        }
        const currentLine = document.lineAt(composition.lineNum).text;
        const insertedFromLine = readCardCellCompositionText(
            composition,
            currentLine,
        );
        const singleChange = event.contentChanges.length === 1
            ? event.contentChanges[0]
            : null;
        const insertedFromEvent = singleChange &&
            singleChange.range.start.line === composition.lineNum &&
            singleChange.range.end.line === composition.lineNum &&
            !singleChange.text.includes('\n') &&
            !singleChange.text.includes('\r')
            ? singleChange.text
            : null;
        const currentInsertedText = insertedFromLine !== null
            ? insertedFromLine
            : insertedFromEvent;
        const previousInsertedText = composition.lastInsertedText !== null
            ? composition.lastInsertedText
            : readCardCellCompositionText(
                composition,
                composition.lastLine,
            );
        const committedAfterAsciiPreedit = !!(
            composition.sawMetadataEvent &&
            currentInsertedText !== null &&
            /[^\u0000-\u007f]/.test(currentInsertedText) &&
            previousInsertedText !== null &&
            previousInsertedText.length > 0 &&
            !/[^\u0000-\u007f]/.test(previousInsertedText)
        );
        if (committedAfterAsciiPreedit) {
            await finalizeCardCellComposition(document, composition);
            return;
        }
        if (
            currentInsertedText === '' &&
            previousInsertedText !== null &&
            previousInsertedText.length > 0
        ) {
            await cancelCardCellComposition(document, composition);
            return;
        }
        if (currentLine === composition.originalLine) {
            cardCellCompositions.delete(document);
            ensureCardCellEditGuard().clearNav();
            vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
            return;
        }
        const previousLine = composition.lastLine;
        composition.lastLine = currentLine;
        if (currentInsertedText !== null) {
            composition.lastInsertedText = currentInsertedText;
        }
        if (
            composition.phase === 'composing' &&
            currentLine === previousLine
        ) {
            await finalizeCardCellComposition(document, composition);
        }
        return;
    }
    if (!Array.isArray(event.contentChanges) || event.contentChanges.length === 0) return;

    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== document || !isLsdynaFile(document)) return;

    const guard = ensureCardCellEditGuard();
    const nav = guard.getNav(document);
    if (!nav) return;
    const releaseBarrier = beginCardCellPostEditBarrier(document);
    try {
        if (editor.selections?.length !== 1 ||
            (pendingField(document, nav.line) && !await prepareEditAtCursor(editor, nav.line)) ||
            !isActiveLsdynaSemanticLocation(document, editor.selection.active, { requireLiveSnapshot: true })) {
            if (guard.getNav(document) === nav) guard.clearNav();
            return;
        }
        const plan = guard.planPostEditCorrection(document, event.contentChanges, event.reason);
        if (!plan) {
            vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', guard.shouldCellEditActive(editor));
            return;
        }
        // A corrective edit after native paste forms a second undo unit even with
        // both undo-stop flags disabled. Remove the proven native operation first,
        // then apply the safe fixed-width result as the sole user-visible undo unit.
        await new Promise(resolve => setTimeout(resolve, CARD_NATIVE_EDIT_SETTLE_MS));
        if (
            lineFormattingState.vimOwnsEditorInput ||
            vscode.window.activeTextEditor !== editor ||
            editor.document !== document ||
            document.version !== plan.postEditVersion
        ) {
            guard.clearNav();
            vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
            return;
        }
        const postEditText = plan.lineNum >= 0 && plan.lineNum < document.lineCount ? document.lineAt(plan.lineNum).text : null;
        const undoOutcome = await undoOrRecoverMergedCellEdit(editor, document, plan.lineNum, plan.originalText, postEditText);
        if (undoOutcome === 'aborted') {
            guard.clearNav();
            vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
            return;
        }
        const mergedUndo = undoOutcome === 'merged';
        if (!plan.blocked) {
            if (await applyCardCellLineEdit(editor, plan.lineNum, plan.newText, plan.caret, plan.caret, { undoStopBefore: !mergedUndo, undoStopAfter: true }) === false) return;
        } else if (mergedUndo) {
            const anchor = plan.restoreMode === 'A' ? plan.restoreEnd : plan.caret;
            const active = plan.restoreMode === 'A' ? plan.restoreStart : plan.caret;
            if (await applyCardCellLineEdit(editor, plan.lineNum, plan.originalText, active, anchor, { undoStopBefore: false, undoStopAfter: true }) === false) return;
        }

        if (plan.blocked && plan.restoreMode === 'A') {
            const start = new vscode.Position(plan.lineNum, plan.restoreStart);
            const end = new vscode.Position(plan.lineNum, plan.restoreEnd);
            editor.selection = new vscode.Selection(end, start);
            markCardCellA(
                guard,
                document,
                plan.lineNum,
                plan.fieldIndex,
                plan.keepSeparator,
            );
            vscode.window.setStatusBarMessage(i18n.get('cellPasteRejected'), 3000);
        } else {
            const caret = new vscode.Position(plan.lineNum, plan.caret);
            editor.selection = new vscode.Selection(caret, caret);
            guard.markAp(document, plan.lineNum, plan.fieldIndex, plan.caret);
            if (!plan.blocked) {
                rememberCardCellTypingSession(editor, plan.lineNum, plan.fieldIndex, plan.caret);
            }
            if (plan.blocked) {
                vscode.window.setStatusBarMessage(i18n.get('cellPasteRejected'), 3000);
            }
        }

        vscode.commands.executeCommand(
            'setContext',
            'lsdyna.cellEditActive',
            guard.shouldCellEditActive(editor),
        );
    } finally {
        releaseBarrier();
    }
}

export {
    applyCardCellLineDelete, cancelCardCellComposition, handleCardCellDelete, handleCardCellPostEdit,
    handleCardCellType,
};
