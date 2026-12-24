import { parameterKey } from '../../../core/parser/parameterSyntax';
import { displayPathLabels } from '../../../shared/displayPathLabels';
import { commaRecordSpans } from '../../../core/edit/keywordRecordSerializer';
import { getLsdynaConfigurationValue } from '../configuration';
import { fieldScanBudget } from '../presentation/fieldLocation';
import {
    inlineEditChoiceSession,
} from '../editing/choiceState';
import {
    activeDocumentHasMultipleSelections,
} from '../presentation/fileActions';
import {
    isActiveLsdynaSemanticLocation, prepareDocumentPresentation, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    createDocumentReadGuard, isDocumentReadonlyForAutomaticEdit, isKeywordLineText, logDebug, workspaceState,
} from '../workspace';
import {
    findEnclosingKeywordLine, prepareNavigationField,
} from '../hover/fieldContext';
import {
    documentUsesGlobalLongFormat, getCardFieldsForLine,
} from '../hover/completion';
import {
    getMainDeckContextForDocumentPath,
} from '../project/projectIndexes';
import {
    findParameterDefinitions,
} from './parameterDefinitions';
const {
    isValidParameterName, classifyParameterKeyword, parseParameterDataLine,
} = require('../../../core/parser/parameterSyntax');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { normalizeMainDeckContextKey, projectRootFile } = require('../../../core/project/mainDeckContextSelection');
const path = require('path');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const includeScanner = require('../../../core/parser/includeScanner');
const fs = require('fs');

/** Position-aware numeric parameter suggestions in the native completion widget. */
class LsdynaParameterCompletionProvider {
    async provideCompletionItems(document, position, token, context) {
        if (inlineEditChoiceSession || activeDocumentHasMultipleSelections(document)) return null;
        if (token?.isCancellationRequested || shouldSkipAutomaticDocumentScan(document)) return null;
        const current = createDocumentReadGuard(document);
        if (!await prepareDocumentPresentation(document) || !current() || token?.isCancellationRequested) return null;
        const text = document.lineAt(position.line).text;
        if (text.length > 64 * 1024) return null;
        if (/^\s*[$*]/.test(text)) return null;
        const match = /(&)([A-Za-z_][A-Za-z0-9_]{0,8})?$|()([A-Za-z_][A-Za-z0-9_]{0,8})$/.exec(text.slice(0, position.character));
        if (!match || !await prepareNavigationField(document, position, token) || !current() ||
            !isActiveLsdynaSemanticLocation(document, position)) return null;
        const ampersand = match[1] === '&';
        const start = match.index + (ampersand ? 1 : 0);
        if (!ampersand && /[A-Za-z0-9_]/.test(text[start - 1] || '')) return null;
        let end = position.character + (/^[A-Za-z0-9_]*/.exec(text.slice(position.character))?.[0].length || 0);
        const keywordLine = findEnclosingKeywordLine(document, position.line);
        const parameter = keywordLine === null ? null : classifyParameterKeyword(document.lineAt(keywordLine).text);
        // Only verified numeric cells or numeric parameter value/expression ranges.
        let fieldEnd = Infinity;
        let fieldStart = start;
        if (parameter && parameter.kind === 'definition') {
            const yieldNeeded = fieldScanBudget();
            let definition;
            let inside = false;
            let characters = 0;
            for (let line = keywordLine + 1; line <= position.line; line++) {
                const record = document.lineAt(line).text;
                if ((characters += record.length) > 256 * 1024) return null;
                if (yieldNeeded(record)) {
                    await new Promise<void>(resolve => setImmediate(resolve));
                    if (!current() || token?.isCancellationRequested) return null;
                }
                const parsed = parseParameterDataLine(record, line, parameter, documentUsesGlobalLongFormat(document));
                if (parsed.definitions.length) definition = parsed.definitions.find(def => line !== position.line ||
                    start >= def.valueStartChar && end <= def.valueStartChar + def.valueLength);
                if (line === position.line) inside = !!definition && definition.parameterType !== 'C' &&
                    (parsed.isContinuation || start >= definition.valueStartChar);
            }
            if (!inside || !ampersand && !definition.expression) return null;
            if (!definition.expression && ['fixed', 'long-fixed'].includes(definition.format)) {
                const width = definition.format === 'long-fixed' ? 20 : 10;
                fieldStart = (definition.sequence * 2 + 1) * width;
                fieldEnd = fieldStart + width;
            }
        } else {
            if (!ampersand) return null;
            const fields = getCardFieldsForLine(document, position.line, 'completion');
            const spans = text.includes(',') ? commaRecordSpans(text) : null;
            const field = spans ? fields?.[spans.findIndex(s => s.start < start && s.end >= position.character)] : fields?.find(field => start > field.p && position.character <= field.p + field.w);
            if (field && !spans) end = Math.min(end, field.p + field.w);
            if (!field || !['integer', 'real', 'float', 'double'].includes(field.displayType ?? field.t) || fields.length === 1 && field.w >= 40) return null;
            if (!spans) {
                fieldStart = field.p;
                fieldEnd = field.p + field.w;
            }
        }
        const result = await queryVisibleParameterCompletions(document, position, match[2] || match[4] || '', token);
        if (!current() || token?.isCancellationRequested || inlineEditChoiceSession || activeDocumentHasMultipleSelections(document)) return null;
        if (result?.status !== 'ready' || result.reasons?.length) {
            if (context?.triggerKind === vscode.CompletionTriggerKind.Invoke)
                vscode.window.setStatusBarMessage(i18n.get(result?.reasons?.includes('parameter-file-required')
                    ? 'parameterFileRequired' : 'parameterScopeUnavailable'), 4000);
            return new vscode.CompletionList([], true);
        }
        const items = this.createItems(result.items, document, position, text, fieldStart, fieldEnd, start, end);
        return new vscode.CompletionList(items, result.incomplete);
    }

