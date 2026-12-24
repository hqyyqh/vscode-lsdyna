import { matchesFieldLocation } from '../presentation/fieldLocation';
import {
    isActiveLsdynaSemanticLocation, parseKeywordBlocksFromDocument, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    keywordHoverMarkdown, keywordOptionSummary, lookupKeywordInfo,
} from './keywordHelp';
import {
    HOVER_TRUST, getFieldData, hoverActionsState, keywordLineNameFromText,
} from '../workspace';
import {
    documentUriIdentity, fieldContextForLine, keywordStructureCatalog,
} from '../navigation/parameterContext';
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { stripKeywordInputFormatMarker } = require('../../../core/parser/inputFormat');
const {
    getCatalogInputFormCatalogV4,
} = require("../../../core/semantics/catalogInputFormCatalogV4");
const { suggestSimilarKeywords } = require('../../../core/keywordSuggest');
const keywordSchema = require('../../../core/keywordSchema');
import {
    buildManualChapterPickItems,
    pickManualChapter,
    escapeMarkdownLinkTitle,
    appendManualLinks,
    pickManualLocation,
} from './manualLinks';

import { inlineSemanticLabel } from './keywordSupport';
const manualIndexer = require('../../../core/manualIndexer');
const { normalizeCustomKeywordEntry, isCoveredByCustomList } = require('../../services/customValidKeywords');

function unknownKeywordHover(kwName, previewMd, document, line, detailed, request) {
    if (!detailed) return new vscode.Hover(compactHoverCard(`**${inlineSemanticLabel('*' + kwName)}**`, previewMd, kwName, request));
    const cleanKw = manualIndexer.cleanKeyword(kwName);
    const manuals = manualIndexer.getManualLocations(cleanKw);
    const fileCount = manualIndexer.getManualFilesCount();
    const hasManuals = manuals.length > 0;
    const notConfigured = fileCount === 0 && !require('./manualContext').hasManualReaderPack?.();
    const storageEntry = normalizeCustomKeywordEntry(kwName);
    const inCustomList = storageEntry ? isCoveredByCustomList(storageEntry) : false;

    const built = buildUnknownKeywordHoverMarkdown(kwName, {
        previewMd,
        storageEntry,
        inCustomList,
        document,
        line,
    });
    if (hasManuals || notConfigured || previewMd || storageEntry || built.suggestHelpKeyword || built.markdown.includes('command:extension.pickSimilarKeywordHelp')) {
        const md = new vscode.MarkdownString(built.markdown);
        md.isTrusted = HOVER_TRUST;
        md.supportThemeIcons = true;
        md.supportHtml = true;
        // Manual links for the suggested keyword when we embedded its help; else the typed name.
        appendManualLinks(md, built.suggestHelpKeyword || kwName);
        return new vscode.Hover(md);
    }
    return null;
}

class LsdynaKeywordOptionsCodeLensProvider {
    constructor(readonly onDidChangeCodeLenses?: import('vscode').Event<void>) {}
    provideCodeLenses(document) {
        if (!document || shouldSkipAutomaticDocumentScan(document)) return [];
        const showOnAll = getLsdynaConfigurationValue('codeLens.showOnAllKeywords', false, document.uri);
        if (!showOnAll) return [];

        const lenses = [];
        for (const block of parseKeywordBlocksFromDocument(document)) {
            if (block.opaqueKind) continue;
            const lineNum = block.startLine;
            const text = document.lineAt(lineNum).text;
            const classification = classifyKeywordLine(text);
            if (!classification.isKeyword || classification.rawKeyword.startsWith('**')) continue;
            const lookup = lookupKeywordInfo(keywordLineNameFromText(text));
            const recognition = require('../../../core/keywordRecognition');
            const name = keywordLineNameFromText(text);
            const hasBinding = recognition.hasExistingKeywordBinding(name);
            if (!hasBinding && !recognition.isBuiltInKeywordName(name)) continue;

            const range = new vscode.Range(lineNum, 0, lineNum, 0);

            const summary = lookup ? keywordOptionSummary(lookup.entry, lookup.canonicalName) : '';
            if (hasBinding) lenses.push(new vscode.CodeLens(range, {
                title: summary ? i18n.get('keywordOptionsCodeLensWithSummary', summary) : i18n.get('keywordOptionsCodeLens'),
                command: 'extension.lsdynaChooseKeywordOptions',
                arguments: [lineNum],
            }));

            lenses.push(new vscode.CodeLens(range, {
                title: i18n.get('selectKeywordCodeLens'),
                command: 'extension.selectKeyword',
                arguments: [lineNum],
            }));
            if (hasBinding) lenses.push(new vscode.CodeLens(range, {
                title: i18n.get('formatKeywordCodeLens'),
                command: 'extension.lsdynaFormatSelection',
                arguments: [lineNum],
            }));
        }
        return lenses;
    }
}

