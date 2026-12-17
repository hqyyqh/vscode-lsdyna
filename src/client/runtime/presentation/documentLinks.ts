import {
    createDocumentReadGuard, documentPresentationCache, includeDirectiveCache, isLsdynaFile, isLsdynaUri,
} from '../workspace';
import {
    parseKeywordBlocksFromDocument, prepareDocumentPresentation, presentationBlockAtLine,
    shouldSkipAutomaticDocumentScan,
} from './documentPresentation';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    resolveIncludeWithCaseCheckImpl,
} from '../diagnostics/includeDiagnostics';
import {
    getSearchPath,
} from '../project/includeSearchPaths';
import {
    getIncludeDirectiveData,
} from '../project/includeDirectives';
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const path = require('path');
const fs = require('fs');
const i18n = require('../../../core/i18n');
const vscode = require('vscode');
const pathCaseFidelity = require('../../../core/fs/pathCaseFidelity');
const includeScanner = require('../../../core/parser/includeScanner');

// --- Document Link Provider ---

/**
 * Document link provider for jumping to included files.
 * @implements {vscode.DocumentLinkProvider}
 */
class LsdynaDocumentLinkProvider {
    /**
     * Collects DocumentLinks for include files.
     *
     * @param {import('vscode').TextDocument} document - Target document.
     * @returns {Promise<import('vscode').DocumentLink[]>} Document links.
     */
    provideDocumentLinks(document) {
        return collectIncludeDocumentLinks(document);
    }
}

function updateDocumentPresentationAfterChange(event) {
    const document = event.document, cached = documentPresentationCache.get(document);
    const change = event.contentChanges?.length === 1 ? event.contentChanges[0] : null;
    const block = cached?.blocks && change ? presentationBlockAtLine(cached.blocks, change.range.start.line) : null;
    if (cached?.ready && cached.version === document.version - 1 && change &&
        cached.lineCount === document.lineCount && change.range.start.line === change.range.end.line &&
        !/[\r\n]/.test(change.text) && block &&
        change.range.start.line > block.startLine && !block.opaqueKind &&
        !String(block.keyword).replace(/^\*/, '').startsWith('INCLUDE') &&
        !classifyKeywordLine(document.lineAt(change.range.start.line).text).isKeyword) {
        cached.version = document.version;
        cached.skipDecorationsVersion = cached.painted ? document.version : null;
        const includes = includeDirectiveCache.get(document);
        if (includes?.version === document.version - 1) includes.version = document.version;
        return true;
    }
    documentPresentationCache.delete(document);
    includeDirectiveCache.delete(document);
    return false;
}

async function searchFileFromPathsAsync(filePath, paths) {
    for (const directory of paths) {
        const fullPath = path.resolve(directory, filePath);
        try { await fs.promises.access(fullPath); return fullPath; }
        catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error; }
    }
    throw Object.assign(new Error(i18n.get('fileNotFound', filePath)), { code: 'ENOENT' });
}

/**
 * Resolves the URI of the currently active text editor or tab resource.
 *
 * @returns {import('vscode').Uri|null} Active file URI.
 */
function getActiveUri() {
    const editor = vscode.window.activeTextEditor;
    if (editor) return editor.document.uri;
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    if (activeTab && activeTab.input) {
        const input = activeTab.input;
        if (input.uri) return input.uri;
        if (input.resource) return input.resource;
        if (input.modified) return input.modified;
        if (input.original) return input.original;
    }
    return null;
}

function associateLsdynaLanguages() {
    vscode.workspace.textDocuments.forEach(doc => {
        if (isLsdynaUri(doc.uri) && doc.languageId !== 'lsdyna') {
            vscode.languages.setTextDocumentLanguage(doc, 'lsdyna').then(undefined, err => {
                console.error('[lsdyna] Failed to set text document language:', err);
            });
        }
    });
}

/**
 * Current pathCaseCheck mode for a document (or default).
 * @param {import('vscode').TextDocument|null} [document]
 * @returns {import('../../../core/fs/pathCaseFidelity').PathCaseCheckMode}
 */
function getIncludePathCaseCheckMode(document) {
    const resource = document && document.uri ? document.uri : undefined;
    return pathCaseFidelity.normalizePathCaseCheckMode(
        getLsdynaConfigurationValue('include.pathCaseCheck', 'crossPlatform', resource)
    );
}

/**
 * Scans document to construct clickable DocumentLinks targeting resolved includes.
 * In `strict` pathCaseCheck mode, casing mismatches do not produce file links.
 *
 * @param {import('vscode').TextDocument} document - Target document.
 * @param {{ mode?: string, resolveIncludeWithCaseCheck?: Function }} [options]
 * @returns {Promise<import('vscode').DocumentLink[]>} Link objects.
 */
