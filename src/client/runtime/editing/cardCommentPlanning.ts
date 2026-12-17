import { nativeParameterContextForDocument } from '../navigation/parameterContext';
import { CARD_COMMENT_REWRITE_MAX_DATA_LINES, CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument, boundedCardCommentRewriteEnd } from '../diagnostics/structureAnalysis';
import { createDocumentReadGuard, getFieldData, workspaceState } from '../workspace';
import { documentGlobalInputFormat } from '../hover/fieldContext';
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');
const { keywordInputFormat } = require('../../../core/parser/inputFormat');
const keywordSchema = require('../../../core/keywordSchema');
const { generateCommentLine, resolveCommentCard } = require('../../../core/completion/fieldComment');

const CARD_COMMENT_REWRITE_MAX_EDITS = 64;

const CARD_COMMENT_REWRITE_MAX_TEXT_BYTES = 16 * 1024;

function cardCommentLabelCase(text) {
    const letters = String(text || '').match(/[A-Za-z]/g) || [];
    let upper = 0;
    let lower = 0;
    for (const letter of letters) {
        if (letter === letter.toUpperCase()) upper++;
        if (letter === letter.toLowerCase()) lower++;
    }
    return upper > lower ? 'upper' : 'lower';
}

function mostCommonCardCommentValue(values, fallback) {
    const counts = new Map();
    for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
    let best = fallback;
    let bestCount = 0;
    for (const [value, count] of counts) {
        if (count > bestCount) {
            best = value;
            bestCount = count;
        }
    }
    return best;
}

function collectCardCommentBlock(document, keywordLine, options: any = {}): any {
    const unsupported = reason => ({ status: 'unsupported', reason, edits: [] });
    if (!document || !Number.isInteger(keywordLine) || keywordLine < 0 ||
        keywordLine >= document.lineCount) return unsupported('invalid-keyword-line');
    if (options.expectedDocumentVersion !== undefined &&
        document.version !== options.expectedDocumentVersion) {
        return { status: 'stale', reason: 'document-version-changed', edits: [] };
    }

    const keywordText = String(document.lineAt(keywordLine).text || '');
    const classification = classifyKeywordLine(keywordText);
    if (!classification.isKeyword) return unsupported('keyword-line-changed');
    if (classifyOpaqueCommentDirective(keywordText)) return unsupported('inactive-keyword-block');
    const globalInputFormat = options.globalInputFormat || documentGlobalInputFormat(document);
    if (keywordInputFormat(keywordText, globalInputFormat) !== 'standard') return unsupported('non-standard-input');

    const schema = options.schema || getFieldData();
    const lookup = keywordSchema.lookupKeywordSchema(classification.normalizedKeyword, schema);
    const native = require('../../../core/semantics/nativeFieldResolution').hasNativeFileReader(classification.normalizedKeyword.slice(1));
    if (!lookup && !native) return unsupported('unknown-keyword');
    if (!native && lookup.entry.tc?.length) {
        return unsupported('text-card-layout');
    }
    const endLine = boundedCardCommentRewriteEnd(document, keywordLine, options);
    if (!Number.isInteger(endLine)) return unsupported('block-line-limit');

    const records = [];
    let pendingComments = [];
    for (let line = keywordLine + 1; line <= endLine; line++) {
        const text = String(document.lineAt(line).text || '');
        if (classifyKeywordLine(text).isKeyword) return unsupported('keyword-block-changed');
        if (isKeywordCommentLine(text)) {
            pendingComments.push({ line, text });
            continue;
        }
        records.push({ line, text, comments: pendingComments });
        pendingComments = [];
        if (records.length > CARD_COMMENT_REWRITE_MAX_DATA_LINES) {
            return unsupported('data-line-limit');
        }
    }
    if (records.length === 0) return unsupported('no-data-records');

    const observedDataLines = records.map(record => record.text);
    const prefix = lookup ? keywordSchema.getVerifiedPrefixLayout(lookup, observedDataLines) : { status: 'none', cards: [] };
    if (!native && prefix.status !== 'none' && prefix.status !== 'verified') {
        return unsupported('prefix-layout-unverified');
    }
    const parameterContext = observedDataLines.some(text => /[&<]/.test(text))
        ? options.parameterContext || nativeParameterContextForDocument(document) : undefined;
    const context = { keywordLine, keywordText, observedDataLines, globalInputFormat,
        recordLines: records.map(record => record.line),
        parameterContext: parameterContext?.documentVersion === document.version ? parameterContext : undefined };
    return { status: 'ready', schema, lookup, native, prefix, context, records, endLine, classification };
}

function resolveCardCommentRecords(document, block) {
    return block.records.map((record, index) => {
        const context = keywordSchema.readCardContext(document, record.line, block.schema, {
            ...block.context, dataLineOrdinal: index + 1,
        });
        return context.status === 'resolved' ? resolveCommentCard(context.context, block.schema) : context;
    });
}

async function prepareCardCommentParameters(document, keywordLine, token?) {
    const current = createDocumentReadGuard(document, token);
    if (!workspaceState.referenceQueryClient) return current();
    const block = collectCardCommentBlock(document, keywordLine);
    const parameters = block.context?.parameterContext;
    if (!parameters?.flush) return current();
    // Queue the actual branch controls, including requests first made from a keyword Hover.
    for (let round = 0; round < 64 && current(); round++) {
        resolveCardCommentRecords(document, block);
        const changed = await parameters.flush();
        if (!current() || parameters !== nativeParameterContextForDocument(document)) return false;
        if (!changed) return true;
    }
    return false;
}

