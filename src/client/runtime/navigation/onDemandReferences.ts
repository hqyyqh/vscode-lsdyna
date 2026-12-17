import { activeFileIndexCache, getFileIndexForDocument, normalizeFileIndexKey } from '../workspace';
import { fileIndexScopeEntries, replaceNormalizedFileIndex } from '../project/liveReferenceFiles';
import {
    projectCacheState,
} from '../project/projectEviction';
import { ON_DEMAND_LOOKUP_CACHE_MAX_BYTES } from '../project/projectCache';
const vscode = require('vscode');
const { runtimeDefinitionKeywords, scanBlockLinesFromDisk, scanOnDemandDefinitions } = require('../../../core/references/onDemandDefinitionScanner');

function buildOnDemandFileIndexScope(referenceIndexState) {
    const scope = new Map(fileIndexScopeEntries(referenceIndexState?.snapshot?.fileIndexes));
    if (scope.size === 0) {
        for (const filePath of referenceIndexState?.referenceIndex?.files || []) {
            const cached = activeFileIndexCache.get(normalizeFileIndexKey(filePath));
            if (cached) scope.set(filePath, cached);
        }
    }

    const reasons = [];
    let cacheable = true;
    for (const document of vscode.workspace.textDocuments || []) {
        const filePath = document?.uri?.fsPath;
        if (!filePath) continue;
        const inScope = [...scope.keys()].some(candidatePath =>
            normalizeFileIndexKey(candidatePath) === normalizeFileIndexKey(filePath)
        );
        if (!inScope) continue;
        const liveIndex = getFileIndexForDocument(document);
        if (document.isDirty) {
            cacheable = false;
            if (!liveIndex || liveIndex.documentVersion !== document.version) {
                for (const candidatePath of [...scope.keys()]) {
                    if (normalizeFileIndexKey(candidatePath) === normalizeFileIndexKey(filePath)) {
                        scope.delete(candidatePath);
                    }
                }
                reasons.push('on-demand-live-structure-unavailable');
                continue;
            }
        }
        if (liveIndex && Number.isInteger(liveIndex.documentVersion)) {
            cacheable = false;
            replaceNormalizedFileIndex(scope, filePath, liveIndex);
        }
    }
    if ([...scope.values()].some(index => Number.isInteger(index?.documentVersion))) {
        cacheable = false;
    }
    return { fileIndexes: scope, cacheable, reasons: [...new Set(reasons)] };
}

function findOpenDocumentByPath(filePath) {
    const key = normalizeFileIndexKey(filePath);
    return (vscode.workspace.textDocuments || []).find(document =>
        document?.uri?.fsPath && normalizeFileIndexKey(document.uri.fsPath) === key
    ) || null;
}

async function scanReferenceBlockLines(block, visitLine, cancellationToken = null) {
    const document = findOpenDocumentByPath(block.filePath);
    if (!document || !Number.isInteger(block.startLine) || !Number.isInteger(block.endLine)) {
        return scanBlockLinesFromDisk(block, visitLine, cancellationToken);
    }
    const startLine = Math.max(0, block.startLine + 1);
    const endLine = Math.min(document.lineCount - 1, block.endLine);
    const keywordLineText = block.startLine >= 0 && block.startLine < document.lineCount
        ? String(document.lineAt(block.startLine).text || '')
        : String(block.rawKeyword || block.keyword || '');
    let lineCount = 0;
    for (let lineIndex = startLine; lineIndex <= endLine; lineIndex++) {
        if ((lineIndex & 255) === 0 && cancellationToken?.isCancellationRequested) {
            return { complete: false, cancelled: true, lineCount };
        }
        if (lineIndex > startLine && ((lineIndex - startLine) & 4095) === 0) {
            await new Promise(resolve => setImmediate(resolve));
            if (cancellationToken?.isCancellationRequested) {
                return { complete: false, cancelled: true, lineCount };
            }
        }
        const pending = visitLine(
            String(document.lineAt(lineIndex).text || ''),
            lineIndex,
            { keywordLineText }
        );
        if (pending && typeof pending.then === 'function') await pending;
        lineCount += 1;
    }
    return { complete: true, lineCount, keywordLineText };
}

