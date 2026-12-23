import {
    documentPresentationCache, isKeywordLineText, isLsdynaFile,
} from '../workspace';
import {
    presentationBlockAtLine, shouldSkipAutomaticDocumentScan,
} from './documentPresentation';
const vscode = require('vscode');
const { LsdynaIncludeTreeProvider, normalizePathKey, formatBytes } = require('../../providers/includeTreeProvider');
const i18n = require('../../../core/i18n');
const fs = require('fs');
const path = require('path');
const {
    normalizeCustomKeywordEntry,
    addCustomValidKeyword,
    addManyCustomValidKeywords,
    removeCustomValidKeyword,
    isCoveredByCustomList,
    suggestPrefixWildcard,
} = require('../../services/customValidKeywords');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const keywordValidator = require('../../../core/parser/keywordValidator');
const includePathCompletion = require('../../../core/completion/includePathCompletion');

/**
 * File decorations provider for Include Tree views, overlaying warnings or success icons.
 * @implements {vscode.FileDecorationProvider}
 */
class LsdynaFileDecorationProvider {
    includeTreeProvider: any;
    _onDidChangeFileDecorations: any;
    onDidChangeFileDecorations: any;

    constructor(includeTreeProvider) {
        this.includeTreeProvider = includeTreeProvider;
        this._onDidChangeFileDecorations = new vscode.EventEmitter();
        this.onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
    }

    refresh() {
        this._onDidChangeFileDecorations.fire(undefined);
    }

    provideFileDecoration(uri) {
        if (uri.scheme !== 'file') return undefined;
        const key = normalizePathKey(uri.fsPath);

        if (this.includeTreeProvider.missingPaths.has(key)) {
            return {
                badge: '!',
                tooltip: i18n.get('includeDecorationMissing'),
                color: new vscode.ThemeColor('list.warningForeground')
            };
        }

        return undefined;
    }
}

/**
 * Quick fix: rewrite *INCLUDE path segments to match on-disk casing.
 * @implements {vscode.CodeActionProvider}
 */
function isCurrentIncludePathCaseDiagnostic(document, diagnostic) {
    const metadata = diagnostic && diagnostic.includePathCase;
    const diagnosticRange = diagnostic && diagnostic.range;
    if (
        !document ||
        !diagnosticRange ||
        !metadata ||
        !metadata.deckRelative ||
        !metadata.diskRelative ||
        !metadata.realPath ||
        !Array.isArray(metadata.edits) ||
        metadata.edits.length === 0
    ) {
        return false;
    }

    // Diagnostics are refreshed asynchronously. Never let an old range replace
    // text that the engineer has already changed.
    if (metadata.edits.some(edit =>
        !edit.range ||
        typeof edit.sourceText !== 'string' ||
        typeof edit.replacementText !== 'string' ||
        document.getText(edit.range) !== edit.sourceText
    )) {
        return false;
    }

    let actualRealPath;
    try {
        actualRealPath = fs.realpathSync.native(metadata.realPath);
        const stat = fs.statSync(actualRealPath);
        if (metadata.directory ? !stat.isDirectory() : !stat.isFile()) return false;
    } catch (_error) {
        // The include target may have been moved or removed after diagnostics ran.
        return false;
    }

    const normalizedExpected = path.normalize(metadata.diskRelative);
    const expectedIsAbsolute = path.isAbsolute(normalizedExpected);
    const expectedWithoutRoot = expectedIsAbsolute
        ? normalizedExpected.slice(path.parse(normalizedExpected).root.length)
        : normalizedExpected;
    const actualWithoutRoot = path.normalize(actualRealPath)
        .slice(path.parse(path.normalize(actualRealPath)).root.length);
    const splitSegments = value => String(value)
        .replace(/\\/g, '/')
        .split('/')
        .filter(Boolean);
    const expectedSegments = splitSegments(expectedWithoutRoot);
    const actualSegments = splitSegments(actualWithoutRoot);
    if (!expectedSegments.length || expectedSegments.length > actualSegments.length) {
        return false;
    }
    const actualTail = actualSegments.slice(-expectedSegments.length);
    if (!expectedSegments.every((segment, index) => segment === actualTail[index])) {
        return false;
    }
    return !expectedIsAbsolute || expectedSegments.length === actualSegments.length;
}

