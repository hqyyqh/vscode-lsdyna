import { directoryHints } from '../../../shared/displayPathLabels';
import { pathAction, pickFileLocation } from '../../services/pathQuickPick';
import {
    activeEffectiveSearchPathCache, activeFileIndexCache, activeMainDeckContextSelector,
    activeProjectReferenceIndexCache, hoverActionsState, normalizeFileIndexKey, normalizeSnapshotRootKey,
    workspaceState,
} from '../workspace';
import {
    CLIENT_PROJECT_SEMANTIC_CACHE_BYTES, activeFileIndexOwners, activeProjectCacheMetadata,
    activeProjectScopeCache, evictClientProjectsIfNeeded, projectCacheState, removeClientProjectRoot,
} from './projectEviction';
const { estimateClientCacheBytes, compactClientProjectSnapshot } = require('../../services/projectSnapshotCache');
const {
    buildProjectReferenceIndex,
    analyzeReference,
    analyzeParameterReferenceAtLocation,
    attachResolvedTableChildren,
} = require('../../../core/references/projectReferenceIndex');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const path = require('path');
const {
    createMainDeckContextSelector,
    projectRootFile,
} = require('../../../core/project/mainDeckContextSelection');

function setReferenceSnapshotLoaderForTesting(loader) {
    workspaceState.referenceSnapshotLoader = loader;
}

function setReferenceQueryClientForTesting(client) {
    workspaceState.referenceQueryClient = client;
}

function cacheFileIndexesFromSnapshot(snapshot) {
    if (!snapshot || !snapshot.fileIndexes) return;
    const entries = snapshot.fileIndexes instanceof Map
        ? snapshot.fileIndexes.entries()
        : Object.entries(snapshot.fileIndexes);
    for (const [filePath, fileIndex] of entries) {
        if (!filePath || !fileIndex) continue;
        const fileKey = normalizeFileIndexKey(filePath);
        const current = activeFileIndexCache.get(fileKey);
        if (Number.isInteger(current?.documentVersion)) continue;
        activeFileIndexCache.set(fileKey, fileIndex);
    }
    // Also cache ancestor-aware *INCLUDE* search paths for editor resolve/completion.
    cacheEffectiveSearchPathsFromSnapshot(snapshot);
}

function cacheEffectiveSearchPathsFromSnapshot(snapshot) {
    activeEffectiveSearchPathCache.cacheFromSnapshot(snapshot);
}

function clearEffectiveSearchPathCacheForTesting() {
    activeEffectiveSearchPathCache.clearAll();
}

function clearEffectiveSearchPathsForRoot(rootFile) {
    if (!rootFile) return;
    activeEffectiveSearchPathCache.clearRoot(rootFile);
}

export function formatModesByFile(snapshot) {
    const result = new Map();
    for (const [file, state] of snapshot.fileStates || snapshot.fileIndexes || []) {
        if (state.formatModes) result.set(normalizeFileIndexKey(file), state.formatModes);
    }
    return result;
}

export function documentFormatModes(file: string) {
    if (!file) return;
    const main = getMainDeckContextForDocumentPath(file);
    const roots = main.rootFile ? [main.rootFile] : main.candidates.map(projectRootFile);
    const modes = roots.flatMap(root => activeProjectScopeCache.get(normalizeSnapshotRootKey(root))
        ?.formatModes?.get(normalizeFileIndexKey(file)) || ['standard']);
    return [...new Set(modes)];
}

