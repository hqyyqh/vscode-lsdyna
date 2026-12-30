const { estimateMemorySize } = require('../core/cache/memorySize');

export const formatFields = (index: any) => ({
    ...(index?.formatModes ? { formatModes: index.formatModes } : {}),
    ...(index?.formatIssues?.length ? { formatIssues: index.formatIssues } : {}),
    ...(index?.formatIssuesOmitted ? { formatIssuesOmitted: index.formatIssuesOmitted } : {}),
});

export function projectFileSummary(event: any, maxBytes: number) {
    const { filePath, fileIndex } = event;
    const metadataBytes = estimateMemorySize({ parameterEvents: fileIndex.parameterEvents,
        nativeReadEvents: fileIndex.nativeReadEvents, largeFileLineMap: fileIndex.largeFileLineMap,
        includeEntries: fileIndex.includeEntries, pathEntries: fileIndex.pathEntries,
        searchPaths: fileIndex.searchPaths, formatIssues: fileIndex.formatIssues }, maxBytes * 4);
    return { row: { type: 'file', filePath, state: 'complete', effectivePaths: event.effectivePaths,
        pathDeclarations: fileIndex.pathEntries?.map(({searchPath, keywordLine, lineIndex, endLineIndex, startChar, endChar}) => ({searchPath, keywordLine, lineIndex, endLineIndex, startChar, endChar})),
        revision: fileIndex.sourceRevision, size: Number.isInteger(fileIndex.documentVersion) ? undefined : fileIndex.size, ...formatFields(fileIndex) }, metadataBytes };
}
