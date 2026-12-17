import {
    getFieldData, includeDirectiveCache, isLsdynaFile,
} from '../workspace';
import {
    shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
const includeScanner = require('../../../core/parser/includeScanner');
const path = require('path');
const keywordValidator = require('../../../core/parser/keywordValidator');
const {
    isColumnZeroKeywordBoundary,
    classifyInlineCommentedKeyword,
    resolveOpaqueLocationFromBlocks,
    resolveOpaqueLocationBounded,
} = require('../../../core/parser/opaqueCommentRange');
const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const {
    globalInputFormatFromKeywordLine,
    keywordInputFormat,
    stripKeywordInputFormatMarker,
} = require('../../../core/parser/inputFormat');
const keywordSchema = require('../../../core/keywordSchema');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');

// --- Helpers ---

/**
 * Scans includes in the document, caching the result by document version.
 *
 * @param {import('vscode').TextDocument} document - Target document.
 * @returns {import('../../../core/parser/includeScanner').IncludeResult} include directive results.
 */
function getIncludeDirectiveData(document) {
    const version = document.version ?? null;
    const cached = includeDirectiveCache.get(document);
    if (cached && cached.version === version) {
        return cached.value;
    }

    const value = includeScanner.collectIncludeDirectivesFromLineReader(
        document.lineCount,
        i => document.lineAt(i).text,
        path.dirname(document.uri.fsPath)
    );

    includeDirectiveCache.set(document, { version, value });
    return value;
}

/**
 * Scans lines exceeding 80 characters (excluding comments) to flag them as warnings.
 *
 * @param {import('vscode').TextDocument} document - Target document.
 * @returns {import('vscode').Diagnostic[]} Diagnostics list.
 */
function collectLineLengthDiagnostics(document) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) return [];

    const issues = [];
    let opaqueActive = false;
    let keywordLine = null;
    let ordinal = 0;
    let records = [];
    let globalMode = 'standard';
    // LS-DYNA ignores everything after *END; do not flag long lines past it.
    const scanUpperBound = Math.min(document.lineCount, keywordValidator.findEndDirectiveLine(document) + 1);
    for (let i = 0; i < scanUpperBound; i++) {
        const line = document.lineAt(i);
        if (opaqueActive) {
            if (!isColumnZeroKeywordBoundary(line.text)) continue;
            opaqueActive = false;
        }
        if (classifyOpaqueCommentDirective(line.text)) {
            opaqueActive = true;
            continue;
        }
        if (classifyKeywordLine(line.text).isKeyword) {
            keywordLine = i; ordinal = 0; records = [];
            globalMode = globalInputFormatFromKeywordLine(line.text, globalMode);
            continue;
        }
        if (!isKeywordCommentLine(line.text)) {
            ordinal++;
            if (records.length < 32) records.push(line.text);
        }
        if (isKeywordCommentLine(line.text) || line.text.length <= 80) {
            continue;
        }
        if (keywordInputFormat(keywordLine === null ? '' : document.lineAt(keywordLine).text, globalMode) !== 'standard') continue;
        const cardInfo = keywordSchema.getCardInfoForDocumentLine(document, i, getFieldData(), {
            keywordLine, dataLineOrdinal: ordinal, observedDataLines: records, globalInputFormat: globalMode,
        });
        if (!cardInfo?.isTextCard) {
            issues.push(new vscode.Diagnostic(
                new vscode.Range(i, 80, i, line.text.length),
                i18n.get('lineExceeds80Characters', line.text.length),
                vscode.DiagnosticSeverity.Warning
            ));
        }
    }
    return issues;
}

export {
    collectLineLengthDiagnostics, getIncludeDirectiveData,
};
