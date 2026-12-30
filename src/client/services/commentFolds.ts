import { createPgpScan } from '../../core/parser/pgp';

// Reuse the provider's exact starts for native one-level commands.
export const documentFolds = new WeakMap();

type Span = { startLine: number; endLine: number };

// A $# prefix inside a run can be wrapped metadata. Only the line immediately
// above data can label its columns. Keep the check independent of the catalog.
function looksLikeHeader(text: string | Buffer) {
    return /^\s*\$#\s*[a-z_][\w./()+,% \t-]*$/i.test(text.toString().trimEnd());
}

export function createCommentFolds() {
    const ranges: Span[] = [];
    let start = -1, last = -1, line = 0, begin = -1;
    let header: string | Buffer | undefined;
    function flush(beforeData: boolean) {
        if (start < 0) return;
        const end = beforeData && header && looksLikeHeader(header) ? last - 1 : last;
        if (end > start) ranges.push({ startLine: start, endLine: end });
        start = -1;
        header = undefined;
    }
    const encrypted = createPgpScan(opening => {
        if (opening) { flush(false); begin = line; }
        else ranges.push({ startLine: begin, endLine: line });
    });
    function accept(text: string | Buffer, lineNumber: number) {
        line = lineNumber;
        // The disk scanner skips numeric mesh rows.
        if (start >= 0 && line !== last + 1) flush(true);
        if (encrypted(text)) return;
        if (typeof text === 'string') {
            const value = text.trimStart();
            if (!value.startsWith('$')) return flush(!!value && !value.startsWith('*'));
            header = value[1] === '#' ? value : undefined;
        } else {
            let i = 0;
            if (!line && text[0] === 239 && text[1] === 187 && text[2] === 191) i = 3;
            while (text[i] === 32 || text[i] === 9) i++;
            if (text[i] !== 36) return flush(i < text.length && text[i] !== 13 && text[i] !== 42);
            header = text[i + 1] === 35 ? text : undefined;
        }
        if (start < 0) start = line;
        last = line;
    }
    function finish(blocks, lineCount = last + 1) {
        flush(last + 1 < lineCount);
        // *COMMENT owns its entire body, including any $ lines.
        let i = 0;
        return ranges.filter(span => {
            while (i < blocks.length && blocks[i].endLine < span.startLine) i++;
            return !blocks[i]?.opaqueKind || blocks[i].startLine > span.startLine;
        });
    }
    return { accept, finish };
}
