import { registerIncludeChecks, clearIncludeChecks } from '../../services/includeConflicts';
import { registerProjectCommands } from './registerProjectCommands';
import { getActiveUri } from '../presentation/documentLinks';
import { refreshCurrentEntityQueryAfterProjectScan } from '../navigation/entityQueries';
import { entityBudget, hoverActionsState, isLsdynaUri, normalizeSnapshotRootKey, workspaceState } from '../workspace';
import { workspaceDeckPatterns } from '../../services/deckFiles';
import { LsdynaFileDecorationProvider } from '../presentation/fileActions';
import { searchFileFromPaths } from '../navigation/parameterCompletion';
import { activeProjectCacheEpoch, handleClearProjectIndexCachesCommand, prepareReferenceDirectory } from './projectCache';
import { nativeParameterRootVersions } from '../navigation/parameterContext';
import {
    cacheReferenceIndexFromSnapshot, clearEffectiveSearchPathsForRoot, clearReferenceIndexForRoot,
    getContainingReferenceProjects, getMainDeckContextForDocumentPath, refreshMainDeckContextUi,
    refreshScannedProjectStructure, formatModesByFile,
} from './projectIndexes';
import { activeProjectScopeCache, projectCacheState } from './projectEviction';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const fs = require('fs');
const path = require('path');
const { LsdynaEntityReferenceProvider } = require('../../providers/entityReferenceProvider');
const { createProjectDiagnosticStore } = require('../../services/projectDiagnosticStore');
const {
    createBatchedManifestInvalidator, createProjectSnapshotRefreshQueue,
} = require('../../services/projectRefreshQueue');
const { projectRootFile } = require('../../../core/project/mainDeckContextSelection');
const { createWorkspaceWatcherManager } = require('../../services/workspaceWatcherManager');
const { LsdynaIncludeTreeProvider } = require('../../providers/includeTreeProvider');

import { registerEntityReferences } from '../navigation/registerEntityReferences';

