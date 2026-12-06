'use strict';

import * as fs from 'node:fs';
const { throwIfCancellationRequested } = require('./scannerContracts');

export type LargeFileLineMap = {
    stride: 4096;
    offsets: number[];
    lineCount: number;
    baseLine?: number;
    complete?: boolean;
};

export type LargeFileSignature = { size: number; mtimeMs: number };
export type LargeFileWindowLine = {
    lineNumber: number;
    text: string;
    truncated: boolean;
};

export const LARGE_FILE_THRESHOLD_BYTES = 50 * 1024 * 1024;
export const LARGE_FILE_WINDOW_LINES = 240;
export const LARGE_FILE_WINDOW_MAX_BYTES = 2 * 1024 * 1024;
export const LARGE_FILE_LINE_MAX_BYTES = 64 * 1024;

type CancellationToken = { isCancellationRequested?: boolean };

function sameSignature(left: LargeFileSignature, right: LargeFileSignature): boolean {
    return left.size === right.size && left.mtimeMs === right.mtimeMs;
}

async function signature(filePath: string): Promise<LargeFileSignature> {
    const value = await fs.promises.stat(filePath);
    return { size: value.size, mtimeMs: value.mtimeMs };
}

export async function scanPhysicalLines(
    filePath: string,
    startOffset: number,
    startLine: number,
    accept: (line: Buffer, lineNumber: number, truncated: boolean, nextOffset: number, terminated: boolean) => boolean | Promise<boolean>,
    options: { cancellationToken?: CancellationToken; maxLineBytes: number; numericNeedle?: Buffer; isCurrent?: () => boolean; endOffset?: number },
): Promise<void> {
    const stream = fs.createReadStream(filePath, {
        start: Math.max(0, startOffset),
        ...(options.endOffset === undefined ? {} : { end: options.endOffset - 1 }),
        highWaterMark: 128 * 1024,
    });
    let parts: Buffer[] = [];
    let partBytes = 0;
    let lineTruncated = false;
    let lineNumber = startLine;
    let stopped = false;
    let chunkOffset = startOffset;

    const append = (value: Buffer) => {
        if (value.length === 0) return;
        const remaining = Math.max(0, options.maxLineBytes - partBytes);
        if (remaining > 0) {
            const slice = value.subarray(0, remaining);
            parts.push(slice);
            partBytes += slice.length;
        }
        if (value.length > remaining) lineTruncated = true;
    };
    const finishLine = async (nextOffset: number, terminated: boolean) => {
        let line = partBytes === 0 ? Buffer.alloc(0) : Buffer.concat(parts, partBytes);
        if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
        if (lineNumber === 0 && line.length >= 3 &&
            line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf) {
            line = line.subarray(3);
        }
        const keepGoing = await accept(line, lineNumber, lineTruncated, nextOffset, terminated);
        lineNumber++;
        parts = [];
        partBytes = 0;
        lineTruncated = false;
        if (!keepGoing) {
            stopped = true;
            stream.destroy();
        }
    };

    try {
        for await (const rawChunk of stream) {
            throwIfCancellationRequested(options.cancellationToken);
            if (options.isCurrent && !options.isCurrent()) {
                stream.destroy();
                break;
            }
            const chunk = rawChunk as Buffer;
            let cursor = 0;
            // Preserve boundary lines: a literal can span two input chunks.
            const skipInterior = options.numericNeedle && !chunk.includes(options.numericNeedle);
            while (!stopped) {
                const newline = chunk.indexOf(0x0a, cursor);
                if (newline < 0) {
                    append(chunk.subarray(cursor));
                    break;
                }
                if (skipInterior && cursor > 0) {
                    lineNumber++;
                    cursor = newline + 1;
                    continue;
                }
                append(chunk.subarray(cursor, newline));
                await finishLine(chunkOffset + newline + 1, true);
                cursor = newline + 1;
            }
            chunkOffset += chunk.length;
            if (stopped) break;
        }
        if (!stopped && (partBytes > 0 || lineTruncated)) await finishLine(chunkOffset, false);
    } finally {
        stream.destroy();
    }
}

