import {
    createDocumentReadGuard, normalizeFileIndexKey,
} from '../workspace';
import {
    liveEntityIndexCache, parseKeywordBlocksFromDocumentAsync,
} from '../presentation/documentPresentation';
const vscode = require('vscode');
const { isMeshEntityKind, isMeshKeyword } = require('../../../core/scanner/scannerContracts');
const { scanCurveTableDefinitionsFromFileIndex } = require('../../../core/references/curveTableDefinitionScanner');
const {
    getCatalogFieldReferenceInfo,
    scanRegistryReferenceOccurrencesFromFileIndex,
} = require('../../../core/references/registryReferenceScanner');
const { scanParameterEventsFromFileIndex } = require('../../../core/references/parameterDefinitionScanner');
const {
    buildProjectReferenceIndex,
    analyzeReference,
    analyzeParameterReferenceAtLocation,
    attachResolvedTableChildren,
} = require('../../../core/references/projectReferenceIndex');

function fileIndexScopeEntries(fileIndexes) {
    if (!fileIndexes) return [];
    return fileIndexes instanceof Map
        ? [...fileIndexes.entries()]
        : Object.entries(fileIndexes);
}

function replaceNormalizedFileIndex(scope, filePath, fileIndex) {
    const key = normalizeFileIndexKey(filePath);
    for (const candidatePath of [...scope.keys()]) {
        if (normalizeFileIndexKey(candidatePath) === key) scope.delete(candidatePath);
    }
    scope.set(filePath, fileIndex);
}

function dirtyReferenceNetworkDocuments(referenceIndexState) {
    const indexed = new Set((referenceIndexState?.referenceIndex?.files || []).map(normalizeFileIndexKey));
    return (vscode.workspace.textDocuments || [])
        .filter(document => document?.isDirty === true && document?.uri?.fsPath &&
            indexed.has(normalizeFileIndexKey(document.uri.fsPath)));
}

function hasIncludeControlBlock(fileIndex) {
    return (fileIndex?.keywordBlocks || []).some(block =>
        String(block.keyword || '').trim().replace(/^\*/, '').toUpperCase()
            .split(/[\s,$]/)[0].startsWith('INCLUDE')
    );
}

function lookupNormalizedFileIndex(fileIndexes, filePath) {
    const key = normalizeFileIndexKey(filePath);
    for (const [candidatePath, fileIndex] of fileIndexScopeEntries(fileIndexes)) {
        if (normalizeFileIndexKey(candidatePath) === key) return fileIndex;
    }
    return null;
}

async function readLiveReferenceBlock(document, block, cancellationToken = null, headerDataRecords = undefined) {
    const isCurrent = createDocumentReadGuard(document, cancellationToken);
    if (!isCurrent()) return null;
    let dataRecords = 0;
    const lines = [];
    for (let line = block.startLine; line <= block.endLine; line++) {
        if ((line & 255) === 0 && !isCurrent()) return null;
        if (line > block.startLine && ((line - block.startLine) & 4095) === 0) {
            await new Promise(resolve => setImmediate(resolve));
            if (!isCurrent()) return null;
        }
        const text = document.lineAt(line).text;
        lines.push(text);
        if (headerDataRecords && line > block.startLine && text.trim() && !text.trimStart().startsWith('$') &&
            ++dataRecords >= headerDataRecords) break;
    }
    return isCurrent() ? lines.join('\n') : null;
}

