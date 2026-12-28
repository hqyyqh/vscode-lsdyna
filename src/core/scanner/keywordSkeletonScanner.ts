'use strict';

const fs = require('fs');
const {
    isElementKeyword,
    isNodeKeyword,
    throwIfCancellationRequested,
} = require('./scannerContracts');
const {
    classifyOpaqueCommentDirective,
    isColumnZeroKeywordBoundary,
} = require('../parser/opaqueCommentRange');

type KeywordSkeletonScanOptions = {
    prefix?: Buffer;
    onFirstChunk?: (chunk: Buffer) => void;
    highWaterMark?: number;
    maxStructureBytes?: number;
    yieldInterval?: number;
    createBlockSummaryAccumulator?: (block: any, keywordLine: Buffer) => {
        acceptLine?: (line: Buffer) => boolean;
        finish?: (metadata?: { dataLineCount?: number }) => any;
        isCaptureComplete?: () => boolean;
    } | null;
    cancellationToken?: { isCancellationRequested?: boolean };
    onScanProgress?: (bytes: number, lines: number) => void;
    onParameterLine?: (line: number, bytes: Buffer, ordinal?: number) => void;
    onNonMeshLine?: (text: Buffer, line: number) => void;
    onLineStart?: (line: number, byteOffset: number) => void;
    onBlock?: (block: any, complete: boolean) => void;
    onYield?: () => Promise<void>;
    formatScanner?: {
        acceptLineBuffer: (lineBuffer: Buffer, line: number, chunkHasTab?: boolean, pgpActive?: boolean) => void;
        acceptMeshFastRow: (buf: Uint8Array, start: number, end: number, line: number, chunkHasTab: boolean, chunkHasParam: boolean) => void;
    };
};

const DEFAULT_SCAN_YIELD_INTERVAL = 1000;

function isHorizontalWhitespace(byte) {
    return byte === 0x20 || byte === 0x09;
}

function isKeywordTokenTerminator(byte) {
    return byte === 0x20 ||
        byte === 0x09 ||
        byte === 0x2c ||
        byte === 0x24 ||
        byte === 0x0d ||
        byte === 0x0a;
}

function normalizeAsciiKeyword(buffer, start, end) {
    const bytes = [];
    for (let index = start; index < end; index++) {
        const byte = buffer[index];
        bytes.push(byte >= 0x61 && byte <= 0x7a ? byte - 0x20 : byte);
    }
    return Buffer.from(bytes).toString('ascii');
}

function extractKeywordFromLine(lineBuffer) {
    let index = 0;
    while (index < lineBuffer.length && isHorizontalWhitespace(lineBuffer[index])) index++;
    if (index >= lineBuffer.length) return null;
    if (lineBuffer[index] === 0x24) return null;
    if (lineBuffer[index] !== 0x2a) return null;

    const tokenStart = index;
    index++;
    while (index < lineBuffer.length && !isKeywordTokenTerminator(lineBuffer[index])) index++;
    if (index <= tokenStart + 1) return null;

    return {
        keyword: normalizeAsciiKeyword(lineBuffer, tokenStart, index),
        rawKeyword: lineBuffer.toString('utf8', tokenStart).split('$')[0].trimEnd(),
        keywordStartChar: tokenStart,
    };
}

function closePreviousBlock(blocks, nextStartOffset, nextStartLine) {
    const previous = blocks[blocks.length - 1];
    if (!previous) return;
    previous.endOffset = nextStartOffset;
    previous.endLine = Math.max(previous.startLine, nextStartLine - 1);
}

function recordKind(lineBuffer) {
    let index = 0;
    while (
        index < lineBuffer.length
        && (lineBuffer[index] === 0x20 || lineBuffer[index] === 0x09 || lineBuffer[index] === 0x0d)
    ) {
        index++;
    }
    return index === lineBuffer.length ? 'blank' : lineBuffer[index] === 0x24 ? 'comment' : 'data';
}

// Sparse mesh hits retain the original data ordinal for fixed-width card resolution.
// A dense block falls back to streaming instead of growing an unbounded index.
type ScanBudget = { bytes: number; indexed: any[] };
function dropHits(block, budget: ScanBudget) {
    budget.bytes -= block.parameterRows.length * 128;
    block.parameterRows = null;
}

function meshHit(block, row: Buffer, at: number, offset: number, options: KeywordSkeletonScanOptions, budget: ScanBudget) {
    if (!row.includes(0x26) && !row.includes(0x3c) && !row.includes(0x5e)) return;
    block.parameterCandidates = true;
    options.onParameterLine?.(at, row, block.dataLineCount);
    if (options.onParameterLine || block.parameterRows === null) return;
    const rows = block.parameterRows ??= [];
    if (rows.length >= 4096 || budget.bytes + 128 > (options.maxStructureBytes ?? 64 * 1024 * 1024)) {
        if (rows.length) budget.indexed.pop();
        return dropHits(block, budget);
    }
    if (!rows.length) budget.indexed.push(block);
    budget.bytes += 128;
    rows.push({ at, offset, length: row.length, ordinal: block.dataLineCount });
}

