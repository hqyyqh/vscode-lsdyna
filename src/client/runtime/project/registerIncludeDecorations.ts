import { prepareDocumentPresentation } from '../presentation/documentPresentation';
import {
    collectIncludeDecorationSets, createIncludeDecorationTypes, createLatestDocumentRequestGuard,
    isIncludeLine,
} from '../presentation/documentLinks';
import { createDocumentReadGuard, documentPresentationCache, isLsdynaFile } from '../workspace';
import { handleActiveEditorChangeForFormatting, handleSelectionChange } from '../editing/cellNavigation';
const vscode = require('vscode');

export function registerIncludeDecorations({ context, logDebug, keywordIndexProvider }) {
    let refreshActiveIncludeDecorations;

    // Resolved includes use their native DocumentLink underline. Missing paths
    // keep a warning style and place one icon after the path, leaving the glyph
    // margin exclusively to session change marks.
    const {
        missingPathDecoration,
        missingIndicatorDecoration,
        keywordDecoration,
    } = createIncludeDecorationTypes(vscode);
    context.subscriptions.push(missingPathDecoration, missingIndicatorDecoration, keywordDecoration);
    const includeDecorationRequests = createLatestDocumentRequestGuard();

    function updateDecorations(editor, documentEdit = false) {
        if (!editor || !isLsdynaFile(editor.document)) return;
        const document = editor.document;
        const cached = documentPresentationCache.get(document);
        if (documentEdit && cached?.skipDecorationsVersion === document.version) return;
        const requestId = includeDecorationRequests.begin(document);
        const current = createDocumentReadGuard(document);
        const canPublish = () => current() && includeDecorationRequests.isLatest(document, requestId) &&
            vscode.window.activeTextEditor === editor;
        if (!cached?.ready || cached.version !== document.version) {
            editor.setDecorations(missingPathDecoration, []);
            editor.setDecorations(missingIndicatorDecoration, []);
            editor.setDecorations(keywordDecoration, []);
        }
        void (async () => {
            const prepared = await prepareDocumentPresentation(document);
            if (!canPublish() || !prepared) return;
            const { missing, missingIndicators } = await collectIncludeDecorationSets(document);
            if (!canPublish()) return;
            editor.setDecorations(missingPathDecoration, missing);
            editor.setDecorations(missingIndicatorDecoration, missingIndicators);
            editor.setDecorations(keywordDecoration, prepared.ranges);
            prepared.painted = true;
        })().catch(error => logDebug(`collectIncludeDecorationSets failed: ${error?.message || error}`));
    }

    refreshActiveIncludeDecorations = () => updateDecorations(vscode.window.activeTextEditor);

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            void handleActiveEditorChangeForFormatting(editor);
            updateDecorations(editor);
            updateIncludeLineContext(editor);
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(event => {
            if (vscode.window.activeTextEditor?.document === event.document) {
                updateDecorations(vscode.window.activeTextEditor, true);
            }
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(event => {
            if (!event || typeof event.affectsConfiguration !== 'function'
                || event.affectsConfiguration('lsdyna.include.pathCaseCheck')
                || event.affectsConfiguration('files.associations')
                || event.affectsConfiguration('lsdyna.additionalExtensions') || event.affectsConfiguration('lsdyna.language')) {
                refreshActiveIncludeDecorations();
            }
        })
    );

    updateDecorations(vscode.window.activeTextEditor);

    async function updateIncludeLineContext(editor) {
        if (!editor || !isLsdynaFile(editor.document)) {
            vscode.commands.executeCommand('setContext', 'lsdyna.onIncludeLine', false);
            return;
        }
        const current = createDocumentReadGuard(editor.document);
        const position = editor.selection.active;
        try {
            if (!await prepareDocumentPresentation(editor.document) || !current() ||
                vscode.window.activeTextEditor !== editor || editor.selection.active.line !== position.line) return;
        } catch (_) { return; }
        const currentLine = editor.selection.active.line;
        const onInclude = isIncludeLine(editor.document, currentLine);
        vscode.commands.executeCommand('setContext', 'lsdyna.onIncludeLine', onInclude);
    }

    context.subscriptions.push(
        vscode.window.onDidChangeTextEditorSelection(e => {
            handleSelectionChange(e);
            updateIncludeLineContext(e.textEditor);
            if (keywordIndexProvider) {
                keywordIndexProvider.scheduleReveal(e.textEditor);
            }
        })
    );

    // Automatically format on save explicitly removed in favor of VS Code native formatOnSave.

    updateIncludeLineContext(vscode.window.activeTextEditor);
    return { refreshActiveIncludeDecorations };
}
