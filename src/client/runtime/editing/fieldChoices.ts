import { HEADER_SCAN_LINES } from '../presentation/fieldEvidence';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import { activeCellAtCaret } from '../../services/cardCellEditSession';
import { getLsdynaConfigurationValue } from '../configuration';
import { semanticEvidencePageLinks } from '../diagnostics/structureAnalysis';
import { HOVER_TRUST, createDocumentReadGuard, documentPresentationCache, getFieldData, keywordLineNameFromText, logDebug, workspaceState } from '../workspace';
import { documentGlobalInputFormat, findEnclosingKeywordLine, getCardInfoForLine, getCardInfoForDocumentLineWithSuggestAsync } from '../hover/fieldContext';
import { prepareDocumentPresentation, presentationBlockAtLine, readyCardEditBlockIndex } from '../presentation/documentPresentation';
const i18n = require('../../../core/i18n');
const vscode = require('vscode');
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const keywordSchema = require('../../../core/keywordSchema');
const {
    getCatalogInputFormCatalogV4,
} = require("../../../core/semantics/catalogInputFormCatalogV4");
const {
    planOfficialFieldChoices,
} = require('../../../core/semantics/officialFieldChoicePlanner');

function officialChoiceRoleLabel(role) {
    if (role === 'sentinel') return i18n.get('officialChoiceRoleSentinel');
    if (role === 'reference') return i18n.get('officialChoiceRoleReference');
    if (role === 'literal') return i18n.get('officialChoiceRoleLiteral');
    return i18n.get('officialChoiceRoleEnum');
}

function editorQuickSuggestionsOtherEnabled(document) {
    try {
        const configured = vscode.workspace
            .getConfiguration('editor', document?.uri)
            .get('quickSuggestions', false);
        if (configured === true) return true;
        if (!configured || typeof configured !== 'object') return false;
        const other = configured.other;
        return other === true || other === 'on' || other === 'inline';
    } catch (_error) {
        return false;
    }
}

async function prepareFieldInteraction(document, position, options: any = {}) {
    const current = createDocumentReadGuard(document, options.cancellationToken);
    if (!current()) return false;
    try {
        await keywordSchema.prepareKeywordSchema();
        if (!current()) return false;
        let keywordLine = options.keywordLine;
        if (!Number.isInteger(keywordLine)) {
            const ready = readyCardEditBlockIndex(document);
            const presentation = documentPresentationCache.get(document);
            const block = ready?.findBlockAtLine(position.line) ||
                (presentation?.ready && presentation.version === document.version
                    ? presentationBlockAtLine(presentation.blocks, position.line) : null);
            keywordLine = block?.startLine;
            if (!Number.isInteger(keywordLine)) {
                const limit = options.maximumKeywordLookback ?? 256;
                for (let line = position.line; line >= Math.max(0, position.line - limit); line--) {
                    if (classifyKeywordLine(document.lineAt(line).text).isKeyword) { keywordLine = line; break; }
                }
            }
        }
        if (!Number.isInteger(keywordLine) || keywordLine < 0 || keywordLine >= document.lineCount) return false;
        const name = keywordLineNameFromText(document.lineAt(keywordLine).text);
        if (!name) return false;
        const canonical = keywordSchema.lookupKeywordSchema(name, getFieldData())?.canonicalName;
        for (const keyword of new Set([name, canonical].filter(Boolean))) {
            await getCatalogInputFormCatalogV4().prepareKeyword(
                require("../../../core/semantics/catalogNativeFileLayout").nativeFileCatalogKeyword(keyword));
            if (!current()) return false;
        }
        if (!options.location && workspaceState.referenceQueryClient && position.line > keywordLine) {
            await getCardInfoForDocumentLineWithSuggestAsync(document, position.line, getFieldData(), { ...options, keywordLine });
            if (!current()) return false;
        }
        return true;
    } catch (error) {
        logDebug(`Field preparation failed: ${error?.message || error}`);
        return false;
    }
}

function fieldChoiceCaret(document, position) {
    const editor = vscode.window.activeTextEditor;
    if (editor?.document !== document || !position.character ||
        getLsdynaConfigurationValue('enableCellEditProtect', true, document.uri) === false) return position;
    const info = getCardInfoForLine(document, position.line);
    if (!info?.card || info.isTextCard) return position;
    const index = activeCellAtCaret(editor, position, info.card);
    if (index === null) return position;
    const field = info.card[index];
    return field && field.p + field.w === position.character
        ? { line: position.line, character: position.character - 1 } : position;
}

async function planPreparedOfficialFieldChoices(document, position, options: any = {}) {
    const current = createDocumentReadGuard(document, options.cancellationToken);
    if (!current()) return null;
    if (!options.location && position.line >= HEADER_SCAN_LINES) {
        const location = await resolveFieldLocation(document, position, options.cancellationToken);
        if (!current() || location.status !== 'resolved' ||
            (Number.isInteger(options.keywordLine) && options.keywordLine !== location.keywordLine)) return null;
        options = { ...options, location, keywordLine: location.keywordLine };
    }
    if (!Number.isInteger(options.keywordLine) && !readyCardEditBlockIndex(document)) {
        // The keyword tree can be closed; share the editor's version-bound structure.
        const presentation = await prepareDocumentPresentation(document);
        if (!current()) return null;
        const block = presentation?.ready ? presentationBlockAtLine(presentation.blocks, position.line) : null;
        if (block) options = { ...options, keywordLine: block.startLine };
    }
    if (!await prepareFieldInteraction(document, position, options)) return null;
    return planOfficialFieldChoicesForDocument(document, fieldChoiceCaret(document, position), options);
}