export async function readLargeFileWindow(
    filePath: string,
    lineMap: LargeFileLineMap | null,
    anchorLine: number,
    options: {
        expectedSignature?: LargeFileSignature;
        previewHead?: boolean;
        cancellationToken?: CancellationToken;
        maxLines?: number;
        maxBytes?: number;
        cursor?: { line: number; offset: number };
        isCurrent?: () => boolean;
    } = {},
): Promise<{
    anchorLine: number;
    lines: LargeFileWindowLine[];
    lineCount?: number;
    signature: LargeFileSignature;
    stale: boolean;
    firstCursor?: { line: number; offset: number };
    partialPreview?: boolean;
    cursor?: { line: number; offset: number };
}> {
    throwIfCancellationRequested(options.cancellationToken);
    const before = await signature(filePath);
    if (options.expectedSignature && !sameSignature(before, options.expectedSignature)) {
        return { anchorLine, lines: [], lineCount: lineMap?.lineCount, signature: before, stale: true };
    }
    const knownCount = lineMap?.complete !== false && Number.isSafeInteger(lineMap?.lineCount) ? Number(lineMap!.lineCount) : undefined;
    const requested = Math.max(0, Math.floor(Number(anchorLine) || 0));
    const targetLine = knownCount === undefined
        ? requested
        : Math.min(requested, Math.max(0, knownCount - 1));
    const checkpoint = lineMap
        ? Math.min(Math.max(0, Math.floor((targetLine - (lineMap.baseLine || 0)) / lineMap.stride)), Math.max(0, lineMap.offsets.length - 1))
        : 0;
    let startOffset = lineMap?.offsets[checkpoint] || 0;
    let startLine = lineMap ? (lineMap.baseLine || 0) + checkpoint * lineMap.stride : 0;
    if (options.cursor && options.cursor.line > startLine && options.cursor.line <= targetLine) {
        startLine = options.cursor.line; startOffset = options.cursor.offset;
    }
    let cursor = { line: startLine, offset: startOffset };
    let firstCursor: typeof cursor | undefined;
    const lines: LargeFileWindowLine[] = [];
    const maxLines = Math.max(1, Math.min(300, options.maxLines || LARGE_FILE_WINDOW_LINES));
    const maxBytes = Math.max(1, Math.min(LARGE_FILE_WINDOW_MAX_BYTES,
        options.maxBytes || LARGE_FILE_WINDOW_MAX_BYTES));
    let decodedBytes = 0;
    const previewEnd = options.previewHead && targetLine === 0 && before.size > 128 * 1024 ? 128 * 1024 : undefined;
    let partialPreview = false;

    await scanPhysicalLines(filePath, startOffset, startLine, (buffer, lineNumber, truncated, nextOffset, terminated) => {
        if (lineNumber < targetLine) { cursor = { line: lineNumber + 1, offset: nextOffset }; return true; }
        if (previewEnd !== undefined && nextOffset === previewEnd) {
            partialPreview = true;
            if (!terminated) {
                if (!lines.length) {
                    firstCursor = cursor;
                    lines.push({ lineNumber, text: buffer.toString('utf8'), truncated: true });
                }
                return false;
            }
        }
        if (lines.length >= maxLines) return false;
        const nextBytes = buffer.length;
        if (lines.length > 0 && decodedBytes + nextBytes > maxBytes) return false;
        firstCursor ??= cursor;
        lines.push({ lineNumber, text: buffer.toString('utf8'), truncated });
        cursor = { line: lineNumber + 1, offset: nextOffset };
        decodedBytes += nextBytes;
        return lines.length < maxLines && decodedBytes < maxBytes;
    }, {
        cancellationToken: options.cancellationToken,
        maxLineBytes: LARGE_FILE_LINE_MAX_BYTES,
        endOffset: previewEnd,
        isCurrent: options.isCurrent,
    });

    throwIfCancellationRequested(options.cancellationToken);
    const after = await signature(filePath);
    return {
        anchorLine: targetLine,
        lines,
        lineCount: knownCount ?? (cursor.offset === before.size ? cursor.line : undefined),
        cursor: partialPreview && cursor.line === startLine ? undefined : cursor,
        firstCursor,
        partialPreview,
        signature: after,
        stale: !sameSignature(before, after),
    };
}

export async function searchLargeFileLiteral(
    filePath: string,
    query: string,
    options: {
        expectedSignature?: LargeFileSignature;
        cancellationToken?: CancellationToken;
        limit?: number;
        isCurrent?: () => boolean;
    } = {},
): Promise<{
    matches: Array<{ lineNumber: number; preview: string }>;
    truncated: boolean;
    signature: LargeFileSignature;
    stale: boolean;
}> {
    const needle = String(query || '').toLocaleLowerCase();
    if (!needle) throw new TypeError('search query must not be empty');
    const before = await signature(filePath);
    if (options.expectedSignature && !sameSignature(before, options.expectedSignature)) {
        return { matches: [], truncated: false, signature: before, stale: true };
    }
    const limit = Math.max(1, Math.min(500, options.limit || 500));
    const matches: Array<{ lineNumber: number; preview: string }> = [];
    let truncated = false;
    await scanPhysicalLines(filePath, 0, 0, (buffer, lineNumber) => {
        if (options.isCurrent && !options.isCurrent()) return false;
        const text = buffer.toString('utf8');
        if (!text.toLocaleLowerCase().includes(needle)) return true;
        if (matches.length >= limit) {
            truncated = true;
            return false;
        }
        matches.push({ lineNumber, preview: text.slice(0, 240) });
        return true;
    }, {
        cancellationToken: options.cancellationToken,
        maxLineBytes: LARGE_FILE_WINDOW_MAX_BYTES,
        numericNeedle: /^[0-9]+$/.test(needle) ? Buffer.from(needle) : undefined,
        isCurrent: options.isCurrent,
    });
    const after = await signature(filePath);
    return { matches, truncated, signature: after, stale: !sameSignature(before, after) };
}

export const __test = { sameSignature };
