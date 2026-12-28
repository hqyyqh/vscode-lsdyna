'use strict';
const fs = require('fs');
const { collectIncludeDirectivesFromKeywordBlocks, isEffectiveEndBlock } = require('../parser/includeScanner');
const { scanCurveTableDefinitionsFromFileIndex } = require('../references/curveTableDefinitionScanner');
const { scanParameterEventsFromFileIndex } = require('../references/parameterDefinitionScanner');
const { scanRegistryReferenceOccurrencesFromFileIndex } = require('../references/registryReferenceScanner');
const { readBlockText, readBlockHeaderText, createBlockReadWindow } = require('./blockReader');
const { SCANNER_VERSION, throwIfCancellationRequested, isMeshKeyword } = require('./scannerContracts');
const { scanKeywordSkeletonFromFile } = require('./keywordSkeletonScanner');
const { createByteFormatScanner } = require('../diagnostics/lightweightFormatScanner');
const { createKeywordIdentityAccumulatorFactory } = require('../keywordDisplayIdentity');
const { isDeckHeader, globalInputFormatFromKeywordLine } = require('../parser/inputFormat');
type FileIndexBuildOptions = {
    includeGraphOnly?: boolean;
    needsFullStructure?: () => boolean;
    liveSource?: { signature: any; keywordBlocks: any[]; readBlockText: (block: any, options?: any) => Promise<string> };
    readBlockText?: (block: any, options?: any) => Promise<string>;
    onProgress?: (progress: any) => void;
    onLargeFileProgress?: (progress: any) => void;
    onStructureBlock?: (block: any, complete: boolean) => void;
    onIncludePending?: (filePath: string, entries: any[]) => void;
    flushStructure?: () => Promise<void>;
    highWaterMark?: number;
    maxStructureBytes?: number;
    cancellationToken?: {
        isCancellationRequested?: boolean;
    };
    maxDefinitionBlockBytes?: number;
    maxReferenceBlockBytes?: number;
    referenceTargetKinds?: string[];
    definitionsOnly?: boolean;
    definitionCache?: any;
    excludeMeshEntities?: boolean;
    deferDisplayIdentity?: boolean;
    referenceScanCache?: any;
    largeFileThresholdBytes?: number;
};
const DEFAULT_MAX_DEFINITION_BLOCK_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_REFERENCE_BLOCK_BYTES = 16 * 1024 * 1024;
const LARGE_FILE_THRESHOLD_BYTES = 50 * 1024 * 1024;
const LARGE_FILE_LINE_MAP_STRIDE = 4096;
function markTruncatedDefinitionPreviews(referenceDefinitions, truncatedStartLines) {
    for (const definition of [
        ...(referenceDefinitions?.curves || []),
        ...(referenceDefinitions?.tables || []),
        ...(referenceDefinitions?.genericDefinitions || []),
    ]) {
        if (!truncatedStartLines.has(definition.startLine))
            continue;
        definition.dataCompleteness = {
            state: 'partial',
            reasons: [...new Set([
                    ...(definition.dataCompleteness?.reasons || []),
                    'preview-byte-limit',
                ])],
        };
    }
}
function fileStructureOptionsKey(options: FileIndexBuildOptions = {}) {
    return JSON.stringify([options.largeFileThresholdBytes ?? LARGE_FILE_THRESHOLD_BYTES, options.deferDisplayIdentity === true,
        ...(options.includeGraphOnly ? ['include-graph'] : [])]);
}
// Any possible Include directive needs the ordinary parser (including comments and mixed case).
async function mayContainInclude(filePath: string, options: FileIndexBuildOptions) {
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    let tail = '', leadingBytes = 0, firstChunk = true;
    try {
        for await (const chunk of stream) {
            throwIfCancellationRequested(options.cancellationToken);
            if (options.needsFullStructure?.()) return true;
            if (firstChunk) {
                firstChunk = false;
                if (chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) return true;
                if (chunk.subarray(0, 256).includes(0xc2)) return true;
            }
            if (chunk.includes(0x09)) return true;
            // A column-one $ is common in exports. Only indented candidates need full parsing.
            for (let pos = chunk.indexOf(36); pos >= 0; pos = chunk.indexOf(36, pos + 1)) {
                if ((pos ? chunk[pos - 1] : tail.charCodeAt(tail.length - 1)) === 32) return true;
            }
            // Numeric mesh data usually contains no asterisk. Decode only a token-sized window.
            const boundary = tail + chunk.toString('latin1', 0, 7);
            if (/[ \xa0]\*|\*include|\*[^\n]{0,6}[^\x00-\x7f]/i.test(boundary)) return true;
            for (let star = chunk.indexOf(42); star >= 0; star = chunk.indexOf(42, star + 1)) {
                if (star && (chunk[star - 1] === 32 || chunk[star - 1] === 0xa0)) return true;
                const token = chunk.toString('latin1', star, star + 8);
                if (token.toUpperCase() === '*INCLUDE' || /[^\x00-\x7f]/.test(token)) return true;
            }
            // With chunks of at most 1 MiB, an overlong physical line must either span a
            // boundary or fill a chunk. Fall back when the boundary line could exceed the limit.
            const first = chunk.indexOf(10);
            if (first < 0 || leadingBytes + first > 1024 * 1024) return true;
            leadingBytes = chunk.length - chunk.lastIndexOf(10) - 1;
            tail = (tail + chunk.toString('latin1', Math.max(0, chunk.length - 7))).slice(-7);
        }
        return false;
    } finally { stream.destroy(); }
}
async function collectNativeReadEvents(keywordBlocks, read) {
    const { nativeEmEventKeywords, nativeEmReadEvent } = require('../semantics/nativeEmReadState');
    const nativeReadEvents = [];
    let nativeGlobalFormat = 'standard';
    for (const block of keywordBlocks) {
        const keyword = String(block.keyword).replace(/^\*/, '').toUpperCase();
        if (isDeckHeader(keyword)) {
            nativeGlobalFormat = globalInputFormatFromKeywordLine(block.rawKeyword || block.keyword, nativeGlobalFormat);
            nativeReadEvents.push({ kind: 'input-format', startLine: block.startLine,
                rawKeyword: block.rawKeyword || block.keyword });
            continue;
        }
        if (!nativeEmEventKeywords.has(keyword)) continue;
        const text = await read(block, { maxBytes: 4096 });
        const event = nativeEmReadEvent(block, text, nativeGlobalFormat);
        if (event) nativeReadEvents.push({ ...event, variants: Object.fromEntries(['standard','long','i10']
            .map(format => [format, nativeEmReadEvent(block, text, format)])) });
    }
    return nativeReadEvents;
}