function planOfficialFieldChoicesForDocument(document, position, options: any = {}) {
    try {
        return (options.plan || planOfficialFieldChoices)(
            document,
            position,
            options.schema || getFieldData(),
            {
                blockIndex: options.blockIndex !== undefined
                    ? options.blockIndex
                    : readyCardEditBlockIndex(document, options.keywordIndexProvider),
                keywordLine: options.keywordLine,
                globalInputFormat: options.globalInputFormat || documentGlobalInputFormat(document),
                expectedDocumentVersion: options.expectedDocumentVersion,
                maximumKeywordLookback: options.maximumKeywordLookback,
                maximumHeaderLookback: options.maximumHeaderLookback,
                maximumChoices: options.maximumChoices,
            },
        );
    } catch (_error) {
        return null;
    }
}

function buildOfficialFieldChoiceCompletionItems(document, position, context, _cardInfo, resolvedKeywordLine = null) {
    const keywordLine = Number.isInteger(resolvedKeywordLine)
        ? resolvedKeywordLine
        : findEnclosingKeywordLine(document, position.line);
    if (keywordLine === null) return [];
    const plan = planOfficialFieldChoicesForDocument(document, fieldChoiceCaret(document, position), { keywordLine });
    if (!plan || plan.status !== 'ready' || !plan.fieldRange) return [];
    const invokeKind = vscode.CompletionTriggerKind?.Invoke ?? 0;
    const invokedWithoutAutomaticQuickSuggestions = context?.triggerKind === invokeKind &&
        !editorQuickSuggestionsOtherEnabled(document);
    // VS Code reports both Ctrl+Space and quick-suggestion sessions as Invoke.
    // With the extension's default quickSuggestions=false, Invoke is explicit.
    // If a user enables automatic suggestions we cannot distinguish the two, so
    // open/mixed domains stay hidden while small closed enums remain available.
    const automatic = plan.domainKind === 'closed' && plan.choices.length <= 12;
    if (!automatic && !invokedWithoutAutomaticQuickSuggestions) return [];

    const range = new vscode.Range(
        plan.fieldRange.line,
        plan.fieldRange.startCharacter,
        plan.fieldRange.line,
        plan.fieldRange.endCharacter,
    );
    const evidenceLinks = semanticEvidencePageLinks(plan.catalogKeyword, [{
        ruleId: plan.ruleId,
        evidence: plan.evidence,
    }]);
    return plan.choices.map((choice, index) => {
        const item = new vscode.CompletionItem(
            choice.valueText,
            vscode.CompletionItemKind.EnumMember ||
                vscode.CompletionItemKind.Value ||
                vscode.CompletionItemKind.Field,
        );
        item.detail = i18n.get(
            'officialFieldChoiceDetail',
            plan.fieldName,
            officialChoiceRoleLabel(choice.role),
        );
        const isZh = i18n.getLanguage() === 'zh-cn';
        let summaryDoc = plan.summary;
        if (isZh) {
            const localized = plan.localizedSummary || (plan.summary ? keywordSchema.getLocalizedHelpForText(plan.summary) : null);
            if (localized) {
                summaryDoc = `${localized}\n\n> **${i18n.get('fieldHelpEnglishOriginal')}:** ${plan.summary}`;
            } else if (plan.summary) {
                summaryDoc = `${plan.summary} *(${i18n.get('fieldHelpUntranslatedInline')})*`;
            }
        }
        const documentation = [
            `**${i18n.get('officialDocumentedValue')}**`,
            summaryDoc,
            evidenceLinks.length > 0
                ? `${i18n.get('semanticEvidencePages')}: ${evidenceLinks.join(' · ')}`
                : '',
        ].filter(Boolean).join('\n\n');
        item.documentation = new vscode.MarkdownString(documentation);
        item.documentation.isTrusted = HOVER_TRUST;
        item.documentation.supportThemeIcons = true;
        item.filterText = choice.valueText;
        item.insertText = choice.replacementText;
        item.range = range;
        item.sortText = `0c_${String(index).padStart(3, '0')}`;
        return item;
    });
}

function tabMeaningCandidateDetail(candidate, card) {
    return candidate.values
        .map((value, index) => `${card[index]?.n || index + 1}=${value || '∅'}`)
        .join(' · ');
}

export {
    officialChoiceRoleLabel,
    editorQuickSuggestionsOtherEnabled,
    prepareFieldInteraction,
    planPreparedOfficialFieldChoices,
    planOfficialFieldChoicesForDocument,
    buildOfficialFieldChoiceCompletionItems,
    tabMeaningCandidateDetail,
};
