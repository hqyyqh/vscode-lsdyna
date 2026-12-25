import { getSearchPath, resolveIncludeForNavigation } from './includeSearchPaths';
import { pathAction, pickFileLocation } from '../../services/pathQuickPick';
import { selectIconStyle } from '../../services/iconStyle';
import { keywordStructureState, shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { hoverActionsState, workspaceState } from '../workspace';
import { pickManualLocation } from '../hover/hoverActions';
import { getLsdynaConfigurationValue } from '../configuration';
import { openManualPdf } from '../presentation/manualReader';
import { createActiveDocumentDebouncer, searchFileFromPaths } from '../navigation/parameterCompletion';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const path = require('path');
const { normalizePathKey } = require('../../providers/includeTreeProvider');
const { showIncludeSearchPick, showKeywordSearchPick } = require('../../services/treeSearchQuickPick');
const { LsdynaKeywordIndexProvider } = require('../../providers/keywordIndexProvider');

async function checkIncludeTarget(filePath, origin) {
    const doc = origin && vscode.workspace.textDocuments.find(doc => doc.uri.fsPath === origin.source);
    if (origin && (!doc || doc.version !== origin.version)) {
        vscode.window.showWarningMessage(i18n.get('includeRefreshHover'));
        return false;
    }
    const match = await resolveIncludeForNavigation(origin?.name ?? filePath, doc ? getSearchPath(doc) : [path.dirname(filePath)], doc?.uri);
    if (!match.ok || match.fullPath !== filePath || doc && (doc.isClosed || doc.version !== origin.version)) {
        vscode.window.showWarningMessage(match.message || i18n.get('includeRefreshHover'));
        return false;
    }
    return true;
}

export function registerProjectCommands({
    context,
    includeTreeProvider,
    fileDecorationProvider,
    openLsdynaLocation,
    includeTreeView,
    getSelectedProjectRoot,
    resolveScanUri,
    selectProject,
    indexClient,
    columnGuides,
    logDebug,
    getJumpPulseController,
}) {
    require('./parameterView').registerParameterView(context, indexClient);
    let keywordIndexProvider;
    let keywordTreeView;

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manageFileAssociations', () =>
            require('../../services/fileAssociationsUi').manageFileAssociations()),
        vscode.commands.registerCommand('extension.selectIconStyle', selectIconStyle),
        vscode.commands.registerCommand('extension.includeTree.chooseLayout', async () => {
            const zh = i18n.getLanguage() === 'zh-cn';
            const modes = [{ mode: 'tree', label: zh ? '树形结构' : 'Tree' },
                { mode: 'flat-size', label: zh ? '按文件大小' : 'By file size' },
                { mode: 'flat-name', label: zh ? '按文件名' : 'By file name' }];
            const picked = await vscode.window.showQuickPick(modes.map(item => ({ ...item,
                description: item.mode === includeTreeProvider.sortMode ? (zh ? '当前布局' : 'Current layout') : '' })),
                { title: zh ? '选择引用文件树布局' : 'Choose Include Tree Layout' });
            if (picked) includeTreeProvider.setSortMode(picked.mode);
        }),
        vscode.commands.registerCommand('extension.includeTree.toggleSize', () => includeTreeProvider.setShowSize(true)),
        vscode.commands.registerCommand('extension.includeTree.hideSize', () => includeTreeProvider.setShowSize(false)),
        vscode.commands.registerCommand('extension.searchIncludeTree', async () => {
            await showIncludeSearchPick({
                getEntries: () => includeTreeProvider.listSearchEntries(),
                onRequestScan: async () => {
                    await includeTreeProvider.scan();
                    fileDecorationProvider.refresh();
                    if (hoverActionsState.statusDashboardRef && typeof hoverActionsState.statusDashboardRef.scheduleRefresh === 'function') {
                        hoverActionsState.statusDashboardRef.scheduleRefresh();
                    }
                },
                onAccept: async (entry) => {
                    if (entry.missing) {
                        vscode.window.showWarningMessage(
                            i18n.get('treeSearchMissingFileWarning', entry.filePath)
                        );
                    } else {
                        try {
                            await openLsdynaLocation(entry.filePath);
                        } catch (e) {
                            vscode.window.showWarningMessage(
                                i18n.get('treeSearchOpenFileWarning', entry.filePath)
                            );
                        }
                    }
                    if (includeTreeView && entry.treeItem) {
                        try {
                            await includeTreeView.reveal(entry.treeItem, {
                                select: true,
                                focus: true,
                                expand: true,
                            });
                        } catch (_) {
                            // reveal can fail if the tree item is no longer mounted
                        }
                    }
                },
            });
        })
    );

    keywordIndexProvider = new LsdynaKeywordIndexProvider({
        resolveProjectUri: () => {
            const root = getSelectedProjectRoot();
            return root ? vscode.Uri.file(root) : resolveScanUri();
        },
        onSelectProject: rootFile => selectProject(rootFile, 'keywords'),
        projectSession: indexClient.projectSession?.bind(indexClient),
        shouldSkipAutomaticDocumentScan,
        searchFileFromPaths,
        loadProjectSnapshot: indexClient.loadProjectSnapshot,
        invalidateProjectSnapshot: indexClient.invalidate,
        workspaceState: context.workspaceState,
    });
    context.subscriptions.push(keywordIndexProvider);
    indexClient.setDocumentSource?.(require('../../services/documentSource').createDocumentSource(
        () => vscode.workspace.textDocuments, document => keywordIndexProvider.ensureDocumentBlockIndex(document)));
    keywordStructureState.cardEditKeywordIndexProviderRef = keywordIndexProvider;
    if (columnGuides) context.subscriptions.push(keywordIndexProvider.onDidChangeTreeData(() => columnGuides.scheduleRefresh()));
    context.subscriptions.push({
        dispose: () => {
            if (keywordStructureState.cardEditKeywordIndexProviderRef === keywordIndexProvider) {
                keywordStructureState.cardEditKeywordIndexProviderRef = null;
            }
        },
    });
    keywordTreeView = vscode.window.createTreeView('lsdynaKeywordIndex', {
        treeDataProvider: keywordIndexProvider,
        showCollapseAll: true,
    });
    keywordTreeView.title = i18n.get('keywordIndexTitle');
    context.subscriptions.push(keywordTreeView);
