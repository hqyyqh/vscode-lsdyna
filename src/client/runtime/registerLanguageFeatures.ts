import { updateFieldLocation } from './presentation/fieldLocation';
import { prepareDocumentPresentation, shouldSkipAutomaticDocumentScan } from './presentation/documentPresentation';
import { LsdynaDocumentLinkProvider } from './presentation/documentLinks';
import { handleWorkspaceReferenceSearchCommand } from './navigation/entityQueries';
import { createDocumentReadGuard, isLsdynaFile } from './workspace';
import {
    LsdynaKeywordOptionsCodeLensProvider, handleHoverAction, handlePickSimilarKeywordHelpCommand,
    toggleCurveHover,
} from './hover/hoverActions';
import { handleOpenSemanticEvidenceCommand } from './diagnostics/structureAnalysis';
import { handleCheckKeywordStructureCommand } from './diagnostics/keywordStructure';
import {
    LsdynaIncludePathCaseCodeActionProvider, LsdynaUnknownKeywordCodeActionProvider,
    handleAddAllUnknownKeywordsInFileCommand, handleAddCustomValidKeywordCommand,
    isIncludeFilenameCompletionContext,
} from './presentation/fileActions';
import {
    LsdynaKeywordCardsCodeActionProvider, handleAddVerifiedConditionalCardsCommand,
    handleInsertVerifiedMissingRecordsCommand, handlePickOfficialFieldValueCommand,
    handleRebuildCardCommentsCommand, handleUpdateKeywordCardsCommand,
} from './editing/cardMaintenance';
import { LsdynaFieldHoverProvider } from './hover/fieldHover';
import { LsdynaParameterCodeLensProvider, LsdynaParameterCompletionProvider } from './navigation/parameterCompletion';
import {
    LsdynaFieldCompletionProvider, LsdynaIncludeCompletionProvider, LsdynaKeywordCompletionProvider,
} from './hover/completion';
import { getSearchPath } from './project/includeSearchPaths';
import { handleSetTablePreviewViewCommand } from './project/projectCache';
import { LsdynaEditChoiceCompletionProvider } from './editing/editChoices';
const vscode = require('vscode');
const i18n = require('../../core/i18n');
const path = require('path');
const { getFieldHelpEnglish } = require('../../core/hover/fieldHelpEnglishStore');
const { showManageCustomValidKeywordsPick } = require('../services/customValidKeywordsUi');
const { createIncludePathSuggestTrigger } = require('../services/includePathSuggestTrigger');
const includePathCompletion = require('../../core/completion/includePathCompletion');