function planCardCommentRewriteForDocument(document, keywordLine, options: any = {}, block = collectCardCommentBlock(document, keywordLine, options)): any {
    const unsupported = (reason, detailReason?) => ({ status: 'unsupported', reason, ...(detailReason ? { detailReason } : {}), edits: [] });
    if (block.status !== 'ready') return block;
    const { schema, lookup, records, endLine, classification } = block;
    const { observedDataLines } = block.context;
    const structure = analyzeKeywordStructureForDocument(document, keywordLine, {
        ...options,
        schema,
        maximumPhysicalLines: Number.isFinite(options.maximumPhysicalLines)
            ? options.maximumPhysicalLines
            : CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
    });
    if (structure.status === 'definite-error') {
        return {
            status: 'structure-error',
            reason: structure.reason,
            structure,
            edits: [],
        };
    }
    const finiteCards = lookup ? keywordSchema.getFiniteRenderedCardsForLookup(lookup, observedDataLines) : [];
    if (!block.native && (finiteCards.length === 0 || records.length > finiteCards.length)) {
        return unsupported('repeat-or-extra-data');
    }

    const resolutions = resolveCardCommentRecords(document, block);
    const nativeCards = new Set();
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        const resolution = resolutions[index];
        const info = resolution.cardInfo;
        if (!info) return unsupported(['free-format-input', 'free-format-data'].includes(resolution.reason)
            ? 'free-format-data' : 'card-layout-unresolved', resolution.reason);
        if (info.resolutionSource === 'native-file-reader') {
            if (info.nativeInstanceStart !== 0 || nativeCards.has(info.nativeCardIndex)) return unsupported('repeat-or-extra-data');
            nativeCards.add(info.nativeCardIndex);
        } else if (records.length > finiteCards.length) return unsupported('repeat-or-extra-data');
        if (!Array.isArray(info.card) || (!info.card.length && info.resolutionSource !== 'native-file-reader') ||
            info.card.some(field => !Number.isInteger(field?.p) || !Number.isInteger(field?.w) ||
                field.w < 1)) return unsupported('card-layout-unresolved');
        record.card = info.card;
    }

    const commentCards = records.map(record => record.card).filter(card => card.length);
    const recognized = [];
    for (const record of records) {
        record.recognizedComments = [];
        if (!record.card.length) continue;
        for (const comment of record.comments) {
            const analysis = keywordSchema.analyzeCardCommentHeader(comment.text, [record.card])
                || keywordSchema.analyzeCardCommentHeader(comment.text, commentCards)
                || keywordSchema.analyzeCardCommentHeader(comment.text, finiteCards);
            if (!analysis) continue;
            const item = {
                ...comment,
                analysis,
                labelCase: cardCommentLabelCase(comment.text),
            };
            record.recognizedComments.push(item);
            recognized.push(item);
        }
    }
    const dominantStyle = mostCommonCardCommentValue(
        recognized.map(item => item.analysis.style),
        'dollar-hash-fixed',
    );
    const dominantCase = mostCommonCardCommentValue(
        recognized.map(item => item.labelCase),
        'lower',
    );

    const edits = [];
    let generatedBytes = 0;
    for (const record of records) {
        if (!record.card.length) continue;
        const exact = record.recognizedComments.filter(comment => {
            const analysis = keywordSchema.analyzeCardCommentHeader(comment.text, [record.card]);
            return !!analysis?.exactMatch;
        });
        const keeper = exact[exact.length - 1]
            || record.recognizedComments[record.recognizedComments.length - 1]
            || null;
        if (keeper && exact.length === 0) {
            const replacementText = generateCommentLine(
                record.card,
                keeper.analysis.style,
                keeper.labelCase,
            );
            if (!replacementText) return unsupported('comment-generation-failed');
            if (replacementText !== keeper.text) {
                edits.push({
                    kind: 'replace-line',
                    line: keeper.line,
                    sourceText: keeper.text,
                    replacementText,
                });
                generatedBytes += Buffer.byteLength(replacementText, 'utf8');
            }
        }
        for (const comment of record.recognizedComments) {
            if (comment === keeper) continue;
            edits.push({
                kind: 'delete-line',
                line: comment.line,
                sourceText: comment.text,
                replacementText: '',
            });
        }
        if (!keeper) {
            const replacementText = generateCommentLine(
                record.card,
                dominantStyle,
                dominantCase,
            );
            if (!replacementText) return unsupported('comment-generation-failed');
            edits.push({
                kind: 'insert-before-line',
                line: record.line,
                replacementText,
            });
            generatedBytes += Buffer.byteLength(replacementText, 'utf8');
        }
        if (edits.length > CARD_COMMENT_REWRITE_MAX_EDITS ||
            generatedBytes > CARD_COMMENT_REWRITE_MAX_TEXT_BYTES) {
            return unsupported('edit-budget-exceeded');
        }
    }

    if (edits.length === 0) return { status: 'no-change', reason: 'comments-current', edits: [] };
    return {
        status: 'ready',
        documentVersion: Number.isInteger(document.version) ? document.version : null,
        keywordLine,
        endLine,
        keyword: classification.normalizedKeyword,
        dataLineCount: records.length,
        scannedPhysicalLines: endLine - keywordLine,
        generatedBytes,
        edits,
    };
}

export {
    CARD_COMMENT_REWRITE_MAX_EDITS,
    CARD_COMMENT_REWRITE_MAX_TEXT_BYTES,
    cardCommentLabelCase,
    mostCommonCardCommentValue,
    collectCardCommentBlock,
    prepareCardCommentParameters,
    planCardCommentRewriteForDocument,
};
