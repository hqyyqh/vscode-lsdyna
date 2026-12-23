import { classifyParameterKeyword } from '../../../core/parser/parameterSyntax';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import { HEADER_SCAN_LINES, knownInputFormat, readyLocation } from '../presentation/fieldEvidence';
import {
    getCardInfoForDocumentLineWithSuggest,
} from './hoverActions';
import {
    fieldContextForLine, nativeParameterContextForDocument,
} from '../navigation/parameterContext';
import {
    getReadyKeywordBlocksForDocument, isActiveLsdynaSemanticLocation,
} from '../presentation/documentPresentation';
import {
    getFieldData, isKeywordLineText,
} from '../workspace';
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const keywordSchema = require('../../../core/keywordSchema');
const {
    keywordInputFormat,
    stripKeywordInputFormatMarker,
} = require('../../../core/parser/inputFormat');
const {
    SemanticEvidenceResolver,
} = require('../../../core/semantics/semanticEvidenceResolver');

function getCardInfoForDocumentLineWithSuggestAsync(document, lineNum, schema, options: any = {}) {
    return resolveWithCheckpoints(document, options,
        () => getCardInfoForDocumentLineWithSuggest(document, lineNum, schema, options));
}

export function resolveFieldContextAsync(document, lineNum, schema, options) {
    return resolveWithCheckpoints(document, options,
        () => fieldContextForLine(document, lineNum, schema, options));
}

// Warm the same version-bound evidence for direct F12, references and parameters.
export async function prepareNavigationField(document, position, cancellationToken?) {
    if (position.line < HEADER_SCAN_LINES || isKeywordLineText(document.lineAt(position.line).text)) return true;
    const location = readyLocation(document, position.line) ?? await resolveFieldLocation(document, position, cancellationToken);
    if (location.status !== 'resolved') return false;
    if (classifyParameterKeyword(location.keywordText)) return true;
    const result = await resolveFieldContextAsync(document, position.line, getFieldData(), { location, cancellationToken });
    return !document.isClosed && location.version === document.version && !cancellationToken?.isCancellationRequested &&
        result.status !== 'truncated';
}

async function resolveWithCheckpoints(document, options, read) {
    const version = document.version;
    let parameterRounds = 0;
    for (;;) {
        if (options.cancellationToken?.isCancellationRequested) return { cardInfo: null, reason: 'field-context-cancelled' };
        if (document.isClosed || document.version !== version) return { cardInfo: null, reason: 'field-context-version-changed' };
        const result = read();
        if (document.isClosed || document.version !== version) return { cardInfo: null, reason: 'field-context-version-changed' };
        if (result.reason !== 'field-context-checkpoint-pending') {
            const parameters = nativeParameterContextForDocument(document);
            const changed = parameterRounds < 64 && await parameters?.flush?.();
            if (parameters !== nativeParameterContextForDocument(document)) return { cardInfo: null, reason: 'field-context-version-changed' };
            if (changed) {
                parameterRounds++;
                continue;
            }
            if (document.isClosed || document.version !== version || options.cancellationToken?.isCancellationRequested)
                return { cardInfo: null, reason: 'field-context-version-changed' };
            return result;
        }
        await new Promise<void>(resolve => setImmediate(resolve));
    }
}

function findEnclosingKeywordLine(document, lineNum, options: any = {}) {
    if (!document || lineNum <= 0 || lineNum >= document.lineCount) return null;
    const ready = readyLocation(document, lineNum);
    if (ready && !options.indexedOnly) return ready.keywordLine;
    if (!isActiveLsdynaSemanticLocation(document, { line: lineNum, character: 0 })) return null;

    // Project scans already provide block starts. A live edit can only reuse the
    // indexed position when the keyword still exists there with the same name.
    const blocks = getReadyKeywordBlocksForDocument(document, { allowDiskSnapshot: false });
    if (Array.isArray(blocks) && blocks.length > 0) {
        let low = 0;
        let high = blocks.length - 1;
        let candidateBlock = null;
        while (low <= high) {
            const middle = (low + high) >> 1;
            const start = blocks[middle]?.startLine;
            if (!Number.isInteger(start)) break;
            if (start < lineNum) {
                candidateBlock = blocks[middle];
                low = middle + 1;
            } else {
                high = middle - 1;
            }
        }
        const candidate = candidateBlock?.startLine;
        if (Number.isInteger(candidate) && candidate >= 0 && candidate < document.lineCount) {
            if (Number.isInteger(candidateBlock?.endLine) && lineNum <= candidateBlock.endLine) {
                const current = classifyKeywordLine(document.lineAt(candidate).text);
                const expected = classifyKeywordLine(String(candidateBlock?.keyword || ''));
                if (
                    current.isKeyword &&
                    (!expected.isKeyword || current.normalizedKeyword === expected.normalizedKeyword)
                ) return candidate;
            }
        }
    }

    if (options.indexedOnly) return null;
    const minimumLine = Math.max(0, lineNum - 256);
    let kwLine = null;
    for (let i = lineNum - 1; i >= minimumLine; i--) {
        if (isKeywordLineText(document.lineAt(i).text)) { kwLine = i; break; }
    }
    return typeof kwLine === 'number' ? kwLine : null;
}

function getCardInfoForKnownKeywordLine(document, lineNum, keywordLine, schema, keywordText = null) {
    const context = fieldContextForLine(document, lineNum, schema, { keywordLine });
    return context.status === 'resolved'
        ? keywordSchema.resolveCardFromContext(context.context, schema).cardInfo || null : null;
}

function getCardInfoForLine(document, lineNum) {
    const text = document?.lineAt(lineNum)?.text || '';
    if (!isActiveLsdynaSemanticLocation(document, { line: lineNum, character: text.length })) return null;
    return getCardInfoForKnownKeywordLine(document, lineNum, null, getFieldData());
}

function documentGlobalInputFormat(document) {
    return document && knownInputFormat(document) || 'standard';
}

function keywordUsesNonStandardInputFormat(document, keywordText) {
    return keywordInputFormat(keywordText, documentGlobalInputFormat(document)) !== 'standard';
}

const semanticEvidenceResolver = new SemanticEvidenceResolver();

const KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES = 2 * 1024 * 1024;

const KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES = 64;

export {
    KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES, KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES,
    documentGlobalInputFormat, findEnclosingKeywordLine, getCardInfoForDocumentLineWithSuggestAsync,
    getCardInfoForLine, keywordUsesNonStandardInputFormat, semanticEvidenceResolver,
};
