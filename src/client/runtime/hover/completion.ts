import { fieldScanBudget, resolveFieldLocation } from '../presentation/fieldLocation';
import { resolveFieldContextAsync } from './fieldContext';
import {
    activeDocumentHasMultipleSelections, isIncludeFilenameCompletionContext,
} from '../presentation/fileActions';
import {
    isActiveLsdynaSemanticLocation, prepareDocumentPresentation, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    HOVER_TRUST, createDocumentReadGuard, getFieldData, isKeywordLineText, keywordLineNameFromText,
    logDebug,
} from '../workspace';
import {
    getSearchPath,
} from '../project/includeSearchPaths';
import {
    fieldContextForLine,
} from '../navigation/parameterContext';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    inlineEditChoiceSession,
} from '../editing/choiceState';
import {
    buildOfficialFieldChoiceCompletionItems, prepareFieldInteraction,
} from '../editing/cardMaintenance';
import {
    buildFieldHelpMarkdown,
} from './keywordHelp';
const vscode = require('vscode');
const path = require('path');
const includePathCompletion = require('../../../core/completion/includePathCompletion');
const i18n = require('../../../core/i18n');
const keywordSchema = require('../../../core/keywordSchema');
const cardCellModel = require('../../../core/edit/cardCellModel');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const { generateCommentLine, resolveCommentCard } = require('../../../core/completion/fieldComment');
const { fieldTypeLabel } = require('../../../shared/fieldDisplayType');

/**
 * Autocomplete for *INCLUDE paths: browse-by-level (/ \) + bare-name search.
 * Inserts full relative paths with `/`. Does not rely on Ctrl+Space.
 * @implements {vscode.CompletionItemProvider}
 */
class LsdynaIncludeCompletionProvider {
    directoryOffer = null;
    async provideCompletionItems(document, position, token, context) {
        if (!document || !document.uri || !document.uri.fsPath) return [];
        if (activeDocumentHasMultipleSelections(document)) return [];
        if (shouldSkipAutomaticDocumentScan(document)) return [];
        const current = createDocumentReadGuard(document, token);
        if (!await prepareDocumentPresentation(document) || !current()) return [];
        if (!isIncludeFilenameCompletionContext(document, position)) return [];

        const lineText = document.lineAt(position.line).text;
        const trimmedStart = lineText.length - lineText.trimStart().length;
        if (position.character < trimmedStart) return [];

        const range = new vscode.Range(position.line, trimmedStart, position.line, position.character);
        const currentPrefix = lineText.slice(trimmedStart, position.character);

        const documentDir = path.dirname(document.uri.fsPath);
        const validPaths = includePathCompletion.resolveValidSearchDirs(
            getSearchPath(document),
            documentDir
        );
        if (validPaths.length === 0) {
            return new vscode.CompletionList([], true);
        }

        const { mode, entries } = includePathCompletion.collectIncludePathEntries(
            validPaths,
            currentPrefix
        );

        const items = [];
        const directoryEnd = position.character + (/^[\\/]/.test(lineText.slice(position.character)) ? 1 : 0);
        const prefixes = new Set<string>();
        this.directoryOffer = { uri: document.uri.toString(), line: position.line, suffix: lineText.slice(directoryEnd), prefixes };
        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            const kind = entry.kind === 'directory'
                ? vscode.CompletionItemKind.Folder
                : vscode.CompletionItemKind.File;
            const item = new vscode.CompletionItem(entry.relPath, kind);
            item.insertText = entry.relPath;
            // Browse candidates are already filtered by the current path segment. Give
            // them the same exact filter text so VS Code preserves the core natural order
            // and does not reject `/ma`, `\ma`, `./ma`, or mixed path prefixes.
            item.filterText = mode === 'browse'
                ? currentPrefix
                : entry.kind === 'file'
                    ? `${entry.relPath} ${path.posix.basename(entry.relPath)}`
                    : entry.relPath;
            item.documentation = entry.searchRoot;
            item.range = range;
            if (entry.kind === 'directory') {
                // Replace an existing separator at the caret as part of the directory.
                if (directoryEnd !== position.character) item.range = new vscode.Range(position.line, trimmedStart, position.line, directoryEnd);
                item.commitCharacters = ['/'];
                item.insertText = entry.relPath.slice(0, -1);
                prefixes.add(lineText.slice(0, trimmedStart) + item.insertText);
                // Argument-bearing item commands expire with the previous suggest list.
                item.command = { command: 'lsdyna.enterIncludeDirectory', title: '' };
            }
            if (mode === 'search' && typeof entry.score === 'number') {
                // Higher score → lower sortText for VS Code ordering
                item.sortText = String(1000 - Math.min(999, Math.round(entry.score))).padStart(4, '0')
                    + entry.relPath;
            } else {
                // Preserve directory-first natural ordering from listBrowseLevel.
                item.sortText = `0_${String(index).padStart(8, '0')}`;
            }
            items.push(item);
        }

