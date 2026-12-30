import { globalInputFormatFromKeywordLine, type KeywordInputFormatMode as Mode } from '../parser/inputFormat';
import { createByteFormatScanner } from './lightweightFormatScanner';

/** Propagate each distinct inherited format once, including late paths to a shared child. */
export function projectInputModes(snapshot: any) {
    const modes = new Map<string, Set<Mode>>();
    const children = new Map<string, any[]>();
    for (const edge of snapshot.graph.includeOccurrences) {
        if (edge.missing || edge.cycle) continue;
        if (!children.has(edge.fromFile)) children.set(edge.fromFile, []);
        children.get(edge.fromFile).push(edge);
    }
    const pending: [string, Mode][] = [[snapshot.rootFile, 'standard']];
    for (const [file, inherited] of pending) {
        if (modes.get(file)?.has(inherited)) continue;
        if (!modes.has(file)) modes.set(file, new Set());
        modes.get(file).add(inherited);
        const headers = snapshot.fileIndexes.get(file)?.nativeReadEvents?.filter(e => e.kind === 'input-format') || [];
        for (const edge of children.get(file) || []) {
            let mode = inherited;
            for (const header of headers) {
                if (header.startLine >= edge.lineIndex) break;
                mode = globalInputFormatFromKeywordLine(header.rawKeyword, mode);
            }
            pending.push([edge.filePath, edge.inputFormatOverride || mode]);
        }
    }
    return modes;
}

/** Contextual results stay on the snapshot. The reusable file index remains root-independent. */
export async function applyProjectFormats(snapshot: any, options: any, scanLive: any) {
    if (options.includeGraphOnly) return;
    const modes = projectInputModes(snapshot);
    for (const [file, index] of snapshot.fileIndexes) {
        const inherited = [...(modes.get(file) || ['standard' as Mode])];
        const live = Number.isInteger(index.documentVersion);
        if (!live && inherited.length === 1 && inherited[0] === 'standard' && !index.formatModes) continue;
        const formatScanner = createByteFormatScanner({ modes: inherited });
        if (live) {
            if (!scanLive || !await scanLive(file, index, formatScanner, options.cancellationToken)) continue;
        } else {
            await require('../scanner/keywordSkeletonScanner').scanKeywordSkeletonFromFile(file, {
                formatScanner, cancellationToken: options.cancellationToken,
            });
        }
        const { issues, omittedCount } = formatScanner.finish();
        const contextual = { ...index, formatModes: inherited, formatIssues: issues, formatIssuesOmitted: omittedCount };
        snapshot.fileIndexes.set(file, contextual);
        options.onFormatFile?.({ filePath: file, fileIndex: contextual, effectivePaths: snapshot.effectiveSearchPathsByFile.get(file) });
    }
}
