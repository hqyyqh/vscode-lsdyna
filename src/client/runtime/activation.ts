import { registerFormatReview } from './diagnostics/formatActions';
import { registerLanguageFeatures } from './registerLanguageFeatures';
import { registerKeywordManager } from './keywordOptions/registerKeywordManager';
import { registerManualCommands } from './presentation/registerManualCommands';
import { registerStatusDashboard } from './registerStatusDashboard';
import { registerIncludeDecorations } from './project/registerIncludeDecorations';
import { registerEditorInput } from './editing/registerEditorInput';
import {
    getReadyKeywordBlocksForDocument, parseKeywordBlocksFromDocument, prepareDocumentPresentation,
    presentationBlockAtLine, readyCardEditBlockIndex, shouldSkipAutomaticDocumentScan,
} from './presentation/documentPresentation';
import { handleEnterIndentationRemoval, isVimEnabledInWindow, lineFormattingState } from './editing/lineFormatting';
import { applyLegacyLanguage, workspaceDeckPatterns } from '../services/deckFiles';
import { updateDocumentPresentationAfterChange } from './presentation/documentLinks';
import { resolveEntityReferenceCursorEditor } from './navigation/entityQueries';
import { documentPresentationCache, entityBudget, getExtensionPath, getFieldData, hoverActionsState, includeDirectiveCache, isLsdynaFile, keywordHelpState, setFileIndexForTesting, startLanguageServer, workspaceState } from './workspace';
import { getCardInfoForDocumentLineWithSuggest } from './hover/hoverActions';
import { getLsdynaConfigurationValue } from './configuration';
import { analyzeKeywordStructureForDocument, keywordStructureAnalysisCache } from './diagnostics/structureAnalysis';
import { keywordStructureDefiniteLabel } from './diagnostics/keywordStructure';
import { cardCellCompositions, isDocumentStillOpenInTextTab } from './editing/cellNavigation';
import { chooseKeywordOptionsForEditor, clearDocumentDiagnostics, updateDocumentDiagnostics } from './diagnostics/includeDiagnostics';
import { resolveManualPackRoot } from './hover/manualContext';
import { clearSumatraPathCache } from './presentation/manualReader';
import { planOfficialFieldChoicesForDocument } from './editing/cardMaintenance';
import { releaseLiveFileIndexForClosedDocument, updateActiveFileIndexForDocumentChange } from './project/projectCache';
import { documentUriIdentity } from './navigation/parameterContext';
import { keywordManagerInstanceDirectories } from './keywordOptions/keywordOptions';
import { setRenameStorage } from './navigation/renameRoots';
import { undoSavedRename } from './navigation/renameDisk';
import { renameParameter, showRenameError } from './navigation/renameParameter';
import { targetParameter, registerParameterMenu } from './navigation/parameterActions';
import { LsdynaDefinitionProvider, LsdynaReferenceProvider } from './navigation/parameterNavigation';
import { inlineEditChoiceSession } from './editing/choiceState';
import {
    cardCellEditGuard, cellNavigationState, clearInlineEditChoiceSession, ensureCardCellEditGuard,
} from './editing/choiceSession';
const { createDocumentOutlineProviders } = require('../providers/documentOutlineProviders');
const vscode = require('vscode');
const keywordSchema = require('../../core/keywordSchema');
const { createJumpPulseController } = require('../services/jumpPulse');
const cardCellModel = require('../../core/edit/cardCellModel');
const { createChangeMarksController } = require('../changeMarks/changeMarksController');
const { DEFAULT_CHANGE_MARKS_CUSTOM_COLORS } = require('../../core/theme/extensionTheme');
const i18n = require('../../core/i18n');
const manualIndexer = require('../../core/manualIndexer');
const { createKeywordStructureDiagnostics } = require('../services/keywordStructureDiagnostics');
const { ManualPackManager } = require('../../manual/ManualPackManager');
const { ManualReaderPanel } = require('../../manual/ManualReaderPanel');
import { createManualSidebarLifecycle } from './presentation/manualSidebarLifecycle';
const { createHealthService } = require('../services/healthService');
const fs = require('fs');
const path = require('path');
const keywordValidator = require('../../core/parser/keywordValidator');
const { createIndexClient } = require('../services/indexClient');
const { waitForCardCellPostEdit, clearCardCellTypingSession } = require('../services/cardCellEditSession');

import { registerProjectLifecycle } from './project/registerProjectLifecycle';

const { LsDynaFoldingProvider, LsdynaKeywordSymbolProvider } = createDocumentOutlineProviders({
    getReadyKeywordBlocksForDocument, shouldSkipAutomaticDocumentScan, parseKeywordBlocksFromDocument,
});