        return new vscode.CompletionList(items, true);
    }
}

function getCardFieldsForLine(document, lineNum, purpose: 'cell-edit' | 'completion' = 'cell-edit') {
    const text = document?.lineAt(lineNum)?.text || '';
    if (!isActiveLsdynaSemanticLocation(document, { line: lineNum, character: text.length })) return null;
    const schema = getFieldData();
    const context = fieldContextForLine(document, lineNum, schema);
    if (context.status !== 'resolved') return null;
    return fieldsFromContext(document, context.context, schema, purpose);
}

function fieldsFromContext(document, context, schema, purpose: 'cell-edit' | 'completion') {
    const kwText = context.keywordText;

    const ignoreKeywords = getLsdynaConfigurationValue('ignoreFormattingKeywords', [], document.uri) || [];
    const kwTextUpper = kwText.toUpperCase();
    for (const prefix of ignoreKeywords) {
        if (kwTextUpper.startsWith(prefix.toUpperCase())) {
            return null;
        }
    }

    // The conversion picker needs template geometry for comma-delimited input;
    // semantic consumers use the strict resolver and never interpret these bytes as fixed cells.
    const info = keywordSchema.resolveCardFromContext(context, schema, null,
        purpose === 'cell-edit' ? 'cell-edit' : true).cardInfo;
    return info ? info.card : null;
}

/** Verified read ranges may support navigation without granting alignment/write authority. */
function getReadOnlyNavigationFields(document, lineNum) {
    const schema = getFieldData();
    const context = fieldContextForLine(document, lineNum, schema);
    if (context.status !== 'resolved') return null;
    const write = keywordSchema.resolveCardFromContext(context.context, schema, null, 'cell-edit');
    if (write.reason !== 'native-format-edit-binding-unverified') return null;
    const read = keywordSchema.resolveCardFromContext(context.context, schema);
    if (read.status !== 'resolved' || read.cardInfo?.isTextCard) return null;
    const card = read.cardInfo?.card;
    if (!card?.length || !card.every(field => field.nativeIdentity && field.nativeRange &&
        Number.isSafeInteger(field.nativeRange.start) && Number.isSafeInteger(field.nativeRange.end))) return null;
    // Read-only navigation cannot create absent trailing cells by padding source text.
    const text = context.context.currentText;
    const fixed = ['standard', 'long', 'i10'].includes(read.cardInfo.inputFormat);
    const visible = card.flatMap((field, index) => {
        const { start, end } = field.nativeRange;
        if (start >= text.length) return [];
        return [{ ...field, selectionStart: cardCellModel.navSelectionStart(text, start, end, fixed && index > 0) }];
    });
    return visible.length ? visible : null;
}

const globalLongFormatCache = new WeakMap();

