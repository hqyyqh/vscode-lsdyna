import {
    activeEffectiveSearchPathCache, activeFileIndexCache, activeMainDeckContextSelector,
    activeProjectReferenceIndexCache, entityBudget, findKeywordLineForLine, normalizeFileIndexKey,
} from '../workspace';
import {
    keywordSpellingFromLine,
} from '../keywordOptions/keywordOptions';
import {
    nativeParameterRootVersions,
} from '../navigation/parameterContext';
import {
    liveEntityIndexCache,
} from '../presentation/documentPresentation';
import {
    activeFileIndexOwners, activeProjectCacheMetadata, activeProjectScopeCache, projectCacheState,
    removeClientProjectRoot,
} from './projectEviction';
import {
    refreshMainDeckContextUi,
} from './projectIndexes';
const { getDefinitionRegistryCatalog } = require('../../../core/references/definitionRegistry');
const {
    familyDefinitionKeywords, prepareFamilyDefinitionScannerCatalog,
} = require('../../../core/references/familyDefinitionScannerCatalog');
const { EntityReferenceQueryService } = require('../../../core/references/entityReferenceQueryService');
const {
    TABLE_3D_VIEWS,
    normalizeTable3dView,
} = require('../../../core/references/curvePlotRenderer');
const vscode = require('vscode');
const { countInsertedLineBreaks, updateKeywordBlocksAfterDocumentChange } = require('../../services/documentBlockChanges');
const i18n = require('../../../core/i18n');
const { LsdynaIncludeTreeProvider, normalizePathKey, formatBytes } = require('../../providers/includeTreeProvider');
const { scanParameterSymbols } = require('../../../core/parser/parameterScanner');

async function prepareReferenceDirectory(cancellationToken = null) {
    if (cancellationToken?.isCancellationRequested) return;
    const preparation = Promise.all([getDefinitionRegistryCatalog().prepare(), prepareFamilyDefinitionScannerCatalog()]);
    if (!cancellationToken?.onCancellationRequested) { await preparation; return; }
    let subscription;
    try {
        // Release only this waiter; other queries may still need the shared rule loading.
        await Promise.race([preparation, new Promise<void>(resolve => {
            subscription = cancellationToken.onCancellationRequested(() => resolve());
        })]);
    } finally { subscription?.dispose(); }
}

let activeProjectCacheEpoch = 0;

const ON_DEMAND_LOOKUP_CACHE_MAX_BYTES = 8 * 1024 * 1024;

const MAX_TABLE_PREVIEW_VIEW_STATES = 256;

const tablePreviewViewByReference = new Map();

const entityReferenceQueryService = new EntityReferenceQueryService(entityBudget.hostBytes);

function buildTablePreviewReferenceKey(documentPath, lineIndex, fieldName) {
    if (typeof documentPath !== 'string' || !documentPath) return '';
    if (!Number.isInteger(lineIndex) || lineIndex < 0) return '';
    if (typeof fieldName !== 'string' || !fieldName) return '';
    return `${normalizeFileIndexKey(documentPath)}:${lineIndex}:${fieldName.toUpperCase()}`;
}

function getTablePreviewViewForReference(key) {
    return normalizeTable3dView(tablePreviewViewByReference.get(key));
}

function setTablePreviewViewForReference(key, view) {
    if (typeof key !== 'string' || !key || key.length > 4096) return false;
    if (!TABLE_3D_VIEWS.includes(view)) return false;

    // Refresh insertion order so the oldest inactive entries are evicted first.
    tablePreviewViewByReference.delete(key);
    tablePreviewViewByReference.set(key, view);
    while (tablePreviewViewByReference.size > MAX_TABLE_PREVIEW_VIEW_STATES) {
        const oldestKey = tablePreviewViewByReference.keys().next().value;
        tablePreviewViewByReference.delete(oldestKey);
    }
    return true;
}

function clearTablePreviewViewsForTesting() {
    tablePreviewViewByReference.clear();
}