function startBlock(filePath, parsed, startOffset, lineBuffer, currentLine, size, options, opaqueDirective) {
    const base = parsed.keyword.replace(/[+%-]$/, '');
    return {
        filePath,
        keyword: parsed.keyword,
        rawKeyword: parsed.rawKeyword,
        startOffset,
        endOffset: size,
        startLine: currentLine,
        endLine: currentLine,
        keywordStartChar: parsed.keywordStartChar,
        keywordLineEndOffset: startOffset + lineBuffer.length,
        flags: {
            isNodeBlock: isNodeKeyword(base),
            isElementBlock: isElementKeyword(base),
        },
        dataLineCount: 0,
        parameterCandidates: parsed.keyword.includes('AUTOPOSITION_PARAMETER'),
        ...(opaqueDirective
            ? {
                opaqueKind: opaqueDirective.kind,
                opaqueStartCharacter: opaqueDirective.tokenEnd,
            }
            : {}),
        ...(typeof options.createBlockSummaryAccumulator === 'function'
            && !opaqueDirective
            ? { displaySourceEndLine: currentLine }
            : {}),
    };
}

function finalizeBlockSummary(block, accumulator) {
    if (!block || !accumulator) return;
    try {
        if (typeof accumulator.finish === 'function') {
            block.displayIdentity = accumulator.finish({ dataLineCount: block.dataLineCount || 0 });
        }
    } catch (_error) {
        // Display metadata is best-effort and must never make structural indexing fail.
    }
}

