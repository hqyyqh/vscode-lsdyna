import { matchesFieldLocation } from '../presentation/fieldLocation';
import {
    isActiveLsdynaSemanticLocation, prepareDocumentPresentation, shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    getDocumentParameterSymbols,
} from '../project/projectCache';
import {
    documentUsesGlobalLongFormat,
} from '../hover/completion';
import {
    findEnclosingKeywordLine,
} from '../hover/fieldContext';
import {
    createDocumentReadGuard, getFieldData,
} from '../workspace';
import {
    queryScopedParameters,
} from './parameterCompletion';
import {
    resolveFieldReferenceNavigation, resolveRegistryReferenceNetwork,
} from './referenceNavigation';
import {
    findParameterDefinitions,
} from './parameterDefinitions';
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const vscode = require('vscode');
const {
    isValidParameterName, classifyParameterKeyword, parseParameterDataLine,
} = require('../../../core/parser/parameterSyntax');
const i18n = require('../../../core/i18n');
const {
    buildReferenceHoverSection,
    buildDefinitionHoverSection,
    buildCompactReferenceHover,
    uncertaintyReasonLabel,
} = require('../../../core/references/fieldReferenceHover');
const keywordSchema = require('../../../core/keywordSchema');

const parameterNavigationState = {
    parameterReferenceQuery: 0,
    parameterReferenceDocument: undefined,
};

/**
 * Scans parameters referenced via '&name' or bare names inside expressions.
 *
 * @param {import('vscode').TextDocument} document - Document to scan.
 * @returns {Array<{
 *   name: string,
 *   lineIndex: number,
 *   startChar: number,
 *   length: number,
 *   nameStartChar: number,
 *   nameLength: number,
 *   syntax: 'ampersand'|'bare'
 * }>} Reference locations list.
 */
function findParameterReferences(document) {
    if (shouldSkipAutomaticDocumentScan(document)) return [];
    return getDocumentParameterSymbols(document).references;
}

/**
 * Finds the parameter name and token range under the cursor position.
 *
 * @param {import('vscode').TextDocument} document - Target document.
 * @param {import('vscode').Position} position - Editor position.
 * @returns {{ name: string, range: import('vscode').Range }|null} Active parameter token, or null.
 */
function getParameterAtCursor(document, position, location?) {
    if (shouldSkipAutomaticDocumentScan(document)) return null;
    if (!matchesFieldLocation(location, document, position.line) && !isActiveLsdynaSemanticLocation(document, position)) return null;
    const text = document.lineAt(position.line).text;
    // Parameter symbols cannot occur in headers/comments or wholly numeric records.
    if (classifyKeywordLine(text).isKeyword || text.trimStart().startsWith('$') || !/[A-Za-z_]/.test(text)) return null;
    const symbols = getDocumentParameterSymbols(document);
    for (const definition of symbols.definitionList) {
        if (definition.lineIndex !== position.line) continue;
        const endChar = definition.startChar + definition.length;
        if (position.character >= definition.startChar && position.character < endChar) {
            const range = new vscode.Range(
                position.line,
                definition.startChar,
                position.line,
                endChar,
            );
            return {
                name: definition.name,
                range,
                fullRange: range,
                kind: 'definition',
            };
        }
    }
    for (const reference of symbols.references) {
        if (reference.lineIndex !== position.line) continue;
        const fullEndChar = reference.startChar + reference.length;
        if (position.character < reference.startChar || position.character >= fullEndChar) continue;
        const nameRange = new vscode.Range(
            position.line,
            reference.nameStartChar,
            position.line,
            reference.nameStartChar + reference.nameLength,
        );
        return {
            name: document.lineAt(position.line).text.slice(
                reference.nameStartChar,
                reference.nameStartChar + reference.nameLength,
            ),
            range: nameRange,
            fullRange: new vscode.Range(
                position.line,
                reference.startChar,
                position.line,
                fullEndChar,
            ),
            kind: 'reference',
            syntax: reference.syntax,
        };
    }
    return null;
}

// --- Parameter providers ---