async function buildLiveRegistryReferenceFileIndex(
    document,
    existingFileIndex,
    cancellationToken = null,
    options: any = {},
) {
    const isCurrent = createDocumentReadGuard(document, cancellationToken);
    if (!isCurrent()) return null;
    const cacheKey = JSON.stringify([liveEntityIndexCache.identity(document), document.version,
        liveEntityIndexCache.identity(existingFileIndex), options]);
    const cached = liveEntityIndexCache.get(cacheKey);
    if (cached) return cached;
    const blocks = await parseKeywordBlocksFromDocumentAsync(document, cancellationToken);
    if (!blocks || !isCurrent()) return null;
    if (!options.allowIncludeControlBlocks &&
        (hasIncludeControlBlock(existingFileIndex) || hasIncludeControlBlock({ keywordBlocks: blocks }))) {
        return {
            incompleteReason: options.includeIncompleteReason || 'dirty-include-graph-unverified',
        };
    }
    const excludeMeshEntities = existingFileIndex?.excludeMeshEntities === true;
    const input = { filePath: document.uri.fsPath, keywordBlocks: excludeMeshEntities
        ? blocks.filter(block => !isMeshKeyword(block.keyword)) : blocks };
    const readBlock = (block, headerDataRecords = undefined) => readLiveReferenceBlock(document, block, cancellationToken, headerDataRecords);
    const referenceDefinitions = await scanCurveTableDefinitionsFromFileIndex(
        input,
        readBlock,
        undefined,
        { cancellationToken },
    );
    if (referenceDefinitions.cancelled || !isCurrent()) return null;
    const registryReferences = await scanRegistryReferenceOccurrencesFromFileIndex(
        { ...input, referenceDefinitions },
        readBlock,
        { cancellationToken, excludeMeshEntities },
    );
    if (registryReferences.cancelled || !isCurrent()) return null;
    const parameterEvents = await scanParameterEventsFromFileIndex(
        input,
        readBlock,
        { cancellationToken },
    );
    if (!isCurrent()) return null;
    const liveIndex = {
        ...existingFileIndex,
        filePath: document.uri.fsPath,
        keywordBlocks: blocks,
        referenceDefinitions,
        registryReferences,
        parameterEvents,
        documentVersion: document.version,
        liveReferenceOverlay: true,
    };
    liveEntityIndexCache.set(cacheKey, liveIndex);
    return liveIndex;
}

async function overlayDirtyRegistryReferenceFiles(referenceIndexState, cancellationToken = null) {
    const inputGuards = (vscode.workspace.textDocuments || []).map(doc => createDocumentReadGuard(doc, cancellationToken));
    const dirtyDocuments = dirtyReferenceNetworkDocuments(referenceIndexState);
    if (dirtyDocuments.length === 0) return { state: 'ready', referenceIndexState };
    const snapshot = referenceIndexState.snapshot;
    if (!snapshot?.fileIndexes) {
        return { state: 'incomplete', reasons: ['dirty-reference-snapshot-unavailable'] };
    }
    const fileIndexes = new Map(fileIndexScopeEntries(snapshot.fileIndexes));
    for (const document of dirtyDocuments) {
        if (cancellationToken?.isCancellationRequested) return { state: 'cancelled', reasons: ['cancelled'] };
        const existing = lookupNormalizedFileIndex(fileIndexes, document.uri.fsPath);
        if (existing?.liveReferenceOverlay && existing.documentVersion === document.version) continue;
        const live = await buildLiveRegistryReferenceFileIndex(document, existing, cancellationToken);
        if (!live) return { state: 'cancelled', reasons: ['cancelled'] };
        if (live.incompleteReason) {
            return {
                state: 'incomplete',
                reasons: [`${document.uri.fsPath}:${live.incompleteReason}`],
            };
        }
        replaceNormalizedFileIndex(fileIndexes, document.uri.fsPath, live);
    }
    if (inputGuards.some(current => !current())) return { state: 'cancelled', snapshot: null, reasons: ['document-version-changed'] };
    const liveSnapshot = { ...snapshot, fileIndexes };
    return {
        state: 'ready',
        referenceIndexState: {
            ...referenceIndexState,
            snapshot: liveSnapshot,
            referenceIndex: buildProjectReferenceIndex(liveSnapshot),
            liveReferenceOverlay: true,
        },
    };
}

export {
    buildLiveRegistryReferenceFileIndex, fileIndexScopeEntries, hasIncludeControlBlock,
    lookupNormalizedFileIndex, overlayDirtyRegistryReferenceFiles, readLiveReferenceBlock,
    replaceNormalizedFileIndex,
};