function appendKeywordHoverActions(md, lineNum, document, maintenance) {
    const args = encodeURIComponent(JSON.stringify([lineNum]));
    const actions = [];
    const recognition = require('../../../core/keywordRecognition');
    const name = keywordLineNameFromText(document.lineAt(lineNum).text);
    const hasBinding = recognition.hasExistingKeywordBinding(name);
    if (hasBinding) {
        const managerArgs = encodeURIComponent(JSON.stringify([{ uri: documentUriIdentity(document), documentVersion: document.version, keywordLine: lineNum }]));
        actions.push(
            `[${i18n.get('keywordHoverConfigureOptions')}](command:extension.lsdynaChooseKeywordOptions?${managerArgs} "${i18n.get('keywordHoverConfigureOptionsTooltip')}")`,
        );
    }
    actions.push(
        `[${i18n.get('keywordHoverSelectCards')}](command:extension.selectKeyword?${args} "${i18n.get('keywordHoverSelectCardsTooltip')}")`,
    );
    if (hasBinding || !recognition.isBuiltInKeywordName(name)) actions.push(
        `[${i18n.get('keywordHoverFormatCards')}](command:extension.lsdynaFormatSelection?${args} "${i18n.get('keywordHoverFormatCardsTooltip')}")`,
    );
    const commentAction = maintenance
        ? `[${maintenance.title}](command:extension.updateKeywordCards?${encodeURIComponent(JSON.stringify([maintenance.request]))})\n\n` : '';
    md.appendMarkdown(`\n\n---\n\n${commentAction}${actions.join(' &nbsp;|&nbsp; ')}`);
}

/**
 * Session cache: after medium-confidence "pick similar keyword", re-hover embeds that help.
 * Keyed by document URI + line + unknown keyword name.
 * @type {Map<string, string>}
 */
const similarKeywordHoverChoices = new Map();

/** Session mute for card-field hover help (restart clears). */
let sessionFieldHoverMuted = false;

/** Throttle re-enable hints: at most once per kind per session. */
const fieldHoverQuietHintShown = { session: false, global: false };

function isFieldHoverConfigEnabled(resource = undefined) {
    return getLsdynaConfigurationValue('enableFieldHover', true, resource) !== false;
}

function isFieldHoverEffective(resource = undefined) {
    return isFieldHoverConfigEnabled(resource) && !sessionFieldHoverMuted;
}

/**
 * @returns {'on'|'offSession'|'off'}
 */
function getFieldHoverMenuState(resource = undefined) {
    if (!isFieldHoverConfigEnabled(resource)) return 'off';
    if (sessionFieldHoverMuted) return 'offSession';
    return 'on';
}

function setSessionFieldHoverMutedForTesting(muted) {
    sessionFieldHoverMuted = !!muted;
}

function resetFieldHoverQuietStateForTesting() {
    sessionFieldHoverMuted = false;
    fieldHoverQuietHintShown.session = false;
    fieldHoverQuietHintShown.global = false;
}

