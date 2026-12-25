const vscode = require('vscode');

import { createCommentFolds, documentFolds } from '../services/commentFolds';

export function createDocumentOutlineProviders({ getReadyKeywordBlocksForDocument, shouldSkipAutomaticDocumentScan, parseKeywordBlocksFromDocument }) {
    /**
     * Folding range provider to collapse individual keyword blocks (*KEYWORD) in LS-DYNA decks.
     * @implements {vscode.FoldingRangeProvider}
     */
    class LsDynaFoldingProvider {
        /**
         * Resolves folding ranges for *KEYWORD blocks.
         *
         * @param {import('vscode').TextDocument} document - Target document.
         * @returns {import('vscode').FoldingRange[]} Folding ranges.
         */
        provideFoldingRanges(document, context?) {
            const indexed = getReadyKeywordBlocksForDocument(document);
            const automatic = !shouldSkipAutomaticDocumentScan(document);
            if (!indexed && !automatic) return [];
            const comments = createCommentFolds();
            const blocks = indexed || parseKeywordBlocksFromDocument(document, comments.accept);
            if (indexed && automatic) {
                for (let i = 0; i < document.lineCount; i++) comments.accept(document.lineAt(i).text, i);
            }
            const ranges = [];
            for (const block of blocks) {
                if (block.endLine > block.startLine) ranges.push(new vscode.FoldingRange(block.startLine, block.endLine,
                    block.opaqueKind ? vscode.FoldingRangeKind.Comment : undefined));
            }
            // Reserve the editor's range budget for keyword navigation first.
            const spans = comments.finish(blocks);
            const complete = automatic && ranges.length + spans.length <= (context?.rangeLimit ?? Infinity);
            for (const span of spans) {
                if (ranges.length >= context?.rangeLimit) break;
                ranges.push(new vscode.FoldingRange(span.startLine, span.endLine, vscode.FoldingRangeKind.Comment));
            }
            ranges.sort((a, b) => a.start - b.start);
            if (complete) documentFolds.set(document, { version: document.version, ranges });
            else documentFolds.delete(document);
            return ranges;
        }
    }

    /**
     * Document symbol provider to list all *KEYWORD blocks in the outline views.
     * @implements {vscode.DocumentSymbolProvider}
     */
    class LsdynaKeywordSymbolProvider {
        /**
         * Collects *KEYWORD occurrences as DocumentSymbol objects.
         *
         * @param {import('vscode').TextDocument} document - Target document.
         * @returns {import('vscode').DocumentSymbol[]} Document symbols.
         */
        provideDocumentSymbols(document) {
            const indexedBlocks = getReadyKeywordBlocksForDocument(document);
            if (indexedBlocks) {
                return indexedBlocks.map(block => {
                    const startLine = Math.max(0, Math.min(block.startLine, document.lineCount - 1));
                    const endLine = Math.max(startLine, Math.min(typeof block.endLine === 'number' ? block.endLine : startLine, document.lineCount - 1));
                    const startChar = block.keywordStartChar || 0;
                    const keyword = block.rawKeyword || block.keyword || '';
                    const selectionRange = new vscode.Range(startLine, startChar, startLine, startChar + keyword.length);
                    const fullRange = endLine > startLine
                        ? new vscode.Range(startLine, 0, endLine, 1_000_000)
                        : selectionRange;
                    const detail = typeof block.displayIdentity === 'string' ? block.displayIdentity : '';
                    return new vscode.DocumentSymbol(keyword, detail, vscode.SymbolKind.Property, fullRange, selectionRange);
                });
            }

            if (shouldSkipAutomaticDocumentScan(document)) return [];

            return parseKeywordBlocksFromDocument(document).map(block => {
                const startLine = Math.max(0, Math.min(block.startLine, document.lineCount - 1));
                const endLine = Math.max(startLine, Math.min(typeof block.endLine === 'number' ? block.endLine : startLine, document.lineCount - 1));
                const headerRange = document.lineAt(startLine).range;
                const fullRange = endLine > startLine
                    ? new vscode.Range(startLine, 0, endLine, document.lineAt(endLine).text.length)
                    : headerRange;
                const detail = typeof block.displayIdentity === 'string' ? block.displayIdentity : '';
                return new vscode.DocumentSymbol(block.rawKeyword || block.keyword, detail, vscode.SymbolKind.Property, fullRange, headerRange);
            });
        }
    }
    return { LsDynaFoldingProvider, LsdynaKeywordSymbolProvider };
}
