import { pendingField, prepareEditAtCursor } from './editContext';
import {
    canApplyDocumentEdit,
} from '../workspace';
import {
    lineFormattingState,
} from './lineFormatting';
import {
    getCardFieldsForLine,
} from '../hover/completion';
import {
    cardCellCompositions, markCardCellA,
} from './cellNavigation';
import {
    ensureCardCellEditGuard,
} from './choiceSession';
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
const { readCardCellCompositionText, planCompositionForCard } = require('../../../core/edit/cardCellComposition');
const i18n = require('../../../core/i18n');

/**
 * Apply a full-line cell rewrite and set selection.
 * @param {import('vscode').TextEditor} editor
 * @param {number} lineNum
 * @param {string} newText
 * @param {number} selStart
 * @param {number} selEnd
 * @param {{undoStopBefore?: boolean, undoStopAfter?: boolean}} [undoOpts]
 */
async function applyCardCellLineEdit(editor, lineNum, newText, selStart, selEnd, undoOpts) {
    const document = editor.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    if (!await canApplyDocumentEdit(document, editIsCurrent) || lineFormattingState.vimOwnsEditorInput) return false;
    const line = document.lineAt(lineNum);
    const oldText = line.text;
    if (newText !== oldText) {
        beginCardCellOwnedEdit(document);
        try {
            const applied = await editor.edit(editBuilder => {
                editBuilder.replace(
                    new vscode.Range(
                        new vscode.Position(lineNum, 0),
                        new vscode.Position(lineNum, oldText.length),
                    ),
                    newText,
                );
            }, {
                undoStopBefore: undoOpts?.undoStopBefore !== false,
                undoStopAfter: undoOpts?.undoStopAfter !== false,
            });
            if (!applied || lineFormattingState.vimOwnsEditorInput) return false;
        } finally {
            endCardCellOwnedEdit(document);
        }
    }
    const start = new vscode.Position(lineNum, Math.max(0, selStart));
    const end = new vscode.Position(lineNum, Math.max(0, selEnd));
    editor.selection = new vscode.Selection(end, start);
}

function planCardCellComposition(document, state, insertedText) {
    return planCompositionForCard(getCardFieldsForLine(document, state.lineNum), state, insertedText);
}

async function undoOrRecoverMergedCellEdit(editor, document, lineNum, expectedOriginal, postEditText) {
    beginCardCellOwnedEdit(document);
    try { await vscode.commands.executeCommand('undo'); } finally { endCardCellOwnedEdit(document); }
    if (lineFormattingState.vimOwnsEditorInput || vscode.window.activeTextEditor !== editor || editor.document !== document || document.isClosed) return 'aborted';
    if (lineNum >= 0 && lineNum < document.lineCount && document.lineAt(lineNum).text === expectedOriginal) return 'undone';
    beginCardCellOwnedEdit(document);
    try { await vscode.commands.executeCommand('redo'); } finally { endCardCellOwnedEdit(document); }
    if (postEditText === null || document.isClosed || lineNum < 0 || lineNum >= document.lineCount || document.lineAt(lineNum).text !== postEditText) return 'aborted';
    return 'merged';
}

async function finalizeCardCellComposition(document, state) {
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
            lineFormattingState.vimOwnsEditorInput ||
            vscode.window.activeTextEditor !== state.editor ||
            state.editor.document !== document ||
            document.isClosed ||
            state.lineNum < 0 ||
            state.lineNum >= document.lineCount
        ) {
            return;
        }
        const currentLine = document.lineAt(state.lineNum).text;
        const insertedFromLine = readCardCellCompositionText(state, currentLine);
        const insertedText = insertedFromLine ?? state.lastInsertedText;
        if (insertedText === null || (pendingField(document, state.lineNum) &&
            !await prepareEditAtCursor(state.editor, state.lineNum))) return;
        const plan = planCardCellComposition(document, state, insertedText);
        if (!plan) return;

        const undoOutcome = await undoOrRecoverMergedCellEdit(state.editor, document, state.lineNum, state.originalLine, currentLine);
        if (lineFormattingState.vimOwnsEditorInput || vscode.window.activeTextEditor !== state.editor || state.editor.document !== document || document.isClosed || undoOutcome === 'aborted') return;
        const mergedUndo = undoOutcome === 'merged';
        if (plan.blocked) {
            if (mergedUndo && await applyCardCellLineEdit(state.editor, state.lineNum, state.originalLine, state.expectedEnd, state.expectedStart, { undoStopBefore: false, undoStopAfter: true }) === false) return;
            if (vscode.window.activeTextEditor === state.editor) {
                const start = new vscode.Position(state.lineNum, state.expectedStart), end = new vscode.Position(state.lineNum, state.expectedEnd);
                state.editor.selection = new vscode.Selection(end, start);
                markCardCellA(guard, document, state.lineNum, state.fieldIndex, state.keepSeparator);
            }
            vscode.window.setStatusBarMessage(i18n.get('cellInputTooWide'), 3000);
            return;
        }
        const applied = await applyCardCellLineEdit(state.editor, state.lineNum, plan.newText, plan.caret, plan.caret, { undoStopBefore: !mergedUndo, undoStopAfter: true });
        if (applied === false) return;
        const isActiveEditor = vscode.window.activeTextEditor === state.editor;
        if (isActiveEditor) {
            guard.markAp(document, state.lineNum, state.fieldIndex, plan.caret);
            rememberCardCellTypingSession(state.editor, state.lineNum, state.fieldIndex, plan.caret);
            if (state.suggest && /&\w+$/.test(plan.newText.slice(0, plan.caret)))
            {
                cardCellTypingSessions.get(document).suggest = true;
                void vscode.commands.executeCommand('editor.action.triggerSuggest');
            }
        }
        vscode.commands.executeCommand(
            'setContext',
            'lsdyna.cellEditActive',
            isActiveEditor && guard.shouldCellEditActive(state.editor),
        );
    } finally {
        releaseBarrier();
    }
}

export {
    applyCardCellLineEdit, finalizeCardCellComposition, planCardCellComposition, undoOrRecoverMergedCellEdit,
};
