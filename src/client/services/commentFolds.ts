import { createPgpScan } from '../../core/parser/pgp';

// Reuse the provider's exact starts for native one-level commands.
export const documentFolds = new WeakMap();

type Span = { startLine: number; endLine: number };

// The disk scanner skips numeric mesh rows. Only consecutive line numbers form a run.
export function createCommentFolds() {
    const ranges: Span[] = [];
    let start = -1, last = -2, line = 0, begin = -1;
    const encrypted = createPgpScan(opening => {
        if (opening) begin = line;
        else ranges.push({ startLine: begin, endLine: line });
    });
    function accept(text: string | Buffer, lineNumber: number) {
        line = lineNumber;
        if (encrypted(text)) return;
        if (typeof text === 'string') {
            if (!/^[ \t]*\$(?!#)/.test(text)) return;
        } else {
            let i = 0;
            if (!line && text[0] === 239 && text[1] === 187 && text[2] === 191) i = 3;
            while (text[i] === 32 || text[i] === 9) i++;
            if (text[i] !== 36 || text[i + 1] === 35) return;
        }
        if (line !== last + 1) start = line;
        else if (last === start) ranges.push({ startLine: start, endLine: line });
        else ranges[ranges.length - 1].endLine = line;
        last = line;
    }
    function finish(blocks) {
        // *COMMENT owns its entire body, including any $ lines.
        let i = 0;
        return ranges.filter(span => {
            while (i < blocks.length && blocks[i].endLine < span.startLine) i++;
            return !blocks[i]?.opaqueKind || blocks[i].startLine > span.startLine;
        });
    }
    return { accept, finish };
}