class LsdynaIncludePathCaseCodeActionProvider {
    /** @type {WeakMap<object, { document: object, diagnostic: object }>} */
    pendingResolutions = new WeakMap();

    provideCodeActions(document, range, context) {
        if (!document || !isLsdynaFile(document)) return [];
        const diagnostics = (context && context.diagnostics) || [];
        const actions = [];
        for (const diagnostic of diagnostics) {
            if (!diagnostic || diagnostic.code !== 'include-path-case-mismatch') continue;
            if (!diagnostic.range) continue;
            if (!isCurrentIncludePathCaseDiagnostic(document, diagnostic)) continue;
            const action = new vscode.CodeAction(
                i18n.get('includePathCaseFix'),
                vscode.CodeActionKind.QuickFix
            );
            action.diagnostics = [diagnostic];
            action.isPreferred = true;
            // Keep the action unresolved while it is displayed. VS Code calls
            // resolveCodeAction immediately before apply/preview, which gives us
            // a final chance to reject document or disk changes made while the
            // action widget was open.
            this.pendingResolutions.set(action, { document, diagnostic });
            actions.push(action);
        }
        return actions;
    }

    resolveCodeAction(action) {
        const pending = this.pendingResolutions.get(action);
        this.pendingResolutions.delete(action);
        if (!pending) return action;
        const { document, diagnostic } = pending;
        if (document.isClosed || !isCurrentIncludePathCaseDiagnostic(document, diagnostic)) {
            return action;
        }
        const edit = new vscode.WorkspaceEdit();
        for (const replacement of diagnostic.includePathCase.edits) {
            edit.replace(document.uri, replacement.range, replacement.replacementText);
        }
        action.edit = edit;
        return action;
    }
}

/**
 * Resolve a keyword argument from command invocations (hover/code action/editor).
 *
 * @param {any} arg
 * @returns {string|null} Normalized storage form like *FOO, or null.
 */
function resolveCustomValidKeywordArg(arg) {
    if (typeof arg === 'string' && arg.trim()) {
        return normalizeCustomKeywordEntry(arg);
    }
    if (arg && typeof arg === 'object') {
        if (typeof arg.keyword === 'string' && arg.keyword.trim()) {
            return normalizeCustomKeywordEntry(arg.keyword);
        }
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor || !editor.document) {
        return null;
    }
    const lineText = editor.document.lineAt(editor.selection.active.line).text;
    const classification = classifyKeywordLine(lineText);
    if (!classification.isKeyword) {
        return null;
    }
    const name = classification.normalizedKeyword
        ? classification.normalizedKeyword.replace(/^\*/, '')
        : '';
    return normalizeCustomKeywordEntry(name);
}

/**
 * Run add-custom-valid-keyword with toast / undo / optional mode & target.
 *
 * @param {any} arg
 * @returns {Promise<void>}
 */