/**
 * Whether the deck's `*KEYWORD` header enables deck-wide long format (`LONG=Y/S`).
 * `*KEYWORD` is the first keyword in a valid deck, so we only scan from the top to
 * the first keyword line. Cached per document version to avoid rescanning per line.
 *
 * @param {import('vscode').TextDocument} document
 * @returns {boolean}
 */
function documentUsesGlobalLongFormat(document) {
    if (!document) return false;
    const cached = globalLongFormatCache.get(document);
    if (cached && cached.version === document.version) return cached.value;

    let value = false;
    const maxScan = Math.min(document.lineCount, 200);
    for (let i = 0; i < maxScan; i++) {
        const text = document.lineAt(i).text;
        if (!isKeywordLineText(text)) continue;
        const kw = classifyKeywordLine(text).normalizedKeyword;
        if (kw === '*KEYWORD') {
            value = keywordSchema.isLongFormatKeyword(text);
        }
        // First keyword line decides: if it is *KEYWORD we read its LONG option;
        // otherwise there is no deck-wide long header to honor.
        break;
    }

    globalLongFormatCache.set(document, { version: document.version, value });
    return value;
}

const unsafeFormatNoticeShown = new Set();

function notifyUnsafeFormatOnce(document) {
    try {
        const key = document?.uri?.toString?.() || document?.uri?.fsPath || '';
        if (unsafeFormatNoticeShown.has(key)) return;
        unsafeFormatNoticeShown.add(key);
        vscode.window.setStatusBarMessage(i18n.get('unsafeFormatSkipped'), 6000);
    } catch (_) {
        // status message is best-effort; preserving the line is the safety boundary
    }
}

function isFieldHeaderCommentLine(text) {
    return String(text || '').trimStart().startsWith('$#');
}

function findNextDataLineInKeywordBlock(document, startLine) {
    for (let i = Math.max(0, startLine); i < document.lineCount; i++) {
        const text = document.lineAt(i).text;
        if (isKeywordLineText(text)) return null;
        if (!String(text || '').trimStart().startsWith('$')) return i;
    }
    return null;
}

// Template numbering skips all whitespace-prefixed comments, including tabs.
// Core record ordinals use the native reader's narrower ASCII-space rule.
const templateCursor = new WeakMap<object, { version: number; keyword: number; line: number; count: number }>();

async function scanCompletionRows(document, start, end, current, template = false) {
    const previous = template && templateCursor.get(document);
    const reuse = previous && previous.version === document.version && Number.isInteger(document.version)
        && previous.keyword === start && previous.line <= end;
    let count = reuse ? previous.count : 0;
    const shouldYield = fieldScanBudget();
    for (let i = reuse ? previous.line + 1 : start; i <= end; i++) {
        const text = document.lineAt(i).text;
        if (text.length > 64 * 1024 || isKeywordLineText(text) || text.startsWith('*')) return null;
        if (!text.trimStart().startsWith('$')) {
            if (!template) return i;
            count++;
        }
        if (shouldYield(text)) {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (!current()) return null;
        }
    }
    if (!template) return null;
    templateCursor.set(document, { version: document.version, keyword: start, line: end, count });
    return Math.max(0, count - 1);
}

async function completeFieldHeader(document, position, token, current, options) {
    const { keywordLine } = options;
    const line = document.lineAt(position.line);
    const targetLineNum = await scanCompletionRows(document, position.line + 1, document.lineCount - 1, current);
    if (targetLineNum === null || !current()) return [];

    const targetPosition = { line: targetLineNum, character: 0 };
    const targetLocation = await resolveFieldLocation(document, targetPosition, token);
    if (!current() || targetLocation.status !== 'resolved' || targetLocation.keywordLine !== keywordLine) return [];
    const targetOptions = { ...options, location: targetLocation };
    if (!await prepareFieldInteraction(document, targetPosition, targetOptions) || !current()) return [];
    const target = await resolveFieldContextAsync(document, targetLineNum, getFieldData(), targetOptions);
    if (!current()) return [];
    const card = target.status === 'resolved' ? resolveCommentCard(target.context, getFieldData()).cardInfo?.card : null;
    if (!card || card.length === 0) return [];

    const commentText = generateCommentLine(card);
    if (!commentText) return [];

    const item = new vscode.CompletionItem(commentText.trimEnd(), vscode.CompletionItemKind.Snippet);
    item.documentation = new vscode.MarkdownString(`**${i18n.get('fieldCommentCompletionTitle')}**\n\n${i18n.get('fieldCommentCompletionInsertHint')}\n\`\`\`lsdyna\n${commentText}\n\`\`\``);
    item.insertText = commentText;
    item.range = new vscode.Range(position.line, 0, position.line, line.text.length);

    return [item];
}

