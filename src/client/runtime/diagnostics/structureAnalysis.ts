import {
    KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES, KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES,
    documentGlobalInputFormat, semanticEvidenceResolver,
} from '../hover/fieldContext';
import {
    getFieldData, workspaceState,
} from '../workspace';
import {
    resolveManualPackRoot,
} from '../hover/manualContext';
import {
    openManualPdf,
} from '../presentation/manualReader';
import {
    readyCardEditBlockIndex,
} from '../presentation/documentPresentation';
import {
    keywordStructureCatalog, nativeParameterContextForDocument,
} from '../navigation/parameterContext';
const {
    getManualSemanticCatalog,
} = require('../../../core/semantics/manualSemanticCatalog');
const {
    semanticEvidenceTargets,
    semanticEvidenceTargetLabel,
} = require('../../../core/semantics/semanticEvidencePresentation');
const i18n = require('../../../core/i18n');
const vscode = require('vscode');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const {
    DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
    KeywordStructureCatalog,
    analyzeKeywordStructureLines,
} = require('../../../core/structure');
const {
    globalInputFormatFromKeywordLine,
    keywordInputFormat,
    stripKeywordInputFormatMarker,
} = require('../../../core/parser/inputFormat');
const keywordSchema = require('../../../core/keywordSchema');

let keywordStructureAnalysisCache = new WeakMap();

function estimateKeywordStructureAnalysisBytes(result) {
    const block = result?.block;
    let bytes = 512 + 2 * String(result?.keyword || '').length;
    for (const record of block?.records || []) {
        bytes += 192 + 2 * String(record?.text || '').length;
        for (const comment of record?.comments || []) {
            bytes += 96 + 2 * String(comment?.text || '').length;
        }
    }
    for (const comment of block?.trailingComments || []) {
        bytes += 96 + 2 * String(comment?.text || '').length;
    }
    for (const metadata of block?.preprocessorMetadata || []) {
        bytes += 64 + 2 * String(metadata?.text || '').length;
    }
    for (const collection of [
        result?.diagnostics,
        result?.alternativeDiagnostics,
        result?.dependencies,
        result?.repairCandidates,
        result?.details,
    ]) {
        if (!collection) continue;
        try {
            bytes += 2 * JSON.stringify(collection).length;
        } catch (_error) {
            return KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES + 1;
        }
    }
    return Math.max(512, bytes);
}

function getCachedKeywordStructureAnalysis(document, key) {
    const cache = keywordStructureAnalysisCache.get(document);
    const entry = cache?.values?.get(key);
    if (!entry) return null;
    cache.values.delete(key);
    cache.values.set(key, entry);
    return entry.result;
}

function cacheKeywordStructureAnalysis(document, key, result) {
    const bytes = estimateKeywordStructureAnalysisBytes(result);
    if (bytes > KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES) return;
    let cache = keywordStructureAnalysisCache.get(document);
    if (!cache) {
        cache = { bytes: 0, values: new Map() };
        keywordStructureAnalysisCache.set(document, cache);
    }
    const previous = cache.values.get(key);
    if (previous) {
        cache.bytes -= previous.bytes;
        cache.values.delete(key);
    }
    cache.values.set(key, { bytes, result });
    cache.bytes += bytes;
    while (cache.values.size > KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_ENTRIES ||
        cache.bytes > KEYWORD_STRUCTURE_DOCUMENT_CACHE_MAX_BYTES) {
        const oldestKey = cache.values.keys().next().value;
        const oldest = cache.values.get(oldestKey);
        cache.values.delete(oldestKey);
        cache.bytes -= oldest?.bytes || 0;
    }
}

function semanticEvidencePageLinks(keyword, items, options: any = {}) {
    let summary = options.catalogSummary;
    if (summary === undefined) {
        try { summary = getManualSemanticCatalog().summary(); } catch (_error) { summary = null; }
    }
    const currentAuthority = options.currentAuthority !== undefined
        ? options.currentAuthority
        : workspaceState.manualPackManagerRef
            ? workspaceState.manualPackManagerRef.peekCurrentAuthority()
            : undefined;
    const targets = semanticEvidenceTargets(
        items,
        currentAuthority,
        summary?.evidenceAuthority,
    );
    return targets.map(target => {
        const args = encodeURIComponent(JSON.stringify([{
            keyword,
            ruleId: target.ruleId,
            evidenceId: target.evidenceId,
        }]));
        return `[$(file-pdf) ${semanticEvidenceTargetLabel(target)}]` +
            `(command:extension.openSemanticEvidence?${args} "${i18n.get('openSemanticEvidence')}")`;
    });
}