function refreshFieldHoverQuietUi() {
    try {
        if (hoverActionsState.statusDashboardRef && typeof hoverActionsState.statusDashboardRef.scheduleRefresh === 'function') {
            hoverActionsState.statusDashboardRef.scheduleRefresh();
        }
    } catch (_) { /* ignore */ }
}

async function enableFieldHoverFromQuiet() {
    sessionFieldHoverMuted = false;
    const editor = vscode.window.activeTextEditor;
    const resource = editor && editor.document ? editor.document.uri : undefined;
    if (!isFieldHoverConfigEnabled(resource)) {
        const config = vscode.workspace.getConfiguration('lsdyna', resource);
        await config.update('enableFieldHover', true, vscode.ConfigurationTarget.Global);
    }
    refreshFieldHoverQuietUi();
}

async function maybeShowFieldHoverQuietHint(kind) {
    if (kind !== 'session' && kind !== 'global') return;
    if (fieldHoverQuietHintShown[kind]) return;
    fieldHoverQuietHintShown[kind] = true;
    const message = kind === 'session'
        ? i18n.get('fieldHoverMutedSessionMessage')
        : i18n.get('fieldHoverDisabledGlobalMessage');
    const reenable = i18n.get('fieldHoverReenableAction');
    const dismiss = i18n.get('fieldHoverDismissAction');
    const picked = await vscode.window.showInformationMessage(message, reenable, dismiss);
    if (picked === reenable) {
        await enableFieldHoverFromQuiet();
        vscode.window.setStatusBarMessage(i18n.get('fieldHoverEnabledToast'), 2500);
    }
}

async function handleMuteFieldHoverSession() {
    sessionFieldHoverMuted = true;
    refreshFieldHoverQuietUi();
    await maybeShowFieldHoverQuietHint('session');
}

async function handleDisableFieldHover() {
    sessionFieldHoverMuted = true;
    const editor = vscode.window.activeTextEditor;
    const resource = editor && editor.document ? editor.document.uri : undefined;
    const config = vscode.workspace.getConfiguration('lsdyna', resource);
    await config.update('enableFieldHover', false, vscode.ConfigurationTarget.Global);
    refreshFieldHoverQuietUi();
    await maybeShowFieldHoverQuietHint('global');
}

async function handleToggleFieldHover() {
    const editor = vscode.window.activeTextEditor;
    const resource = editor && editor.document ? editor.document.uri : undefined;
    if (isFieldHoverEffective(resource)) {
        // Menu: session mute only (do not write permanent off)
        sessionFieldHoverMuted = true;
        refreshFieldHoverQuietUi();
        await maybeShowFieldHoverQuietHint('session');
        return;
    }
    await enableFieldHoverFromQuiet();
    vscode.window.setStatusBarMessage(i18n.get('fieldHoverEnabledToast'), 2500);
}

function similarKeywordChoiceKey(document, line, unknownKeyword) {
    const uri = document && document.uri && document.uri.toString
        ? document.uri.toString()
        : String(document && document.fileName || '');
    return `${uri}::${line}::${String(unknownKeyword || '').toUpperCase()}`;
}

function rememberSimilarKeywordChoice(document, line, unknownKeyword, chosenKeyword) {
    const key = similarKeywordChoiceKey(document, line, unknownKeyword);
    if (!chosenKeyword) {
        similarKeywordHoverChoices.delete(key);
        return;
    }
    similarKeywordHoverChoices.set(key, String(chosenKeyword).toUpperCase().replace(/^\*/, ''));
}

function getRememberedSimilarKeywordChoice(document, line, unknownKeyword) {
    return similarKeywordHoverChoices.get(similarKeywordChoiceKey(document, line, unknownKeyword)) || null;
}

/**
 * Resolve schema lookup for a typed keyword, falling back to high-confidence /
 * user-picked similar keywords when the typed name is unknown.
 *
 * @param {any} document
 * @param {number} keywordLine
 * @param {string} [typedKwName]
 * @returns {{ typedName: string, lookup: any, suggestedName: string|null, viaSuggest: boolean }}
 */