keywordIndexProvider.attachTreeView(keywordTreeView);
    const reportKeywordIndexError = error => logDebug(`Keyword index refresh failed: ${error?.message || error}`);
    context.subscriptions.push(keywordTreeView.onDidChangeVisibility?.(() => {
        keywordIndexProvider.stopAutomaticWork();
        if (keywordTreeView.visible) {
            const editor = vscode.window.activeTextEditor;
            void keywordIndexProvider.refreshAutomatically(keywordIndexProvider.resolveActiveUri())
                .then(() => keywordIndexProvider.scheduleReveal(editor)).catch(reportKeywordIndexError);
        }
    }) || { dispose() {} }, { dispose: () => keywordIndexProvider.stopAutomaticWork() });
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.keywordIndexChooseScope', () => keywordIndexProvider.chooseScope()),
        vscode.commands.registerCommand('extension.keywordIndexChooseProjectScope', () => keywordIndexProvider.chooseScope()),
        vscode.commands.registerCommand('extension.foldKeywordBlock', item =>
            require('../../services/foldKeywordBlock').foldKeywordBlock(item)),
        vscode.commands.registerCommand('extension.foldKeywordAtCursor', () =>
            require('../../services/foldKeywordBlock').foldKeywordAtCursor()),
        vscode.commands.registerCommand('extension.foldAllKeywordBlocks', () =>
            require('../../services/foldKeywordBlock').foldAllKeywordBlocks()),
        vscode.commands.registerCommand('extension.unfoldAllKeywordBlocks', () =>
            require('../../services/foldKeywordBlock').unfoldAllKeywordBlocks()),
        vscode.commands.registerCommand('extension.foldComments', () =>
            require('../../services/foldKeywordBlock').foldComments()),
        vscode.commands.registerCommand('extension.unfoldComments', () =>
            require('../../services/foldKeywordBlock').unfoldComments()),
        vscode.commands.registerCommand('extension.keywordIndexRefresh', () => keywordIndexProvider.refreshScope())
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.keywordIndexChooseLayout', () => keywordIndexProvider.chooseLayout())
    );