/** Read only the current record/expression, including names declared in another file. */
function getScopedParameterAtCursor(document, position) {
    if (shouldSkipAutomaticDocumentScan(document) || !isActiveLsdynaSemanticLocation(document, position)) return null;
    const text = document.lineAt(position.line).text;
    if (text.length > 64 * 1024) return null;
    if (/^\s*[$*]/.test(text)) return null;
    const word = /[A-Za-z_][A-Za-z0-9_]{0,8}/g;
    let candidate;
    for (const match of text.matchAll(word)) if (position.character >= match.index &&
        position.character < match.index + match[0].length) candidate = match[0];
    const { createParameterLineScanner } = require('../../../core/parser/parameterScanner');
    const { scanBareParameterReferences } = require('../../../core/parser/parameterSyntax');
    const scan = createParameterLineScanner(false);
    scan(documentUsesGlobalLongFormat(document) ? '*KEYWORD LONG=Y' : '*KEYWORD', -1);
    const keywordLine = findEnclosingKeywordLine(document, position.line);
    if (keywordLine === null) return null;
    const keyword = document.lineAt(keywordLine).text;
    scan(keyword, keywordLine);
    if (classifyParameterKeyword(keyword)?.expression) {
        if (position.line - keywordLine > 240) return null;
        let characters = 0;
        for (let line = keywordLine + 1; line < position.line; line++) {
            const preceding = document.lineAt(line).text;
            if ((characters += preceding.length) > 256 * 1024) return null;
            scan(preceding, line);
        }
    }
    const symbols = scan(text, position.line);
    const definition = symbols.definitions.find(def => position.character >= def.startChar &&
        position.character < def.startChar + def.length);
    if (definition) return { name: definition.normalizedName, declaration: true };
    const references = [...symbols.references, ...symbols.expressionSegments.flatMap(segment =>
        scanBareParameterReferences(segment, new Set(candidate ? [candidate] : [])))];
    const reference = references.find(ref => position.character >= ref.startChar && position.character < ref.startChar + ref.length);
    return reference ? { name: reference.name, declaration: false } : null;
}

let parameterReferenceStatus;

function clearParameterReferenceStatus() {
    parameterReferenceStatus?.dispose();
    parameterReferenceStatus = undefined;
}

function showParameterReferenceStatus(key, ...args) {
    clearParameterReferenceStatus();
    parameterReferenceStatus = vscode.window.setStatusBarMessage(i18n.get(key, ...args));
}

async function resolveScopedParameterLocations(document, position, param, references, includeDeclaration, token) {
    const queryId = references ? ++parameterNavigationState.parameterReferenceQuery : 0;
    if (references) {
        parameterNavigationState.parameterReferenceDocument = document;
        clearParameterReferenceStatus();
    }
    const current = createDocumentReadGuard(document);
    const result = await queryScopedParameters(document, position, {
        mode: 'parameter-navigation', ...param, references, includeDeclaration,
    }, token);
    if (!current() || token?.isCancellationRequested || result?.status === 'cancelled' ||
        references && queryId !== parameterNavigationState.parameterReferenceQuery) return [];
    // Definition providers also run for Ctrl-hover; keep those notices unobtrusive.
    const notify = message => vscode.window.setStatusBarMessage(message, 6000);
    const notices = [];
    if (references) {
        const count = result?.status === 'ready' ? result.items.length : 0;
        const usage = i18n.get(count === 1 ? 'parameterUsageOne' : 'parameterUsageMany', count);
        if (result?.status !== 'ready' || result.incomplete) {
            showParameterReferenceStatus(result?.status === 'limited' || result?.reasons?.some(reason =>
                ['source-analysis-budget', 'parameter-reference-limit'].includes(reason))
                ? 'parameterReferencesLimitStatus' : 'parameterReferencesIncompleteStatus', usage);
        } else if (count === 0) {
            showParameterReferenceStatus(result.referenceScopeLocal ? 'parameterReferencesLocalEmpty' : 'parameterReferencesEmpty');
        } else showParameterReferenceStatus(result.referenceScopeLocal
            ? 'parameterReferencesLocalStatus' : 'parameterReferencesCountStatus', usage);
    } else if (result?.status !== 'ready' || result.incomplete) {
        notices.push(i18n.get(result?.status === 'limited' || result?.reasons?.some(reason =>
            ['source-analysis-budget', 'parameter-reference-limit'].includes(reason)) ? 'parameterQueryLimited'
            : result?.items?.length ? 'parameterReferencesPartial'
            : result?.reasons?.includes('parameter-file-required') ? 'parameterFileRequired'
                : result?.reasons?.includes('parameter-definition-unavailable') ? 'parameterDefinitionUnavailable' : 'parameterScopeUnavailable'));
    }
    if (!references && result?.ambiguous) notices.push(i18n.get('parameterNavigationAmbiguous'));
    if (notices.length) notify(notices.join(' '));
    if (result?.status !== 'ready') return [];
    return result.items.map(row => new vscode.Location(vscode.Uri.file(row.filePath),
        new vscode.Range(row.line, row.startCharacter, row.line, row.endCharacter)));
}