function resolveKeywordLookupWithSuggest(document, keywordLine, typedKwName?: string) {
    let typedName = typedKwName;
    if (!typedName && document && typeof keywordLine === 'number' && keywordLine >= 0) {
        const text = document.lineAt(keywordLine).text.trim();
        typedName = text.startsWith('*') ? text.slice(1).toUpperCase().split(/[\s,]/)[0] : '';
    }
    typedName = stripKeywordInputFormatMarker(String(typedName || '').toUpperCase().replace(/^\*/, ''));

    const direct = typedName ? lookupKeywordInfo(typedName) : null;
    if (direct) {
        return { typedName, lookup: direct, suggestedName: null, viaSuggest: false };
    }

    // A catalogued identity without field geometry is not a spelling error.
    // Neither missing rules nor an unavailable catalog authorize another
    // keyword's field help, including a remembered suggestion.
    if (keywordStructureCatalog.hasKeywordIdentity(typedName) !== false) {
        return { typedName, lookup: null, suggestedName: null, viaSuggest: false };
    }
    try {
        if (getCatalogInputFormCatalogV4().formForKeyword(typedName))
            return { typedName, lookup: null, suggestedName: null, viaSuggest: false };
    } catch { return { typedName, lookup: null, suggestedName: null, viaSuggest: false }; }

    const preferred = document
        ? getRememberedSimilarKeywordChoice(document, keywordLine, typedName)
        : null;
    const suggest = suggestSimilarKeywords(typedName, preferred ? { preferredKeyword: preferred } : {});

    let suggestedName = null;
    if (preferred) {
        suggestedName = preferred;
    } else if (suggest.tier === 'high' && suggest.items[0]) {
        suggestedName = suggest.items[0].keyword;
    }

    if (!suggestedName) {
        return { typedName, lookup: null, suggestedName: null, viaSuggest: false };
    }

    const lookup = lookupKeywordInfo(suggestedName);
    if (!lookup) {
        return { typedName, lookup: null, suggestedName: null, viaSuggest: false };
    }
    return { typedName, lookup, suggestedName, viaSuggest: true };
}

/**
 * Card info for a data line, using similar-keyword override when the block keyword is unknown.
 * @param {any} document
 * @param {number} lineNum
 * @param {object} [schema]
 */
function getCardInfoForDocumentLineWithSuggest(document, lineNum, schema, options: any = {}): any {
    if (!matchesFieldLocation(options.location, document, lineNum) &&
        !isActiveLsdynaSemanticLocation(document, { line: lineNum, character: 0 })) {
        return { cardInfo: null, viaSuggest: false, reason: 'inactive-semantic-location' };
    }
    const fieldSchema = schema || getFieldData();
    const context = fieldContextForLine(document, lineNum, fieldSchema, { ...options, includeCommentHeaders: true });
    if (context.status !== 'resolved') return { cardInfo: null, viaSuggest: false, reason: context.reason };
    const direct = keywordSchema.resolveCardFromContext(context.context, fieldSchema);
    let cardInfo = direct.cardInfo || null;
    let viaSuggest = false;
    let suggestedName = null;
    if (!cardInfo && direct.reason === 'keyword-schema-unavailable') {
        const suggestion = resolveKeywordLookupWithSuggest(document, context.context.keywordLine);
        if (suggestion.viaSuggest && suggestion.suggestedName) {
            suggestedName = suggestion.suggestedName;
            cardInfo = keywordSchema.resolveCardFromContext(context.context, fieldSchema, suggestedName).cardInfo || null;
            viaSuggest = !!cardInfo;
        }
    }
    if (cardInfo) cardInfo = { ...cardInfo, cardCommentNotice: keywordSchema.assessCardComment(cardInfo, context.commentHeaders || []) };
    return {
        cardInfo, viaSuggest, suggestedName, keywordLine: context.context.keywordLine,
        typedName: classifyKeywordLine(context.context.keywordText).normalizedKeyword.replace(/^\*/, ''), reason: direct.reason,
        unsupportedOptions: direct.unsupportedOptions || [],
        prefixLayoutStatus: direct.reason === 'prefix-layout-unverified' ? 'unverified'
            : direct.reason === 'unsupported-keyword-option' ? 'unsupported-option' : undefined,
    };
}