    private createItems(rows, document, position, text, fieldStart, fieldEnd, start, end) {
        const labels = displayPathLabels(rows.map(row => row.filePath).filter(Boolean));
        const fixedValue = Number.isFinite(fieldEnd) ? text.slice(fieldStart, fieldEnd).trim() : '';
        const replaceCell = /^-?&[A-Za-z0-9_]*$/.test(fixedValue);
        return rows.filter(item => ['I', 'R'].includes(item.parameterType)).map(row => {
            const external = row.filePath && normalizeMainDeckContextKey(row.filePath) !== normalizeMainDeckContextKey(document.uri.fsPath);
            const description = row.ambiguous ? i18n.get('parameterVaries') : external ? labels.get(row.filePath) : '';
            const item = new vscode.CompletionItem(description ? { label: row.name, description } : row.name, vscode.CompletionItemKind.Variable);
            item.sortText = (description ? '1' : '0') + row.name;
            if (replaceCell) {
                const value = (fixedValue.startsWith('-') ? '-&' : '&') + row.name;
                if (value.length > fieldEnd - fieldStart) return null;
                item.range = new vscode.Range(position.line, fieldStart, position.line, fieldEnd);
                item.insertText = value.padStart(fieldEnd - fieldStart);
                item.filterText = text.slice(fieldStart, start) + row.name;
            } else {
                if (start + row.name.length > fieldEnd) return null;
                // Keep fixed-width neighbours in place when a longer name uses existing padding.
                const replacementEnd = Number.isFinite(fieldEnd) ? Math.max(end, start + row.name.length) : end;
                if (replacementEnd > end && text.slice(end, replacementEnd).trim()) return null;
                item.range = new vscode.Range(position.line, start, position.line, replacementEnd);
                item.insertText = row.name.padEnd(replacementEnd - start);
            }
            item.detail = `${row.parameterType}${row.value !== null ? ` = ${row.value}` : ''}`;
            const md = new vscode.MarkdownString();
            if (row.ambiguous) md.appendText(i18n.get('parameterScopeAmbiguous'));
            else {
                md.appendText(`${row.filePath ? vscode.workspace.asRelativePath(row.filePath) : ''}:${(row.line ?? 0) + 1}`);
                md.appendMarkdown('\n\n'); md.appendText(i18n.get('rawValue', row.rawValue));
                md.appendMarkdown('\n\n'); md.appendText(row.value !== null
                    ? i18n.get('parameterCompletionValue', row.value) : i18n.get('hoverUnresolved'));
            }
            item.documentation = md;
            return item;
        }).filter(Boolean);
    }
}

