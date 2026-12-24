import {
    clearInlineEditChoiceSession, isInlineEditChoiceSessionValid,
} from './choiceSession';
import {
    inlineEditChoiceSession,
} from './choiceState';
import {
    applyCardCellLineEdit, finalizeCardCellComposition,
} from './compositionEdits';
import {
    cardCellCompositions, waitForPendingCardCellPostEdit,
} from './cellNavigation';
import {
    lineFormattingState,
} from './lineFormatting';
import {
    isActiveLsdynaSemanticLocation,
} from '../presentation/documentPresentation';
const vscode = require('vscode');
const {
    cardCellTypingSessions,
    clearCardCellTypingSession,
    canContinueCardCellTypingSession,
    rememberCardCellTypingSession,
} = require('../../services/cardCellEditSession');
const i18n = require('../../../core/i18n');

function cancelInlineEditChoiceSession(sessionId = null) {
    const cleared = clearInlineEditChoiceSession(sessionId);
    if (cleared) {
        void Promise.resolve(vscode.commands.executeCommand('hideSuggestWidget'));
    }
    return cleared;
}

class LsdynaEditChoiceCompletionProvider {
    provideCompletionItems(document, position) {
        const session = inlineEditChoiceSession;
        if (!session || session.presented) return [];
        if (!isInlineEditChoiceSessionValid(session, document, position)) {
            clearInlineEditChoiceSession(session.id);
            return [];
        }
        session.presented = true;
        const items = session.choices.map((choice, index) => {
            const label = {
                label: choice.label,
                description: choice.preview || '',
            };
            const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Field);
            item.detail = choice.detail || '';
            // The suggestion itself must not edit the document. Its command owns
            // the complete, version-checked, single-undo operation.
            item.insertText = '';
            item.range = new vscode.Range(position, position);
            item.sortText = `0000_${String(index).padStart(2, '0')}`;
            item.filterText = '';
            item.preselect = choice.preselect === true;
            item.command = {
                command: 'extension.lsdynaApplyInlineEditChoice',
                title: choice.label,
                arguments: [session.id, choice.id],
            };
            return item;
        });
        return new vscode.CompletionList(items, false);
    }
}

async function applyInlineEditChoice(sessionId, choiceId) {
    const session = inlineEditChoiceSession;
    if (!session || session.id !== sessionId) return;
    if (!isInlineEditChoiceSessionValid(session)) {
        clearInlineEditChoiceSession(sessionId);
        return;
    }
    const choice = session.choices.find(candidate => candidate.id === choiceId);
    clearInlineEditChoiceSession(sessionId);
    if (!choice || typeof choice.apply !== 'function') return;
    return choice.apply();
}

async function handleCardCellTypeWithNavigation(args, text, editor, guard) {
    const waitedForPostEdit = editor?.document
        ? await waitForPendingCardCellPostEdit(editor.document)
        : false;
    if (lineFormattingState.vimOwnsEditorInput) return;
    if (waitedForPostEdit) {
        if (vscode.window.activeTextEditor !== editor || editor.document.isClosed) return;
    }
    if (!isActiveLsdynaSemanticLocation(
        editor.document,
        editor.selection.active,
        { requireLiveSnapshot: true },
    )) {
        guard.clearNav();
        return vscode.commands.executeCommand('default:type', args);
    }
    if (!editor.selections || editor.selections.length !== 1) {
        guard.clearNav();
        vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', false);
        return vscode.commands.executeCommand('default:type', args);
    }
    if (cardCellCompositions.has(editor.document)) {
        return vscode.commands.executeCommand('default:type', args);
    }
    // Navigation may have been cleared while awaiting a native paste repair.
    const nav = guard.getNav(editor.document);
    if (!nav) {
        return vscode.commands.executeCommand('default:type', args);
    }
    const session = cardCellTypingSessions.get(editor.document);
    const suggest = session?.suggest;
    if (/^[A-Za-z]$/.test(text) || /[^\u0000-\u007f]/.test(text)) {
        clearCardCellTypingSession(editor.document);
        const state = {
            editor, suggest,
            lineNum: nav.line,
            fieldIndex: nav.fieldIndex,
            mode: nav.mode,
            keepSeparator: nav.keepSeparator,
            originalLine: nav.originalLine,
            expectedStart: nav.expectedStart,
            expectedEnd: nav.expectedEnd,
            phase: 'starting',
            lastLine: nav.originalLine,
            lastInsertedText: '',
            sawMetadataEvent: false,
            sawUnattributedSelection: false,
        };
        cardCellCompositions.set(editor.document, state);
        try {
            await vscode.commands.executeCommand('default:type', args);
        } catch (error) {
            if (cardCellCompositions.get(editor.document) === state) {
                cardCellCompositions.delete(editor.document);
            }
            throw error;
        }
        if (cardCellCompositions.get(editor.document) !== state) return;
        if (
            state.lineNum < 0 ||
            state.lineNum >= editor.document.lineCount
        ) {
            cardCellCompositions.delete(editor.document);
            return;
        }
        state.lastLine = editor.document.lineAt(state.lineNum).text;
        state.phase = 'composing';
        if (!state.sawMetadataEvent || state.sawUnattributedSelection) {
            await finalizeCardCellComposition(editor.document, state);
        }
        return;
    }
    return applyTypedCell(args, text, editor, guard, suggest);
}

async function applyTypedCell(args, text, editor, guard, suggest) {
    const plan = guard.planType(editor.document, editor.selection, text);
    if (!plan) {
        clearCardCellTypingSession(editor.document);
        return vscode.commands.executeCommand('default:type', args);
    }
    if (plan.blocked) {
        vscode.window.setStatusBarMessage(i18n.get(plan.full ? 'cellFull' : 'cellInputTooWide'), 3000);
        return;
    }
    if (plan.escape) {
        clearCardCellTypingSession(editor.document);
        guard.clearNav();
        return vscode.commands.executeCommand('default:type', args);
    }
    const invokingCaret = editor.selection?.active?.character ?? plan.caret;
    const continuesTyping = canContinueCardCellTypingSession(
        editor,
        plan.lineNum,
        plan.fieldIndex,
        invokingCaret,
    );
    const applied = await applyCardCellLineEdit(editor, plan.lineNum, plan.newText, plan.caret, plan.caret, {
        undoStopBefore: !continuesTyping || !!cardCellTypingSessions.get(editor.document)?.navigating,
        undoStopAfter: false,
    });
    if (applied === false) return;
    if (plan.markAp) {
        guard.markAp(editor.document, plan.lineNum, plan.fieldIndex, plan.caret);
    }
    rememberCardCellTypingSession(editor, plan.lineNum, plan.fieldIndex, plan.caret);
    if ((text === '&' || suggest && /^\w$/.test(text)) && vscode.window.activeTextEditor === editor && editor.selection.active.character === plan.caret)
    {
        cardCellTypingSessions.get(editor.document).suggest = true;
        void vscode.commands.executeCommand('editor.action.triggerSuggest');
    }
    vscode.commands.executeCommand('setContext', 'lsdyna.cellEditActive', guard.shouldCellEditActive(editor));
}

export {
    LsdynaEditChoiceCompletionProvider, applyInlineEditChoice, cancelInlineEditChoiceSession,
    handleCardCellTypeWithNavigation,
};
