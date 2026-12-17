import {
    isKeywordLineText, normalizeOptionName,
} from '../workspace';
import {
    isStrictManagedCommentForCard, keywordOptionCardCount, postKeywordOptions, titleKeywordOptions,
} from '../hover/keywordHelp';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');

function findKeywordBlockEnd(document, keywordLine) {
    for (let index = keywordLine + 1; index < document.lineCount; index++) {
        if (isKeywordLineText(document.lineAt(index).text)) return index;
    }
    return document.lineCount;
}

function collectKeywordDataLines(document, keywordLine, blockEnd) {
    const lines = [];
    for (let index = keywordLine + 1; index < blockEnd; index++) {
        const text = document.lineAt(index).text;
        if (text.trimStart().startsWith('$')) continue;
        lines.push({ line: index, text });
    }
    return lines;
}

function buildKeywordLineWithTitleOptions(originalLine, canonicalName, selectedTitleNames) {
    const match = String(originalLine || '').match(/^(\s*)\*([A-Za-z0-9_+\-]+)(.*)$/);
    const suffix = selectedTitleNames.length ? `_${selectedTitleNames.join('_')}` : '';
    if (!match) return `*${canonicalName}${suffix}`;
    return `${match[1]}*${canonicalName}${suffix}${match[3] || ''}`;
}

function lineWholeRange(document, lineNum) {
    const lineText = document.lineAt(lineNum).text;
    return new vscode.Range(lineNum, 0, lineNum, lineText.length);
}

function insertLinesAt(editBuilder, document, lineNum, lines) {
    if (!lines || lines.length === 0) return;
    if (lineNum >= document.lineCount) {
        const lastLine = Math.max(0, document.lineCount - 1);
        const lastText = document.lineAt(lastLine).text;
        editBuilder.insert(new vscode.Position(lastLine, lastText.length), '\n' + lines.join('\n'));
        return;
    }
    editBuilder.insert(new vscode.Position(lineNum, 0), lines.join('\n') + '\n');
}

function removeLineRange(editBuilder, document, startLine, count) {
    if (count <= 0) return;
    const endLine = Math.min(document.lineCount, startLine + count);
    if (endLine < document.lineCount) {
        editBuilder.replace(new vscode.Range(startLine, 0, endLine, 0), '');
    } else if (startLine > 0) {
        const previousText = document.lineAt(startLine - 1).text;
        const lastText = document.lineAt(endLine - 1).text;
        editBuilder.replace(new vscode.Range(startLine - 1, previousText.length, endLine - 1, lastText.length), '');
    } else {
        const lastLine = document.lineAt(endLine - 1).text;
        editBuilder.replace(new vscode.Range(startLine, 0, endLine - 1, lastLine.length), '');
    }
}

function addLineDeletionRange(ranges, startLine, count) {
    if (count <= 0) return;
    ranges.push({
        startLine,
        endLine: startLine + count,
    });
}

function mergeLineDeletionRanges(ranges) {
    if (!ranges.length) return [];
    const sorted = ranges
        .map(range => ({ startLine: range.startLine, endLine: range.endLine }))
        .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    const merged = [sorted[0]];
    for (const range of sorted.slice(1)) {
        const last = merged[merged.length - 1];
        if (range.startLine <= last.endLine) {
            last.endLine = Math.max(last.endLine, range.endLine);
        } else {
            merged.push(range);
        }
    }
    return merged;
}

function removeLineDeletionRanges(editBuilder, document, ranges) {
    for (const range of mergeLineDeletionRanges(ranges)) {
        removeLineRange(editBuilder, document, range.startLine, range.endLine - range.startLine);
    }
}

function addManagedDataLineDeletionRange(ranges, document, keywordLine, dataLine, card) {
    if (!dataLine) return;
    let startLine = dataLine.line;
    if (card && startLine - 1 > keywordLine && isStrictManagedCommentForCard(document.lineAt(startLine - 1).text, card)) {
        startLine -= 1;
    }
    addLineDeletionRange(ranges, startLine, dataLine.line - startLine + 1);
}

function insertionLineForDataIndex(document, keywordLine, dataLines, dataIndex, fallbackLine) {
    const dataLine = dataLines[dataIndex];
    if (!dataLine) return fallbackLine;
    const previousLine = dataLine.line - 1;
    if (previousLine > keywordLine && document.lineAt(previousLine).text.trimStart().startsWith('$#')) {
        return previousLine;
    }
    return dataLine.line;
}

async function confirmRemoveNonEmptyOptionLines(lines) {
    const hasNonEmpty = lines.some(line => String(line.text || '').trim().length > 0);
    if (!hasNonEmpty) return true;
    const choice = await vscode.window.showWarningMessage(
        i18n.get('removeNonEmptyOptionLinesWarning'),
        { modal: true },
        i18n.get('removeLines')
    );
    return choice === i18n.get('removeLines');
}

function inferCurrentPostOptionCount(entry, activeTitleNames, dataLineCount) {
    const activeTitleOptions = titleKeywordOptions(entry)
        .filter(option => activeTitleNames.includes(normalizeOptionName(option.n)));
    const requiredLineCount = keywordOptionCardCount(activeTitleOptions) + (entry.c || []).length;
    let remaining = Math.max(0, dataLineCount - requiredLineCount);
    let count = 0;
    for (const option of postKeywordOptions(entry)) {
        const optionLineCount = (option.c || []).length;
        if (remaining < optionLineCount) break;
        remaining -= optionLineCount;
        count++;
    }
    return count;
}

export {
    addLineDeletionRange, addManagedDataLineDeletionRange, buildKeywordLineWithTitleOptions,
    collectKeywordDataLines, confirmRemoveNonEmptyOptionLines, findKeywordBlockEnd,
    inferCurrentPostOptionCount, insertLinesAt, insertionLineForDataIndex, lineWholeRange,
    removeLineDeletionRanges,
};