export async function registerProjectLifecycle({
    context, indexClient, logDebug, lastEntityReferenceCursorEditor, keywordOptionsWebviewProvider,
    columnGuides, getJumpPulseController, refreshActiveIncludeDecorations, views,
}) {
    let includeTreeProvider = null;
    let keywordIndexProvider = null;
    let keywordTreeView;
    const entityReferenceProvider = new LsdynaEntityReferenceProvider({
        resultBudgetBytes: entityBudget.resultBytes,
        workspaceState: context.workspaceState,
    });
    context.subscriptions.push(entityReferenceProvider);
    const projectDiagnostics = vscode.languages.createDiagnosticCollection('lsdyna-project');
    const projectDiagnosticStore = createProjectDiagnosticStore(projectDiagnostics, {
        onClear: clearIncludeChecks,
        resolveRootForFile(filePath) {
            const mainDeckContext = getMainDeckContextForDocumentPath(filePath);
            if (mainDeckContext.state === 'ambiguous') return null;
            return mainDeckContext.rootFile || undefined;
        },
    });
    hoverActionsState.projectDiagnosticStoreRef = projectDiagnosticStore;
    context.subscriptions.push(projectDiagnosticStore, projectDiagnostics);
    const publishProject = registerIncludeChecks(context, projectDiagnosticStore, () => includeTreeProvider, getMainDeckContextForDocumentPath);
    const originalLoadProjectSnapshot = indexClient.loadProjectSnapshot;
    // Read through the existing loader without retaining an oversized project or
    // publishing unrelated UI updates on every Hover request.
    workspaceState.referenceQueryClient = typeof indexClient.sourceAnalysis === 'function' ? indexClient : null;
    workspaceState.referenceSnapshotLoader = workspaceState.referenceQueryClient ? null : originalLoadProjectSnapshot;
    context.subscriptions.push({ dispose() {
        // A previous activation can finish disposing after a replacement has registered.
        if (hoverActionsState.projectDiagnosticStoreRef === projectDiagnosticStore) {
            hoverActionsState.projectDiagnosticStoreRef = null;
            workspaceState.referenceSnapshotLoader = null;
            workspaceState.referenceQueryClient = null;
        }
    } });
    indexClient.loadProjectSnapshot = async (rootFile, options: any = {}, onProgress = null, cancellationToken = null) => {
        if (workspaceState.referenceQueryClient) throw new Error('Full project snapshot transport is disabled; use shared project queries');
        const requestEpoch = activeProjectCacheEpoch;
        const snapshot = await originalLoadProjectSnapshot(rootFile, options, onProgress, cancellationToken);
        if (snapshot?.scope === 'single-file' || options?.singleFileOnly === true) return snapshot;
        if (requestEpoch !== activeProjectCacheEpoch || cancellationToken?.isCancellationRequested) return snapshot;
        await prepareReferenceDirectory(cancellationToken);
        if (requestEpoch !== activeProjectCacheEpoch || cancellationToken?.isCancellationRequested) return snapshot;
        entityReferenceProvider.markStaleForRoot(snapshot.rootFile);
        cacheReferenceIndexFromSnapshot(snapshot);
        refreshMainDeckContextUi();
        refreshEntityReferenceScopeContext();
        publishProject(snapshot, cancellationToken);
        return snapshot;
    };
    if (indexClient.loadProjectStructure) {
        const loadStructure = indexClient.loadProjectStructure.bind(indexClient);
        indexClient.loadProjectStructure = async (rootFile, options: any = {}, onProgress = null, cancellationToken = null) => {
            const requestEpoch = activeProjectCacheEpoch;
            const snapshot = await loadStructure(rootFile, options, onProgress, cancellationToken);
            if (options.singleFileOnly || requestEpoch !== activeProjectCacheEpoch || cancellationToken?.isCancellationRequested) return snapshot;
            await prepareReferenceDirectory(cancellationToken);
            if (requestEpoch !== activeProjectCacheEpoch || cancellationToken?.isCancellationRequested) return snapshot;
            activeProjectScopeCache.set(normalizeSnapshotRootKey(snapshot.rootFile), {
                rootFile: snapshot.rootFile, files: snapshot.files, formatModes: formatModesByFile(snapshot), lastAccessedAt: ++projectCacheState.activeProjectCacheAccessSequence,
            });
            refreshMainDeckContextUi(); refreshEntityReferenceScopeContext();
            publishProject(snapshot, cancellationToken);
            includeTreeProvider?.updateProjectStructure?.(snapshot);
            await keywordIndexProvider?.updateProjectStructure?.(snapshot);
            return snapshot;
        };
    }
    const originalInvalidate = indexClient.invalidate.bind(indexClient);
    indexClient.invalidate = async (rootFile) => {
        nativeParameterRootVersions.delete(normalizeSnapshotRootKey(rootFile));
        clearEffectiveSearchPathsForRoot(rootFile);
        entityReferenceProvider.markStaleForRoot(rootFile);
        if (!fs.existsSync(rootFile)) {
            clearReferenceIndexForRoot(rootFile);
            projectDiagnosticStore.clear(rootFile);
            refreshMainDeckContextUi();
        }
        return originalInvalidate(rootFile);
    };
    const {
        entityReferencesWebviewProvider, largeFileViewerProvider, selectProject,
        refreshEntityReferenceScopeContext, markEntityReferenceQueriesStaleForFile,
        refreshStoredObjectReference, openLsdynaLocation, getSelectedProjectRoot,
    } = registerEntityReferences({
        context, indexClient, entityReferenceProvider, lastEntityReferenceCursorEditor, logDebug,
        getKeywordIndexProvider: () => keywordIndexProvider, getIncludeTreeProvider: () => includeTreeProvider,
    });
    Object.assign(views, { entityReferencesWebviewProvider, largeFileViewerProvider });
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.clearProjectIndexCaches',
            () => handleClearProjectIndexCachesCommand(indexClient, {
                projectDiagnosticStore,
                includeTreeProvider,
                keywordIndexProvider,
            }),
        )
    );
    const enqueueProjectSnapshotRefresh = createProjectSnapshotRefreshQueue({
        loadProjectSnapshot: rootFile => refreshScannedProjectStructure(indexClient, rootFile),
        onError(error, rootFile) {
            console.error(`[lsdyna] Failed to refresh project snapshot for ${rootFile}:`, error);
        },
    });
    const originalAffectedProjectRoots = indexClient.affectedProjectRoots?.bind(indexClient);
    if (originalAffectedProjectRoots) indexClient.affectedProjectRoots = async filePath => [...new Set([
        ...await originalAffectedProjectRoots(filePath),
        ...getContainingReferenceProjects(filePath).map(projectRootFile),
    ])];
    const invalidateChangedProjectRoots = createBatchedManifestInvalidator({
        indexClient,
        onError(error, changedFilePath) {
            console.error(`[lsdyna] Failed to invalidate project caches for ${changedFilePath}:`, error);
        },
        onInvalidatedRoots(roots) {
            for (const rootFile of roots) {
                entityReferenceProvider.markStaleForRoot(rootFile);
                enqueueProjectSnapshotRefresh(rootFile);
            }
        },
    });
    context.subscriptions.push(enqueueProjectSnapshotRefresh, invalidateChangedProjectRoots);
    const workspaceWatcherManager = createWorkspaceWatcherManager({
        createWatcher: glob => vscode.workspace.createFileSystemWatcher(glob),
        onFileEvent: uri => {
            if (!isLsdynaUri(uri)) return;
            markEntityReferenceQueriesStaleForFile(uri.fsPath);
            invalidateChangedProjectRoots(uri);
            refreshActiveIncludeDecorations();
        },
    });
    views.workspaceWatcherManager = workspaceWatcherManager;
    workspaceWatcherManager.rebuild(workspaceDeckPatterns().include);
    context.subscriptions.push(workspaceWatcherManager);
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event?.document?.uri?.fsPath && isLsdynaUri(event.document.uri)) {
                markEntityReferenceQueriesStaleForFile(event.document.uri.fsPath);
                invalidateChangedProjectRoots(event.document.uri);
            }
        })
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    const resolveScanUri = () => keywordOptionsWebviewProvider?.getActiveSourceUri() || getActiveUri();
    includeTreeProvider = new LsdynaIncludeTreeProvider({
        workspaceState: context.workspaceState,
        resolveActiveUri: resolveScanUri,
        onSelectProject: rootFile => selectProject(rootFile, 'includes'),
        searchFileFromPaths,
        loadProjectStructure: indexClient.loadProjectStructure?.bind(indexClient),
        loadProjectSnapshot: indexClient.loadProjectSnapshot,
        invalidateProjectSnapshot: indexClient.invalidate,
    });
    const includeTreeView = vscode.window.createTreeView('lsdynaIncludeTree', {
        treeDataProvider: includeTreeProvider, showCollapseAll: true
    });
    includeTreeView.title = i18n.get('includeTreeTitle');
    includeTreeProvider.attachTreeView(includeTreeView);
    context.subscriptions.push(includeTreeView);

    const fileDecorationProvider = new LsdynaFileDecorationProvider(includeTreeProvider);
    context.subscriptions.push(
        vscode.window.registerFileDecorationProvider(fileDecorationProvider)
    );

    const scanIncludeTreeAndRefreshEntityQuery = async (rootFile?: string) => {
        const scanResult = await includeTreeProvider.scan(typeof rootFile === 'string' ? rootFile : undefined);
        fileDecorationProvider.refresh();
        if (hoverActionsState.statusDashboardRef && typeof hoverActionsState.statusDashboardRef.scheduleRefresh === 'function') {
            hoverActionsState.statusDashboardRef.scheduleRefresh();
        }
        refreshEntityReferenceScopeContext();
        if (entityReferencesWebviewProvider.getScopePreference() !== 'file') {
            await refreshCurrentEntityQueryAfterProjectScan(
                scanResult,
                entityReferenceProvider,
                (session, completedScan) => refreshStoredObjectReference(session, {
                    queryOptions: {
                        presentResult: false,
                        silentStatus: true,
                        scope: {
                            kind: 'project',
                            rootFile: completedScan.rootFile,
                            snapshot: completedScan.snapshot,
                            label: i18n.get(
                                'entityIdQueryProjectScopeSummary',
                                path.basename(completedScan.rootFile),
                                completedScan.snapshot.files?.length || 0,
                            ),
                        },
                    },
                }),
            );
        }
        return scanResult;
    };
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.scanIncludeTree',
            scanIncludeTreeAndRefreshEntityQuery,
        )
    );

    ({ keywordIndexProvider, keywordTreeView } = registerProjectCommands({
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
    }));

    Object.assign(views, { includeTreeProvider, keywordIndexProvider, keywordTreeView, includeTreeView, fileDecorationProvider });
    return { selectProject, includeTreeProvider, keywordIndexProvider, entityReferenceProvider };
}