class LsdynaFieldCompletionProvider {
    async provideCompletionItems(document, position, token, context) {
        if (inlineEditChoiceSession) return [];
        if (activeDocumentHasMultipleSelections(document)) return [];
        if (!document || shouldSkipAutomaticDocumentScan(document)) return [];
        const current = createDocumentReadGuard(document, token);
        const location = await resolveFieldLocation(document, position, token);
        if (!current() || location.status !== 'resolved') return [];
        const { keywordLine } = location;
        const options = { location, keywordLine, cancellationToken: token };
        if (!await prepareFieldInteraction(document, position, options) || !current()) return [];

        const line = document.lineAt(position.line);
        const text = line.text;
        const trimmed = text.trimStart();
        const textBeforeCursor = text.slice(0, position.character).trim();
        const isCommentTrigger = textBeforeCursor === '$' || textBeforeCursor === '$#';
        if (isKeywordLineText(text) || (trimmed.startsWith('$') && !isCommentTrigger)) return [];
        const fieldContext = await resolveFieldContextAsync(document, position.line, getFieldData(), options);
        if (!current()) return [];
        const textCardInfo = fieldContext.status === 'resolved'
            ? keywordSchema.resolveCardFromContext(fieldContext.context, getFieldData()).cardInfo : null;

        if (textCardInfo?.isTextCard) return [];

        if (isCommentTrigger) return completeFieldHeader(document, position, token, current, options);

        if (fieldContext.status !== 'resolved') return [];
        const card = fieldsFromContext(document, fieldContext.context, getFieldData(), 'completion');
        if (!card || card.length === 0) return [];

        // Skip completions for title/filename fields (single wide field)
        if (card.length === 1 && card[0].w >= 40) return [];

        const items = buildOfficialFieldChoiceCompletionItems(
            document,
            position,
            context,
            textCardInfo,
            keywordLine,
        );

        // 1. Row Card Template (Only when line is empty or near the beginning)
        if (position.character <= 1) {
            // Counting the ordinal may walk a long repeating block. It is only
            // presentation metadata for the row template, so never pay that cost
            // for ordinary in-cell value completion.
            const displayIndex = await scanCompletionRows(document, keywordLine + 1, position.line, current, true);
            if (displayIndex === null || !current()) return [];
            const templateItem = new vscode.CompletionItem(
                i18n.get('rowTemplateLabel', displayIndex + 1),
                vscode.CompletionItemKind.Snippet
            );
            templateItem.documentation = new vscode.MarkdownString(i18n.get('rowTemplateDocumentation'));

            const template = require('../../../core/completion/recordTemplate').recordTemplate(card.map(field => ({
                name: field.n, position: field.p, width: field.w, type: field.t, displayType: field.displayType, defaultValue: field.d,
            })));
            if (!template) return items;
            templateItem.insertText = new vscode.SnippetString(template.snippet);
            // Ensure template is sorted at top
            templateItem.sortText = '0_' + displayIndex;
            items.push(templateItem);
        }

        // 2. Individual Aligned Fields
        const col = position.character;
        for (let j = 0; j < card.length; j++) {
            const f = card[j];
            if (col <= f.p) {
                const padding = f.p - col;
                const label = i18n.get('fieldCompletionLabel', f.n, f.p + 1, f.p + f.w);
                const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Field);
                const type = fieldTypeLabel(f.displayType, i18n.getLanguage() === 'zh-cn');
                if (type) item.detail = type;
                const completionKeyword = keywordLine !== null
                    ? keywordLineNameFromText(document.lineAt(keywordLine).text)
                    : '';
                const helpMd = buildFieldHelpMarkdown(f, {
                    keyword: completionKeyword,
                    cardIndex: textCardInfo?.cardIndex || 1,
                    fieldIndex: j,
                });
                if (helpMd) {
                    const doc = new vscode.MarkdownString(helpMd);
                    doc.supportThemeIcons = true;
                    doc.supportHtml = true;
                    doc.isTrusted = HOVER_TRUST;
                    item.documentation = doc;
                }

                const template = require('../../../core/completion/recordTemplate').recordTemplate([{
                    name: f.n, position: 0, width: f.w, type: f.t, displayType: f.displayType, defaultValue: f.d,
                }]);
                if (!template) continue;
                const insertText = ' '.repeat(padding) + template.snippet;
                item.insertText = new vscode.SnippetString(insertText);
                item.range = new vscode.Range(position.line, col, position.line, col);
                // Sort individual fields in order of column position
                item.sortText = '1_' + String(f.p).padStart(3, '0');
                items.push(item);
            }
        }

