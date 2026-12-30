import {
    createDocumentReadGuard, isKeywordLineText, isLsdynaFile,
} from '../workspace';
import {
    setForegroundFormatOwner, translateFormatDiagnostics,
} from '../../services/formatDiagnostics';
import {
    collectDocumentFormatIssuesAsync, type FormatFilter,
} from '../../../core/diagnostics/lightweightFormatScanner';
import { reviewFor } from '../../services/formatReview';
import {
    prepareDocumentPresentation, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    collectLineLengthDiagnostics, getIncludeDirectiveData,
} from '../project/includeDirectives';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    strictCommentKey, strictCommentTextForCard,
} from '../hover/keywordHelp';
import {
    addLineDeletionRange,
} from '../editing/keywordLineEdits';
import {
    chooseKeywordOptionsQuickPickLegacy, keywordOptionsState,
} from '../keywordOptions/keywordOptions';
const keywordValidator = require('../../../core/parser/keywordValidator');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const pathCaseFidelity = require('../../../core/fs/pathCaseFidelity');
const path = require('path');

function collectIncludePathLengthDiagnostics(document) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) return [];

    const data = getIncludeDirectiveData(document);
    const endLine = keywordValidator.findEndDirectiveLine(document);
    const entries = [
        ...(data.includeEntries || []).map(entry => ({ ...entry, value: entry.fileName })),
        ...(data.pathEntries || []).map(entry => ({ ...entry, value: entry.pathName })),
    ];
    return entries
        // LS-DYNA stops reading at *END; includes parked after it are not live.
        .filter(entry => entry.lineIndex < endLine)
        .filter(entry => entry.value.length > 236)
        .map(entry => {
            const diagnostic = new vscode.Diagnostic(
                new vscode.Range(entry.lineIndex, entry.startChar, entry.endLineIndex, entry.endChar),
                i18n.get('includePathTooLong', entry.value.length, 236),
                vscode.DiagnosticSeverity.Error
            );
            diagnostic.code = 'include-path-too-long';
            diagnostic.source = 'lsdyna';
            return diagnostic;
        });
}

/** @type {typeof pathCaseFidelity.resolveIncludeWithCaseCheck} */
let resolveIncludeWithCaseCheckImpl = pathCaseFidelity.resolveIncludeWithCaseCheck;

/**
 * Test seam for include path case checks.
 * @param {typeof pathCaseFidelity.resolveIncludeWithCaseCheck|null} fn
 */
function setResolveIncludeWithCaseCheckForTesting(fn) {
    resolveIncludeWithCaseCheckImpl = fn || pathCaseFidelity.resolveIncludeWithCaseCheck;
}

function buildIncludePathCaseEdits(document, entry, correctedPath) {
    const segments = Array.isArray(entry && entry.segments) && entry.segments.length
        ? entry.segments
        : [{
            lineIndex: entry.lineIndex,
            startChar: entry.startChar,
            endChar: entry.endChar,
        }];
    const sourceParts = [];
    const editParts = [];

    for (const segment of segments) {
        const range = new vscode.Range(
            segment.lineIndex,
            segment.startChar,
            segment.lineIndex,
            segment.endChar,
        );
        const sourceText = document.getText(range);
        const continued = sourceText.endsWith(' +');
        const logicalText = continued ? sourceText.slice(0, -2) : sourceText;
        sourceParts.push(logicalText);
        editParts.push({ range, sourceText, logicalText, continued });
    }

    const originalLogical = sourceParts.join('');
    const expectedLogical = String(entry.fileName || entry.pathName || '');
    const replacementLogical = String(correctedPath || '');
    if (
        originalLogical !== expectedLogical ||
        originalLogical.length !== replacementLogical.length
    ) {
        return [];
    }

    let offset = 0;
    return editParts.map(part => {
        const replacementPart = replacementLogical.slice(
            offset,
            offset + part.logicalText.length,
        );
        offset += part.logicalText.length;
        return {
            range: part.range,
            sourceText: part.sourceText,
            replacementText: replacementPart + (part.continued ? ' +' : ''),
        };
    });
}

