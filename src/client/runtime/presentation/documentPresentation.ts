import { readyLocation } from './fieldEvidence';
import {
    LARGE_DOCUMENT_LINE_THRESHOLD, createDocumentReadGuard, documentPresentationCache, entityBudget,
    getFileIndexForDocument, includeDirectiveCache,
} from '../workspace';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
const {
    collectBlocksFromLineReader,
    collectBlocksFromLineReaderAsync,
} = require('../../../core/parser/blockScanner');
const includeScanner = require('../../../core/parser/includeScanner');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const vscode = require('vscode');
const { EntityQueryCache } = require('../../../core/references/entityQueryCache');
const {
    isColumnZeroKeywordBoundary,
    classifyInlineCommentedKeyword,
    resolveOpaqueLocationFromBlocks,
    resolveOpaqueLocationBounded,
} = require('../../../core/parser/opaqueCommentRange');

function presentationBlockAtLine(blocks, line) {
    let low = 0, high = blocks.length - 1;
    while (low <= high) {
        const mid = (low + high) >>> 1, block = blocks[mid];
        if (line < block.startLine) high = mid - 1;
        else if (line > block.endLine) low = mid + 1;
        else return block;
    }
    return null;
}

function prepareDocumentPresentation(document) {
    if (!document || document.isClosed || shouldSkipAutomaticDocumentScan(document)) return Promise.resolve(null);
    const previous = documentPresentationCache.get(document);
    if (previous && previous.version === document.version) return previous.pending;
    const state: any = { version: document.version, lineCount: document.lineCount, ready: false };
    documentPresentationCache.set(document, state);
    const current = () => !document.isClosed && document.version === state.version &&
        documentPresentationCache.get(document) === state;
    state.pending = (async () => {
        const readyIndex = readyCardEditBlockIndex(document);
        const blocks = readyIndex?.blocks ||
            await collectBlocksFromLineReaderAsync(document.lineCount, line => document.lineAt(line).text,
                { shouldCancel: () => !current() });
        if (!blocks || !current()) return null;
        const includes = await includeScanner.collectIncludeDirectivesFromDocumentBlocks(document, blocks, () => !current());
        if (!includes || !current()) return null;
        const ranges = [];
        let started = performance.now();
        for (const block of blocks) {
            const info = classifyKeywordLine(document.lineAt(block.startLine).text);
            ranges.push(new vscode.Range(block.startLine, info.indent || 0,
                block.startLine, (info.indent || 0) + (info.rawKeyword?.length || 0)));
            if (performance.now() - started >= 8) {
                await new Promise(resolve => setImmediate(resolve));
                if (!current()) return null;
                started = performance.now();
            }
        }
        if (!current()) return null;
        state.blocks = blocks;
        state.ranges = ranges;
        state.ready = true;
        includeDirectiveCache.set(document, { version: state.version, value: includes });
        return state;
    })().catch(error => {
        if (documentPresentationCache.get(document) === state) documentPresentationCache.delete(document);
        throw error;
    });
    return state.pending;
}

/**
 * Guard check to skip automatic parsing/diagnostics for very large files.
 *
 * @param {import('vscode').TextDocument} document - Document to inspect.
 * @returns {boolean} True if size exceeds line threshold.
 */
function shouldSkipAutomaticDocumentScan(document) {
    if (!document) return false;
    if (getLsdynaConfigurationValue('largeFile.enableRendering', true, document.uri)) {
        return false;
    }
    return document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD;
}

const keywordStructureState = {
    cardEditKeywordIndexProviderRef: null,
};

function readyCardEditBlockIndex(document, provider = keywordStructureState.cardEditKeywordIndexProviderRef) {
    if (!provider || typeof provider.getDocumentBlockIndexIfReady !== 'function') return null;
    try {
        return provider.getDocumentBlockIndexIfReady(document);
    } catch (_error) {
        return null;
    }
}

const liveEntityIndexCache = new EntityQueryCache(entityBudget.liveBytes);

function getReadyKeywordBlocksForDocument(document, { allowDiskSnapshot = true } = {}) {
    const fileIndex = getFileIndexForDocument(document);
    if (!fileIndex || !Array.isArray(fileIndex.keywordBlocks)) return null;
    if (Number.isInteger(fileIndex.documentVersion)) {
        return fileIndex.documentVersion === document.version ? fileIndex.keywordBlocks : null;
    }
    if (!allowDiskSnapshot || document.isDirty === true) return null;
    return fileIndex.keywordBlocks;
}

function getOpaqueCommentLocation(document, position, options: any = {}) {
    const line = Number(position?.line);
    const character = Number(position?.character);
    if (!document || !Number.isInteger(line) || line < 0 || line >= document.lineCount
        || !Number.isInteger(character) || character < 0) {
        return { state: 'unknown', reason: 'invalid-position' };
    }
    if (!options.readLine && !options.budget && readyLocation(document, line)) return { state: 'active' };
    const blocks = getReadyKeywordBlocksForDocument(document, {
        allowDiskSnapshot: options.requireLiveSnapshot !== true,
    });
    const readLine = typeof options.readLine === 'function'
        ? options.readLine
        : index => document.lineAt(index).text;
    if (blocks) return resolveOpaqueLocationFromBlocks(blocks, line, character, readLine);
    return resolveOpaqueLocationBounded(
        readLine,
        line,
        character,
        options.budget,
    );
}

function isActiveLsdynaSemanticLocation(document, position, options: any = {}) {
    return getOpaqueCommentLocation(document, position, options).state === 'active';
}

function decorateDocumentKeywordBlocks(document, blocks) {
    return blocks.map(block => {
        const text = document.lineAt(block.startLine).text;
        const classification = classifyKeywordLine(text);
        return {
            ...block,
            filePath: document.uri.fsPath,
            keyword: `*${block.keyword}`,
            rawKeyword: classification.rawKeyword || text.trim(),
            keywordStartChar: classification.indent || 0,
            startOffset: 0,
            endOffset: 0,
        };
    });
}

async function parseKeywordBlocksFromDocumentAsync(document, cancellationToken = null) {
    const isCurrent = createDocumentReadGuard(document, cancellationToken);
    const blocks = await collectBlocksFromLineReaderAsync(
        document.lineCount,
        line => document.lineAt(line).text,
        {
            cancellationToken,
            shouldCancel: () => !isCurrent() === true,
        },
    );
    return blocks && isCurrent() ? decorateDocumentKeywordBlocks(document, blocks) : null;
}

function parseKeywordBlocksFromDocument(document, observeLine?) {
    return decorateDocumentKeywordBlocks(document, collectBlocksFromLineReader(
        document.lineCount,
        line => {
            const text = document.lineAt(line).text;
            observeLine?.(text, line);
            return text;
        },
    ));
}

export {
    getOpaqueCommentLocation, getReadyKeywordBlocksForDocument, isActiveLsdynaSemanticLocation,
    keywordStructureState, liveEntityIndexCache, parseKeywordBlocksFromDocument,
    parseKeywordBlocksFromDocumentAsync, prepareDocumentPresentation, presentationBlockAtLine,
    readyCardEditBlockIndex, shouldSkipAutomaticDocumentScan,
};