async function collectIncludeDocumentLinks(document, options: any = {}) {
    if (!document || shouldSkipAutomaticDocumentScan(document)) return [];

    const isCurrent = createDocumentReadGuard(document);
    if (!await prepareDocumentPresentation(document) || !isCurrent()) return [];
    const mode = pathCaseFidelity.normalizePathCaseCheckMode(
        options.mode !== undefined ? options.mode : getIncludePathCaseCheckMode(document)
    );
    const resolveFn = options.resolveIncludeWithCaseCheck || resolveIncludeWithCaseCheckImpl;
    const searchPaths = getSearchPath(document);
    const includeFileLinks = [];

    for (const entry of findIncludeFileLines(document)) {
        try {
            const fullPath = await searchFileFromPathsAsync(entry.fileName, searchPaths);
            if (mode === 'strict') {
                const caseResult = await resolveFn(entry.fileName, searchPaths);
                if (!pathCaseFidelity.isIncludeResolveAccepted(caseResult, mode)) {
                    continue;
                }
            }
            for (const { lineIndex, startChar, endLineIndex, endChar } of includeScanner.getIncludeEntryRanges(entry)) {
                includeFileLinks.push(new vscode.DocumentLink(
                    new vscode.Range(lineIndex, startChar, endLineIndex, endChar),
                    vscode.Uri.file(fullPath)
                ));
            }
        } catch (e) {
            // A failed lookup has no verified navigation target.
        }
    }

    const includePathLinks = [];
    for (const entry of (getIncludeDirectiveData(document).pathEntries || [])) {
        let targetPath = entry.searchPath || entry.pathName;
        if (!path.isAbsolute(targetPath)) {
            targetPath = path.resolve(path.dirname(document.uri.fsPath), targetPath);
        }
        try {
            await fs.promises.access(targetPath);
            if (mode === 'strict') {
                const baseDir = path.dirname(document.uri.fsPath);
                const caseResult = await resolveFn(entry.pathName, [baseDir]);
                if (!pathCaseFidelity.isIncludeResolveAccepted(caseResult, mode)) {
                    continue;
                }
            }
            const targetUri = vscode.Uri.parse(
                'command:extension.revealInExplorer?' +
                encodeURIComponent(JSON.stringify([{ resourceUri: vscode.Uri.file(targetPath) }]))
            );
            for (const { lineIndex, startChar, endLineIndex, endChar } of includeScanner.getIncludeEntryRanges(entry)) {
                const link = new vscode.DocumentLink(
                    new vscode.Range(lineIndex, startChar, endLineIndex, endChar),
                    targetUri
                );
                link.tooltip = i18n.get('revealInExplorer');
                includePathLinks.push(link);
            }
        } catch (e) {
            // ignore
        }
    }

    return isCurrent() ? [...includeFileLinks, ...includePathLinks] : [];
}

/**
 * Constructs path-style ranges plus one trailing indicator for each missing include.
 * Resolved ranges are retained for callers that need resolution metadata, but
 * their visible affordance is supplied solely by the DocumentLink provider.
 * In `strict` pathCaseCheck mode, casing mismatches decorate as missing.
 *
 * @param {import('vscode').TextDocument} document - Target document.
 * @param {{ mode?: string, resolveIncludeWithCaseCheck?: Function }} [options]
 * @returns {Promise<{
 *   resolved: import('vscode').DecorationOptions[],
 *   missing: import('vscode').DecorationOptions[],
 *   missingIndicators: import('vscode').DecorationOptions[]
 * }>}
 */