async function withParameterReferenceProgress(operation, token) {
    const cancellation = new vscode.CancellationTokenSource();
    const subscription = token?.onCancellationRequested?.(() => cancellation.cancel());
    if (token?.isCancellationRequested) cancellation.cancel();
    let finish;
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const timer = setTimeout(() => {
        void vscode.window.withProgress({ location: vscode.ProgressLocation.Window,
            title: i18n.get('parameterQueryProgress') }, async (_progress, progressToken) => {
            const listener = progressToken.onCancellationRequested(() => cancellation.cancel());
            try { await settled; } finally { listener.dispose(); }
        }).catch(error => logDebug(`Parameter query progress: ${error?.message || error}`));
    }, 500);
    try {
        const result = await operation(cancellation.token);
        return cancellation.token.isCancellationRequested ? { status: 'cancelled' } : result;
    }
    finally { clearTimeout(timer); finish(); subscription?.dispose(); cancellation.dispose(); }
}

export function intersectParameters(pages) {
    const rest = pages.slice(1).map(page => new Map(page.items.map(row => [parameterKey(row.name), row])));
    const items = [];
    for (const row of pages[0].items) {
        const peers = rest.map(page => page.get(parameterKey(row.name)));
        if (peers.some(peer => peer?.parameterType !== row.parameterType)) continue;
        items.push(row.filePath && peers.every(peer => peer.filePath && normalizeMainDeckContextKey(peer.filePath) === normalizeMainDeckContextKey(row.filePath) && peer.line === row.line &&
            peer.value === row.value && peer.rawValue === row.rawValue) ? row :
            { ...row, ambiguous: true, filePath: null, line: null, value: null, rawValue: '' });
    }
    return { items: items.slice(0, 200), incomplete: items.length > 200 || pages.some(page => page.incomplete) };
}

async function queryVisibleParameterCompletions(document, position, prefix, token) {
    return queryScopedParameters(document, position, { mode: 'parameter-completion', prefix }, token);
}

async function queryScopedParameters(document, position, query, token) {
    if (!path.isAbsolute(document.uri.fsPath) || document.uri.scheme && document.uri.scheme !== 'file')
        return { status: 'unavailable', reasons: ['parameter-file-required'] };
    const main = getMainDeckContextForDocumentPath(document.uri.fsPath);
    const client = workspaceState.referenceQueryClient;
    if (!client) return null;
    if (main.state === 'ambiguous') {
        if (query.mode !== 'parameter-completion') return null;
        const roots = main.candidates.map(projectRootFile);
        const pages = [];
        for (const rootFile of roots) {
            if (token?.isCancellationRequested) return null;
            const items = [];
            let revision;
            while (true) {
                const page = await client.sourceAnalysis({ rootFile, scope: 'project', filePath: document.uri.fsPath,
                    line: position.line, character: position.character, ...query, offset: items.length, revision }, token);
                if (token?.isCancellationRequested || page?.status !== 'ready' || page.reasons?.length) return null;
                items.push(...page.items);
                if (!page.more) { pages.push({ items, incomplete: page.incomplete }); break; }
                revision = page.revision;
            }
        }
        const next = getMainDeckContextForDocumentPath(document.uri.fsPath);
        if (next.state !== 'ambiguous' || workspaceState.referenceQueryClient !== client ||
            JSON.stringify(next.candidates.map(projectRootFile)) !== JSON.stringify(roots)) return null;
        return { status: 'ready', ...intersectParameters(pages) };
    }
    const rootFile = main.project ? main.rootFile : document.uri.fsPath;
    const operation = queryToken => client.sourceAnalysis({ rootFile, scope: main.project ? 'project' : 'single-file',
        filePath: document.uri.fsPath, line: position.line, character: position.character, ...query }, queryToken);
    const result = query.references && vscode.window.withProgress && vscode.CancellationTokenSource
        ? await withParameterReferenceProgress(operation, token) : await operation(token);
    const next = getMainDeckContextForDocumentPath(document.uri.fsPath);
    return workspaceState.referenceQueryClient === client && next.state !== 'ambiguous' &&
        (next.project ? next.rootFile : document.uri.fsPath) === rootFile
        ? result && { ...result, referenceScopeLocal: !main.project, referenceRoot: main.project ? rootFile : undefined } : null;
}