function cacheReferenceIndexFromSnapshot(snapshot, { maxBytes = CLIENT_PROJECT_SEMANTIC_CACHE_BYTES } = {}) {
    if (!snapshot || !snapshot.rootFile) return false;
    const effectiveMaxBytes = Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.min(maxBytes, CLIENT_PROJECT_SEMANTIC_CACHE_BYTES)
        : CLIENT_PROJECT_SEMANTIC_CACHE_BYTES;
    const rootKey = normalizeSnapshotRootKey(snapshot.rootFile);
    activeProjectScopeCache.set(rootKey, {
        rootFile: snapshot.rootFile, formatModes: formatModesByFile(snapshot),
        files: Array.isArray(snapshot.files) ? [...snapshot.files] : [snapshot.rootFile],
        lastAccessedAt: ++projectCacheState.activeProjectCacheAccessSequence,
    });
    const summary = compactClientProjectSnapshot(snapshot);
    const summaryBytes = estimateClientCacheBytes({
        summary,
        effectiveSearchPathsByFile: snapshot.effectiveSearchPathsByFile,
    }, effectiveMaxBytes);
    removeClientProjectRoot(rootKey, {
        preserveMainDeckSelection: true,
        preserveProjectScope: true,
    });
    if (summaryBytes > effectiveMaxBytes) return false;

    const referenceIndex = buildProjectReferenceIndex(snapshot);
    const byteSize = summaryBytes + estimateClientCacheBytes(referenceIndex, effectiveMaxBytes - summaryBytes);
    if (byteSize > effectiveMaxBytes) return false;

    const fileKeys = new Set();
    for (const [filePath] of summary.fileIndexes) {
        const fileKey = normalizeFileIndexKey(filePath);
        fileKeys.add(fileKey);
        if (!activeFileIndexOwners.has(fileKey)) activeFileIndexOwners.set(fileKey, new Set());
        activeFileIndexOwners.get(fileKey).add(rootKey);
    }
    cacheFileIndexesFromSnapshot(snapshot);
    activeProjectReferenceIndexCache.set(rootKey, { snapshot: summary, referenceIndex });
    activeProjectCacheMetadata.set(rootKey, {
        rootFile: snapshot.rootFile,
        fileKeys,
        byteSize,
        lastAccessedAt: ++projectCacheState.activeProjectCacheAccessSequence,
    });
    evictClientProjectsIfNeeded(rootKey, effectiveMaxBytes);
    return activeProjectReferenceIndexCache.has(rootKey);
}

function clearReferenceIndexCacheForTesting() {
    for (const rootKey of [...new Set([
        ...activeProjectCacheMetadata.keys(),
        ...activeProjectScopeCache.keys(),
    ])]) removeClientProjectRoot(rootKey);
    activeProjectCacheMetadata.clear();
    activeFileIndexOwners.clear();
    activeProjectReferenceIndexCache.clear();
    activeProjectScopeCache.clear();
    activeMainDeckContextSelector.clearAll();
    projectCacheState.activeOnDemandReferenceLookupCache = new WeakMap();
}

function clearReferenceIndexForRoot(rootFile) {
    if (!rootFile) return false;
    return removeClientProjectRoot(rootFile);
}

function snapshotContainsDocument(snapshot, documentPath) {
    const documentKey = normalizeFileIndexKey(documentPath);
    return (snapshot.files || []).some(filePath => normalizeFileIndexKey(filePath) === documentKey);
}

function getContainingReferenceProjects(documentPath) {
    if (!documentPath) return [];
    const projects = [...activeProjectScopeCache.entries()]
        .filter(([, scope]) => snapshotContainsDocument(scope, documentPath))
        .map(([rootKey, scope]) => [
            rootKey,
            activeProjectReferenceIndexCache.get(rootKey) || scope,
        ]);
    for (const [rootKey] of projects) {
        const metadata = activeProjectCacheMetadata.get(rootKey);
        if (metadata) metadata.lastAccessedAt = ++projectCacheState.activeProjectCacheAccessSequence;
        const scope = activeProjectScopeCache.get(rootKey);
        if (scope) scope.lastAccessedAt = ++projectCacheState.activeProjectCacheAccessSequence;
    }
    return projects.map(([, cached]) => cached);
}

function getMainDeckContextForDocumentPath(documentPath) {
    if (!documentPath) {
        return activeMainDeckContextSelector.resolve('');
    }
    const documentKey = normalizeFileIndexKey(documentPath);
    return activeMainDeckContextSelector.resolve(documentPath, {
        exactProject: activeProjectReferenceIndexCache.get(documentKey) ||
            activeProjectScopeCache.get(documentKey) || null,
        containingProjects: getContainingReferenceProjects(documentPath),
    });
}

async function refreshScannedProjectStructure(indexClient, rootFile) {
    // A worker's single-file query is not a user-selected main deck.
    if (!activeProjectScopeCache.has(normalizeSnapshotRootKey(rootFile))) return null;
    return (indexClient.loadProjectStructure || indexClient.loadProjectSnapshot)(rootFile);
}

function setMainDeckContextForDocument(documentPath, rootFile) {
    return activeMainDeckContextSelector.select(
        documentPath,
        rootFile,
        getContainingReferenceProjects(documentPath)
    );
}

function clearMainDeckContextForDocument(documentPath) {
    return activeMainDeckContextSelector.clearDocument(documentPath);
}