        return items;
    }
}

const snippetFile = path.resolve(__dirname, '../../../../snippets/lsdyna.json');

let keywordSnippets = null;

class LsdynaKeywordCompletionProvider {
    provideCompletionItems(document, position, token, context) {
        if (inlineEditChoiceSession) return [];
        if (activeDocumentHasMultipleSelections(document)) return [];
        if (!document || shouldSkipAutomaticDocumentScan(document)) return [];
        if (!isActiveLsdynaSemanticLocation(document, position)) return [];

        const line = document.lineAt(position.line);
        const textBeforeCursor = line.text.slice(0, position.character);

        if (!isKeywordLineText(textBeforeCursor)) {
            return [];
        }

        if (!keywordSnippets) {
            try {
                const fs = require('fs');
                const data = fs.readFileSync(snippetFile, 'utf8');
                const parsed = JSON.parse(data);
                keywordSnippets = [];
                for (const key in parsed) {
                    const snippet = parsed[key];
                    if (!snippet.prefix || snippet.prefix.length === 0) continue;
                    const item = new vscode.CompletionItem(snippet.prefix[0], vscode.CompletionItemKind.Snippet);
                    let bodyStr = snippet.body.join('\n');
                    // Remove the extra newline before $0 at the end of the snippet
                    bodyStr = bodyStr.replace(/\n\$0$/, '$0');

                    // Remove leading '*' from the snippet body to prevent double '**'
                    if (bodyStr.startsWith('*')) {
                        bodyStr = bodyStr.substring(1);
                    }

                    item.insertText = new vscode.SnippetString(bodyStr);
                    if (snippet.description) {
                        item.documentation = new vscode.MarkdownString(snippet.description);
                    }
                    keywordSnippets.push(item);
                }
            } catch (e) {
                logDebug('Failed to load LS-DYNA snippets: ' + e.message);
                keywordSnippets = [];
            }
        }

        return keywordSnippets;
    }
}

const autoIndentEditBarriers = new WeakMap<object, Promise<void>>();

export {
    LsdynaFieldCompletionProvider, LsdynaIncludeCompletionProvider, LsdynaKeywordCompletionProvider,
    autoIndentEditBarriers, documentUsesGlobalLongFormat, findNextDataLineInKeywordBlock,
    getCardFieldsForLine, getReadOnlyNavigationFields, isFieldHeaderCommentLine, notifyUnsafeFormatOnce,
};
