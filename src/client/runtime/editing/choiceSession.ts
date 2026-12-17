import {
    getCardFieldsForLine, getReadOnlyNavigationFields,
} from '../hover/completion';
import {
    isKeywordLineText, isLsdynaFile,
} from '../workspace';
import {
    getCardInfoForLine,
} from '../hover/fieldContext';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    inlineEditChoiceSession, setInlineEditChoiceSession,
} from './choiceState';
const { createCardCellEditGuard } = require('../../services/cardCellEditGuard');
const vscode = require('vscode');
const cardCellModel = require('../../../core/edit/cardCellModel');

const cellNavigationState = {
    cardCellASelectionGrace: null,
    lastActiveLineNum: null,
    lastActiveDoc: null,
    lastActiveDocumentVersion: null,
    cellSelectionSyncGeneration: 0,
};

/** @type {ReturnType<typeof createCardCellEditGuard>|null} */
let cardCellEditGuard = null;

function ensureCardCellEditGuard() {
    if (cardCellEditGuard) return cardCellEditGuard;
    cardCellEditGuard = createCardCellEditGuard({
        getCardFieldsForLine,
        isLsdynaDocument: isLsdynaFile,
        isKeywordLineText,
        isTextCardLine: (document, lineNum) => !!getCardInfoForLine(document, lineNum)?.isTextCard,
        isProtectEnabled: (document) =>
            getLsdynaConfigurationValue('enableCellEditProtect', true, document?.uri) !== false,
    });
    return cardCellEditGuard;
}

let inlineEditChoiceSequence = 0;

function clearInlineEditChoiceSession(sessionId = null) {
    if (
        inlineEditChoiceSession &&
        (sessionId === null || inlineEditChoiceSession.id === sessionId)
    ) {
        setInlineEditChoiceSession(null);
        void Promise.resolve(vscode.commands.executeCommand(
            'setContext',
            'lsdyna.inlineEditChoiceActive',
            false,
        ));
        return true;
    }
    return false;
}

function isInlineEditChoiceSessionValid(session, document = session?.document, position = null) {
    if (!session || !document || session.document !== document) return false;
    if (document.isClosed) return false;
    if (
        Number.isInteger(session.version) &&
        Number.isInteger(document.version) &&
        document.version !== session.version
    ) return false;
    if (session.lineNum < 0 || session.lineNum >= document.lineCount) return false;
    if (document.lineAt(session.lineNum).text !== session.sourceText) return false;
    if (position && (
        position.line !== session.position.line ||
        position.character !== session.position.character
    )) return false;
    const editor = session.editor;
    if (!editor || editor.document !== document) return false;
    if (vscode.window.activeTextEditor && vscode.window.activeTextEditor !== editor) return false;
    const active = editor.selection?.active;
    if (
        active &&
        (active.line !== session.position.line || active.character !== session.position.character)
    ) return false;
    return true;
}

function compactLinePreview(text, maxLength = 42) {
    const source = String(text || '').replace(/\t/g, '⇥');
    if (source.length <= maxLength) return source;
    const head = Math.max(8, Math.floor((maxLength - 1) / 2));
    const tail = Math.max(8, maxLength - head - 1);
    return `${source.slice(0, head)}…${source.slice(-tail)}`;
}

function fixedCellPreview(text, card, centerIndex, fieldCount = 2) {
    if (!card || card.length === 0) return compactLinePreview(text);
    const start = Math.max(0, Math.min(card.length - 1, centerIndex));
    const end = Math.min(card.length, start + Math.max(1, fieldCount));
    const padded = cardCellModel.padLineToCard(text, card);
    return card.slice(start, end)
        .map(field => `[${padded.slice(field.p, field.p + field.w)}]`)
        .join('');
}

function startInlineEditChoiceSession(
    editor,
    lineNum,
    sourceText,
    choices,
    options: { onType?: (...args: any[]) => any } = {},
) {
    if (!editor || !editor.document || !Array.isArray(choices) || choices.length === 0) {
        return Promise.resolve();
    }
    const position = editor.selection?.active || editor.selection?.start;
    if (!position || position.line !== lineNum) return Promise.resolve();

    const session = {
        id: `edit-choice-${++inlineEditChoiceSequence}`,
        editor,
        document: editor.document,
        version: editor.document.version,
        lineNum,
        sourceText,
        position: new vscode.Position(position.line, position.character),
        choices,
        onType: typeof options.onType === 'function' ? options.onType : null,
        presented: false,
    };
    setInlineEditChoiceSession(session);
    void Promise.resolve(vscode.commands.executeCommand(
        'setContext',
        'lsdyna.inlineEditChoiceActive',
        true,
    ));
    try {
        return Promise.resolve(vscode.commands.executeCommand('editor.action.triggerSuggest'))
            .catch(error => {
                clearInlineEditChoiceSession(session.id);
                console.error('[lsdyna] Failed to open inline edit choices:', error);
            });
    } catch (error) {
        clearInlineEditChoiceSession(session.id);
        console.error('[lsdyna] Failed to open inline edit choices:', error);
        return Promise.resolve();
    }
}

function hasRecentCardCellSelectionGrace(document) {
    if (!document || document.isClosed || !cellNavigationState.cardCellASelectionGrace ||
        cellNavigationState.cardCellASelectionGrace.document !== document) return false;
    const documentKey = document.uri && document.uri.toString();
    return cellNavigationState.cardCellASelectionGrace.until > Date.now() &&
        cellNavigationState.cardCellASelectionGrace.uri === documentKey &&
        Number.isInteger(document.version) &&
        document.version >= cellNavigationState.cardCellASelectionGrace.version &&
        document.version <= cellNavigationState.cardCellASelectionGrace.version + 1;
}

async function executeNativeTab(direction) {
    if (direction === 1) return vscode.commands.executeCommand('tab');
    if (direction === -1) return vscode.commands.executeCommand('outdent');
}

function isTabSelectionEligible(editor, selection) {
    if (!editor || !selection) return false;
    const anchor = selection.anchor || selection.start;
    const active = selection.active || selection.end;
    if (!anchor || !active) return false;
    if (anchor.line !== active.line) return false;
    if (anchor.character === active.character) return true;

    const start = Math.min(anchor.character, active.character);
    const end = Math.max(anchor.character, active.character);

    // Tab itself selects a complete guarded cell.  That exact A selection may
    // continue navigating; arbitrary partial/cross-field selections belong to
    // normal VS Code indentation and must never be collapsed into one cell.
    const nav = ensureCardCellEditGuard().getNav(editor.document);
    if (!nav || nav.mode !== 'A') {
        const readable = getReadOnlyNavigationFields(editor.document, anchor.line);
        return !!readable?.some(field => start === field.selectionStart && end === field.nativeRange.end);
    }
    const documentKey = editor.document?.uri?.toString?.();
    if (nav.uri && documentKey && nav.uri !== documentKey) return false;
    if (nav.line !== anchor.line) return false;
    if (
        Number.isInteger(nav.version) &&
        Number.isInteger(editor.document?.version) &&
        nav.version !== editor.document.version
    ) return false;
    return start === nav.expectedStart && end === nav.expectedEnd;
}

export {
    cardCellEditGuard, cellNavigationState, clearInlineEditChoiceSession, compactLinePreview,
    ensureCardCellEditGuard, executeNativeTab, fixedCellPreview, hasRecentCardCellSelectionGrace,
    inlineEditChoiceSequence, isInlineEditChoiceSessionValid, isTabSelectionEligible,
    startInlineEditChoiceSession,
};