class LsdynaParameterCodeLensProvider {
    constructor(readonly onDidChangeCodeLenses?: import('vscode').Event<void>) {}

    /**
     * Spawns CodeLenses for parameter definitions.
     *
     * @param {import('vscode').TextDocument} document - Document.
     * @returns {Promise<import('vscode').CodeLens[]>} CodeLenses.
     */
    async provideCodeLenses(document) {
        if (!getLsdynaConfigurationValue('codeLens.parameters', false, document.uri)) return [];
        const defs = findParameterDefinitions(document);
        if (!defs.size) return [];
        const current = createDocumentReadGuard(document);
        const editable = document.uri.scheme === 'file' && !await isDocumentReadonlyForAutomaticEdit(document);
        if (!current()) return [];
        const lenses = [];
        const rows = new Map<number, any[]>();
        for (const definitions of defs.values()) for (const def of definitions) {
            if (!rows.has(def.lineIndex)) rows.set(def.lineIndex, []);
            rows.get(def.lineIndex)!.push({ uri: document.uri.toString(), version: document.version,
                line: def.lineIndex, character: def.startChar, name: def.name });
        }
        for (const [line, targets] of rows) {
            targets.sort((a, b) => a.character - b.character);
            const pos = new vscode.Position(line, targets[0].character);
            const range = new vscode.Range(pos, pos);
            const count = targets.length > 1 ? i18n.get('renameParamCount', targets.length) + ' · ' : '';
            lenses.push(new vscode.CodeLens(range, {
                title: count + i18n.get('parameterFindReferences'), command: 'extension.parameterAction',
                arguments: [targets, 'references'],
            }));
            if (editable) lenses.push(new vscode.CodeLens(range, {
                title: i18n.get('renameAction'), command: 'extension.parameterAction', arguments: [targets, 'rename'],
            }));
        }
        return lenses;
    }
}

// A search stops at its first column-zero keyword in either direction. All
// indented candidates encountered before that boundary share one COMMENT state.
function navigationKeywordTest(getLine) {
    let opaque: boolean | undefined;
    return (line: number) => {
        const text = getLine(line);
        if (text.startsWith('*')) return isKeywordLineText(text);
        if (!isKeywordLineText(text)) return false;
        if (opaque === undefined) {
            const { classifyOpaqueCommentDirective } = require('../../../core/parser/opaqueCommentRange');
            opaque = false;
            for (let i = line - 1; i >= 0; i--) {
                const previous = getLine(i);
                if (!previous.startsWith('*')) continue;
                opaque = !!classifyOpaqueCommentDirective(previous);
                break;
            }
        }
        return !opaque;
    };
}

/**
 * Synchronously searches backward to locate the starting line of the enclosing keyword block.
 *
 * @param {number} lineCount - Document lines.
 * @param {function(number): string} getLine - Line retrieval callback.
 * @param {number} lineindex - Starting line index.
 * @returns {number} 0-indexed line index of keyword statement.
 */
function startLineOfCurrentKeywordFromLineReader(lineCount, getLine, lineindex) {
    const matches = navigationKeywordTest(getLine);
    for (let i = lineindex; i >= 0; i--) {
        if (matches(i)) return i;
    }
    throw new Error(i18n.get('notOnAnyKeyword'));
}