async function collectIncludeDecorationSets(document, options: any = {}) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) {
        return { resolved: [], missing: [], missingIndicators: [] };
    }

    const empty = { resolved: [], missing: [], missingIndicators: [] };
    const isCurrent = createDocumentReadGuard(document);
    if (!await prepareDocumentPresentation(document) || !isCurrent()) return empty;
    const lookups = new Map();
    const mode = pathCaseFidelity.normalizePathCaseCheckMode(
        options.mode !== undefined ? options.mode : getIncludePathCaseCheckMode(document)
    );
    const resolveFn = options.resolveIncludeWithCaseCheck || resolveIncludeWithCaseCheckImpl;
    const searchPaths = getSearchPath(document);
    const resolved = [];
    const missing = [];
    const missingIndicators = [];

    for (const entry of findIncludeFileLines(document)) {
        const entryRanges = includeScanner.getIncludeEntryRanges(entry);
        const ranges = entryRanges
            .map(({ lineIndex, startChar, endLineIndex, endChar }) => ({
                range: new vscode.Range(lineIndex, startChar, endLineIndex, endChar),
            }));
        const markMissing = (hoverMessage = i18n.get('includeDecorationMissingLocal', entry.fileName)) => {
            missing.push(...ranges.map(item => ({ ...item, hoverMessage })));
            const last = entryRanges[entryRanges.length - 1];
            if (!last) return;
            missingIndicators.push({
                range: new vscode.Range(
                    last.endLineIndex,
                    last.endChar,
                    last.endLineIndex,
                    last.endChar
                ),
                hoverMessage,
            });
        };
        try {
            if (!lookups.has(entry.fileName)) lookups.set(entry.fileName, (async () => {
                await searchFileFromPathsAsync(entry.fileName, searchPaths);
                return mode === 'strict' ? await resolveFn(entry.fileName, searchPaths) : null;
            })());
            const caseResult = await lookups.get(entry.fileName);
            if (!isCurrent()) return empty;
            if (mode === 'strict' && !pathCaseFidelity.isIncludeResolveAccepted(caseResult, mode)) {
                markMissing(caseResult?.status === 'case-mismatch'
                    ? i18n.get('includePathCaseMismatch', caseResult.deckRelative, caseResult.diskRelative) : undefined);
                continue;
            }
            resolved.push(...ranges);
        } catch (e) {
            markMissing(e?.code === 'ENOENT' || e?.code === 'ENOTDIR'
                ? undefined : i18n.get('includeDecorationCheckFailed', entry.fileName));
        }
    }

    return isCurrent() ? { resolved, missing, missingIndicators } : empty;
}

/**
 * Creates include-specific editor decorations without using the glyph margin.
 * The warning attachment is spatially independent from session change marks.
 */
function createIncludeDecorationTypes(vscodeApi) {
    const warningColor = new vscodeApi.ThemeColor('editorWarning.foreground');
    return {
        missingPathDecoration: vscodeApi.window.createTextEditorDecorationType({
            color: warningColor,
            fontStyle: 'italic',
        }),
        missingIndicatorDecoration: vscodeApi.window.createTextEditorDecorationType({
            after: {
                // U+FE0E keeps the warning sign as a monochrome text glyph so
                // editorWarning.foreground remains authoritative across themes.
                contentText: ' \u26A0\uFE0E',
                color: warningColor,
                fontWeight: 'bold',
                margin: '0 0 0 0.35em',
            },
        }),
        keywordDecoration: vscodeApi.window.createTextEditorDecorationType({
            fontWeight: 'bold',
        }),
    };
}

function createLatestDocumentRequestGuard() {
    const requests = new WeakMap();
    return {
        begin(document) {
            const requestId = (requests.get(document) || 0) + 1;
            requests.set(document, requestId);
            return requestId;
        },
        isLatest(document, requestId) {
            return requests.get(document) === requestId;
        },
    };
}

function collectKeywordDecorationRanges(document) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) {
        return [];
    }

    const cached = documentPresentationCache.get(document);
    if (cached?.ready && cached.version === document.version) return cached.ranges;
    return parseKeywordBlocksFromDocument(document).map(block => {
        const text = document.lineAt(block.startLine).text;
        const classification = classifyKeywordLine(text);
        const startChar = classification.indent || 0;
        const keywordLength = classification.rawKeyword?.length || 0;
        return new vscode.Range(
            block.startLine,
            startChar,
            block.startLine,
            startChar + keywordLength,
        );
    });
}

/**
 * Checks if the specified line index falls within any include file card definition.
 *
 * @param {import('vscode').TextDocument} document - Document.
 * @param {number} currentLine - Line number to check.
 * @returns {boolean} True if is on include declaration line.
 */
function isIncludeLine(document, currentLine) {
    if (!document || !isLsdynaFile(document) || shouldSkipAutomaticDocumentScan(document)) {
        return false;
    }

    return findIncludeFileLines(document)
        .some(entry => includeScanner.includeEntryContainsLine(entry, currentLine));
}

/**
 * Returns raw include scan entries for the document.
 *
 * @param {import('vscode').TextDocument} document - Document.
 * @returns {import('../../../core/parser/includeScanner').IncludeEntry[]} include entry lists.
 */
function findIncludeFileLines(document) {
    return getIncludeDirectiveData(document).includeEntries;
}

export {
    LsdynaDocumentLinkProvider, associateLsdynaLanguages, collectIncludeDecorationSets,
    collectIncludeDocumentLinks, collectKeywordDecorationRanges, createIncludeDecorationTypes,
    createLatestDocumentRequestGuard, findIncludeFileLines, getActiveUri, isIncludeLine,
    updateDocumentPresentationAfterChange,
};