export function registerLanguageFeatures({ context, keywordLensChanges, logDebug, LsDynaFoldingProvider, LsdynaKeywordSymbolProvider }) {

    context.subscriptions.push(
        vscode.languages.registerFoldingRangeProvider({ language: 'lsdyna' }, new LsDynaFoldingProvider())
    );

    context.subscriptions.push(
        vscode.languages.registerDocumentSymbolProvider({ language: 'lsdyna' }, new LsdynaKeywordSymbolProvider())
    );

    context.subscriptions.push(
        vscode.languages.registerDocumentLinkProvider({ language: 'lsdyna' }, new LsdynaDocumentLinkProvider())
    );
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { language: 'lsdyna' },
            new LsdynaIncludePathCaseCodeActionProvider(),
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { language: 'lsdyna' },
            new LsdynaKeywordCardsCodeActionProvider(),
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );
    context.subscriptions.push(
        vscode.languages.registerCodeActionsProvider(
            { language: 'lsdyna' },
            new LsdynaUnknownKeywordCodeActionProvider(),
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
        )
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.addCustomValidKeyword', async (arg) => {
            await handleAddCustomValidKeywordCommand(arg);
        })
    );
    const FIELD_HELP_ENGLISH_SCHEME = 'lsdyna-field-help';
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(FIELD_HELP_ENGLISH_SCHEME, {
            provideTextDocumentContent(uri) {
                // Prefer query (stash id); path is display-only basename.
                let id = uri.query ? String(uri.query) : '';
                if (!id) {
                    const base = String(uri.path || '').replace(/^\/+/, '').replace(/\.md$/i, '');
                    // path form: "{label}-{idPrefix}" — not reliable for full id
                    id = base;
                }
                try {
                    id = decodeURIComponent(id);
                } catch {
                    // keep raw
                }
                const text = id ? getFieldHelpEnglish(id) : undefined;
                if (text == null || text === '') {
                    return i18n.get('fieldHelpEnglishUnavailable');
                }
                // Virtual markdown content; scheme docs are always readonly.
                return text;
            },
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.hoverMore', id => handleHoverAction(id, true)),
        vscode.commands.registerCommand('extension.toggleHoverDetails', id => handleHoverAction(id)),
        vscode.commands.registerCommand('extension.toggleCurveHover', toggleCurveHover),
        vscode.commands.registerCommand('extension.toggleFieldHelp', id => handleHoverAction(id, false, true)),
        vscode.commands.registerCommand('extension.showFieldHelpEnglish', async (arg) => {
            let id = arg;
            if (Array.isArray(arg)) {
                id = arg[0];
            } else if (arg && typeof arg === 'object' && arg.id != null) {
                id = arg.id;
            }
            if (typeof id !== 'string' || !id || getFieldHelpEnglish(id) == null) {
                vscode.window.showWarningMessage(i18n.get('fieldHelpEnglishUnavailable'));
                return;
            }
            try {
                // Virtual markdown URI → readonly; open beside (side group).
                // Path basename becomes tab title; full stash id lives in query.
                const title = i18n.get('fieldHelpEnglishOriginal').replace(/[\\/?:#]/g, '-');
                const uri = vscode.Uri.from({
                    scheme: FIELD_HELP_ENGLISH_SCHEME,
                    path: `/${title}.md`,
                    query: id,
                });
                const doc = await vscode.workspace.openTextDocument(uri);
                if (doc.languageId !== 'markdown' && vscode.languages?.setTextDocumentLanguage) {
                    try {
                        await vscode.languages.setTextDocumentLanguage(doc, 'markdown');
                    } catch {
                        // ignore
                    }
                }
                await vscode.window.showTextDocument(doc, {
                    viewColumn: vscode.ViewColumn.Beside,
                    preview: true,
                    preserveFocus: false,
                });
            } catch (err) {
                vscode.window.showWarningMessage(
                    i18n.get('fieldHelpEnglishUnavailable')
                );
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manageCustomValidKeywords', async () => {
            await showManageCustomValidKeywordsPick();
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.addAllUnknownKeywordsInFile', async (arg) => {
            await handleAddAllUnknownKeywordsInFileCommand(arg);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.pickSimilarKeywordHelp', async (arg) => {
            await handlePickSimilarKeywordHelpCommand(arg);
        })
    );

    context.subscriptions.push(
        vscode.languages.registerHoverProvider({ language: 'lsdyna' }, new LsdynaFieldHoverProvider())
    );

    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider({ language: 'lsdyna' }, new LsdynaParameterCodeLensProvider(keywordLensChanges.event))
    );
    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider({ language: 'lsdyna' }, new LsdynaKeywordOptionsCodeLensProvider(keywordLensChanges.event))
    );
    const includeProvider = new LsdynaIncludeCompletionProvider();
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(
            { language: 'lsdyna' },
            includeProvider,
            '/', '\\'
        )
    );
    // P1: bare-filename search on *INCLUDE cards without Ctrl+Space / global quickSuggestions.
    const includePathSuggestTrigger = createIncludePathSuggestTrigger({
        isIncludeFilenameContext: isIncludeFilenameCompletionContext,
        isLsdynaDocument: isLsdynaFile,
        getActiveEditor: () => vscode.window.activeTextEditor,
        executeCommand: (command, ...args) => vscode.commands.executeCommand(command, ...args),
    });
    context.subscriptions.push(
        vscode.commands.registerCommand('lsdyna.enterIncludeDirectory', async () => {
            includePathSuggestTrigger.dispose();
            const editor = vscode.window.activeTextEditor;
            const offer = includeProvider.directoryOffer;
            if (!editor || editor.document.uri.toString() !== offer?.uri || editor.selections.length !== 1 || !editor.selection.isEmpty) return;
            const position = editor.selection.active;
            const text = editor.document.lineAt(position.line).text;
            const prefix = text.slice(0, position.character);
            if (position.line !== offer.line || !offer.prefixes.has(prefix) ||
                text.slice(position.character) !== offer.suffix || !isIncludeFilenameCompletionContext(editor.document, position)) return;
            // A typed slash can already be in flight in the workbench. Its edit wins if
            // it arrived first: TextEditor.edit applies only to its starting version.
            const added = await editor.edit(edit => edit.insert(position, '/'), { undoStopBefore: false, undoStopAfter: false });
            if (!added || vscode.window.activeTextEditor !== editor ||
                !editor.selection.active.isEqual(position.translate(0, 1))) return;
            const dirs = includePathCompletion.resolveValidSearchDirs(getSearchPath(editor.document), path.dirname(editor.document.uri.fsPath));
            if (includePathCompletion.collectIncludePathEntries(dirs, prefix.trimStart() + '/').entries.length)
                await vscode.commands.executeCommand('editor.action.triggerSuggest');
        }),
        { dispose: () => includePathSuggestTrigger.dispose() },
        vscode.workspace.onDidChangeTextDocument(e => {
            if (!isLsdynaFile(e.document) || shouldSkipAutomaticDocumentScan(e.document)) return;
            const current = createDocumentReadGuard(e.document);
            void prepareDocumentPresentation(e.document).then(prepared => {
                if (prepared && current()) includePathSuggestTrigger.onDidChangeTextDocument(e);
            }).catch(error => logDebug(`Include suggestion preparation failed: ${error?.message || error}`));
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(updateFieldLocation),
        vscode.languages.registerCompletionItemProvider(
            { language: 'lsdyna' }, new LsdynaFieldCompletionProvider(), '$', '#')
    );
    context.subscriptions.push(vscode.languages.registerCompletionItemProvider(
        { language: 'lsdyna' }, new LsdynaParameterCompletionProvider(), '&'));
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(
            { language: 'lsdyna' },
            new LsdynaKeywordCompletionProvider(),
            '*'
        )
    );

context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.setLsdynaTablePreviewView',
            handleSetTablePreviewViewCommand
        )
    );
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.searchLsdynaReferenceInWorkspace',
            handleWorkspaceReferenceSearchCommand
        )
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.checkKeywordStructure', async (request) => {
            await handleCheckKeywordStructureCommand(request);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.openSemanticEvidence',
            request => handleOpenSemanticEvidenceCommand(context, request),
        )
    );
context.subscriptions.push(
        vscode.commands.registerCommand('extension.addVerifiedConditionalCards', async (request) => {
            await handleAddVerifiedConditionalCardsCommand(request);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.pickOfficialFieldValue', async (request) => {
            await handlePickOfficialFieldValueCommand(context, request);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.rebuildCardComments', async (request) => {
            await handleRebuildCardCommentsCommand(request);
        })
    );
    context.subscriptions.push(vscode.commands.registerCommand('extension.updateKeywordCards', request => handleUpdateKeywordCardsCommand(request)));
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.insertVerifiedMissingRecords', async (request) => {
            await handleInsertVerifiedMissingRecordsCommand(request);
        })
    );
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(
            { language: 'lsdyna' },
            new LsdynaEditChoiceCompletionProvider()
        )
    );
}