async function handleSetTablePreviewViewCommand(arg) {
    const target = Array.isArray(arg) ? arg[0] : arg;
    if (!target || !setTablePreviewViewForReference(target.key, target.view)) return false;
    if (typeof target.filePath !== 'string' || !target.filePath) return true;

    const targetFileKey = normalizeFileIndexKey(target.filePath);
    const matchingEditor = vscode.window.activeTextEditor;
    const editorPath = matchingEditor?.document?.uri?.fsPath;
    if (typeof editorPath !== 'string' || normalizeFileIndexKey(editorPath) !== targetFileKey) {
        return true;
    }

    const lineIndex = Number.isInteger(target.lineIndex) ? Math.max(0, target.lineIndex) : 0;
    const character = Number.isInteger(target.character) ? Math.max(0, target.character) : 0;
    const selections = matchingEditor.selections;
    const position = new vscode.Position(lineIndex, character);
    const previewSelection = new vscode.Selection(position, position);
    try {
        // showHover anchors at the caret, even when invoked from a mouse hover.
        // Restore every selection after VS Code has captured the preview anchor.
        matchingEditor.selection = previewSelection;
        await Promise.resolve(vscode.commands.executeCommand('editor.action.hideHover'));
        await Promise.resolve(vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' }));
    } finally {
        const current = matchingEditor.selection;
        if (matchingEditor.selections.length === 1 &&
            current.anchor.line === lineIndex && current.anchor.character === character &&
            current.active.line === lineIndex && current.active.character === character) {
            matchingEditor.selections = selections;
        }
    }
    return true;
}

function trackKeywordManagerSourceChange(model, event) {
    const header = model.liveKeywordLine ?? model.keywordLine;
    const selected = model.liveSelectionLine ?? model.managerSelectionLine ?? header;
    let headerDelta = 0, selectionDelta = 0;
    for (const change of event.contentChanges) {
        const { start, end } = change.range;
        const delta = countInsertedLineBreaks(change.text) - (end.line - start.line);
        const insertsLinesBefore = line => start.line === line && end.line === line &&
            start.character === 0 && end.character === 0 && /(?:\r\n|\r|\n)$/.test(change.text);
        if (end.line < header || insertsLinesBefore(header)) headerDelta += delta;
        else if (start.line <= header) model.sourceAnchorInvalid = true;
        if (end.line < selected || insertsLinesBefore(selected)) selectionDelta += delta;
        else if (start.line <= selected && (start.line !== end.line || delta !== 0)) model.sourceAnchorInvalid = true;
    }
    model.liveKeywordLine = header + headerDelta;
    model.liveSelectionLine = selected + selectionDelta;
}

function keywordManagerRefreshLine(model, document) {
    const header = model.liveKeywordLine ?? model.keywordLine;
    const line = model.liveSelectionLine ?? model.managerSelectionLine ?? header;
    if (model.sourceAnchorInvalid || !Number.isInteger(header) || header < 0 || header >= document.lineCount ||
        !Number.isInteger(line) || line < header || line >= document.lineCount ||
        keywordSpellingFromLine(document.lineAt(header).text) !== model.currentKeyword ||
        findKeywordLineForLine(document, line) !== header) return null;
    return line;
}

function updateActiveFileIndexForDocumentChange(event) {
    const document = event?.document;
    const filePath = document?.uri?.fsPath;
    if (!filePath) return false;
    const key = normalizeFileIndexKey(filePath);
    const cached = activeFileIndexCache.get(key);
    if (!cached || !Array.isArray(cached.keywordBlocks)) {
        activeFileIndexCache.delete(key);
        return false;
    }

    const keywordBlocks = updateKeywordBlocksAfterDocumentChange(
        document,
        cached.keywordBlocks,
        event.contentChanges || [],
    );
    if (!keywordBlocks) {
        activeFileIndexCache.delete(key);
        return false;
    }

    // Keep only the live structural index.  Reference/include/parameter data is
    // derived from document contents and must not survive an edit as stale data.
    activeFileIndexCache.set(key, {
        filePath,
        keywordBlocks,
        documentVersion: Number.isInteger(document.version) ? document.version : undefined,
    });
    return true;
}

function releaseLiveFileIndexForClosedDocument(document) {
    const filePath = document?.uri?.fsPath;
    if (!filePath) return false;
    const key = normalizeFileIndexKey(filePath);
    const cached = activeFileIndexCache.get(key);
    if (!cached || !Number.isInteger(cached.documentVersion)) return false;
    activeFileIndexCache.delete(key);
    return true;
}

function clearClientProjectSemanticCaches() {
    nativeParameterRootVersions.clear();
    entityReferenceQueryService.clear();
    liveEntityIndexCache.clear();
    activeProjectCacheEpoch += 1;
    const projectCount = activeProjectReferenceIndexCache.size;
    for (const rootKey of [...new Set([
        ...activeProjectCacheMetadata.keys(),
        ...activeProjectScopeCache.keys(),
    ])]) removeClientProjectRoot(rootKey);
    let fileIndexCount = 0;
    for (const [cacheKey, fileIndex] of [...activeFileIndexCache.entries()]) {
        if (Number.isInteger(fileIndex?.documentVersion)) continue;
        activeFileIndexCache.delete(cacheKey);
        fileIndexCount += 1;
    }
    activeProjectCacheMetadata.clear();
    activeFileIndexOwners.clear();
    activeProjectReferenceIndexCache.clear();
    activeProjectScopeCache.clear();
    activeEffectiveSearchPathCache.clearAll();
    activeMainDeckContextSelector.clearAll();
    projectCacheState.activeOnDemandReferenceLookupCache = new WeakMap();
    refreshMainDeckContextUi();
    return { fileIndexCount, projectCount };
}

function cacheRemovalTotals(result) {
    const memory = result?.memory || {};
    const projectDisk = result?.projectSnapshotDisk || {};
    const fileDisk = result?.fileScanDisk || {};
    const entityDisk = result?.entityIndex?.cleared || {};
    return {
        entryCount: Number(memory.cachedSnapshotCount || 0)
            + Number(projectDisk.entryCount || 0)
            + Number(fileDisk.entryCount || 0) + Number(entityDisk.removed || 0),
        totalBytes: Number(memory.totalSnapshotBytes || 0)
            + Number(projectDisk.totalBytes || 0)
            + Number(fileDisk.totalBytes || 0) + Number(entityDisk.reclaimedBytes || 0),
    };
}

async function handleClearProjectIndexCachesCommand(indexClient, {
    projectDiagnosticStore = null,
    includeTreeProvider = null,
    keywordIndexProvider = null,
} = {}) {
    if (!indexClient || typeof indexClient.clearCaches !== 'function') return null;

    // Increment the epoch before the LSP round trip so an older response cannot
    // repopulate client caches after the explicit clear has begun.
    clearClientProjectSemanticCaches();
    let localCleanupError = null;
    for (const cleanup of [
        () => projectDiagnosticStore?.clearAll?.(),
        () => includeTreeProvider?.clearProjectSnapshot?.(),
        () => keywordIndexProvider?.setLocal?.(),
    ]) {
        try {
            await Promise.resolve(cleanup());
        } catch (error) {
            localCleanupError ||= error;
            console.error('[lsdyna] Failed to clear one client project view:', error);
        }
    }
    try {
        const execute = () => indexClient.clearCaches();
        const result = typeof vscode.window.withProgress === 'function'
            ? await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: i18n.get('projectCacheClearProgress'),
                cancellable: false,
            }, execute)
            : await execute();
        const totals = cacheRemovalTotals(result);
        if (localCleanupError) {
            void vscode.window.showErrorMessage(i18n.get('projectCacheClearFailed'));
        } else {
            vscode.window.setStatusBarMessage(i18n.get('projectCacheCleared', totals.entryCount, formatBytes(totals.totalBytes)), 8000);
        }
        return result;
    } catch (error) {
        void vscode.window.showErrorMessage(i18n.get('projectCacheClearFailed'));
        console.error('[lsdyna] Failed to clear project index caches:', error);
        return null;
    }
}

const parameterSymbolCache = new WeakMap<object, { version: number; value: ReturnType<typeof scanParameterSymbols> }>();

function getDocumentParameterSymbols(document) {
    const cacheable = Number.isInteger(document.version);
    const cached = cacheable ? parameterSymbolCache.get(document) : undefined;
    if (cached && cached.version === document.version) return cached.value;
    const value = scanParameterSymbols(document.lineCount, line => document.lineAt(line).text);
    if (cacheable) parameterSymbolCache.set(document, { version: document.version, value });
    return value;
}

export {
    ON_DEMAND_LOOKUP_CACHE_MAX_BYTES, activeProjectCacheEpoch, buildTablePreviewReferenceKey,
    cacheRemovalTotals, clearClientProjectSemanticCaches, clearTablePreviewViewsForTesting,
    entityReferenceQueryService, getDocumentParameterSymbols, getTablePreviewViewForReference,
    handleClearProjectIndexCachesCommand, handleSetTablePreviewViewCommand, keywordManagerRefreshLine,
    prepareReferenceDirectory, releaseLiveFileIndexForClosedDocument, setTablePreviewViewForReference,
    trackKeywordManagerSourceChange, updateActiveFileIndexForDocumentChange,
};
