import * as path from 'node:path';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import { knownInputFormat, prepareHeader } from '../presentation/fieldEvidence';
import { resolveFieldContextAsync } from '../hover/fieldContext';
import { prepareDocumentPresentation } from '../presentation/documentPresentation';
import { isVimEnabledInWindow, lineFormattingState, splitIncludePathEntry } from './lineFormatting';
import { getFieldData, getFileIndexForDocument, isDocumentReadonlyForAutomaticEdit, isLsdynaFile } from '../workspace';
import { getLsdynaConfigurationValue } from '../configuration';
import { cardCellCompositions, handleSelectionChange, handleTabAlignment } from './cellNavigation';
import {
    endLineOfCurrentKeywordFromLineReader, findNextKeywordInDocument, findPreviousKeywordInDocument,
    getFilenameFromDocument, startLineOfCurrentKeywordFromLineReader,
} from '../navigation/parameterCompletion';
import { notifyUnsafeFormatOnce } from '../hover/completion';
import { getSearchPath, resolveIncludeForNavigation } from '../project/includeSearchPaths';
import { applyInlineEditChoice, cancelInlineEditChoiceSession } from './editChoices';
import {
    cardCellEditGuard, cellNavigationState, clearInlineEditChoiceSession, ensureCardCellEditGuard,
} from './choiceSession';
import { handleLineCommentToggle } from './lineComments';
import { handleCardCellDelete, handleCardCellPostEdit, handleCardCellType } from './cellEditing';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { clearCardCellTypingSession, cardCellTypingSessions } = require('../../services/cardCellEditSession');
const { planAutomaticAlignment } = require('../../../core/edit/cardLineAlignment');

// Navigation, deletion and typing must observe the preceding edit's actual selection.
function orderedCellInput() {
    const pending = new WeakMap();
    return (action: () => Promise<any>) => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !isLsdynaFile(editor.document)) return action();
        const document = editor.document;
        const previous = pending.get(editor);
        const result = previous ? previous.then(() => {
            if (editor === vscode.window.activeTextEditor && editor.document === document &&
                !document.isClosed && !lineFormattingState.vimOwnsEditorInput) return action();
        }) : action();
        pending.set(editor, result);
        const release = () => {
            if (pending.get(editor) === result) pending.delete(editor);
        };
        result.then(release, release);
        return result;
    };
}

const JIT_FIXED_DELETE_KEY = 'dynasense.jit.fixedDeleteSeen';
function cellDeleteCommand(context, run, dir: 'left' | 'right') {
    return () => run(async () => {
        const doc = vscode.window.activeTextEditor?.document;
        if (await handleCardCellDelete(dir) !== true || !doc || !context?.globalState || !context?.globalStorageUri) return;
        if (context.globalState.get(JIT_FIXED_DELETE_KEY)) return;
        if (doc.fileName.toLowerCase().startsWith(path.join(context.globalStorageUri.fsPath, 'learn-v2').toLowerCase())) return;
        void context.globalState.update(JIT_FIXED_DELETE_KEY, true);
        const zh = i18n.getLanguage() === 'zh-cn';
        vscode.window.setStatusBarMessage(
            zh ? '$(lock) DynaSense 已自动补空格保护右侧列位' : '$(lock) DynaSense padded spaces to keep right columns aligned',
            4000,
        );
    });
}