async function handleAddCustomValidKeywordCommand(arg) {
    let keyword = null;
    let target = vscode.ConfigurationTarget.Global;
    let mode = 'exact';
    if (arg && typeof arg === 'object' && !Array.isArray(arg)) {
        keyword = resolveCustomValidKeywordArg(arg);
        if (arg.target === 'workspace' || arg.target === vscode.ConfigurationTarget.Workspace) {
            target = vscode.ConfigurationTarget.Workspace;
        }
        if (arg.mode === 'prefix' || arg.mode === 'custom' || arg.mode === 'exact') {
            mode = arg.mode;
        }
    } else {
        keyword = resolveCustomValidKeywordArg(arg);
    }
    if (!keyword) {
        vscode.window.showWarningMessage(i18n.get('customValidKeywordNeedKeyword'));
        return;
    }

    let entryToAdd = keyword;
    if (mode === 'prefix') {
        const suggested = suggestPrefixWildcard(keyword);
        if (suggested) {
            entryToAdd = suggested;
        } else {
            mode = 'custom';
        }
    }
    if (mode === 'custom') {
        const defaultValue = suggestPrefixWildcard(keyword) || `${keyword.endsWith('*') ? keyword : `${keyword}_*`}`.replace(/^\*?/, '*');
        const value = await vscode.window.showInputBox({
            title: i18n.get('addCustomValidKeywordPrefixAction'),
            prompt: i18n.get('customValidKeywordInputPrompt'),
            value: defaultValue,
            ignoreFocusOut: true,
            validateInput: (text) => normalizeCustomKeywordEntry(text)
                ? null
                : i18n.get('customValidKeywordInvalid'),
        });
        if (value == null) {
            return;
        }
        entryToAdd = normalizeCustomKeywordEntry(value);
        if (!entryToAdd) {
            vscode.window.showWarningMessage(i18n.get('customValidKeywordInvalid'));
            return;
        }
    }

    try {
        const result = await addCustomValidKeyword({ keyword: entryToAdd, target });
        if (result.status === 'invalid') {
            vscode.window.showWarningMessage(i18n.get('customValidKeywordInvalid'));
            return;
        }
        if (result.status === 'exists') {
            const manage = i18n.get('customValidKeywordManage');
            const choice = await vscode.window.showInformationMessage(
                i18n.get('customValidKeywordAlready', result.entry),
                manage
            );
            if (choice === manage) {
                await vscode.commands.executeCommand('extension.manageCustomValidKeywords');
            }
            return;
        }
        const undo = i18n.get('customValidKeywordUndo');
        const manage = i18n.get('customValidKeywordManage');
        const choice = await vscode.window.showInformationMessage(
            i18n.get('customValidKeywordAdded', result.entry),
            undo,
            manage
        );
        if (choice === undo) {
            const removed = await removeCustomValidKeyword({ keyword: result.entry, target });
            if (removed.ok) {
                vscode.window.showInformationMessage(i18n.get('customValidKeywordUndone', result.entry));
            }
        } else if (choice === manage) {
            await vscode.commands.executeCommand('extension.manageCustomValidKeywords');
        }
    } catch (error) {
        vscode.window.showErrorMessage(
            i18n.get('customValidKeywordAddFailed', error && error.message ? error.message : String(error))
        );
    }
}

/**
 * Collect unique unknown keyword storage entries from a document.
 * Prefers published diagnostics; falls back to the validator collector.
 *
 * @param {import('vscode').TextDocument} document
 * @returns {string[]}
 */
function collectUnknownKeywordsFromDocument(document) {
    if (!document) return [];
    /** @type {Set<string>} */
    const found: Set<string> = new Set();

    const pushRaw = (raw) => {
        const entry = normalizeCustomKeywordEntry(raw || '');
        if (entry) found.add(entry);
    };

    try {
        const published = typeof vscode.languages.getDiagnostics === 'function'
            ? vscode.languages.getDiagnostics(document.uri)
            : [];
        for (const diagnostic of published || []) {
            if (!diagnostic || diagnostic.code !== 'unknown-keyword') continue;
            if (diagnostic.source && diagnostic.source !== 'lsdyna') continue;
            const raw = diagnostic.unknownKeyword
                || (typeof diagnostic.message === 'string'
                    ? (diagnostic.message.match(/\*([A-Za-z0-9_+\-]+)/) || [])[1]
                    : null);
            pushRaw(raw);
        }
    } catch (_) {
        // ignore getDiagnostics failures in tests/mocks
    }

    if (found.size === 0) {
        const collected = keywordValidator.collectKeywordValidationDiagnostics(
            document,
            shouldSkipAutomaticDocumentScan
        );
        for (const diagnostic of collected || []) {
            if (!diagnostic || diagnostic.code !== 'unknown-keyword') continue;
            pushRaw(diagnostic.unknownKeyword);
        }
    }

    return [...found].sort((a, b) => a.localeCompare(b));
}

/**
 * Add every unknown keyword in the active (or given) document to the custom list.
 *
 * @param {any} arg
 * @returns {Promise<void>}
 */
