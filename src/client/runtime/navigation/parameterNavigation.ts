import { fieldScanBudget, matchesFieldLocation, resolveFieldLocation } from '../presentation/fieldLocation';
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
    findEnclosingKeywordLine, prepareNavigationField,
} from '../hover/fieldContext';
import {
    createDocumentReadGuard,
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
    parameterKey, isValidParameterName, classifyParameterKeyword, parseParameterDataLine,
} = require('../../../core/parser/parameterSyntax');
const i18n = require('../../../core/i18n');
const {
    buildReferenceHoverSection,
    buildDefinitionHoverSection,
    buildCompactReferenceHover,
    uncertaintyReasonLabel,
} = require('../../../core/references/fieldReferenceHover');
import { matchesTokenCursor, parameterReplacement } from '../../../core/parser/parameterRename';

const parameterNavigationState = {
    parameterReferenceQuery: 0,
    parameterReferenceDocument: undefined,
    lastCount: undefined as { line: number; character: number; count: number; root: string; version: number } | undefined,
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
async function getScopedParameterAtCursor(document, position, current, automatic = false) {
    const skipped = shouldSkipAutomaticDocumentScan(document);
    if (automatic && skipped) return null;
    const text = document.lineAt(position.line).text;
    if ((automatic && text.length > 64 * 1024) || !/[a-z_]/i.test(text) || /^\s*[$*]/.test(text)) return null;
    let keywordLine = skipped ? null : findEnclosingKeywordLine(document, position.line);
    if (keywordLine === null) {
        if (automatic) return null;
        const location = await resolveFieldLocation(document, position, { get isCancellationRequested() { return !current(); } });
        if (!current() || location.status !== 'resolved' || location.keywordLine === position.line) return null;
        keywordLine = location.keywordLine;
    }
    const hit = token => matchesTokenCursor(text, token, position.character);
    const { createParameterLineScanner } = require('../../../core/parser/parameterScanner');
    const { scanBareParameterReferences } = require('../../../core/parser/parameterSyntax');
    const scan = createParameterLineScanner(false);
    scan(documentUsesGlobalLongFormat(document) ? '*KEYWORD LONG=Y' : '*KEYWORD', -1);
    const keyword = document.lineAt(keywordLine).text;
    scan(keyword, keywordLine);
    if (classifyParameterKeyword(keyword)?.expression) {
        const yieldNeeded = fieldScanBudget();
        let characters = 0;
        for (let line = keywordLine + 1; line < position.line; line++) {
            const preceding = document.lineAt(line).text;
            if (automatic && (characters += preceding.length) > 256 * 1024) return null;
            scan(preceding, line);
            if (yieldNeeded(preceding)) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (!current()) return null;
            }
        }
    }
    const symbols = scan(text, position.line);
    const definition = symbols.definitions.find(hit);
    if (definition) return { name: definition.name, declaration: true, character: definition.startChar };
    let reference = symbols.references.find(hit);
    if (!reference && symbols.expressionSegments.length) {
        for (const match of text.matchAll(/[A-Za-z_][A-Za-z0-9_]{0,8}/g)) {
            if (!hit({ startChar: match.index, length: match[0].length })) continue;
            const names = new Set([parameterKey(match[0])]);
            reference = symbols.expressionSegments.flatMap(segment => scanBareParameterReferences(segment, names)).find(hit);
            break;
        }
    }
    return reference ? { name: reference.name, declaration: false, character: reference.startChar } : null;
}

let parameterReferenceStatus;

function clearParameterReferenceStatus() {
    parameterNavigationState.lastCount = undefined;
    parameterReferenceStatus?.dispose();
    parameterReferenceStatus = undefined;
}

function invalidateParameterReferences() {
    ++parameterNavigationState.parameterReferenceQuery;
    parameterNavigationState.parameterReferenceDocument = undefined;
    clearParameterReferenceStatus();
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
        if (result?.status === 'ready' && result.referenceRoot && !result.incomplete && !result.ambiguous && !result.reasons?.length) {
            parameterNavigationState.lastCount = { line: position.line, character: param.character,
                count, root: result.referenceRoot, version: document.version };
        }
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
        const current = createDocumentReadGuard(document, token);
        const skipped = shouldSkipAutomaticDocumentScan(document);
        if (token?.isCancellationRequested || !skipped && (!await prepareDocumentPresentation(document) || !current() ||
            !await prepareNavigationField(document, position, token) || !current())) return null;
        const param = await getScopedParameterAtCursor(document, position, current);
        if (!current() || token?.isCancellationRequested) return null;
        if (param) {
            const locations = await resolveScopedParameterLocations(document, position, param, false, true, token);
            return locations.length === 1 ? locations[0] : locations.length ? locations : null;
        }
        return skipped ? null : this.provideFieldDefinition(document, position, token);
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
        const current = createDocumentReadGuard(document, token);
        const skipped = shouldSkipAutomaticDocumentScan(document);
        if (token?.isCancellationRequested || !skipped && (!await prepareDocumentPresentation(document) || !current() ||
            !await prepareNavigationField(document, position, token) || !current() ||
            !isActiveLsdynaSemanticLocation(document, position))) return [];
        const param = await getScopedParameterAtCursor(document, position, current);
        if (!current() || token?.isCancellationRequested) return [];
        if (!param) return skipped ? [] : this.provideFieldReferences(document, position, context, token);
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
 * Single-document adapter for existing integration tests. Never register it for project edits.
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

        const symbols = getDocumentParameterSymbols(document);
        for (const token of [...symbols.definitionList, ...symbols.references]) {
            if (parameterKey(token.name) !== parameterKey(parameterName)) continue;
            const change = parameterReplacement(document.lineAt(token.lineIndex).text, token, replacementName);
            if (!change) throw new Error(i18n.get('cellInputTooWide'));
            edit.replace(document.uri, new vscode.Range(token.lineIndex, change.start, token.lineIndex, change.end), change.text);
        }
        return edit;
    }
}

export {
    LsdynaDefinitionProvider, LsdynaReferenceProvider, LsdynaRenameProvider, invalidateParameterReferences,
    findParameterReferences, getParameterAtCursor, getScopedParameterAtCursor, parameterNavigationState,
};