function semanticEvidenceLocationPresentation(evidence, ruleId = 'presentation') {
    let summary;
    try { summary = getManualSemanticCatalog().summary(); } catch (_error) { return null; }
    const currentAuthority = workspaceState.manualPackManagerRef
        ? workspaceState.manualPackManagerRef.peekCurrentAuthority()
        : undefined;
    return semanticEvidenceTargets(
        [{ ruleId, evidence: [evidence] }],
        currentAuthority,
        summary?.evidenceAuthority,
    )[0] || null;
}

function semanticEvidenceFailureMessage(status) {
    if (status === 'pdf-integrity-mismatch') {
        return i18n.get('semanticEvidencePdfMismatch');
    }
    return i18n.get('semanticEvidenceUnavailable');
}

async function handleOpenSemanticEvidenceCommand(context, request, options: any = {}) {
    const resolver = options.resolver || semanticEvidenceResolver;
    const catalog = options.catalog || getManualSemanticCatalog();
    const packRoot = options.manualPackRoot || resolveManualPackRoot(context);
    const openPdf = options.openPdf || openManualPdf;
    const result = await resolver.resolve(request, catalog, packRoot);
    if (result.status === 'resolved') {
        openPdf(context, result.pdfPath, result.page);
        return result;
    }
    if (options.showMessage !== false) {
        vscode.window.showWarningMessage(semanticEvidenceFailureMessage(result.status));
    }
    return result;
}

const CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES = 256;

const CARD_COMMENT_REWRITE_MAX_DATA_LINES = 64;

const KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES = 32;

function boundedCardCommentRewriteEnd(document, keywordLine, options: any = {}) {
    const maximumPhysicalLines = Number.isFinite(options.maximumPhysicalLines)
        ? Math.max(1, Math.floor(Number(options.maximumPhysicalLines)))
        : CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES;
    const blockIndex = options.blockIndex !== undefined
        ? options.blockIndex
        : readyCardEditBlockIndex(document, options.keywordIndexProvider);
    const indexed = blockIndex && blockIndex.lineCount === document.lineCount
        ? blockIndex.findBlockAtLine?.(keywordLine)
        : null;
    if (indexed && indexed.startLine === keywordLine && Number.isInteger(indexed.endLine)) {
        if (indexed.endLine - keywordLine > maximumPhysicalLines) return null;
        return Math.min(indexed.endLine, document.lineCount - 1);
    }

    const lastBudgetLine = Math.min(
        document.lineCount - 1,
        keywordLine + maximumPhysicalLines,
    );
    let endLine = keywordLine;
    for (let line = keywordLine + 1; line <= lastBudgetLine; line++) {
        const text = String(document.lineAt(line).text || '');
        if (classifyKeywordLine(text).isKeyword) return line - 1;
        endLine = line;
    }
    if (endLine === document.lineCount - 1) return endLine;
    // One boundary probe does not consume another body record.
    return classifyKeywordLine(document.lineAt(endLine + 1).text).isKeyword ? endLine : null;
}