/**
 * Provider to support 'Go to Definition' command for parameter names.
 * @implements {vscode.DefinitionProvider}
 */
class LsdynaDefinitionProvider {
    /**
     * Resolves parameter definition target location.
     *
     * @param {import('vscode').TextDocument} document - Document.
     * @param {import('vscode').Position} position - Position.
     * @param {import('vscode').CancellationToken} [token] - Cancellation token.
     * @returns {import('vscode').Definition|Promise<import('vscode').Definition|null>|null} definition destination.
     */
    async provideDefinition(document, position, token) {
        const current = createDocumentReadGuard(document);
        if (token?.isCancellationRequested || !await prepareDocumentPresentation(document) || !current()) return null;
        const param = getScopedParameterAtCursor(document, position);
        if (param) {
            const locations = await resolveScopedParameterLocations(document, position, param, false, true, token);
            return locations.length === 1 ? locations[0] : locations.length ? locations : null;
        }
        return this.provideFieldDefinition(document, position, token);
    }

    async provideFieldDefinition(document, position, token) {
        const navigation = await resolveFieldReferenceNavigation(
            document,
            position,
            token,
            { semanticScope: 'prefer-registry' },
        );
        if (!navigation || token?.isCancellationRequested) return null;
        const candidates = navigation.provisional && navigation.provisionalPrimary
            ? [navigation.provisionalPrimary, ...(navigation.provisionalAlternatives || [])]
            : navigation.candidates;
        const locations = candidates.map(candidate => new vscode.Location(
            vscode.Uri.file(candidate.filePath),
            new vscode.Range(
                candidate.line,
                candidate.startCharacter,
                candidate.line,
                candidate.endCharacter,
            )
        ));
        if (locations.length === 0) return null;
        if (navigation.provisional && navigation.provisionalPrimary) return locations[0];
        return locations.length === 1 ? locations[0] : locations;
    }
}

/**
 * Provider to support 'Find All References' command for parameter names.
 * @implements {vscode.ReferenceProvider}
 */
class LsdynaReferenceProvider {
    /**
     * Gathers all parameter usage references.
     *
     * @param {import('vscode').TextDocument} document - Document.
     * @param {import('vscode').Position} position - Position.
     * @param {import('vscode').ReferenceContext} context - Reference options.
     * @returns {import('vscode').Location[]} References.
     */
    async provideReferences(document, position, context, token = null) {
        const current = createDocumentReadGuard(document);
        if (token?.isCancellationRequested || !await prepareDocumentPresentation(document) || !current() ||
            !isActiveLsdynaSemanticLocation(document, position)) return [];
        const param = getScopedParameterAtCursor(document, position);
        if (!param) return this.provideFieldReferences(document, position, context, token);
        // Show uses first; definitions remain available through Go to Definition.
        return resolveScopedParameterLocations(document, position, param, true, false, token);
    }

    async provideFieldReferences(document, position, context, token = null) {
        const network = await resolveRegistryReferenceNetwork(
            document,
            position,
            context,
            token,
        );
        if (!network || !['complete', 'partial'].includes(network.state) || token?.isCancellationRequested) return [];
        if (network.state === 'partial') vscode.window.showWarningMessage(i18n.get('entityIdQueryPartial',
            (network.reasons || []).map(uncertaintyReasonLabel).join(', ')));
        return network.locations.map(location => new vscode.Location(
            vscode.Uri.file(location.filePath),
            new vscode.Range(
                location.line,
                location.startCharacter,
                location.line,
                location.endCharacter,
            ),
        ));
    }
}