/**
 * Diagnostics when deck path casing differs from disk (Win→Linux risk).
 *
 * @param {import('vscode').TextDocument} document
 * @param {{ mode?: string, resolveIncludeWithCaseCheck?: Function }} [options]
 * @returns {Promise<import('vscode').Diagnostic[]>}
 */
async function collectIncludePathCaseDiagnostics(document, options: any = {}) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) return [];

    const current = createDocumentReadGuard(document);
    if (!await prepareDocumentPresentation(document) || !current()) return [];

    const mode = pathCaseFidelity.normalizePathCaseCheckMode(
        options.mode !== undefined
            ? options.mode
            : getLsdynaConfigurationValue('include.pathCaseCheck', 'crossPlatform', document.uri)
    );
    if (mode === 'off') return [];

    const resolveFn = options.resolveIncludeWithCaseCheck || resolveIncludeWithCaseCheckImpl;
    const data = getIncludeDirectiveData(document);
    const searchPaths = data.searchPaths || [path.dirname(document.uri.fsPath)];
    const baseDir = path.dirname(document.uri.fsPath);
    const severity = mode === 'strict'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;

    const endLine = keywordValidator.findEndDirectiveLine(document);
    const work = [];

    for (const entry of data.includeEntries || []) {
        if (entry.lineIndex >= endLine) continue;
        work.push({
            entry,
            value: entry.fileName,
            paths: searchPaths,
        });
    }
    for (const entry of data.pathEntries || []) {
        if (entry.lineIndex >= endLine) continue;
        // Relative path cards resolve against the deck directory; absolute uses dirname walk root.
        work.push({
            entry,
            value: entry.pathName,
            paths: [baseDir],
        });
    }

    const diagnostics = [];
    for (const item of work) {
        if (!item.value) continue;
        let result;
        try {
            result = await resolveFn(item.value, item.paths);
        } catch (_error) {
            continue;
        }
        if (!result || result.status !== 'case-mismatch') continue;

        const deckLabel = result.deckRelative || item.value;
        const diskLabel = result.diskRelative || result.realPath;
        const diagnostic = new vscode.Diagnostic(
            new vscode.Range(item.entry.lineIndex, item.entry.startChar, item.entry.endLineIndex, item.entry.endChar),
            i18n.get('includePathCaseMismatch', deckLabel, diskLabel),
            severity
        );
        diagnostic.code = 'include-path-case-mismatch';
        diagnostic.source = 'lsdyna';
        diagnostic.includePathCase = {
            deckRelative: deckLabel,
            diskRelative: diskLabel,
            directory: item.entry.pathName !== undefined,
            resolvedPath: result.resolvedPath,
            realPath: result.realPath,
            edits: buildIncludePathCaseEdits(document, item.entry, diskLabel),
        };
        diagnostics.push(diagnostic);
    }
    return diagnostics;
}

const FOREGROUND_FORMAT_SCAN_MAX_LINES = 100000;
export function scanDocumentFormats(document, current: () => boolean, filter?: FormatFilter) {
    const config = vscode.workspace.getConfiguration('lsdyna', document.uri);
    const customList: string[] = (config && typeof config.get === 'function'
        ? config.get('customValidKeywords') : null) || keywordValidator.DEFAULT_CUSTOM_VALID_KEYWORDS;
    const customValidKeywords = new Set<string>(customList.map(keywordValidator.normalizeKeyword));
    const { documentFormatModes } = require('../project/projectIndexes');
    const modes = documentFormatModes(document.uri?.fsPath);
    return collectDocumentFormatIssuesAsync(
        document.lineCount,
        line => document.lineAt(line).text,
        { customValidKeywords, modes, hasUtf8Bom: document.encoding === 'utf8bom', shouldCancel: () => !current(), filter },
    );
}

async function collectLightweightFormatDiagnostics(document, current: () => boolean, filter?: FormatFilter) {
    if (!filter && (shouldSkipAutomaticDocumentScan(document) || document.lineCount > FOREGROUND_FORMAT_SCAN_MAX_LINES)) {
        return { covered: false, diagnostics: [] };
    }
    const summary = await scanDocumentFormats(document, current, filter);
    if (!summary || !current()) return { covered: false, diagnostics: [] };
    return {
        covered: true,
        diagnostics: translateFormatDiagnostics(summary.issues, summary.omittedCount),
    };
}