async function handleAddAllUnknownKeywordsInFileCommand(arg) {
    let target = vscode.ConfigurationTarget.Global;
    if (arg && typeof arg === 'object') {
        if (arg.target === 'workspace' || arg.target === vscode.ConfigurationTarget.Workspace) {
            target = vscode.ConfigurationTarget.Workspace;
        }
    }

    const editor = vscode.window.activeTextEditor;
    const document = (arg && arg.document) || (editor && editor.document);
    if (!document || !isLsdynaFile(document)) {
        vscode.window.showWarningMessage(i18n.get('customValidKeywordNeedKeyword'));
        return;
    }

    const keywords = collectUnknownKeywordsFromDocument(document);
    if (keywords.length === 0) {
        vscode.window.showInformationMessage(i18n.get('customValidKeywordBatchEmpty'));
        return;
    }

    if (keywords.length >= 10) {
        const yes = i18n.get('customValidKeywordBatchConfirmYes');
        const choice = await vscode.window.showWarningMessage(
            i18n.get('customValidKeywordBatchConfirm', keywords.length),
            { modal: true },
            yes
        );
        if (choice !== yes) {
            return;
        }
    }

    try {
        const result = await addManyCustomValidKeywords({ keywords, target });
        if (result.status === 'none') {
            const manage = i18n.get('customValidKeywordManage');
            const choice = await vscode.window.showInformationMessage(
                i18n.get('customValidKeywordBatchNoneNew'),
                manage
            );
            if (choice === manage) {
                await vscode.commands.executeCommand('extension.manageCustomValidKeywords');
            }
            return;
        }
        const manage = i18n.get('customValidKeywordManage');
        const choice = await vscode.window.showInformationMessage(
            i18n.get('customValidKeywordBatchAdded', result.added.length, result.skipped.length),
            manage
        );
        if (choice === manage) {
            await vscode.commands.executeCommand('extension.manageCustomValidKeywords');
        }
    } catch (error) {
        vscode.window.showErrorMessage(
            i18n.get('customValidKeywordAddFailed', error && error.message ? error.message : String(error))
        );
    }
}

/**
 * Quick fixes for unknown-keyword diagnostics.
 * @implements {vscode.CodeActionProvider}
 */
function buildLowercaseKeywordQuickFix(document, diagnostic) {
    if (!diagnostic || diagnostic.code !== 'lowercase-keyword' || !document) return null;
    const text = document.getText(diagnostic.range);
    if (!text || text === text.toUpperCase()) return null;
    const action = new vscode.CodeAction(
        i18n.getLanguage() === 'zh-cn' ? `将关键字转为大写: ${text.toUpperCase()}` : `Convert keyword to uppercase: ${text.toUpperCase()}`,
        vscode.CodeActionKind.QuickFix,
    );
    action.diagnostics = [diagnostic]; action.isPreferred = true;
    action.edit = new vscode.WorkspaceEdit(); action.edit.replace(document.uri, diagnostic.range, text.toUpperCase());
    return action;
}