context.subscriptions.push(
        vscode.commands.registerCommand('extension.keywordIndexToggleFollow', () => keywordIndexProvider.toggleFollowCursor()),
        vscode.commands.registerCommand('extension.keywordIndexToggleFollowActive', () => keywordIndexProvider.toggleFollowCursor())
    );
    void Promise.resolve(vscode.commands.executeCommand('setContext', 'lsdyna.keywordIndexMode', 'local')).catch(reportKeywordIndexError);
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.scanKeywordIndex', () => keywordIndexProvider.scan({ rootFile: resolveScanUri()?.fsPath, replace: true }))
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.keywordIndexSetLocal', () => keywordIndexProvider.setLocal()), vscode.commands.registerCommand('extension.keywordIndexSetRecursive', () => keywordIndexProvider.setRecursive())
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.searchKeywordIndex', async () => {
            if (await keywordIndexProvider.searchProjectPages()) return;
            await showKeywordSearchPick({
                getEntries: () => keywordIndexProvider.listSearchEntries(),
                onRequestScan: () => keywordIndexProvider.scan(),
                onAcceptKeyword: async (entry) => {
                    if (keywordTreeView && entry.treeItem) {
                        try {
                            await keywordTreeView.reveal(entry.treeItem, {
                                select: true,
                                focus: true,
                                expand: true,
                            });
                        } catch (_) {
                            // reveal can fail if the tree item is no longer mounted
                        }
                    }
                },
                onAcceptUsage: async (_entry, usage) => {
                    await vscode.commands.executeCommand(
                        'extension.goToKeywordUsage',
                        usage.filePath,
                        usage.lineIndex
                    );
                },
            });
        })
    );

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            keywordIndexProvider.stopAutomaticWork();
            logDebug(`onDidChangeActiveTextEditor: editor=${editor ? editor.document.uri.toString() : 'none'}, languageId=${editor ? editor.document.languageId : 'none'}`);
            const uri = keywordIndexProvider.resolveActiveUri();
            if (uri) void keywordIndexProvider.refreshAutomatically(uri)
                .then(() => { if (editor) keywordIndexProvider.scheduleReveal(editor); }).catch(reportKeywordIndexError);
        })
    );
    if (vscode.window.tabGroups && typeof vscode.window.tabGroups.onDidChangeTabs === 'function') {
        const refreshActiveKeywordTab = () => {
            const uri = keywordIndexProvider.resolveActiveUri();
            if (uri) void keywordIndexProvider.refreshAutomatically(uri).catch(reportKeywordIndexError);
        };
        context.subscriptions.push(
            vscode.window.tabGroups.onDidChangeTabs(refreshActiveKeywordTab),
            vscode.window.tabGroups.onDidChangeTabGroups?.(refreshActiveKeywordTab) || { dispose() {} }
        );
    }
    const scheduleKeywordIndexRefresh = createActiveDocumentDebouncer(
        () => keywordIndexProvider.resolveActiveUri(),
        uriOrDoc => {
            logDebug(`Debounced keyword index refresh triggered`);
            void keywordIndexProvider.refreshAutomatically(uriOrDoc).catch(reportKeywordIndexError);
        }
    );
    context.subscriptions.push(scheduleKeywordIndexRefresh);
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(e => {
            try {
                void Promise.resolve(keywordIndexProvider.updateDocumentAutomatically(e.document, e)).catch(reportKeywordIndexError);
            } catch (error) { reportKeywordIndexError(error); }
            if (vscode.window.activeTextEditor?.document === e.document) {
                scheduleKeywordIndexRefresh(e.document);
            }
        })
    );
    const initialUri = keywordIndexProvider.resolveActiveUri();
    logDebug(`initialUri: ${initialUri ? initialUri.toString() : 'null'}`);
    if (initialUri) {
        void keywordIndexProvider.refreshAutomatically(initialUri).catch(reportKeywordIndexError);
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.goToKeywordUsage', async (filePath, lineIndex) => {
            const uri = vscode.Uri.file(filePath);
            const line = Math.max(0, Number(lineIndex) || 0);
            if (!await openLsdynaLocation(filePath, line)) return;

            if (getLsdynaConfigurationValue('navigation.pulseOnJump', true, uri) === false) {
                return;
            }
            if (!getJumpPulseController()) {
                return;
            }

            const targetKey = normalizePathKey(uri.fsPath);
            const matchEditor = (editor) => {
                if (!editor || !editor.document || !editor.document.uri) {
                    return false;
                }
                try {
                    return normalizePathKey(editor.document.uri.fsPath) === targetKey;
                } catch {
                    return false;
                }
            };
            let editor = vscode.window.activeTextEditor;
            if (!matchEditor(editor)) {
                editor = (vscode.window.visibleTextEditors || []).find(matchEditor);
            }
            if (editor) {
                getJumpPulseController()?.pulseLine(editor, line);
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.openLsdynaReferenceDefinition', async (target) => {
            if (!target || typeof target.filePath !== 'string') return;
            const lineIndex = Number.isFinite(target.lineIndex) ? target.lineIndex : 0;
            const character = Number.isFinite(target.character) ? target.character : 0;
            await openLsdynaLocation(target.filePath, lineIndex, false, character);
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.openToSide', (node) => {
            const uri = node.resourceUri || (node.filePath ? vscode.Uri.file(node.filePath) : null);
            if (uri) {
                return openLsdynaLocation(uri.fsPath, node.lineIndex || 0, true);
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.revealInExplorer', (node) => {
            const uri = node.resourceUri || (node.filePath ? vscode.Uri.file(node.filePath) : null);
            if (uri) {
                return vscode.commands.executeCommand('revealFileInOS', uri);
            }
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.copyIncludeTreeItem', async (item) => {
            const { buildIncludeCopyChoices, copyPreview, truncateForToast } = require('../../services/includeTreeCopy');

            const filePath = item && (item.filePath
                || (item.resourceUri && item.resourceUri.fsPath)
                || (item.resourceUri && item.resourceUri.path));
            if (!filePath) {
                vscode.window.showWarningMessage(i18n.get('copyIncludeNoPath'));
                return;
            }

            const choices = buildIncludeCopyChoices(String(filePath), {
                asRelativePath: (fsPath) => vscode.workspace.asRelativePath(vscode.Uri.file(fsPath), false),
            });
            if (!choices.length) {
                vscode.window.showWarningMessage(i18n.get('copyIncludeNoChoices'));
                return;
            }

            const labelById = {
                basename: i18n.get('copyIncludeBasename'),
                workspaceRelative: i18n.get('copyIncludeWorkspaceRelative'),
                absolute: i18n.get('copyIncludeAbsolute'),
            };
            const pickItems = choices.map(choice => ({
                label: labelById[choice.id] || choice.id,
                description: copyPreview(choice),
                ...pathAction(choice.value, undefined, true),
                value: choice.value,
            }));
            const picked = await pickFileLocation(pickItems, {
                title: `${i18n.get('copyIncludePickTitle')} · ${path.basename(filePath)}`,
                placeHolder: i18n.get('copyIncludePickPlaceholder'),
                ignoreFocusOut: true,
            });
            if (!picked || picked.value == null) {
                return;
            }

            if (vscode.env && vscode.env.clipboard && typeof vscode.env.clipboard.writeText === 'function') {
                await vscode.env.clipboard.writeText(String(picked.value));
            }
            vscode.window.setStatusBarMessage(
                i18n.get('copyIncludeCopied', truncateForToast(String(picked.value))), 2500
            );
        })
    );

    for (const [id, action, options, errorKey] of [
        ['extension.openIncludeNewTab', 'vscode.open', { preview: false }, 'failedToOpenFile'],
        ['extension.openIncludeSplit', 'vscode.open', { viewColumn: vscode.ViewColumn.Beside, preview: false }, 'failedToSplitOpenFile'],
        ['extension.openIncludeFolder', 'revealFileInOS', undefined, 'failedToRevealFolder'],
    ] as const) {
        context.subscriptions.push(vscode.commands.registerCommand(id, async (filePath, origin) => {
            try {
                if ((origin || getLsdynaConfigurationValue('include.pathCaseCheck', 'crossPlatform') === 'strict') &&
                    !await checkIncludeTarget(filePath, origin)) return;
                await vscode.commands.executeCommand(action, vscode.Uri.file(filePath), ...options ? [options] : []);
            } catch (err) {
                return vscode.window.showErrorMessage(i18n.get(errorKey, err.message));
            }
        }));
    }

    context.subscriptions.push(
        // Fire-and-forget: same latency for hover cards and Manual Reader PDF button.
        // Do not await openExternal / path discovery on the command promise — spawn ASAP.
        vscode.commands.registerCommand('extension.openManual', (pdfPath, pageNum) => {
            if (!pdfPath || typeof pdfPath !== 'string') return;
            openManualPdf(context, pdfPath, pageNum);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.pickPdfLocation', pickManualLocation)
    );
    return { keywordIndexProvider, keywordTreeView };
}