/**
 * Synchronously searches forward to locate the ending line of the enclosing keyword block.
 *
 * @param {number} lineCount - Document lines.
 * @param {function(number): string} getLine - Line retrieval callback.
 * @param {number} lineindex - Starting line index.
 * @returns {number} 0-indexed line index of keyword block end.
 */
function endLineOfCurrentKeywordFromLineReader(lineCount, getLine, lineindex) {
    const matches = navigationKeywordTest(getLine);
    for (let i = lineindex + 1; i < lineCount; i++) {
        if (matches(i)) return i - 1;
    }
    return lineCount - 1;
}

/**
 * Resolves the filename corresponding to an include keyword line.
 *
 * @param {number} lineCount - Total lines.
 * @param {function(number): string} getLine - Line reader callback.
 * @param {number} lineindex - Line index inside include block.
 * @param {string} basePath - Base directory path.
 * @returns {string} include filename.
 */
function getFilenameFromKeywordFromLineReader(lineCount, getLine, lineindex, basePath) {
    const { findEndDirectiveLine } = require('../../../core/parser/keywordValidator');
    if (lineindex >= findEndDirectiveLine({ lineCount, lineAt: i => ({ text: getLine(i) }) }))
        throw new Error(i18n.get('noFileToJumpTo'));
    const linestart = startLineOfCurrentKeywordFromLineReader(lineCount, getLine, lineindex);
    const keyword = classifyKeywordLine(getLine(linestart)).normalizedKeyword;
    if (keyword.startsWith('*INCLUDE_PATH')) {
        throw new Error(i18n.get('keywordHasNoFilenameCard'));
    }
    if (!keyword.startsWith('*INCLUDE')) {
        throw new Error(i18n.get('keywordNotSupported'));
    }

    const lineend = endLineOfCurrentKeywordFromLineReader(lineCount, getLine, linestart);
    const blockLen = lineend - linestart + 1;
    const { includeEntries: entries } = includeScanner.collectIncludeDirectivesFromLineReader(
        blockLen,
        i => getLine(linestart + i),
        basePath
    );
    const relIdx = lineindex - linestart;
    const currentEntry = entries.find(entry => includeScanner.includeEntryContainsLine(entry, relIdx));

    if (currentEntry) return currentEntry.fileName;
    if (entries.length > 0) return entries[0].fileName;
    throw new Error(i18n.get('noFileToJumpTo'));
}

function startLineOfCurrentKeyword(lines, lineindex) {
    return startLineOfCurrentKeywordFromLineReader(lines.length, i => lines[i], lineindex);
}

function endLineOfCurrentKeyword(lines, lineindex) {
    return endLineOfCurrentKeywordFromLineReader(lines.length, i => lines[i], lineindex);
}

function getFilenameFromKeyword(lines, lineindex) {
    return getFilenameFromKeywordFromLineReader(lines.length, i => lines[i], lineindex, '.');
}

function getFilenameFromDocument(document, lineindex) {
    return getFilenameFromKeywordFromLineReader(
        document.lineCount,
        i => document.lineAt(i).text,
        lineindex,
        path.dirname(document.uri.fsPath)
    );
}

/**
 * Iterates folders in path list to find where target file exists on disk.
 *
 * @param {string} filePath - Target file.
 * @param {string[]} paths - Ordered list of folders.
 * @returns {string} Absolute path.
 */
function searchFileFromPaths(filePath, paths) {
    for (const searchPath of paths) {
        const fullPath = path.resolve(searchPath, filePath);
        try { fs.accessSync(fullPath, fs.constants.F_OK); return fullPath; }
        catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error; }
    }
    throw Object.assign(new Error(i18n.get('fileNotFound', filePath)), { code: 'ENOENT' });
}

/**
 * Locates the next line starting with '*' (excluding currentLine).
 *
 * @param {number} lineCount - Total lines.
 * @param {function(number): string} getLine - Line reader.
 * @param {number} currentLine - Current line.
 * @returns {number} Next line index.
 */