class LsdynaUnknownKeywordCodeActionProvider {
    provideCodeActions(document, range, context) {
        if (!document || !isLsdynaFile(document)) return [];
        const diagnostics = (context && context.diagnostics) || [];
        const actions = [];
        const seen = new Set();
        for (const diagnostic of diagnostics) {
            if (!diagnostic || diagnostic.code !== 'unknown-keyword') continue;
            const raw = diagnostic.unknownKeyword
                || (typeof diagnostic.message === 'string'
                    ? (diagnostic.message.match(/\*([A-Za-z0-9_+\-]+)/) || [])[1]
                    : null);
            const entry = normalizeCustomKeywordEntry(raw || '');
            if (!entry || seen.has(entry)) continue;
            seen.add(entry);

            const addExact = new vscode.CodeAction(
                i18n.get('addCustomValidKeywordAction') + `: ${entry}`,
                vscode.CodeActionKind.QuickFix
            );
            addExact.diagnostics = [diagnostic];
            addExact.isPreferred = true;
            addExact.command = {
                command: 'extension.addCustomValidKeyword',
                title: i18n.get('addCustomValidKeywordAction'),
                arguments: [{ keyword: entry, mode: 'exact', target: 'global' }],
            };
            actions.push(addExact);

            const addWorkspace = new vscode.CodeAction(
                i18n.get('addCustomValidKeywordWorkspaceAction') + `: ${entry}`,
                vscode.CodeActionKind.QuickFix
            );
            addWorkspace.diagnostics = [diagnostic];
            addWorkspace.command = {
                command: 'extension.addCustomValidKeyword',
                title: i18n.get('addCustomValidKeywordWorkspaceAction'),
                arguments: [{ keyword: entry, mode: 'exact', target: 'workspace' }],
            };
            actions.push(addWorkspace);

            const prefix = suggestPrefixWildcard(entry);
            if (prefix) {
                const addPrefix = new vscode.CodeAction(
                    i18n.get('addCustomValidKeywordPrefixAction') + `: ${prefix}`,
                    vscode.CodeActionKind.QuickFix
                );
                addPrefix.diagnostics = [diagnostic];
                addPrefix.command = {
                    command: 'extension.addCustomValidKeyword',
                    title: i18n.get('addCustomValidKeywordPrefixAction'),
                    arguments: [{ keyword: entry, mode: 'prefix', target: 'global' }],
                };
                actions.push(addPrefix);
            }
        }
        if (actions.length > 0) {
            const batch = new vscode.CodeAction(
                i18n.get('addAllUnknownKeywordsInFileAction'),
                vscode.CodeActionKind.QuickFix
            );
            batch.command = {
                command: 'extension.addAllUnknownKeywordsInFile',
                title: i18n.get('addAllUnknownKeywordsInFileAction'),
                arguments: [{ target: 'global' }],
            };
            actions.push(batch);

            const batchWorkspace = new vscode.CodeAction(
                i18n.get('addAllUnknownKeywordsInFileWorkspaceAction'),
                vscode.CodeActionKind.QuickFix
            );
            batchWorkspace.command = {
                command: 'extension.addAllUnknownKeywordsInFile',
                title: i18n.get('addAllUnknownKeywordsInFileWorkspaceAction'),
                arguments: [{ target: 'workspace' }],
            };
            actions.push(batchWorkspace);

            const manage = new vscode.CodeAction(
                i18n.get('customValidKeywordManage'),
                vscode.CodeActionKind.QuickFix
            );
            manage.command = {
                command: 'extension.manageCustomValidKeywords',
                title: i18n.get('customValidKeywordManage'),
            };
            actions.push(manage);
        }
        for (const diagnostic of diagnostics) {
            const fix = buildLowercaseKeywordQuickFix(document, diagnostic);
            if (fix) actions.push(fix);
        }
        return actions;
    }
}

/**
 * Whether cursor is on an *INCLUDE filename card (not *INCLUDE_PATH, not comments).
 * Shared by the completion provider and (P1) on-type triggerSuggest.
 *
 * @param {import('vscode').TextDocument} document
 * @param {import('vscode').Position} position
 * @returns {boolean}
 */
function isIncludeFilenameCompletionContext(document, position) {
    if (!document || !position) return false;
    const lineText = document.lineAt(position.line).text;
    const cached = documentPresentationCache.get(document);
    const block = cached?.ready && cached.version === document.version
        ? presentationBlockAtLine(cached.blocks, position.line) : null;
    if (cached?.ready && (!block || block.opaqueKind || !String(block.keyword).replace(/^\*/, '').startsWith('INCLUDE'))) return false;
    const linesBeforeAndCurrent = [];
    for (let i = block?.startLine || 0; i <= position.line; i++) {
        linesBeforeAndCurrent.push(document.lineAt(i).text);
    }
    return includePathCompletion.isIncludeFilenameLineContext({
        lineText,
        positionCharacter: position.character,
        linesBeforeAndCurrent,
        isKeywordLineText,
        classifyKeywordLine,
    });
}

function activeDocumentHasMultipleSelections(document) {
    const editor = vscode.window.activeTextEditor;
    return !!(
        editor &&
        editor.document === document &&
        Array.isArray(editor.selections) &&
        editor.selections.length !== 1
    );
}

export {
    LsdynaFileDecorationProvider, LsdynaIncludePathCaseCodeActionProvider,
    LsdynaUnknownKeywordCodeActionProvider, activeDocumentHasMultipleSelections,
    collectUnknownKeywordsFromDocument, handleAddAllUnknownKeywordsInFileCommand,
    handleAddCustomValidKeywordCommand, isIncludeFilenameCompletionContext, resolveCustomValidKeywordArg,
};
