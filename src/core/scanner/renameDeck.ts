import { TextDecoder } from 'node:util';
import type { Deck } from '../parser/parameterRename';
const { scanKeywordSkeletonFromFile } = require('./keywordSkeletonScanner');

// Never materialize a whole mesh as one JS string. Only numeric mesh rows without
// parameter syntax can be omitted. Keep all directives, definitions and collision candidates.
export async function readRenameDeck(file: string, token?: { isCancellationRequested: boolean }): Promise<Deck> {
    const lines: string[] = [], retained: number[] = [], ordinals = new Map<number, number>();
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let bytes = 0;
    await scanKeywordSkeletonFromFile(file, {
        cancellationToken: token, yieldInterval: 32768,
        onParameterLine(line: number, data: Buffer, ordinal?: number) {
            bytes += data.length + 64;
            if (bytes > 128 * 1024 * 1024) throw new RangeError('Parameter context exceeds memory budget');
            lines[line] = decoder.decode(data).replace(/\r$/, '');
            retained.push(line);
            if (ordinal !== undefined) ordinals.set(line, ordinal);
        },
    });
    return { file, lines, retained, ordinals };
}
