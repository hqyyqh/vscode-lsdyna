import { pgpMarker } from '../../core/parser/pgp';
import { classifyOpaqueCommentDirective } from '../../core/parser/opaqueCommentRange';
import { classifyKeywordLine } from '../../core/parser/keywordLine';

export function countInsertedLineBreaks(text) {
    const matches = String(text || '').match(/\r\n|\r|\n/g);
    return matches ? matches.length : 0;
}

function needsFullScan(document, keywordBlocks, changes) {
    // Recomputing ends from adjacent headers would absorb encrypted gaps into the preceding card.
    const previousLineCount = document.lineCount - changes.reduce((total, change) => total + change.lineDelta, 0);
    if (keywordBlocks.some((block, i) => block.endLine + 1 < (keywordBlocks[i + 1]?.startLine ?? previousLineCount))) return true;
    const opaqueBlocks = keywordBlocks.filter(block => !!block?.opaqueKind);
    if (opaqueBlocks.length > 0) {
        for (const change of changes) {
            const touchesOpaqueControl = opaqueBlocks.some(block =>
                block.startLine >= change.startLine && block.startLine <= change.endLine
            );
            const canChangePhysicalBoundaries = change.startCharacter === 0
                || change.startLine !== change.endLine
                || /\r|\n/.test(String(change.text || ''));
            if (touchesOpaqueControl || canChangePhysicalBoundaries) return true;
        }
    }

    // This mapper intentionally carries only existing metadata.  A newly created COMMENT
    // control must be rebuilt by the comment-aware scanner rather than published briefly as
    // an ordinary keyword block.
    let precedingInspectionDelta = 0;
    for (const change of changes) {
        const finalStartLine = change.startLine + precedingInspectionDelta;
        const finalEndLine = finalStartLine + change.insertedLineBreaks;
        for (
            let line = Math.max(0, finalStartLine);
            line <= Math.min(document.lineCount - 1, finalEndLine);
            line++
        ) {
            const text = document.lineAt(line).text;
            if (classifyOpaqueCommentDirective(text) || pgpMarker(text)) return true;
        }
        precedingInspectionDelta += change.lineDelta;
    }
    return false;
}

export function updateKeywordBlocksAfterDocumentChange(document, keywordBlocks, contentChanges) {
    if (!document || !Array.isArray(keywordBlocks) || !Array.isArray(contentChanges)) return null;
    if (contentChanges.length === 0) return keywordBlocks;

    const changes = contentChanges.map(change => {
        const range = change && change.range;
        const startLine = range?.start?.line;
        const startCharacter = range?.start?.character;
        const endLine = range?.end?.line;
        const endCharacter = range?.end?.character;
        if (
            !Number.isInteger(startLine) || startLine < 0 ||
            !Number.isInteger(startCharacter) || startCharacter < 0 ||
            !Number.isInteger(endLine) || endLine < startLine ||
            !Number.isInteger(endCharacter) || endCharacter < 0
        ) return null;
        const insertedLineBreaks = countInsertedLineBreaks(change.text);
        return {
            startLine,
            startCharacter,
            endLine,
            endCharacter,
            text: String(change.text || ''),
            insertedLineBreaks,
            lineDelta: insertedLineBreaks - (endLine - startLine),
        };
    });
    if (changes.some(change => !change)) return null;
    changes.sort((left, right) =>
        left.startLine - right.startLine || left.startCharacter - right.startCharacter
    );

    if (needsFullScan(document, keywordBlocks, changes)) return null;

    const retained = [];
    for (const block of keywordBlocks) {
        const oldStart = Number(block?.startLine);
        if (!Number.isInteger(oldStart) || oldStart < 0) continue;
        let mappedStart = oldStart;
        let touched = false;

        for (const change of changes) {
            if (oldStart < change.startLine) continue;

            // A multi-line range ending at column zero is end-exclusive: the
            // content of that physical line survives and only its line number
            // changes.  A zero-length insertion on the same line is different
            // and must be reclassified.
            const untouchedEndBoundary =
                change.startLine < change.endLine &&
                oldStart === change.endLine &&
                change.endCharacter === 0;
            if (oldStart > change.endLine || untouchedEndBoundary) {
                mappedStart += change.lineDelta;
                continue;
            }
            touched = true;
        }

        if (touched || mappedStart < 0 || mappedStart >= document.lineCount) continue;
        const classification = classifyKeywordLine(document.lineAt(mappedStart).text);
        if (!classification.isKeyword) continue;
        retained.push({ ...block, startLine: mappedStart });
    }

    // Content-change ranges are expressed in the pre-change document.  Map the
    // start of each changed span into the final document using deltas from
    // preceding edits, then inspect only the lines the replacement produced.
    let precedingLineDelta = 0;
    const rescanned = [];
    for (const change of changes) {
        const finalStartLine = change.startLine + precedingLineDelta;
        const finalEndLine = finalStartLine + change.insertedLineBreaks;
        for (
            let line = Math.max(0, finalStartLine);
            line <= Math.min(document.lineCount - 1, finalEndLine);
            line++
        ) {
            const text = document.lineAt(line).text;
            const classification = classifyKeywordLine(text);
            if (!classification.isKeyword) continue;
            rescanned.push({
                filePath: document.uri?.fsPath,
                keyword: classification.normalizedKeyword,
                rawKeyword: text.trim(),
                startLine: line,
                endLine: line,
                keywordStartChar: Math.max(0, text.search(/\S/)),
            });
        }
        precedingLineDelta += change.lineDelta;
    }

    const byStartLine = new Map();
    for (const block of retained) byStartLine.set(block.startLine, block);
    for (const block of rescanned) byStartLine.set(block.startLine, block);
    const blocks = [...byStartLine.values()].sort((left, right) => left.startLine - right.startLine);
    for (let index = 0; index < blocks.length; index++) {
        blocks[index].endLine = index + 1 < blocks.length
            ? blocks[index + 1].startLine - 1
            : document.lineCount - 1;
    }
    return blocks;
}