function emptyIncludeGraphStructure(filePath, stat, options, startedAt) {
    return {
        filePath, size: stat.size, mtimeMs: stat.mtimeMs, scannerVersion: SCANNER_VERSION,
        structureOptionsKey: fileStructureOptionsKey(options), keywordBlocks: [], includeEntries: [],
        pathEntries: [], searchPaths: [require('node:path').dirname(filePath)], parameterEvents: [],
        nativeReadEvents: [], structuralMetadataBytes: 0,
        scanStats: { mode: 'include-graph', decodedLineCount: 0, keywordCount: 0, durationMs: Date.now() - startedAt },
    };
}

async function buildFileStructure(filePath, options: FileIndexBuildOptions = {}) {
    throwIfCancellationRequested(options.cancellationToken);
    const startedAt = Date.now();
    const stat = options.liveSource?.signature || await fs.promises.stat(filePath);
    if (options.includeGraphOnly && !options.liveSource && stat.size >= 1024 * 1024 &&
        !await mayContainInclude(filePath, options)) {
        return emptyIncludeGraphStructure(filePath, stat, options, startedAt);
    }
    const largeFileThresholdBytes = options.largeFileThresholdBytes ?? LARGE_FILE_THRESHOLD_BYTES;
    const collectLargeFileLineMap = !options.liveSource && stat.size >= largeFileThresholdBytes;
    const lineOffsets: number[] = [];
    const closedBlocks: any[] = [];
    const metadataBudget = options.maxStructureBytes ?? 64 * 1024 * 1024;
    let metadataBytes = 0;
    let scannedLineCount = 0;
    let pendingIncludeBlocks = [];
    const structuralReadOptions = {
        maxBytes: DEFAULT_MAX_DEFINITION_BLOCK_BYTES,
        onTruncated: () => { throw new RangeError('Structural block exceeds reader budget'); },
        cancellationToken: options.cancellationToken,
    };
    let ended = false;
    const formatScanner = options.liveSource?.keywordBlocks ? undefined : createByteFormatScanner();
    const physicalBlocks = options.liveSource?.keywordBlocks || await scanKeywordSkeletonFromFile(filePath, {
        ...options,
        formatScanner,
        onBlock: (block, complete) => {
            if (collectLargeFileLineMap && complete) closedBlocks.push(block);
            if (ended) return;
            options.onStructureBlock?.(block, complete);
            if (complete && isEffectiveEndBlock(block)) ended = true;
            if (complete && options.onIncludePending && block.keyword.startsWith('*INCLUDE')) pendingIncludeBlocks.push(block);
        },
        onYield: async () => {
            if (pendingIncludeBlocks.length) {
                const blocks = pendingIncludeBlocks; pendingIncludeBlocks = [];
                const partial = await collectIncludeDirectivesFromKeywordBlocks(filePath, blocks,
                    block => readBlockText(block, 'utf8', structuralReadOptions), options);
                options.onIncludePending(filePath, partial.includeEntries);
            }
            await options.flushStructure?.();
        },
        createBlockSummaryAccumulator: options.deferDisplayIdentity ? undefined : createKeywordIdentityAccumulatorFactory(),
        ...(collectLargeFileLineMap ? {
            onScanProgress: (scannedBytes, lineCount) => options.onLargeFileProgress?.({
                filePath, size: stat.size, mtimeMs: stat.mtimeMs, scannerVersion: SCANNER_VERSION,
                scannedBytes, keywordBlocks: closedBlocks,
                largeFileLineMap: { stride: LARGE_FILE_LINE_MAP_STRIDE, offsets: lineOffsets, lineCount, complete: false },
            }),
            onLineStart: (line, byteOffset) => {
                scannedLineCount = line + 1;
                if (line % LARGE_FILE_LINE_MAP_STRIDE === 0) {
                    if ((lineOffsets.length + 1) * 16 > metadataBudget)
                        throw new RangeError('Line map exceeds structure budget');
                    lineOffsets.push(byteOffset);
                }
            },
        } : {}),
    });
    const endIndex = physicalBlocks.findIndex(isEffectiveEndBlock);
    const keywordBlocks = endIndex < 0 ? physicalBlocks : physicalBlocks.slice(0, endIndex + 1);
    const handle = options.liveSource ? undefined : await fs.promises.open(filePath, 'r');
    const read = async (block, readOptions: any = {}) => {
        // ponytail: conservatively reserve 16x source bytes for structural metadata;
        // use record-level accounting if real projects hit this ceiling with small parsed results.
        const remaining = Math.floor((metadataBudget - metadataBytes) / 16);
        if (remaining <= 0) throw new RangeError('Structural metadata exceeds scan budget');
        const bounded = { ...structuralReadOptions, ...readOptions,
            maxBytes: Math.min(readOptions.maxBytes ?? structuralReadOptions.maxBytes, remaining) };
        const text = options.liveSource ? await options.liveSource.readBlockText(block, bounded)
            : await readBlockText(block, 'utf8', { handle, ...bounded });
        metadataBytes += Buffer.byteLength(text, 'utf8') * 16;
        if (metadataBytes > metadataBudget) throw new RangeError('Structural metadata exceeds scan budget');
        return text;
    };
    try {
        const includeResult = await collectIncludeDirectivesFromKeywordBlocks(filePath, keywordBlocks, block => read(block), { cancellationToken: options.cancellationToken });
        const parameterEvents = await scanParameterEventsFromFileIndex({ filePath, keywordBlocks }, block => read(block), { cancellationToken: options.cancellationToken });
        const nativeReadEvents = await collectNativeReadEvents(keywordBlocks, read);
        const formatSummary = formatScanner?.finish();
        return {
            filePath,
            ...(options.liveSource ? { documentVersion: stat.documentVersion, documentRevision: stat.sourceRevision } : {}),
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            scannerVersion: SCANNER_VERSION,
            structureOptionsKey: fileStructureOptionsKey(options),
            keywordBlocks,
            ...(formatSummary?.issues.length ? { formatIssues: formatSummary.issues } : {}),
            ...(formatSummary?.omittedCount ? { formatIssuesOmitted: formatSummary.omittedCount } : {}),
            ...(collectLargeFileLineMap ? {
                largeFileLineMap: {
                    stride: LARGE_FILE_LINE_MAP_STRIDE,
                    offsets: lineOffsets,
                    lineCount: scannedLineCount,
                },
            } : {}),
            parameterEvents,
            structuralMetadataBytes: metadataBytes + lineOffsets.length * 16,
            nativeReadEvents,
            includeEntries: includeResult.includeEntries,
            searchPaths: includeResult.searchPaths,
            pathEntries: includeResult.pathEntries || [],
            scanStats: {
                mode: 'stream-skeleton',
                durationMs: Date.now() - startedAt,
                decodedLineCount: includeResult.includeEntries.length + (includeResult.pathEntries || []).length,
                keywordCount: keywordBlocks.length,
            },
        };
    }
    finally {
        await handle?.close();
    }
}
async function completeFileIndex(structure, options: FileIndexBuildOptions = {}) {
    const { filePath } = structure;
    const keywordBlocks = options.excludeMeshEntities ? structure.keywordBlocks.filter(block =>
        !isMeshKeyword(block.keyword)) : structure.keywordBlocks;
    const startedAt = Date.now();
    const handle = options.readBlockText ? undefined : await fs.promises.open(filePath, 'r');
    const readWindow = handle ? createBlockReadWindow(handle) : undefined;
    let lastProgress = 0;
    const read = async (block, encoding, readOptions) => {
        if (Date.now() - lastProgress >= 50) {
            await new Promise(resolve => setImmediate(resolve));
            throwIfCancellationRequested(options.cancellationToken);
            options.onProgress?.({ phase: 'references', filePath });
            lastProgress = Date.now();
        }
        if (options.readBlockText) return options.readBlockText(block, readOptions);
        return readOptions.headerDataRecords
            ? readBlockHeaderText(block, readOptions.headerDataRecords, { ...readOptions, handle: readWindow })
            : readBlockText(block, encoding, { ...readOptions, handle: readWindow });
    };
    try {
        const truncatedDefinitionStartLines = new Set();
        const referenceDefinitions = await scanCurveTableDefinitionsFromFileIndex({ filePath, keywordBlocks }, (block, headerDataRecords) => read(block, 'utf8', {
            headerDataRecords,
            cancellationToken: options.cancellationToken,
            maxBytes: options.maxDefinitionBlockBytes ?? DEFAULT_MAX_DEFINITION_BLOCK_BYTES,
            onTruncated: () => truncatedDefinitionStartLines.add(block.startLine),
        }), undefined, { cancellationToken: options.cancellationToken, targetKinds: options.referenceTargetKinds,
            definitionCache: options.definitionCache });
        throwIfCancellationRequested(options.cancellationToken);
        markTruncatedDefinitionPreviews(referenceDefinitions, truncatedDefinitionStartLines);
        if (options.definitionsOnly) return { ...structure, referenceDefinitions };
        const truncatedReferenceStartLines = new Set();
        const registryReferences = await scanRegistryReferenceOccurrencesFromFileIndex({ filePath, keywordBlocks, referenceDefinitions }, block => read(block, 'utf8', {
            cancellationToken: options.cancellationToken,
            maxBytes: options.maxReferenceBlockBytes ?? DEFAULT_MAX_REFERENCE_BLOCK_BYTES,
            onTruncated: () => truncatedReferenceStartLines.add(block.startLine),
        }), {
            cancellationToken: options.cancellationToken,
            truncatedStartLines: truncatedReferenceStartLines,
            targetKinds: options.referenceTargetKinds,
            excludeMeshEntities: options.excludeMeshEntities,
            sharedCache: options.referenceScanCache,
        });
        if (truncatedReferenceStartLines.size > 0) {
            registryReferences.complete = false;
            registryReferences.reasons = [...new Set([
                    ...(registryReferences.reasons || []),
                    'registry-reference-preview-byte-limit',
                ])].sort();
        }
        throwIfCancellationRequested(options.cancellationToken);
        return { filePath: structure.filePath, size: structure.size, mtimeMs: structure.mtimeMs,
            scannerVersion: structure.scannerVersion, structureOptionsKey: structure.structureOptionsKey, excludeMeshEntities: options.excludeMeshEntities === true, keywordBlocks: structure.keywordBlocks,
            ...(structure.largeFileLineMap ? { largeFileLineMap: structure.largeFileLineMap } : {}),
            ...(structure.formatIssues?.length ? { formatIssues: structure.formatIssues } : {}),
            ...(structure.formatIssuesOmitted ? { formatIssuesOmitted: structure.formatIssuesOmitted } : {}),
            referenceDefinitions, registryReferences, parameterEvents: structure.parameterEvents,
            nativeReadEvents: structure.nativeReadEvents,
            includeEntries: structure.includeEntries, searchPaths: structure.searchPaths,
            pathEntries: structure.pathEntries,
            scanStats: { ...structure.scanStats,
                durationMs: structure.scanStats.durationMs + Date.now() - startedAt } };
    }
    finally {
        await handle?.close();
    }
}
async function buildFileIndex(filePath, options: FileIndexBuildOptions = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            const structure = await buildFileStructure(filePath, options);
            const index = await completeFileIndex(structure, options);
            const after = await fs.promises.stat(filePath);
            throwIfCancellationRequested(options.cancellationToken);
            if (after.size === structure.size && after.mtimeMs === structure.mtimeMs) return index;
            const error = new Error('File changed during scan: ' + filePath);
            error.name = 'ScanChangedError';
            throw error;
        } catch (error) {
            if (error?.name !== 'ScanChangedError' || attempt >= 1) throw error;
        }
    }
}

module.exports = {
    fileStructureOptionsKey,
    buildFileStructure,
    completeFileIndex,
    buildFileIndex,
    DEFAULT_MAX_DEFINITION_BLOCK_BYTES,
    DEFAULT_MAX_REFERENCE_BLOCK_BYTES,
    LARGE_FILE_LINE_MAP_STRIDE,
    LARGE_FILE_THRESHOLD_BYTES,
    markTruncatedDefinitionPreviews,
};
export {};