async function scanKeywordSkeletonFromFile(filePath, options: KeywordSkeletonScanOptions = {}) {
    throwIfCancellationRequested(options.cancellationToken);
    const stat = await fs.promises.stat(filePath);
    const stream = fs.createReadStream(filePath, {
        highWaterMark: options.highWaterMark || 1024 * 1024,
        ...(options.prefix?.length ? { start: options.prefix.length } : {}),
    });
    const blocks = [];
    const budget: ScanBudget = { bytes: 0, indexed: [] };
    const maxBytes = options.maxStructureBytes ?? 64 * 1024 * 1024;
    let remainder = Buffer.alloc(0);
    let absoluteOffset = 0;
    let lineStartOffset = 0;
    let lineIndex = 0;
    let linesProcessed = 0;
    const yieldInterval = options.yieldInterval || DEFAULT_SCAN_YIELD_INTERVAL;
    let currentSummaryAccumulator = null;
    let currentBlockOpen = false;
    const { createPgpScan, pgpMarker } = require('../parser/pgp');
    const encrypted = createPgpScan();
    let opaqueActive = false;

    function finishCurrentSummary() {
        if (currentBlockOpen) finalizeBlockSummary(blocks[blocks.length - 1], currentSummaryAccumulator);
        currentSummaryAccumulator = null;
    }

    let chunkHasParameters = true;
    let chunkHasTab = false;
    const formatScanner = options.formatScanner;
    function processLine(lineBuffer, startOffset, currentLine) {
        options.onLineStart?.(currentLine, startOffset);
        options.onNonMeshLine?.(lineBuffer, currentLine);
        const pgp = encrypted(lineBuffer);
        formatScanner?.acceptLineBuffer(lineBuffer, currentLine, chunkHasTab, pgp);
        if (pgp) {
            // Sparse rename decks need both boundaries, never the payload.
            if (options.onParameterLine && pgpMarker(lineBuffer)) options.onParameterLine(currentLine, lineBuffer);
            if (!currentBlockOpen) return;
        }
        if (opaqueActive || pgp) {
            if (!pgp && !isColumnZeroKeywordBoundary(lineBuffer)) return;
            finishCurrentSummary();
            closePreviousBlock(blocks, startOffset, currentLine);
            options.onBlock?.(blocks[blocks.length - 1], true);
            currentBlockOpen = false;
            opaqueActive = false;
            if (pgp) return;
        }

        const activeBlock = currentBlockOpen ? blocks[blocks.length - 1] : null;
        if (!currentLine && options.onParameterLine && lineBuffer.subarray(0, 3).equals(Buffer.from([239, 187, 191])))
            lineBuffer = lineBuffer.subarray(3);
        const parsed = extractKeywordFromLine(lineBuffer);
        const mesh = activeBlock && (activeBlock.flags.isNodeBlock || activeBlock.flags.isElementBlock);
        if (parsed || !mesh) options.onParameterLine?.(currentLine, lineBuffer);
        if (!parsed) {
            if (!mesh && chunkHasParameters && activeBlock && (lineBuffer.includes(0x26) || lineBuffer.includes(0x3c)))
                activeBlock.parameterCandidates = true;
            const block = currentBlockOpen ? blocks[blocks.length - 1] : null;
            const kind = block && recordKind(lineBuffer);
            if (kind === 'data') {
                block.dataLineCount = (block.dataLineCount || 0) + 1;
                if (mesh && chunkHasParameters) meshHit(block, lineBuffer, currentLine, startOffset, options, budget);
            }
            if (kind === 'data' || (kind === 'blank' && currentSummaryAccumulator && !currentSummaryAccumulator.isCaptureComplete?.())) {
                try {
                    const captured = currentSummaryAccumulator?.acceptLine?.(lineBuffer);
                    if (captured === true) block.displaySourceEndLine = currentLine;
                } catch (_error) {
                    // Keep counting and scanning even when optional display parsing fails.
                }
            }
            return;
        }

        if (currentBlockOpen) {
            finishCurrentSummary();
            closePreviousBlock(blocks, startOffset, currentLine);
            options.onBlock?.(blocks[blocks.length - 1], true);
        }
        const opaqueDirective = classifyOpaqueCommentDirective(lineBuffer);
        const block = startBlock(filePath, parsed, startOffset, lineBuffer, currentLine, stat.size, options, opaqueDirective);
        budget.bytes += 1024 + (filePath.length + parsed.keyword.length + parsed.rawKeyword.length) * 2;
        // Optional seek offsets must never displace required keyword structure.
        while (budget.bytes > maxBytes && budget.indexed.length) dropHits(budget.indexed.pop(), budget);
        if (budget.bytes > maxBytes) throw new RangeError('File structure exceeds scan budget');
        blocks.push(block);
        options.onBlock?.(block, false);
        currentBlockOpen = true;
        opaqueActive = !!opaqueDirective;
        if (typeof options.createBlockSummaryAccumulator === 'function' && !opaqueDirective) {
            try {
                currentSummaryAccumulator = options.createBlockSummaryAccumulator(block, lineBuffer);
            } catch (_error) {
                currentSummaryAccumulator = null;
            }
        }
    }

    try {
        async function* prefixed() { yield options.prefix; yield* stream; }
        for await (const chunk of options.prefix?.length ? prefixed() : stream) {
            throwIfCancellationRequested(options.cancellationToken);
            if (!absoluteOffset) options.onFirstChunk?.(chunk.subarray(0,65536));
            const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
            chunkHasParameters = combined.includes(0x26) || combined.includes(0x3c) || combined.includes(0x5e);
            chunkHasTab = formatScanner ? combined.includes(0x09) : false;
            if (options.onParameterLine && (combined.includes(0) || combined.includes(13) && /\r(?!\n|$)/.test(combined.toString('latin1'))))
                throw new Error('Unsupported line encoding');
            const combinedStartOffset = absoluteOffset - remainder.length;
            let offset = 0;
            let nextNewLine = -1;

            while ((nextNewLine = combined.indexOf(0x0a, offset)) !== -1) {
                if (nextNewLine - offset > 1024 * 1024) throw new RangeError('Structural line exceeds scan budget');
                const startOffset = combinedStartOffset + offset;
                const block = blocks[blocks.length - 1];
                let dataStart = offset;
                while (dataStart < nextNewLine && isHorizontalWhitespace(combined[dataStart])) dataStart++;
                // Once the display prefix is captured, mesh rows only need line/byte positions and a count.
                if (currentBlockOpen && !opaqueActive && (block.flags.isNodeBlock || block.flags.isElementBlock) &&
                    (!currentSummaryAccumulator || currentSummaryAccumulator.isCaptureComplete?.()) &&
                    dataStart < nextNewLine && combined[dataStart] >= 0x30 && combined[dataStart] <= 0x39) {
                    options.onLineStart?.(lineIndex, startOffset);
                    block.dataLineCount++;
                    if (chunkHasParameters) meshHit(block, combined.subarray(offset, nextNewLine), lineIndex, startOffset, options, budget);
                    formatScanner?.acceptMeshFastRow(combined, offset, nextNewLine, lineIndex, chunkHasTab, chunkHasParameters);
                } else {
                    processLine(combined.subarray(offset, nextNewLine), startOffset, lineIndex);
                }
                offset = nextNewLine + 1;
                lineIndex++;
                linesProcessed++;
                lineStartOffset = combinedStartOffset + offset;
                if (yieldInterval > 0 && linesProcessed % yieldInterval === 0) {
                    await new Promise(r => setImmediate(r));
                    throwIfCancellationRequested(options.cancellationToken);
                }
            }

            remainder = combined.subarray(offset);
            if (remainder.length > 1024 * 1024) throw new RangeError('Structural line exceeds scan budget');
            absoluteOffset += chunk.length;
            options.onScanProgress?.(lineStartOffset, lineIndex);
            await options.onYield?.();
        }

        if (remainder.length > 0) {
            processLine(remainder, lineStartOffset, lineIndex);
        }
    } finally {
        stream.destroy();
    }

    if (currentBlockOpen && blocks.length > 0) {
        const last = blocks[blocks.length - 1];
        last.endOffset = stat.size;
        last.endLine = remainder.length > 0 ? lineIndex : Math.max(last.startLine, lineIndex - 1);
    }
    finishCurrentSummary();
    if (currentBlockOpen && blocks.length) options.onBlock?.(blocks[blocks.length - 1], true);
    options.onScanProgress?.(stat.size, lineIndex + (remainder.length > 0 ? 1 : 0));
    await options.onYield?.();
    throwIfCancellationRequested(options.cancellationToken);

    return blocks;
}

module.exports = {
    extractKeywordFromLine,
    scanKeywordSkeletonFromFile,
};

export {};