const pendingDiagnostics = new WeakMap<object, object>();

function clearDocumentDiagnostics(document, diagnostics) {
    pendingDiagnostics.delete(document);
    setForegroundFormatOwner(document?.uri?.fsPath, false);
    if (document?.uri) diagnostics.delete(document.uri);
}

/**
 * Updates document-local diagnostics (line length, path limits, case fidelity, keywords, format).
 *
 * @param {import('vscode').TextDocument} document
 * @param {import('vscode').DiagnosticCollection} diagnostics
 * @param {{ mode?: string, resolveIncludeWithCaseCheck?: Function }} [options]
 * @returns {Promise<void>}
 */
async function updateDocumentDiagnostics(document, diagnostics, options: any = {}) {
    if (!isLsdynaFile(document)) {
        clearDocumentDiagnostics(document, diagnostics);
        return;
    }
    const guard = createDocumentReadGuard(document);
    const review = reviewFor(document);
    pendingDiagnostics.set(document, guard);
    const current = () => pendingDiagnostics.get(document) === guard && guard() && review === reviewFor(document);
    if (!shouldSkipAutomaticDocumentScan(document) && !await prepareDocumentPresentation(document)) return;
    if (!current()) return;
    const lineLengthDiagnostics = collectLineLengthDiagnostics(document);
    const includePathLengthDiagnostics = collectIncludePathLengthDiagnostics(document);
    const keywordValidationDiagnostics = keywordValidator.collectKeywordValidationDiagnostics(
        document,
        shouldSkipAutomaticDocumentScan
    );
    const [includePathCaseDiagnostics, formatResult] = await Promise.all([
        collectIncludePathCaseDiagnostics(document, options),
        collectLightweightFormatDiagnostics(document, current, review?.filter),
    ]);
    if (!current()) return;
    setForegroundFormatOwner(document.uri?.fsPath, formatResult.covered);
    diagnostics.set(document.uri, [
        ...lineLengthDiagnostics,
        ...includePathLengthDiagnostics,
        ...includePathCaseDiagnostics,
        ...keywordValidationDiagnostics,
        ...formatResult.diagnostics,
    ]);
}

function addOrphanManagedCommentDeletionRanges(ranges, document, keywordLine, blockEnd, allOptionCards, selectedOptionCards) {
    const selectedComments = new Set(selectedOptionCards.map(strictCommentTextForCard));
    const allComments = new Set(allOptionCards.map(strictCommentTextForCard));

    for (let lineNum = keywordLine + 1; lineNum < blockEnd; lineNum++) {
        const text = document.lineAt(lineNum).text;
        const comment = strictCommentKey(text);
        if (!text.trimStart().startsWith('$#')) continue;
        if (allComments.has(comment) && !selectedComments.has(comment)) {
            const nextLine = lineNum + 1;
            const nextText = nextLine < blockEnd ? document.lineAt(nextLine).text : '';
            const hasEmptySkeleton = nextLine < blockEnd
                && !nextText.trimStart().startsWith('$')
                && !isKeywordLineText(nextText)
                && nextText.trim().length === 0;
            addLineDeletionRange(ranges, lineNum, hasEmptySkeleton ? 2 : 1);
        }
    }
}

async function chooseKeywordOptionsForEditor(editor = vscode.window.activeTextEditor, requestedLine = null) {
    if (keywordOptionsState.keywordOptionsViewControllerRef?.open) {
        return keywordOptionsState.keywordOptionsViewControllerRef.open(editor, requestedLine);
    }
    return chooseKeywordOptionsQuickPickLegacy(editor, requestedLine);
}

export {
    chooseKeywordOptionsForEditor, clearDocumentDiagnostics, collectIncludePathCaseDiagnostics,
    collectIncludePathLengthDiagnostics, resolveIncludeWithCaseCheckImpl, setResolveIncludeWithCaseCheckForTesting,
    updateDocumentDiagnostics,
};