// --- Activate ---

/**
 * Standard VS Code extension activation hook. Configures commands, providers, and watchers.
 *
 * @param {import('vscode').ExtensionContext} context - The extension context.
 */
async function activate(context) {
    lineFormattingState.vimOwnsEditorInput = isVimEnabledInWindow();


    let keywordOptionsWebviewProvider = null;
    let refreshKeywordOptionsProductView = () => {};

    await keywordSchema.prepareKeywordSchema();
    // Keep schema installation, provider registration and the native server spawn in separate turns.
    await new Promise(resolve => setTimeout(resolve, 0));
    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(updateDocumentPresentationAfterChange));

    const views = {
        includeTreeView: null, keywordTreeView: null, includeTreeProvider: null, keywordIndexProvider: null,
        fileDecorationProvider: null, entityReferencesWebviewProvider: null, largeFileViewerProvider: null,
        workspaceWatcherManager: null,
    };
    const lastEntityReferenceCursorEditor = resolveEntityReferenceCursorEditor();
    let healthService = null;
    let statusDashboard = null;

    let jumpPulseController = null;
    let maybeShowHealthNoticeForEditor = (_editor = undefined) => {};
    let refreshActiveIncludeDecorations = () => {};

    jumpPulseController = createJumpPulseController(vscode);
    let columnGuides;
    if (vscode.window.onDidChangeTextEditorVisibleRanges) {
        columnGuides = require('../services/columnGuides').createColumnGuideController((document, line) => {
            const presentation = documentPresentationCache.get(document);
            const block = readyCardEditBlockIndex(document)?.findBlockAtLine(line) ||
                (presentation?.ready && presentation.version === document.version
                    ? presentationBlockAtLine(presentation.blocks, line) : null);
            if (!block) return [];
            const resolved = getCardInfoForDocumentLineWithSuggest(document, line, getFieldData(), { keywordLine: block.startLine });
            const card = resolved.cardInfo;
            if (resolved.viaSuggest || !card || card.isTextCard || !['standard', 'long', 'i10'].includes(card.inputFormat) ||
                !cardCellModel.isSafeCardGeometry(card.card)) return [];
            return [...new Set<number>(card.card.flatMap(field => [field.p, field.p + field.w]))];
        }, async document => {
            if (shouldSkipAutomaticDocumentScan(document)) return false;
            await keywordSchema.prepareKeywordSchema();
            return prepareDocumentPresentation(document);
        });
        context.subscriptions.push(columnGuides);

    }
    context.subscriptions.push({ dispose: () => {
        if (jumpPulseController) {
            jumpPulseController.dispose();
            jumpPulseController = null;
        }
    } });

    const changeMarksController = createChangeMarksController({
        vscode,
        isLsdynaDocument: isLsdynaFile,
        getConfig: (resource) => {
            return {
                enabled: getLsdynaConfigurationValue('changeMarks.enabled', true, resource) !== false,
                colorScheme: getLsdynaConfigurationValue('changeMarks.colorScheme', 'adaptive', resource),
                customUnsavedColor: getLsdynaConfigurationValue('changeMarks.customUnsavedColor', DEFAULT_CHANGE_MARKS_CUSTOM_COLORS.unsaved, resource),
                customSavedColor: getLsdynaConfigurationValue('changeMarks.customSavedColor', DEFAULT_CHANGE_MARKS_CUSTOM_COLORS.saved, resource),
                maxLineCount: Number(getLsdynaConfigurationValue('changeMarks.maxLineCount', 100000, resource)) || 100000,
                debounceMs: 250,
                showOverviewRuler: getLsdynaConfigurationValue('changeMarks.showOverviewRuler', true, resource) !== false,
                showLineBackground: getLsdynaConfigurationValue('changeMarks.showLineBackground', true, resource) !== false,
                showMinimap: getLsdynaConfigurationValue('changeMarks.showMinimap', true, resource) !== false,
            };
        },
        getMessage: (key, ...args) => i18n.get(key, ...args),
        showMessage: (message) => {
            if (message) vscode.window.showInformationMessage(String(message));
        },
    });
    changeMarksController.register(context);
    context.subscriptions.push({
        dispose: () => {
            try {
                changeMarksController.dispose();
            } catch { /* ignore */ }
        },
    });

    manualIndexer.initialize(context).then(() => {
        if (healthService) healthService.invalidate();
        if (statusDashboard) statusDashboard.scheduleRefresh();
        maybeShowHealthNoticeForEditor(vscode.window.activeTextEditor);
    }).catch(err => {
        console.error('Failed to initialize manual indexer:', err);
    });

    const debugChannel = vscode.window.createOutputChannel("LS-DYNA Debug");
    context.subscriptions.push(debugChannel);
    function logDebug(message) {
        debugChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
    }
    logDebug("Extension activated.");
    require('../services/viewScanProgress').registerViewScanCancellation(context);
    require('../services/entityQueryDiagnostics').registerEntityQueryDiagnostics(context, entityBudget);

    const diagnostics = vscode.languages.createDiagnosticCollection('lsdyna');
    const structureCollection = vscode.languages.createDiagnosticCollection('lsdyna-structure');
    const structureDiagnostics = createKeywordStructureDiagnostics({ collection: structureCollection,
        analyze: analyzeKeywordStructureForDocument, describe: keywordStructureDefiniteLabel,
        isSupported: document => isLsdynaFile(document) && isDocumentStillOpenInTextTab(document) });
    workspaceState.keywordStructureDiagnosticsRef = structureDiagnostics;
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs?.(event => {
        const matches = (tabs, document) => (tabs || []).some(tab => {
            const input = tab.input;
            return [input?.uri, input?.resource, input?.modified, input?.original]
                .some(uri => uri?.toString() === document.uri.toString());
        });
        for (const document of vscode.workspace.textDocuments) {
            if (matches(event.closed, document) && !isDocumentStillOpenInTextTab(document)) structureDiagnostics.clear(document);
            if (matches(event.opened, document)) structureDiagnostics.schedule(document);
        }
    }) || { dispose() {} });
    context.subscriptions.push(diagnostics, structureDiagnostics, structureCollection, { dispose() { workspaceState.keywordStructureDiagnosticsRef = null; } });

    function updateDiagnostics(document) {
        structureDiagnostics.schedule(document);
        return updateDocumentDiagnostics(document, diagnostics).catch(error => {
            logDebug(`updateDocumentDiagnostics failed: ${error && error.message ? error.message : error}`);
        });
    }

    context.subscriptions.push(require('./project/projectIndexes').mainDeckChanged.event(() => {
        vscode.workspace.textDocuments.forEach(updateDiagnostics);
    }));

    // Manual packs are independent of project scans. Keep one runtime-schema
    // repository per configured pack and let the sidebar and main reader share
    // it; a changed manifest automatically invalidates the cache.
    const manualPackManager = new ManualPackManager(context, () => {
        vscode.workspace.textDocuments.forEach(document => structureDiagnostics.schedule(document));
    });
    workspaceState.manualPackManagerRef = manualPackManager;
    context.subscriptions.push({
        dispose: () => {
            if (workspaceState.manualPackManagerRef === manualPackManager) {
                workspaceState.manualPackManagerRef = null;
            }
        },
    });
    const { manualSidebarProvider, refreshManualSidebar, openManualReader } = createManualSidebarLifecycle({
        context,
        manualPackManager,
    });

    function refreshRuntimeLanguageIfNeeded({ force = false } = {}) {
        const previousLanguage = i18n.getLanguage();
        i18n.updateLanguage();
        const languageChanged = previousLanguage !== i18n.getLanguage();
        if (!force && !languageChanged) return false;

        keywordHelpState._fieldData = null;
        keywordHelpState._fieldDataLanguage = null;
        if (views.includeTreeView) {
            views.includeTreeView.title = i18n.get('includeTreeTitle');
        }
        if (views.keywordTreeView) {
            views.keywordTreeView.title = i18n.get('keywordIndexTitle');
        }
        if (views.includeTreeProvider && typeof views.includeTreeProvider.refresh === 'function') {
            views.includeTreeProvider.refresh();
        }
        if (views.keywordIndexProvider && typeof views.keywordIndexProvider.refresh === 'function') {
            views.keywordIndexProvider.refresh();
        }
        if (views.fileDecorationProvider && typeof views.fileDecorationProvider.refresh === 'function') {
            views.fileDecorationProvider.refresh();
        }
        if (statusDashboard) {
            statusDashboard.scheduleRefresh();
        }
        if (manualSidebarProvider && typeof manualSidebarProvider.refreshUiLanguage === 'function') {
            manualSidebarProvider.refreshUiLanguage();
        }
        views.entityReferencesWebviewProvider?.refreshUiLanguage();
        views.largeFileViewerProvider?.refreshUiLanguage();
        refreshKeywordOptionsProductView();
        ManualReaderPanel.refreshUiLanguage();
        hoverActionsState.projectDiagnosticStoreRef?.refresh?.();
        if (healthService) healthService.invalidate();
        return true;
    }

    healthService = createHealthService({
        fs,
        pathModule: path,
        platform: process.platform,
        cwd: process.cwd(),
        execPath: process.execPath,
        appRoot: vscode.env && vscode.env.appRoot ? vscode.env.appRoot : null,
        extensionPath: getExtensionPath(context),
        getManualsDir: () => getLsdynaConfigurationValue('manualsDir', 'lsdyna_manual_pack') || 'lsdyna_manual_pack',
        getManualFilesCount: () => manualIndexer.getManualFilesCount(),
        getKeywordDatabaseReady: () => {
            try {
                return Object.keys(getFieldData()).length > 0;
            } catch (_error) {
                return false;
            }
        },
        getProjectToolsReady: () => true,
    });

    const snippetsPath = typeof context.asAbsolutePath === 'function'
        ? context.asAbsolutePath(path.join('snippets', 'lsdyna.json'))
        : path.join(getExtensionPath(context), 'snippets', 'lsdyna.json');
    fs.readFile(snippetsPath, 'utf8', (err, data) => {
        if (!err) {
            try {
                const json = JSON.parse(data);
                const validSet = new Set();
                for (const key of Object.keys(json)) {
                    if (key.startsWith('*')) {
                        validSet.add(key.slice(1).toUpperCase());
                    }
                }
                keywordValidator.init(validSet);
                vscode.workspace.textDocuments.forEach(updateDiagnostics);
            } catch (e) {
                console.error("Failed to parse lsdyna.json for keyword validation", e);
            }
        }
    });

    vscode.workspace.textDocuments.forEach(applyLegacyLanguage);

    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument(doc => {
            applyLegacyLanguage(doc);
            updateDiagnostics(doc);
        })
    );

    const keywordLensChanges = new vscode.EventEmitter();
    context.subscriptions.push(keywordLensChanges);
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            const affects = key => e && typeof e.affectsConfiguration === 'function' && e.affectsConfiguration(key);
            const languageChanged = refreshRuntimeLanguageIfNeeded({ force: affects('lsdyna.language') });
            if (affects('workbench.iconTheme')) views.includeTreeProvider?.refreshIcons();
            if (languageChanged || affects('lsdyna.codeLens') || affects('files.readonlyInclude') || affects('files.readonlyExclude')) keywordLensChanges.fire();
            const filesChanged = affects('lsdyna.additionalExtensions') || affects('files.associations');
            if (filesChanged) {
                vscode.workspace.textDocuments.forEach(applyLegacyLanguage);
                views.workspaceWatcherManager?.rebuild(workspaceDeckPatterns().include);
            }
            if (
                languageChanged
                || filesChanged
                || affects('lsdyna.customValidKeywords')
                || affects('lsdyna.unknownKeywordSeverity')
                || affects('lsdyna.warnLowercaseKeyword')
                || affects('lsdyna.include.pathCaseCheck')
                || affects('lsdyna.largeFile.enableRendering')
            ) {
                vscode.workspace.textDocuments.forEach(updateDiagnostics);
            }
            if (affects('lsdyna.columnGuides.enabled')) {
                views.largeFileViewerProvider?.refreshUiLanguage();
            }
            if (affects('lsdyna.manualsDir')) {
                manualPackManager.invalidate();
                clearSumatraPathCache();
                refreshManualSidebar();
                healthService?.invalidate?.();
                statusDashboard?.scheduleRefresh?.();
            }
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(handleEnterIndentationRemoval)
    );

    registerLanguageFeatures({ context, keywordLensChanges, logDebug, LsDynaFoldingProvider, LsdynaKeywordSymbolProvider });
    await new Promise(resolve => setTimeout(resolve, 0));
    const client = await startLanguageServer(context);
    await new Promise(resolve => setTimeout(resolve, 0));
    const indexClient = createIndexClient({ languageClient: client, excludeMeshEntities: true });

    ({ keywordOptionsWebviewProvider, refreshKeywordOptionsProductView } = registerKeywordManager({ context, logDebug }));

    await new Promise(resolve => setTimeout(resolve, 0));
    const { selectProject, includeTreeProvider, keywordIndexProvider, entityReferenceProvider } = await registerProjectLifecycle({
        context, indexClient, logDebug, lastEntityReferenceCursorEditor, keywordOptionsWebviewProvider,
        columnGuides, getJumpPulseController: () => jumpPulseController,
        refreshActiveIncludeDecorations: () => refreshActiveIncludeDecorations(), views,
    });
    registerFormatReview(context, updateDiagnostics, () => includeTreeProvider.root?.filePath);
    let learn;
    const openLearn = async (restore = false, action?: unknown) => {
        const { LearningCenter } = await import('../learn/center');
        learn ??= new LearningCenter(
            context, includeTreeProvider, entityReferenceProvider, keywordOptionsWebviewProvider,
            views.includeTreeView, views.entityReferencesWebviewProvider, keywordIndexProvider,
            () => manualPackManager.hasPack(resolveManualPackRoot(context)),
        );
        return learn.open(restore, typeof action === 'string' ? action : undefined);
    };
    context.subscriptions.push(vscode.commands.registerCommand('extension.dynasenseLearn', (action?: unknown) => openLearn(false, action)),
        { dispose: () => learn?.dispose() });
    if (/^DynaSense-T-[0-9a-f]{32}$/.test(vscode.workspace.workspaceFolders?.[0]?.name || '')) {
        void openLearn(true).catch(error => console.warn('DynaSense Learn', error));
    }
    registerManualCommands({
        context,
        manualPackManager,
        openManualReader,
        refreshManualSidebar,
        manualSidebarProvider,
        healthService,
        getStatusDashboard: () => statusDashboard,
        getMaybeShowHealthNoticeForEditor: () => maybeShowHealthNoticeForEditor,
        getLargeFileActiveKeyword: () => views.largeFileViewerProvider?.getActiveKeyword?.() || '',
    });

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaChooseKeywordOptions', async (lineNum) => {
            const editor = vscode.window.activeTextEditor;
            if (lineNum && typeof lineNum === 'object') {
                if (!editor || editor.document.isClosed || lineNum.uri !== documentUriIdentity(editor.document) ||
                    lineNum.documentVersion !== editor.document.version || !Number.isInteger(lineNum.keywordLine) ||
                    lineNum.keywordLine < 0 || lineNum.keywordLine >= editor.document.lineCount) return false;
                lineNum = lineNum.keywordLine;
            }
            return chooseKeywordOptionsForEditor(editor, lineNum);
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(e => {
            updateActiveFileIndexForDocumentChange(e);
            updateDiagnostics(e.document);
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidCloseTextDocument(doc => {
            documentPresentationCache.delete(doc);
            includeDirectiveCache.delete(doc);
            keywordManagerInstanceDirectories.delete(doc);
            if (inlineEditChoiceSession?.document === doc) {
                clearInlineEditChoiceSession(inlineEditChoiceSession.id);
            }
            cardCellEditGuard?.clearNav(doc);
            if (cellNavigationState.cardCellASelectionGrace?.document === doc) cellNavigationState.cardCellASelectionGrace = null;
            clearCardCellTypingSession(doc);
            cardCellCompositions.delete(doc);
            structureDiagnostics.clear(doc);
            keywordStructureAnalysisCache.delete(doc);
            keywordSchema.clearFieldContextCache(doc);
            releaseLiveFileIndexForClosedDocument(doc);
            clearDocumentDiagnostics(doc, diagnostics);
        })
    );
    vscode.workspace.textDocuments.forEach(updateDiagnostics);

    ({ maybeShowHealthNoticeForEditor, statusDashboard } = await registerStatusDashboard({
        context,
        healthService,
        debugChannel,
        logDebug,
        includeTreeProvider,
        keywordIndexProvider,
        selectProject,
    }));

    context.subscriptions.push(
        vscode.languages.registerDefinitionProvider({ language: 'lsdyna' }, new LsdynaDefinitionProvider())
    );
    context.subscriptions.push(
        vscode.languages.registerReferenceProvider({ language: 'lsdyna' }, new LsdynaReferenceProvider())
    );
    setRenameStorage(context.workspaceState);
    registerParameterMenu(context);
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.undoSavedRename', () => undoSavedRename().catch(error => showRenameError(error))),
        vscode.commands.registerCommand('extension.parameterAction', targetParameter),
        vscode.commands.registerCommand('extension.renameParameter', () => renameParameter())
    );

    ({ refreshActiveIncludeDecorations } = registerIncludeDecorations({ context, logDebug, keywordIndexProvider }));

    await registerEditorInput({ context, changeMarksController });

    if (process.env.LSDYNA_EDITOR_SAFETY_WORKSPACE) {
        return {
            _internals: {
                waitForCardCellPostEdit,
                ensureCardCellEditGuard,
                setFileIndexForTesting,
                planOfficialFieldChoicesForDocument,
                analyzeKeywordStructureForDocument,
            },
        };
    }
}

/**
 * Standard VS Code extension deactivation hook.
 */
function deactivate() {
}

export {
    LsDynaFoldingProvider, LsdynaKeywordSymbolProvider, activate, deactivate,
};