/**
 * Build markdown for an unknown keyword hover, optionally embedding closest-keyword help.
 * @param {string} kwName
 * @param {object} [ctx]
 * @param {string} [ctx.previewMd]
 * @param {string|null} [ctx.storageEntry]
 * @param {boolean} [ctx.inCustomList]
 * @param {any} [ctx.document]
 * @param {number} [ctx.line]
 * @returns {{ markdown: string, suggestHelpKeyword: string|null }}
 */
function buildHoverInfoIcon(messages) {
    const title = (Array.isArray(messages) ? messages : [messages])
        .filter(Boolean)
        .map(text => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;'))
        .join('&#10;');
    return `<span title="${title}">$(info)</span>`;
}

function buildUnknownKeywordHoverMarkdown(kwName, ctx: any = {}) {
    const previewMd = ctx.previewMd || '';
    const storageEntry = ctx.storageEntry;
    const inCustomList = !!ctx.inCustomList;
    const document = ctx.document;
    const line = typeof ctx.line === 'number' ? ctx.line : 0;

    let detailMarkdown = '';
    const preferred = document
        ? getRememberedSimilarKeywordChoice(document, line, kwName)
        : null;
    const suggest = suggestSimilarKeywords(kwName, preferred ? { preferredKeyword: preferred } : {});
    let suggestHelpKeyword = null;

    if (preferred) {
        // User picked from medium list — always embed that help when resolvable.
        const pickLookup = lookupKeywordInfo(preferred);
        if (pickLookup) {
            suggestHelpKeyword = preferred;
            detailMarkdown = keywordHoverMarkdown(
                preferred,
                pickLookup.entry,
                pickLookup.activeOptions,
                pickLookup.canonicalName,
            );
        }
    } else if (suggest.tier === 'high' && suggest.items[0]) {
        const best = suggest.items[0].keyword;
        const bestLookup = lookupKeywordInfo(best);
        if (bestLookup) {
            suggestHelpKeyword = best;
            detailMarkdown = keywordHoverMarkdown(
                best,
                bestLookup.entry,
                bestLookup.activeOptions,
                bestLookup.canonicalName,
            );
        }
    } else if (suggest.tier === 'medium' && suggest.items.length > 0) {
        const pickArgs = encodeURIComponent(JSON.stringify([{
            keyword: kwName,
            line,
            uri: document?.uri?.toString(),
            suggestions: suggest.items.map(item => item.keyword),
        }]));
        detailMarkdown = `[$(search) ${i18n.get('unknownKeywordPickSimilarHelp')}](command:extension.pickSimilarKeywordHelp?${pickArgs} "${i18n.get('unknownKeywordPickSimilarHelp')}")`;
        const previewNames = suggest.items.slice(0, 3).map(item => `\\*${item.keyword}`).join(', ');
        if (previewNames) {
            detailMarkdown += `\n\n${previewNames}`;
        }
    }

    let header = detailMarkdown;
    if (previewMd) {
        header = header ? `${previewMd}\n\n---\n\n${header}` : previewMd;
    }

    if (inCustomList) {
        header += `${header ? '\n\n' : ''}$(check) ${i18n.get('customValidKeywordInList')}`;
    } else if (storageEntry) {
        const addArgs = encodeURIComponent(JSON.stringify([{
            keyword: storageEntry,
            mode: 'exact',
            target: 'global',
        }]));
        header += `${header ? '\n\n' : ''}[$(add) ${i18n.get('addCustomValidKeywordAction')}](command:extension.addCustomValidKeyword?${addArgs} "${i18n.get('addCustomValidKeywordAction')}")`;
    }
    return { markdown: header, suggestHelpKeyword };
}

/**
 * QuickPick similar keywords for medium-confidence unknown hover, then re-show hover.
 * @param {{ keyword?: string, line?: number, suggestions?: string[], uri?: string }} arg
 */
async function handlePickSimilarKeywordHelpCommand(arg) {
    const payload = arg && typeof arg === 'object' ? arg : {};
    const unknownKeyword = String(payload.keyword || '').replace(/^\*/, '');
    let suggestions = Array.isArray(payload.suggestions) ? payload.suggestions.map(s => String(s).replace(/^\*/, '')) : [];
    if (suggestions.length === 0 && unknownKeyword) {
        suggestions = suggestSimilarKeywords(unknownKeyword).items.map(item => item.keyword);
    }
    if (suggestions.length === 0) {
        return;
    }

    const initialEditor = vscode.window.activeTextEditor;
    const document = payload.uri
        ? vscode.workspace.textDocuments.find(document => document.uri.toString() === payload.uri)
        : initialEditor?.document;
    if (!document || document.isClosed) return;
    const line = typeof payload.line === 'number'
        ? payload.line
        : (initialEditor?.document === document ? initialEditor.selection.active.line : 0);
    if (!Number.isInteger(line) || line < 0 || line >= document.lineCount) return;
    const version = document.version;

    const items = suggestions.map(name => ({
        label: `*${name}`,
        keyword: name,
    }));
    const picked = await vscode.window.showQuickPick(items, {
        title: i18n.get('unknownKeywordPickSimilarTitle'),
        placeHolder: i18n.get('unknownKeywordPickSimilarPlaceholder'),
    });
    if (!picked || !picked.keyword || document.isClosed || document.version !== version || line >= document.lineCount) {
        return;
    }

    const editor = vscode.window.activeTextEditor;
    rememberSimilarKeywordChoice(document, line, unknownKeyword || picked.keyword, picked.keyword);
    if (editor?.document === document) {
        const pos = new vscode.Position(line, Math.min(1, document.lineAt(line).text.length));
        editor.selection = new vscode.Selection(pos, pos);
        try {
            await vscode.commands.executeCommand('editor.action.showHover');
        } catch {
            // Hover may be unavailable in tests / non-editor hosts.
        }
    }
}

/**
 * Hover provider delivering detailed keyword and card field documentation on mouse hover.
 * @implements {vscode.HoverProvider}
 */
let activeHoverRequest: any = null;

let hoverRequestSequence = 0;

function beginHoverRequest(document, position) {
    const previous = activeHoverRequest;
    if (previous?.document === document && previous.version === document.version &&
        previous.position.line === position.line && previous.position.character === position.character) return previous;
    return activeHoverRequest = { id: ++hoverRequestSequence, document, version: document.version,
        position, expanded: false, fieldHelpExpanded: false };
}

function findEditorForHoverRequest(request) {
    if (!request?.document) return null;
    if (vscode.window.activeTextEditor?.document === request.document) return vscode.window.activeTextEditor;
    return (vscode.window.visibleTextEditors || []).find(ed => ed?.document === request.document) || null;
}

function hoverRequestIsCurrent(request) {
    return request === activeHoverRequest && !request.document.isClosed &&
        request.version === request.document.version && Boolean(findEditorForHoverRequest(request));
}

async function toggleCurveHover(id) {
    const request = activeHoverRequest;
    if (!request || request.id !== id || !hoverRequestIsCurrent(request) || !request.curveViews) return false;
    request.curveViews.helpShown = !request.curveViews.helpShown;
    request.curveRefresh = true;
    const editor = findEditorForHoverRequest(request);
    if (!editor) return false;
    const position = new vscode.Position(request.position.line, request.position.character);
    if (editor.selection.active.line !== position.line || editor.selection.active.character !== position.character)
        editor.selection = new vscode.Selection(position, position);
    await vscode.commands.executeCommand('editor.action.hideHover');
    setTimeout(() => {
        if (!hoverRequestIsCurrent(request) || editor.selection.active.line !== position.line ||
            editor.selection.active.character !== position.character) { request.curveRefresh = false; return; }
        void Promise.resolve(vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' }))
            .catch(error => { request.curveRefresh = false; console.warn('[lsdyna] Could not switch curve Hover', error); });
    }, 0);
    return true;
}

async function handleHoverAction(id, more = false, fieldHelpOnly = false) {
    const request = activeHoverRequest;
    if (!request || request.id !== id || !hoverRequestIsCurrent(request)) return false;
    let action = 'details';
    if (more) {
        const choice = await vscode.window.showQuickPick([
            { label: `$(list-tree) ${i18n.get(request.expanded ? 'hoverCollapse' : 'hoverDetails')}`, action: 'details' },
            { label: `$(settings-gear) ${i18n.get('modifyManualPath')}`, action: 'extension.configureManualsDir' },
            { label: `$(bell-slash) ${i18n.get('fieldHoverQuietSessionLink')}`, action: 'extension.muteFieldHoverSession' },
            { label: `$(lock) ${i18n.get('fieldHoverDisableGlobalLink')}`, action: 'extension.disableFieldHover' },
        ], { placeHolder: i18n.get('hoverMore'), ignoreFocusOut: false });
        if (!choice || !hoverRequestIsCurrent(request)) return false;
        action = choice.action;
    }
    if (action !== 'details') return vscode.commands.executeCommand(action);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    if (!hoverRequestIsCurrent(request)) return false;
    if (fieldHelpOnly) request.fieldHelpExpanded = !request.fieldHelpExpanded;
    else request.expanded = !request.expanded;
    const editor = findEditorForHoverRequest(request);
    if (!editor) return false;
    const position = new vscode.Position(request.position.line, request.position.character);
    // Explicit detail navigation anchors the native hover at the requested field.
    // Restoring a different selection after showHover closes the native widget.
    if (editor.selection.active.line !== position.line || editor.selection.active.character !== position.character)
        editor.selection = new vscode.Selection(position, position);
    await vscode.commands.executeCommand('editor.action.hideHover');
    // Native command links finish dismissing the old hover after the handler returns.
    // Reopen on the next event turn, once that dismissal has completed.
    setTimeout(() => {
        if (hoverRequestIsCurrent(request) && editor.selection.active.line === position.line &&
            editor.selection.active.character === position.character)
            void Promise.resolve(vscode.commands.executeCommand('editor.action.showHover', { focus: 'autoFocusImmediately' }))
                .catch(error => console.warn('[lsdyna] Could not reopen hover details', error));
    }, 0);
    return true;
}

function compactHoverCard(title, body, keyword, request, actions = '') {
    const md = new vscode.MarkdownString(`${title}${actions ? ` &nbsp; ${actions}` : ''}`);
    md.isTrusted = HOVER_TRUST;
    md.supportHtml = true;
    md.supportThemeIcons = true;
    if (keyword) appendManualLinks(md, keyword, { compact: true });
    const args = encodeURIComponent(JSON.stringify([request.id]));
    md.appendMarkdown(` &nbsp; [$(ellipsis)](command:extension.hoverMore?${args} "${i18n.get('hoverMore')}")`);
    if (body) md.appendMarkdown(`\n\n${body}`);
    return md;
}

export {
    LsdynaKeywordOptionsCodeLensProvider, appendKeywordHoverActions, appendManualLinks, beginHoverRequest,
    unknownKeywordHover, buildHoverInfoIcon, buildManualChapterPickItems, buildUnknownKeywordHoverMarkdown, compactHoverCard,
    escapeMarkdownLinkTitle, getCardInfoForDocumentLineWithSuggest, getFieldHoverMenuState,
    handleDisableFieldHover, handleHoverAction, handleMuteFieldHoverSession,
    handlePickSimilarKeywordHelpCommand, handleToggleFieldHover, isFieldHoverEffective, pickManualChapter,
    pickManualLocation, rememberSimilarKeywordChoice, resetFieldHoverQuietStateForTesting,
    resolveKeywordLookupWithSuggest, setSessionFieldHoverMutedForTesting, toggleCurveHover,
};