function findNextKeywordFromLineReader(lineCount, getLine, currentLine) {
    const matches = navigationKeywordTest(getLine);
    for (let i = currentLine + 1; i < lineCount; i++) {
        if (matches(i)) return i;
    }
    throw new Error(i18n.get('noMoreKeywordsFound'));
}

function findNextKeyword(lines, currentLine) {
    return findNextKeywordFromLineReader(lines.length, i => lines[i], currentLine);
}

function findNextKeywordInDocument(document, currentLine) {
    return findNextKeywordFromLineReader(document.lineCount, i => document.lineAt(i).text, currentLine);
}

/**
 * Locates the previous line starting with '*' (excluding currentLine).
 *
 * @param {number} lineCount - Total lines.
 * @param {function(number): string} getLine - Line reader.
 * @param {number} currentLine - Current line.
 * @returns {number} Previous line index.
 */
function findPreviousKeywordFromLineReader(lineCount, getLine, currentLine) {
    const matches = navigationKeywordTest(getLine);
    for (let i = currentLine - 1; i >= 0; i--) {
        if (matches(i)) return i;
    }
    throw new Error(i18n.get('noPreviousKeywordsFound'));
}

function findPreviousKeyword(lines, currentLine) {
    return findPreviousKeywordFromLineReader(lines.length, i => lines[i], currentLine);
}

function findPreviousKeywordInDocument(document, currentLine) {
    return findPreviousKeywordFromLineReader(document.lineCount, i => document.lineAt(i).text, currentLine);
}

/**
 * Creates a debounced callback function for updating document views on typing.
 *
 * @param {function(): import('vscode').TextDocument|null} getActiveDocument - Gets current document.
 * @param {function(any): void} refreshDocument - Callback to trigger update.
 * @param {number} [delayMs=500] - Timer delay.
 * @param {function} [schedule=setTimeout] - Scheduling handle.
 * @param {function} [cancel=clearTimeout] - Cancellation handle.
 * @returns Debounced caller with a dispose method that cancels pending work.
 */
function createActiveDocumentDebouncer(getActiveDocument, refreshDocument, delayMs = 500, schedule = setTimeout, cancel = clearTimeout) {
    let timer;
    let disposed = false;
    return Object.assign((changedDocument) => {
        if (disposed) return;
        cancel(timer);
        timer = schedule(() => {
            if (!disposed && getActiveDocument() === changedDocument) {
                refreshDocument(changedDocument);
            }
        }, delayMs);
    }, { dispose() { disposed = true; cancel(timer); } });
}

// --- Shared include traversal ---

/**
 * Recursively scans files in project inclusion tree starting from a root.
 *
 * @param {string} rootPath - Main file path.
 * @param {function(number): void} [onProgress] - Progress listener callback.
 * @returns {Promise<string[]>} List of all dependency files found.
 */
async function collectIncludeFiles(rootPath, onProgress) {
    const visited = new Set();
    const queue = [rootPath];
    const files = [];
    while (queue.length > 0) {
        const filePath = queue.shift();
        if (visited.has(filePath)) continue;
        try { fs.accessSync(filePath, fs.constants.F_OK); }
        catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue; throw error; }
        visited.add(filePath);
        files.push(filePath);
        if (onProgress) onProgress(files.length);
    const { includeEntries, searchPaths } = await includeScanner.collectIncludeDirectivesFromFile(filePath);
        for (const { fileName } of includeEntries) {
            try { queue.push(searchFileFromPaths(fileName, searchPaths)); }
            catch (error) { if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error; }
        }
        await new Promise(r => setImmediate(r));
    }
    return files;
}

export {
    LsdynaParameterCodeLensProvider, LsdynaParameterCompletionProvider, collectIncludeFiles,
    createActiveDocumentDebouncer, endLineOfCurrentKeyword, endLineOfCurrentKeywordFromLineReader,
    findNextKeyword, findNextKeywordInDocument, findPreviousKeyword, findPreviousKeywordInDocument,
    getFilenameFromDocument, getFilenameFromKeyword, queryScopedParameters, searchFileFromPaths,
    startLineOfCurrentKeyword, startLineOfCurrentKeywordFromLineReader,
};