export async function registerEditorInput({ context, changeMarksController }) {

    if (vscode.window.activeTextEditor) {
        cellNavigationState.lastActiveLineNum = vscode.window.activeTextEditor.selection.active.line;
        cellNavigationState.lastActiveDoc = vscode.window.activeTextEditor.document;
        cellNavigationState.lastActiveDocumentVersion = Number.isInteger(cellNavigationState.lastActiveDoc.version)
            ? cellNavigationState.lastActiveDoc.version
            : null;
    }

    const run = orderedCellInput();
    const tab = direction => run(() => handleTabAlignment(vscode.window.activeTextEditor, direction));
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaTab', () => tab(1)),
        vscode.commands.registerCommand('extension.lsdynaShiftTab', () => tab(-1)),
        vscode.commands.registerCommand('extension.lsdynaSelectCell', () => tab(0)),
    );

    // LS-DYNA line comment: Ctrl+/ inserts/removes a single $ at column 0 (not the
    // VS Code default of "first non-whitespace char"). Non-lsdyna documents fall
    // through to the built-in editor.action.commentLine inside the handler.
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaLineComment', () => {
            return handleLineCommentToggle(vscode.window.activeTextEditor);
        })
    );

    // Cell protect: Delete/Backspace clear cells; type-over only after Tab markA/Ap.
    ensureCardCellEditGuard();
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaCellDeleteRight', cellDeleteCommand(context, run, 'right')),
        vscode.commands.registerCommand('extension.lsdynaCellDeleteLeft', cellDeleteCommand(context, run, 'left')),
        vscode.commands.registerCommand(
            'extension.lsdynaApplyInlineEditChoice',
            (sessionId, choiceId) => applyInlineEditChoice(sessionId, choiceId),
        ),
        vscode.commands.registerCommand(
            'extension.lsdynaCancelInlineEditChoice',
            (sessionId = null) => {
                if (!sessionId?.dismissParameter) return cancelInlineEditChoiceSession(sessionId);
                const session = cardCellTypingSessions.get(vscode.window.activeTextEditor?.document);
                if (session) delete session.suggest;
                return vscode.commands.executeCommand('hideSuggestWidget');
            },
        ),
        vscode.workspace.onDidChangeTextDocument(event => {
            void handleCardCellPostEdit(event);
        }),
    );

    // The enabled extension is visible before it activates. Its current Vim mode
    // and activation order must never decide who owns the window-wide type command.
    let typeRegistration: import('vscode').Disposable | undefined;
    function updateEditorInputOwner(initial = false) {
        const vimEnabled = isVimEnabledInWindow();
        if (!initial && vimEnabled === lineFormattingState.vimOwnsEditorInput) return;
        lineFormattingState.vimOwnsEditorInput = vimEnabled;
        if (vimEnabled) {
            typeRegistration?.dispose();
            typeRegistration = undefined;
            clearInlineEditChoiceSession();
            cardCellEditGuard?.clearNav();
            ++cellNavigationState.cellSelectionSyncGeneration;
            for (const document of vscode.workspace.textDocuments) {
                clearCardCellTypingSession(document);
                cardCellCompositions.delete(document);
            }
            cellNavigationState.lastActiveDoc = null;
        } else {
            typeRegistration = vscode.commands.registerCommand('type', args => run(() => handleCardCellType(args)));
            if (vscode.window.activeTextEditor) handleSelectionChange(vscode.window.activeTextEditor);
        }
        return vscode.commands.executeCommand('setContext', 'lsdyna.editorKeysEnabled', !vimEnabled);
    }
    context.subscriptions.push(
        { dispose: () => typeRegistration?.dispose() },
        vscode.extensions.onDidChange(() => updateEditorInputOwner()),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e?.affectsConfiguration?.('vim.useSystemClipboard')) return updateEditorInputOwner();
        }),
    );
    await updateEditorInputOwner(true);

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaFormatSelection',
            require('../../services/formatSelectionCommand').createFormatSelectionCommand({
                getLsdynaConfigurationValue,
                getFileIndexForDocument,
                getFieldData,
                planAutomaticAlignment,
                splitIncludePathEntry,
                resolveFieldLocation, resolveFieldContextAsync, prepareHeader, knownInputFormat,
                notifyUnsafeFormatOnce,
                isDocumentReadonlyForAutomaticEdit,
            }))
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.openIncludeFile', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            try {
                if (!await prepareDocumentPresentation(editor.document)) return;
                const { document, selection } = editor;
                const name = getFilenameFromDocument(document, selection.active.line);
                const version = document.version;
                const resolved = await resolveIncludeForNavigation(name, getSearchPath(document), document.uri);
                if (!resolved.ok) throw new Error(resolved.message);
                const fullPath = resolved.fullPath;
                if (!(await require('fs').promises.stat(fullPath)).isFile()) throw new Error(i18n.get('fileNotFound', name));
                if (document.isClosed || document.version !== version || vscode.window.activeTextEditor !== editor ||
                    selection.active.line !== editor.selection.active.line) return;
                const uri = vscode.Uri.file(fullPath);
                await vscode.commands.executeCommand('vscode.open', uri).then(undefined, () => {
                    return vscode.workspace.openTextDocument(fullPath).then(doc => vscode.window.showTextDocument(doc));
                });
            } catch (error) {
                return vscode.window.showErrorMessage(error.message);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.selectKeyword', (lineNumArg) => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            const currentLine = typeof lineNumArg === 'number' ? lineNumArg : editor.selection.active.line;
            try {
                const startLine = startLineOfCurrentKeywordFromLineReader(
                    editor.document.lineCount,
                    i => editor.document.lineAt(i).text,
                    currentLine
                );
                const endLine = endLineOfCurrentKeywordFromLineReader(
                    editor.document.lineCount,
                    i => editor.document.lineAt(i).text,
                    currentLine
                );
                editor.selection = new vscode.Selection(
                    new vscode.Position(startLine, 0),
                    new vscode.Position(endLine + 1, 0)
                );
            } catch (error) {
                vscode.window.showErrorMessage(error.message);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.jumpToNextKeyword', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            try {
                const nextLine = findNextKeywordInDocument(editor.document, editor.selection.active.line);
                const position = new vscode.Position(nextLine, 0);
                editor.selection = new vscode.Selection(position, position);
                editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
            } catch (error) {
                vscode.window.showErrorMessage(error.message);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.jumpToPreviousKeyword', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            try {
                const prevLine = findPreviousKeywordInDocument(editor.document, editor.selection.active.line);
                const position = new vscode.Position(prevLine, 0);
                editor.selection = new vscode.Selection(position, position);
                editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
            } catch (error) {
                vscode.window.showErrorMessage(error.message);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.changeMarks.next', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            if (!changeMarksController.jumpNext(editor)) {
                vscode.window.showInformationMessage(i18n.get('changeMarksNoMarks'));
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.changeMarks.previous', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            if (!changeMarksController.jumpPrevious(editor)) {
                vscode.window.showInformationMessage(i18n.get('changeMarksNoMarks'));
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.changeMarks.resetOrigin', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            const ok = await changeMarksController.resetOrigin(editor);
            if (ok) {
                vscode.window.setStatusBarMessage(i18n.get('changeMarksOriginReset'), 2500);
            }
        })
    );
    context.subscriptions.push(vscode.commands.registerCommand('extension.compareFiles', uri =>
        require('../../services/compareFiles').compareFiles(uri)));
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.changeMarks.diffSinceOpened', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) { await vscode.window.showWarningMessage(i18n.get('compareHistoryUnavailable')); return; }
            await changeMarksController.showDiffSinceOpened(editor);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.changeMarks.diffUnsaved', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) { await vscode.window.showWarningMessage(i18n.get('compareHistoryUnavailable')); return; }
            await changeMarksController.showDiffUnsaved(editor);
        })
    );
}