function analyzeKeywordStructureForDocument(document, keywordLine, options: any = {}): any {
    const currentAuthority = workspaceState.manualPackManagerRef?.peekCurrentAuthority?.();
    const profileSelection = options.sourceProfileId !== undefined
        ? { sourceProfileId: options.sourceProfileId, origin: 'explicit' }
        : currentAuthority?.sourceProfileId
            ? { sourceProfileId: currentAuthority.sourceProfileId, origin: 'manual-pack' }
            : {
                sourceProfileId: DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
                origin: 'builtin-default',
            };
    const { sourceProfileId } = profileSelection;
    const fail = (reason, keyword = '') => ({
        status: 'unsupported-input',
        reason,
        keyword,
        sourceProfileId: sourceProfileId || undefined,
        sourceProfileOrigin: profileSelection.origin,
        observedDataRecords: 0,
        records: [],
        diagnostics: [],
        dependencies: [],
        repairCandidates: [],
        keywordLine,
    });
    if (!document || !Number.isInteger(keywordLine) || keywordLine < 0 ||
        keywordLine >= document.lineCount) {
        return fail('invalid-keyword-line');
    }
    if (options.expectedDocumentVersion !== undefined &&
        document.version !== options.expectedDocumentVersion) {
        return fail('document-version-changed');
    }
    const keywordText = String(document.lineAt(keywordLine).text || '');
    const classification = classifyKeywordLine(keywordText);
    if (!classification.isKeyword || keywordInputFormat(
        keywordText,
        options.globalInputFormat || documentGlobalInputFormat(document),
    ) !== 'standard') {
        return fail('keyword-or-input-format-unavailable', classification.normalizedKeyword || '');
    }
    const catalog = options.catalog || keywordStructureCatalog;
    let verifiedBinding = null;
    const nativeStructure = require('../../../core/semantics/nativeFieldResolution').hasNativeFileReader(
        classification.normalizedKeyword.replace(/^\*/, ''));
    if (!nativeStructure && typeof catalog?.lookupBinding === 'function') {
        const binding = catalog.lookupBinding(sourceProfileId, classification.normalizedKeyword);
        if (binding?.status !== 'verified') {
            return {
                ...fail(binding?.reason || 'binding-not-verified', classification.normalizedKeyword),
                status: binding?.status === 'unsupported-input'
                    ? 'unsupported-input'
                    : 'profile-unverified',
                bindingStatus: binding?.binding?.status,
                details: binding?.binding?.details,
            };
        }
        verifiedBinding = binding;
    }
    const maximumPhysicalLines = Number.isFinite(options.maximumPhysicalLines)
        ? Math.max(1, Math.floor(Number(options.maximumPhysicalLines)))
        : KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES;
    const endLine = boundedCardCommentRewriteEnd(document, keywordLine, {
        ...options,
        maximumPhysicalLines,
    });
    if (!Number.isInteger(endLine)) return fail('block-line-limit', classification.normalizedKeyword);
    const cacheKey = JSON.stringify([
        Number.isInteger(document.version) ? document.version : null,
        keywordLine,
        endLine,
        sourceProfileId,
        profileSelection.origin,
        verifiedBinding?.binding?.grammarId || null,
        maximumPhysicalLines,
    ]);
    const cacheEligible = !nativeStructure && !options.bypassCache && !options.catalog && !options.context &&
        !options.schema && !options.budgets && options.globalInputFormat === undefined &&
        Number.isInteger(document.version);
    if (cacheEligible) {
        const cached = getCachedKeywordStructureAnalysis(document, cacheKey);
        if (cached) return cached;
    }
    const bodyLines = [];
    for (let line = keywordLine + 1; line <= endLine; line++) {
        const text = String(document.lineAt(line).text || '');
        if (classifyKeywordLine(text).isKeyword) return fail('keyword-block-changed', classification.normalizedKeyword);
        bodyLines.push({ line, text });
    }
    const schema = options.schema || getFieldData();
    const lookup = keywordSchema.lookupKeywordSchema(classification.normalizedKeyword, schema);
    const context = {
        ...(options.context || {}),
        keywordOptions: options.context?.keywordOptions || lookup?.activeOptions || [],
    };
    const analysis = analyzeKeywordStructureLines(keywordText, bodyLines, {
        catalog,
        sourceProfileId,
        globalInputFormat: options.globalInputFormat || documentGlobalInputFormat(document),
        parameterContext: nativeParameterContextForDocument(document),
        context,
        keywordLine,
        maximumPhysicalLines,
        budgets: {
            maximumRecords: CARD_COMMENT_REWRITE_MAX_DATA_LINES,
            ...(options.budgets || {}),
        },
    });
    const result = {
        ...analysis,
        lookup,
        endLine,
        sourceProfileOrigin: analysis.sourceProfileId?.startsWith('lspp:') ? "keyword-catalog" : profileSelection.origin,
        records: analysis.block?.records || analysis.records,
        observedDataLines: analysis.block?.records?.map(record => record.text) || [],
    };
    if (cacheEligible) {
        cacheKeywordStructureAnalysis(document, cacheKey, result);
    }
    return result;
}

function keywordStructureDiagnosticIdentity(analysis) {
    if (!analysis?.grammarId || !Array.isArray(analysis.repairCandidates) ||
        analysis.repairCandidates.length === 0) return '';
    return JSON.stringify({
        grammarId: analysis.grammarId,
        diagnostics: (analysis.diagnostics || []).map(edit => [
            edit.kind,
            edit.observedIndex,
            edit.expectedIndex,
            edit.nodeId,
        ]),
        repairs: analysis.repairCandidates.map(candidate => [
            candidate.insertionRecordIndex,
            candidate.nodeId,
        ]),
    });
}

export {
    CARD_COMMENT_REWRITE_MAX_DATA_LINES, CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
    KEYWORD_STRUCTURE_HOVER_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument,
    boundedCardCommentRewriteEnd, cacheKeywordStructureAnalysis, estimateKeywordStructureAnalysisBytes,
    getCachedKeywordStructureAnalysis, handleOpenSemanticEvidenceCommand, keywordStructureAnalysisCache,
    keywordStructureDiagnosticIdentity, semanticEvidenceFailureMessage,
    semanticEvidenceLocationPresentation, semanticEvidencePageLinks,
};