/**
 * Rename provider enabling parameter renaming (F2) throughout a document.
 * @implements {vscode.RenameProvider}
 */
class LsdynaRenameProvider {
    /**
     * Validates if renaming can occur under cursor.
     *
     * @param {import('vscode').TextDocument} document - Document.
     * @param {import('vscode').Position} position - Position.
     * @returns {import('vscode').Range} Renamable token range.
     */
    prepareRename(document, position) {
        const param = getParameterAtCursor(document, position);
        if (!param) throw new Error(i18n.get('cannotRenameSymbol'));
        return param.range;
    }

    /**
     * Resolves WorkspaceEdits replacing parameter definitions and references.
     *
     * @param {import('vscode').TextDocument} document - Document.
     * @param {import('vscode').Position} position - Position.
     * @param {string} newName - Target name.
     * @returns {import('vscode').WorkspaceEdit|null} Renamed workspace edits.
     */
    provideRenameEdits(document, position, newName) {
        const param = getParameterAtCursor(document, position);
        if (!param) return null;
        const replacementName = typeof newName === 'string' ? newName : '';
        if (
            !isValidParameterName(replacementName)
        ) {
            throw new Error(i18n.get('invalidParameterName'));
        }
        const parameterName = param.name;
        const edit = new vscode.WorkspaceEdit();

        const definitions = findParameterDefinitions(document).get(parameterName) || [];
        for (const def of definitions) {
            if (def.format === 'fixed' || def.format === 'long-fixed') {
                const width = def.format === 'long-fixed' ? 20 : 10;
                const start = def.sequence * width * 2;
                const prefix = document.lineAt(def.lineIndex).text.slice(start, def.startChar);
                let descriptor = prefix + replacementName;
                if (descriptor.length > width) descriptor = prefix.trimEnd() + replacementName;
                if (descriptor.length > width) throw new Error(i18n.get('cellInputTooWide'));
                edit.replace(document.uri, new vscode.Range(def.lineIndex, start, def.lineIndex, start + width),
                    descriptor.padEnd(width));
                continue;
            }
            edit.replace(document.uri,
                new vscode.Range(def.lineIndex, def.startChar, def.lineIndex, def.startChar + def.length),
                replacementName);
        }

        const cards = new Map();
        for (const ref of findParameterReferences(document)) {
            if (ref.name === parameterName) {
                const text = document.lineAt(ref.lineIndex).text;
                if (ref.syntax === 'ampersand' && !text.includes(',') && !text.includes('\t')) {
                    if (!cards.has(ref.lineIndex)) cards.set(ref.lineIndex,
                        keywordSchema.getCardInfoForDocumentLine(document, ref.lineIndex, getFieldData()));
                    const info = cards.get(ref.lineIndex);
                    const fields = !info?.isTextCard && !['comma', 'free', 'raw'].includes(info?.inputFormat)
                        ? (info?.card || []).filter(field => ref.startChar >= field.p &&
                            ref.startChar + ref.length <= field.p + field.w) : [];
                    if (fields.length === 1) {
                        const field = fields[0];
                        const token = text.slice(ref.startChar, ref.startChar + ref.length);
                        // Only a standalone reference owns the whole fixed cell; formulas keep their text edits.
                        const overlaps = info.card.some(other => other !== field &&
                            other.p < field.p + field.w && other.p + other.w > field.p);
                        if (!overlaps && text.slice(field.p, field.p + field.w).trim() === token) {
                            const value = (ref.negated ? '-&' : '&') + replacementName;
                            if (value.length > field.w) throw new Error(i18n.get('cellInputTooWide'));
                            edit.replace(document.uri, new vscode.Range(ref.lineIndex, field.p,
                                ref.lineIndex, Math.min(text.length, field.p + field.w)), value.padStart(field.w));
                            continue;
                        }
                    }
                }
                edit.replace(document.uri,
                    new vscode.Range(
                        ref.lineIndex,
                        ref.nameStartChar,
                        ref.lineIndex,
                        ref.nameStartChar + ref.nameLength,
                    ),
                    replacementName);
            }
        }
        return edit;
    }
}

export {
    LsdynaDefinitionProvider, LsdynaReferenceProvider, LsdynaRenameProvider, clearParameterReferenceStatus,
    findParameterReferences, getParameterAtCursor, parameterNavigationState,
};