export const mainDeckChanged = new vscode.EventEmitter();
function refreshMainDeckContextUi(documentPath = null) {
    mainDeckChanged.fire();
    if (hoverActionsState.statusDashboardRef && typeof hoverActionsState.statusDashboardRef.scheduleRefresh === 'function') {
        hoverActionsState.statusDashboardRef.scheduleRefresh();
    }
    if (documentPath &&
        hoverActionsState.projectDiagnosticStoreRef &&
        typeof hoverActionsState.projectDiagnosticStoreRef.refresh === 'function') {
        hoverActionsState.projectDiagnosticStoreRef.refresh(documentPath);
    }
}

async function handleSelectMainDeckContextCommand(
    arg: string | { documentPath?: string } = {}
) {
    const editor = vscode.window.activeTextEditor;
    const documentPath = typeof arg === 'string'
        ? arg
        : arg && arg.documentPath ||
            editor && editor.document && editor.document.uri && editor.document.uri.fsPath;
    if (!documentPath) return false;

    const context = getMainDeckContextForDocumentPath(documentPath);
    if (context.candidates.length < 2) {
        if (context.state === 'unavailable') {
            const pickLabel = i18n.getLanguage() === 'zh-cn' ? '选择主文件并扫描…' : 'Browse Main Deck to Scan…';
            const choice = await vscode.window.showInformationMessage(i18n.get('mainDeckContextUnavailable'), pickLabel);
            if (choice === pickLabel && typeof vscode.window.showOpenDialog === 'function') {
                const picked = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters: { 'LS-DYNA': ['k', 'key', 'dyna', 'asc'] } });
                if (picked?.[0]) {
                    await vscode.commands.executeCommand('extension.scanIncludeTree', picked[0]);
                    return true;
                }
            }
            return false;
        }
        const rootName = context.rootFile ? path.basename(context.rootFile) : path.basename(documentPath);
        vscode.window.showInformationMessage(i18n.get('mainDeckContextNotAmbiguous', rootName));
        return false;
    }

    const clearItem = {
        action: 'clear',
        label: i18n.get('mainDeckContextClearLabel'),
        description: context.state === 'ambiguous'
            ? i18n.get('mainDeckContextClearAlreadyDescription')
            : i18n.get('mainDeckContextClearDescription'),
        detail: i18n.get('mainDeckContextClearDetail'),
    };
    const roots = context.candidates.map(candidate => projectRootFile(candidate));
    const hints = directoryHints(roots);
    const rootItems = roots.map(rootFile => {
        const selected = context.state === 'selected' &&
            normalizeSnapshotRootKey(rootFile) === normalizeSnapshotRootKey(context.rootFile);
        return {
            action: 'select',
            rootFile,
            label: `$(root-folder) ${path.basename(rootFile)}`,
            description: [selected && i18n.get('mainDeckContextCurrentDescription'), hints.get(rootFile)].filter(Boolean).join(' · '),
            ...pathAction(rootFile),
        };
    });
    const picked = await pickFileLocation(
        [...rootItems, clearItem],
        {
            placeHolder: i18n.get('mainDeckContextPickPlaceHolder', path.basename(documentPath)),
        }
    );
    if (!picked) return false;

    if (picked.action === 'clear') {
        clearMainDeckContextForDocument(documentPath);
        refreshMainDeckContextUi(documentPath);
        vscode.window.showInformationMessage(i18n.get('mainDeckContextCleared'));
        return true;
    }
    if (!setMainDeckContextForDocument(documentPath, picked.rootFile)) {
        vscode.window.showWarningMessage(i18n.get('mainDeckContextSelectionExpired'));
        return false;
    }

    refreshMainDeckContextUi(documentPath);
    vscode.window.showInformationMessage(
        i18n.get('mainDeckContextSelected', path.basename(picked.rootFile))
    );
    return true;
}

export {
    cacheEffectiveSearchPathsFromSnapshot, cacheFileIndexesFromSnapshot, cacheReferenceIndexFromSnapshot,
    clearEffectiveSearchPathCacheForTesting, clearEffectiveSearchPathsForRoot,
    clearMainDeckContextForDocument, clearReferenceIndexCacheForTesting, clearReferenceIndexForRoot,
    getContainingReferenceProjects, getMainDeckContextForDocumentPath, handleSelectMainDeckContextCommand,
    refreshMainDeckContextUi, refreshScannedProjectStructure, setMainDeckContextForDocument,
    setReferenceQueryClientForTesting, setReferenceSnapshotLoaderForTesting, snapshotContainsDocument,
};