function onDemandLookupCacheKey(analysis, targetKinds, targetDefinitions) {
    return JSON.stringify({
        id: analysis?.id,
        targetKinds: [...new Set(targetKinds || [])].sort(),
        targetDefinitions: [...new Set(targetDefinitions || [])]
            .map(value => String(value || '').toUpperCase())
            .sort(),
    });
}

function estimateOnDemandLookupBytes(lookup) {
    let bytes = 256 + (lookup?.reasons || []).join('\0').length * 2;
    for (const definition of lookup?.definitions || []) {
        bytes += 320 + String(definition.filePath || '').length * 2;
        bytes += (definition.occurrencePathLabels || []).join('\0').length * 2;
    }
    return bytes;
}

function getCachedOnDemandLookup(referenceIndex, key) {
    const bucket = referenceIndex && projectCacheState.activeOnDemandReferenceLookupCache.get(referenceIndex);
    if (!bucket || !bucket.entries.has(key)) return null;
    const entry = bucket.entries.get(key);
    bucket.entries.delete(key);
    bucket.entries.set(key, entry);
    return entry.lookup;
}

function cacheOnDemandLookup(referenceIndex, key, lookup) {
    if (!referenceIndex || !key || lookup?.state !== 'complete') return;
    let bucket = projectCacheState.activeOnDemandReferenceLookupCache.get(referenceIndex);
    if (!bucket) {
        bucket = { entries: new Map(), totalBytes: 0 };
        projectCacheState.activeOnDemandReferenceLookupCache.set(referenceIndex, bucket);
    }
    const byteSize = estimateOnDemandLookupBytes(lookup);
    if (byteSize > ON_DEMAND_LOOKUP_CACHE_MAX_BYTES) return;
    const prior = bucket.entries.get(key);
    if (prior) {
        bucket.totalBytes -= prior.byteSize;
        bucket.entries.delete(key);
    }
    bucket.entries.set(key, { lookup, byteSize });
    bucket.totalBytes += byteSize;
    while (bucket.totalBytes > ON_DEMAND_LOOKUP_CACHE_MAX_BYTES && bucket.entries.size > 0) {
        const oldestKey = bucket.entries.keys().next().value;
        const oldest = bucket.entries.get(oldestKey);
        bucket.entries.delete(oldestKey);
        bucket.totalBytes -= oldest.byteSize;
    }
}

async function resolveOnDemandFieldDefinitions(
    document,
    source,
    analysis,
    referenceIndexState,
    cancellationToken = null,
    options: any = {},
) {
    const targetKinds = source.referenceValue.targetKinds || source.referenceInfo.targetKinds || [];
    const targetDefinitions = source.referenceValue.targetDefinitions ||
        source.referenceInfo.targetDefinitions || [];
    const scope = buildOnDemandFileIndexScope(referenceIndexState);
    const cacheKey = onDemandLookupCacheKey(analysis, targetKinds, targetDefinitions);
    if (scope.cacheable) {
        const cached = getCachedOnDemandLookup(referenceIndexState.referenceIndex, cacheKey);
        if (cached) return { ...cached, cacheHit: true };
    }
    const lookup = await scanOnDemandDefinitions({
        referenceIndex: referenceIndexState.referenceIndex,
        fileIndexes: scope.fileIndexes,
        effectiveId: analysis.id,
        targetKinds,
        targetDefinitions,
        projectScoped: !!referenceIndexState.projectScoped,
        cancellationToken,
        scanBlockLines: scanReferenceBlockLines,
        definitionKeywords: runtimeDefinitionKeywords({
            allowCandidate: options.allowFamilyCandidate === true,
        }),
    });
    if (scope.reasons.length > 0 && lookup.state !== 'cancelled') {
        lookup.state = 'partial';
        lookup.reasons = [...new Set([...(lookup.reasons || []), ...scope.reasons])];
        lookup.cacheable = false;
    }
    if (scope.cacheable && lookup.cacheable !== false) {
        cacheOnDemandLookup(referenceIndexState.referenceIndex, cacheKey, lookup);
    }
    return lookup;
}

export {
    findOpenDocumentByPath,
    scanReferenceBlockLines,
    resolveOnDemandFieldDefinitions,
};
