import { documentUriIdentity, keywordStructureCatalog } from '../navigation/parameterContext';
import { CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument, handleOpenSemanticEvidenceCommand, keywordStructureDiagnosticIdentity, semanticEvidenceLocationPresentation, semanticEvidencePageLinks } from '../diagnostics/structureAnalysis';
import { inlineSemanticLabel } from '../hover/keywordSupport';
import { canApplyDocumentEdit, createDocumentReadGuard, getFieldData, isKeywordLineText, isLsdynaFile, workspaceState } from '../workspace';
import { documentGlobalInputFormat, findEnclosingKeywordLine, getCardInfoForLine } from '../hover/fieldContext';
import { resolveFieldLocation } from '../presentation/fieldLocation';
import { isActiveLsdynaSemanticLocation, readyCardEditBlockIndex, shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { getCardInfoForDocumentLineWithSuggest } from '../hover/hoverActions';
const { officialFieldChoiceCommandRequest } = require('../../services/activeFieldChoiceController');
const i18n = require('../../../core/i18n');
const { planVerifiedConditionalCards } = require('../../../core/semantics/cardEditPlanner');
const vscode = require('vscode');
const documentEditGuard = require('../../services/documentEditGuard');
const { createOfficialFieldChoicePicker } = require('../../services/officialFieldChoicePicker');
const { semanticEvidenceTargetLabel } = require('../../../core/semantics/semanticEvidencePresentation');
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const keywordSchema = require('../../../core/keywordSchema');
const { generateCommentLine, resolveCommentCard } = require('../../../core/completion/fieldComment');
const { DEFAULT_STRUCTURE_SOURCE_PROFILE_EN } = require('../../../core/structure');
import {
    officialChoiceRoleLabel,
    editorQuickSuggestionsOtherEnabled,
    prepareFieldInteraction,
    planPreparedOfficialFieldChoices,
    planOfficialFieldChoicesForDocument,
    buildOfficialFieldChoiceCompletionItems,
    tabMeaningCandidateDetail,
} from './fieldChoices';
import {
    CARD_COMMENT_REWRITE_MAX_EDITS,
    CARD_COMMENT_REWRITE_MAX_TEXT_BYTES,
    cardCommentLabelCase,
    mostCommonCardCommentValue,
    collectCardCommentBlock,
    prepareCardCommentParameters,
    planCardCommentRewriteForDocument,
} from './cardCommentPlanning';

function buildOfficialFieldChoiceHoverMarkdown(plan, document, compact = false) {
    if (plan?.status !== 'ready' || !plan.fieldRange || !Array.isArray(plan.choices) ||
        plan.choices.length === 0) {
        return '';
    }
    const request = officialFieldChoiceCommandRequest(
        document,
        {
            line: plan.fieldRange.line,
            character: plan.fieldRange.startCharacter,
        },
        documentUriIdentity,
    );
    if (!request) return '';
    const args = encodeURIComponent(JSON.stringify([request]));
    const closed = plan.domainKind === 'closed';
    const action = i18n.get(
        closed ? 'officialFieldChoiceHoverClosedAction' : 'officialFieldChoiceHoverMixedAction',
    );
    const tooltip = i18n.get(
        closed ? 'officialFieldChoiceHoverClosedTooltip' : 'officialFieldChoiceHoverMixedTooltip',
    );
    if (compact) return `[$(list-selection)](command:extension.pickOfficialFieldValue?${args} "${tooltip}")`;
    const items = [
        `[$(list-selection) ${action}](command:extension.pickOfficialFieldValue?${args} "${tooltip}")`,
    ];
    if (!closed) {
        items.push(`$(info) ${i18n.get('officialFieldChoiceHoverMixedIncomplete')}`);
    }
    const evidenceLinks = semanticEvidencePageLinks(plan.catalogKeyword, [{
        ruleId: plan.ruleId,
        evidence: plan.evidence,
    }]);
    if (evidenceLinks.length > 0) {
        items.push(...evidenceLinks);
    }
    return items.join(' &nbsp;·&nbsp; ');
}

function cardNumbersLabel(cards, isZh = i18n.getLanguage() === 'zh-cn') {
    const numbers = (Array.isArray(cards) ? cards : [])
        .map(card => Number(card?.physicalCardIndex))
        .filter(Number.isInteger)
        .sort((left, right) => left - right);
    if (numbers.length === 0) return '';
    const prefix = isZh ? '卡片 ' : (numbers.length === 1 ? 'Card ' : 'Cards ');
    if (numbers.length === 1) return `${prefix}${numbers[0]}`;
    const contiguous = numbers.every((value, index) => index === 0 || value === numbers[index - 1] + 1);
    return contiguous
        ? `${prefix}${numbers[0]}–${numbers[numbers.length - 1]}`
        : `${prefix}${numbers.join(isZh ? '、' : ', ')}`;
}

function buildVerifiedConditionalCardEditMarkdown(plan, document, keywordLine) {
    if (plan?.status !== 'ready' || !plan.insertion || !Array.isArray(plan.cardsToAppend) ||
        plan.cardsToAppend.length === 0) {
        return '';
    }
    const uri = documentUriIdentity(document);
    if (!uri || !Number.isInteger(keywordLine) || !Number.isInteger(document?.version) ||
        !plan.layoutId || !plan.ruleId) {
        return '';
    }
    const requiredPredecessors = plan.cardsToAppend.filter(card => card.relation === 'required-predecessor');
    const conditionalCards = plan.cardsToAppend.filter(card => card.relation === 'conditional');
    const payload = {
        uri,
        keywordLine,
        documentVersion: document.version,
        layoutId: plan.layoutId,
        ruleId: plan.ruleId,
    };
    const args = encodeURIComponent(JSON.stringify([payload]));
    const lines = [
        '---',
        `#### $(add) ${i18n.get('verifiedCardEditSection')}`,
        '',
        `- ${i18n.get('verifiedCardEditWillAppend', inlineSemanticLabel(cardNumbersLabel(plan.cardsToAppend)))}`,
    ];
    if (requiredPredecessors.length > 0) {
        lines.push(`- ${i18n.get(
            'verifiedCardEditRequiredPredecessors',
            inlineSemanticLabel(cardNumbersLabel(requiredPredecessors)),
        )}`);
    }
    if (conditionalCards.length > 0) {
        lines.push(`- ${i18n.get(
            'verifiedCardEditConditionalCards',
            inlineSemanticLabel(cardNumbersLabel(conditionalCards)),
        )}`);
    }
    lines.push(
        `- ${i18n.get('verifiedCardEditBlankOnly')}`,
        `- ${i18n.get('verifiedCardEditLccmpAdvisory')}`,
        '',
        `[$(add) ${i18n.get('verifiedCardEditAction')}](command:extension.addVerifiedConditionalCards?${args} "${i18n.get('verifiedCardEditActionTooltip')}")`,
    );
    return lines.join('\n');
}

function planVerifiedConditionalCardsForDocument(document, keywordLine, options: any = {}) {
    try {
        return (options.plan || planVerifiedConditionalCards)(
            document,
            keywordLine,
            options.schema || getFieldData(),
            {
                globalInputFormat: options.globalInputFormat || documentGlobalInputFormat(document),
                blockIndex: options.blockIndex !== undefined
                    ? options.blockIndex
                    : readyCardEditBlockIndex(document, options.keywordIndexProvider),
                ...(options.expectedDocumentVersion !== undefined
                    ? { expectedDocumentVersion: options.expectedDocumentVersion }
                    : {}),
                ...(options.expectedLayoutId !== undefined
                    ? { expectedLayoutId: options.expectedLayoutId }
                    : {}),
                ...(options.expectedRuleId !== undefined
                    ? { expectedRuleId: options.expectedRuleId }
                    : {}),
            },
        );
    } catch (_error) {
        return null;
    }
}

function showVerifiedCardEditStatus(key, ...args) {
    try {
        vscode.window.setStatusBarMessage(i18n.get(key, ...args), 7000);
    } catch (_error) {
        // Status is best-effort; card editing must remain fail-open.
    }
}

async function handleAddVerifiedConditionalCardsCommand(request, options: any = {}) {
    const editor = options.editor || vscode.window.activeTextEditor;
    const document = editor?.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    if (!document || !isLsdynaFile(document)) {
        showVerifiedCardEditStatus('verifiedCardEditSourceInactive');
        return null;
    }

    const fromHover = request !== undefined && request !== null;
    let keywordLine;
    let expectedDocumentVersion;
    let expectedLayoutId;
    let expectedRuleId;
    if (fromHover) {
        if (!request || typeof request !== 'object' || Array.isArray(request) ||
            request.uri !== documentUriIdentity(document) ||
            !Number.isInteger(request.keywordLine) ||
            !Number.isInteger(request.documentVersion) ||
            typeof request.layoutId !== 'string' || !request.layoutId ||
            typeof request.ruleId !== 'string' || !request.ruleId ||
            request.documentVersion !== document.version) {
            showVerifiedCardEditStatus('verifiedCardEditSourceInactive');
            return null;
        }
        keywordLine = request.keywordLine;
        expectedDocumentVersion = request.documentVersion;
        expectedLayoutId = request.layoutId;
        expectedRuleId = request.ruleId;
    } else {
        keywordLine = editor.selection?.active?.line;
        if (!Number.isInteger(keywordLine) || keywordLine < 0 || keywordLine >= document.lineCount ||
            !isKeywordLineText(document.lineAt(keywordLine).text)) {
            showVerifiedCardEditStatus('verifiedCardEditUnavailable');
            return null;
        }
    }

    const plan = planVerifiedConditionalCardsForDocument(document, keywordLine, {
        ...options,
        expectedDocumentVersion,
        expectedLayoutId,
        expectedRuleId,
    });
    if (plan?.status !== 'ready' || !plan.insertion ||
        plan.documentVersion !== (Number.isInteger(document.version) ? document.version : null)) {
        showVerifiedCardEditStatus('verifiedCardEditUnavailable');
        return null;
    }

    const insertion = plan.insertion;
    if (!Number.isInteger(insertion.line) || !Number.isInteger(insertion.character) ||
        insertion.line < 0 || insertion.line >= document.lineCount || insertion.character < 0 ||
        typeof insertion.text !== 'string' || insertion.text.length === 0) {
        showVerifiedCardEditStatus('verifiedCardEditUnavailable');
        return null;
    }
    if (!await canApplyDocumentEdit(document, editIsCurrent)) return null;
    const edit = new vscode.WorkspaceEdit();
    const range = new vscode.Range(
        insertion.line,
        insertion.character,
        insertion.line,
        insertion.character,
    );
    edit.replace(document.uri, range, insertion.text);
    try {
        const applyEdit = options.applyEdit || ((workspaceEdit) => vscode.workspace.applyEdit(workspaceEdit));
        const applied = await applyEdit(edit);
        if (!applied) {
            showVerifiedCardEditStatus('verifiedCardEditApplyFailed');
            return null;
        }
    } catch (_error) {
        showVerifiedCardEditStatus('verifiedCardEditApplyFailed');
        return null;
    }

    showVerifiedCardEditStatus('verifiedCardEditApplied', cardNumbersLabel(plan.cardsToAppend));
    return { plan, edit };
}

function showOfficialFieldChoiceStatus(key, ...args) {
    try {
        vscode.window.setStatusBarMessage(i18n.get(key, ...args), 7000);
    } catch (_error) {
        // Status is best-effort; official choices always remain optional.
    }
}

async function handlePickOfficialFieldValueCommand(context, request, options: any = {}) {
    const picker = options.picker || createOfficialFieldChoicePicker({
        vscode: options.vscode || vscode,
        getActiveEditor: options.getActiveEditor || (() => vscode.window.activeTextEditor),
        isLsdynaDocument: options.isLsdynaDocument || isLsdynaFile,
        documentIdentity: options.documentIdentity || documentUriIdentity,
        plan: options.plan || ((document, position, planOptions) =>
            planPreparedOfficialFieldChoices(document, position, planOptions)),
        translate: options.translate || ((key, ...args) => i18n.get(key, ...args)),
        getLanguage: options.getLanguage || (() => i18n.getLanguage()),
        presentEvidence: options.presentEvidence || ((evidence, plan) => {
            const target = semanticEvidenceLocationPresentation(evidence, plan?.ruleId);
            return target ? {
                label: semanticEvidenceTargetLabel(target),
                tooltip: i18n.get(
                    'officialFieldChoiceOpenEvidence',
                    target.manualLabel,
                    target.page,
                ),
            } : null;
        }),
        showStatus: options.showStatus || showOfficialFieldChoiceStatus,
        applyEdit: options.applyEdit,
        pickChoice: options.pickChoice,
        openEvidence: options.openEvidence || (evidenceRequest =>
            handleOpenSemanticEvidenceCommand(context, evidenceRequest)),
    });
    return picker.pick(request);
}

/** Context actions reuse the bounded comment/card planners; never scan a project. */
function planKeywordCardMaintenance(document, keywordLine, options: any = {}): any {
    const block = collectCardCommentBlock(document, keywordLine, options);
    if (block.status !== 'ready') return null;
    if (!isActiveLsdynaSemanticLocation(document, { line: keywordLine, character: 0 }, { requireLiveSnapshot: true })) return null;
    const { records, prefix, schema, endLine } = block;
    const { keywordText } = block.context;
    const comments = records[0].comments.map(comment => comment.text);
    // Removing _TITLE leaves a real data line behind; comment rewriting cannot repair that shift.
    if (prefix.status === 'none' && comments.some(text => /^\$\s*#?\s*TITLE\s*$/i.test(text))) {
        const first = resolveCommentCard({ ...block.context, currentText: records[0].text,
            currentLine: records[0].line, dataLineOrdinal: 1 }, schema).cardInfo;
        if (!first?.isTextCard) return null;
    }
    if (prefix.status === 'verified' && prefix.cards.length === 1 && prefix.cards[0].length === 1 && prefix.cards[0][0].n === 'TITLE') {
        const baseText = keywordText.replace(/_TITLE(?=\s|$|_)/i, '');
        const baseLookup = keywordSchema.lookupKeywordSchema(classifyKeywordLine(baseText).normalizedKeyword, schema);
        const baseCards = baseLookup && keywordSchema.getFiniteRenderedCardsForLookup(baseLookup, records.map(record => record.text));
        const hasTitleHeader = comments.some(text => keywordSchema.analyzeCardCommentHeader(text, [prefix.cards[0]])?.exactMatch);
        const hasDataHeader = baseCards?.length && comments.some(text => keywordSchema.analyzeCardCommentHeader(text, [baseCards[0]])?.exactMatch);
        // An existing first-card header is evidence for offering insertion, not permission to reinterpret data.
        const missingTitle = !hasTitleHeader && hasDataHeader && /^[\s\d.+\-EeDd]+$/.test(records[0].text) && records[0].text.trim();
        if (missingTitle) {
            const baseDocument = { uri: document.uri, version: document.version, languageId: document.languageId,
                lineCount: document.lineCount, eol: document.eol,
                lineAt: line => line === keywordLine ? { text: baseText } : document.lineAt(line) };
            const basePlan = planCardCommentRewriteForDocument(baseDocument, keywordLine, { ...options, schema, globalInputFormat: 'standard', blockIndex: null });
            return ['ready', 'no-change'].includes(basePlan.status)
                ? { kind: 'title', endLine, edits: basePlan.edits, titleCard: prefix.cards[0] } : null;
        }
        // An old data header or numeric/parameter text can signal misplaced data, not an existing title.
        const firstText = records[0].text.trim();
        const looksLikeData = firstText && firstText.split(/\s+/).every(token =>
            /^[+-]?&[A-Za-z_][A-Za-z0-9_]*$/.test(token) || /^[\d.+\-EeDd]+$/.test(token));
        if ((hasDataHeader || looksLikeData) && !hasTitleHeader) return null;
    }
    const conditional = planVerifiedConditionalCardsForDocument(document, keywordLine, options);
    if (conditional?.status === 'ready') return { kind: 'conditional', endLine, insertion: conditional.insertion };
    const plan = planCardCommentRewriteForDocument(document, keywordLine, options, block);
    return plan.status === 'ready' ? { ...plan, kind: 'comments' } : null;
}

function keywordCardMaintenanceAction(document, keywordLine) {
    const plan = planKeywordCardMaintenance(document, keywordLine);
    if (!plan) return null;
    const title = i18n.get(plan.kind === 'title' ? 'keywordCardsInsertTitle' : plan.kind === 'conditional' ? 'keywordCardsInsertConditional' : 'keywordCardsUpdateComments');
    return { title, plan, request: { uri: documentUriIdentity(document), documentVersion: document.version, keywordLine, kind: plan.kind } };
}

class LsdynaKeywordCardsCodeActionProvider {
    async provideCodeActions(document, { start, end }, _context, token) {
        if (!isLsdynaFile(document) || token?.isCancellationRequested || start.line !== end.line) return [];
        if (_context.only && !_context.only.contains(vscode.CodeActionKind.QuickFix)) return [];
        const current = createDocumentReadGuard(document, token);
        let keywordLine = isKeywordLineText(document.lineAt(start.line).text) ? start.line : findEnclosingKeywordLine(document, start.line);
        if (keywordLine === null && !shouldSkipAutomaticDocumentScan(document)) {
            const location = await resolveFieldLocation(document, start, token);
            if (!current() || location.status !== 'resolved') return [];
            keywordLine = location.keywordLine;
        }
        // Automatic code actions must not synchronously load catalogs ahead of Hover or the manager.
        if (!await prepareFieldInteraction(document, start, { keywordLine, cancellationToken: token }) || !current()) return [];
        await keywordStructureCatalog.prepare();
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!current() || !await prepareCardCommentParameters(document, keywordLine, token) || !current()) return [];
        const available = keywordCardMaintenanceAction(document, keywordLine);
        if (!available || token?.isCancellationRequested) return [];
        if (available.request.kind === 'comments' && _context.triggerKind === vscode.CodeActionTriggerKind.Automatic) return [];
        const action = new vscode.CodeAction(available.title, vscode.CodeActionKind.QuickFix);
        action.command = { command: 'extension.updateKeywordCards', title: available.title, arguments: [available.request] };
        return [action];
    }
}

async function handleUpdateKeywordCardsCommand(request, options: any = {}) {
    const editor = options.editor || vscode.window.activeTextEditor;
    const document = editor?.document;
    const isCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    if (!document || !isLsdynaFile(document) || !request || request.uri !== documentUriIdentity(document) || request.documentVersion !== document.version) {
        showCardCommentRewriteStatus('cardCommentRewriteStale'); return false;
    }
    if (!await prepareFieldInteraction(document, { line: request.keywordLine, character: 0 }, { keywordLine: request.keywordLine }) ||
        !await prepareCardCommentParameters(document, request.keywordLine) || !isCurrent()) return false;
    const available = keywordCardMaintenanceAction(document, request.keywordLine);
    if (!available || available.plan.kind !== request.kind) { showCardCommentRewriteStatus('cardCommentRewriteUnavailable'); return false; }
    const { plan, title } = available;
    let titleText;
    if (plan.kind === 'title') {
        titleText = await (options.input || (input => vscode.window.showInputBox(input)))({
            prompt: i18n.get('keywordCardsTitlePrompt'), ignoreFocusOut: true,
            validateInput: value => value.trim() && value.length <= 80 && !/[\r\n]/.test(value) && !/^\s*[$*]/.test(value)
                ? undefined : i18n.get('keywordCardsTitleInvalid'),
        });
        if (titleText === undefined) return false;
        if (!titleText.trim() || titleText.length > 80 || /[\r\n]/.test(titleText) || /^\s*[$*]/.test(titleText)) return false;
    }
    if (!await canApplyDocumentEdit(document, isCurrent)) return false;
    const edit = new vscode.WorkspaceEdit();
    const metadata = plan.kind === 'comments' ? undefined : { needsConfirmation: true, label: title };
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    if (plan.kind === 'conditional') {
        const insertion = plan.insertion;
        edit.replace(document.uri, new vscode.Range(insertion.line, insertion.character, insertion.line, insertion.character), insertion.text, metadata);
    } else {
        const insertions = new Map<number, string>();
        if (plan.kind === 'title') insertions.set(request.keywordLine + 1, generateCommentLine(plan.titleCard, 'dollar-hash-fixed', 'lower') + eol + titleText + eol);
        for (const operation of plan.edits) {
            if (operation.kind === 'insert-before-line') {
                insertions.set(operation.line, (insertions.get(operation.line) || '') + operation.replacementText + eol);
            } else {
                const range = operation.kind === 'delete-line'
                    ? new vscode.Range(operation.line, 0, operation.line + 1, 0)
                    : new vscode.Range(operation.line, 0, operation.line, operation.sourceText.length);
                edit.replace(document.uri, range, operation.replacementText, metadata);
            }
        }
        for (const [line, text] of insertions) edit.replace(document.uri, new vscode.Range(line, 0, line, 0), text, metadata);
    }
    try {
        return await (options.applyEdit || ((change, meta) => vscode.workspace.applyEdit(change, meta)))(edit, { isRefactoring: plan.kind !== 'comments' });
    } catch (_error) { showCardCommentRewriteStatus('cardCommentRewriteApplyFailed'); return false; }
}

function showCardCommentRewriteStatus(key, ...args) {
    try {
        vscode.window.setStatusBarMessage(i18n.get(key, ...args), 5000);
    } catch (_error) {
        // Explicit comment maintenance remains optional; status is best-effort.
    }
}

async function handleRebuildCardCommentsCommand(request, options: any = {}) {
    const editor = options.editor || vscode.window.activeTextEditor;
    const document = editor?.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    const keys = request && typeof request === 'object' && !Array.isArray(request)
        ? Object.keys(request).sort()
        : [];
    if (!document || !isLsdynaFile(document) ||
        keys.join(',') !== 'documentVersion,keywordLine,line,uri' ||
        request.uri !== documentUriIdentity(document) ||
        request.documentVersion !== document.version ||
        !Number.isInteger(request.keywordLine) || !Number.isInteger(request.line) ||
        request.keywordLine < 0 || request.keywordLine >= request.line ||
        request.line >= document.lineCount ||
        !isKeywordLineText(document.lineAt(request.keywordLine).text)) {
        (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteStale');
        return null;
    }

    if (!await prepareFieldInteraction(document, { line: request.line, character: 0 }, { keywordLine: request.keywordLine }) ||
        !await prepareCardCommentParameters(document, request.keywordLine) || !editIsCurrent()) return null;
    const resolved = getCardInfoForDocumentLineWithSuggest(
        document,
        request.line,
        options.schema || getFieldData(),
        { keywordLine: request.keywordLine },
    );
    const notice = resolved.cardInfo?.cardCommentNotice;
    if (!notice) {
        (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteStale');
        return null;
    }

    const maintenance = planKeywordCardMaintenance(document, request.keywordLine, {
        ...options,
        schema: options.schema || getFieldData(),
        expectedDocumentVersion: request.documentVersion,
        blockIndex: options.blockIndex !== undefined
            ? options.blockIndex
            : readyCardEditBlockIndex(document, options.keywordIndexProvider),
    });
    const plan = maintenance?.kind === 'comments' ? maintenance : null;
    if (plan?.status !== 'ready' || plan.documentVersion !== document.version) {
        (options.showStatus || showCardCommentRewriteStatus)(
            plan?.status === 'stale' || plan?.status === 'no-change'
                ? 'cardCommentRewriteStale'
                : 'cardCommentRewriteUnavailable',
        );
        return null;
    }

    if (!await canApplyDocumentEdit(document, editIsCurrent)) return null;
    const edit = new vscode.WorkspaceEdit();
    const eol = options.eol || (document.eol === 2 ? '\r\n' : '\n');
    for (const operation of plan.edits) {
        if (operation.kind !== 'insert-before-line' &&
            document.lineAt(operation.line).text !== operation.sourceText) {
            (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteStale');
            return null;
        }
        if (operation.kind === 'insert-before-line') {
            const position = new vscode.Position(operation.line, 0);
            edit.replace(document.uri, new vscode.Range(position, position), operation.replacementText + eol);
        } else if (operation.kind === 'delete-line') {
            if (operation.line + 1 >= document.lineCount) {
                (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteUnavailable');
                return null;
            }
            edit.replace(
                document.uri,
                new vscode.Range(operation.line, 0, operation.line + 1, 0),
                '',
            );
        } else {
            edit.replace(
                document.uri,
                new vscode.Range(
                    operation.line,
                    0,
                    operation.line,
                    operation.sourceText.length,
                ),
                operation.replacementText,
            );
        }
    }
    try {
        const applyEdit = options.applyEdit || (workspaceEdit => vscode.workspace.applyEdit(workspaceEdit));
        if (!await applyEdit(edit)) {
            (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteApplyFailed');
            return null;
        }
    } catch (_error) {
        (options.showStatus || showCardCommentRewriteStatus)('cardCommentRewriteApplyFailed');
        return null;
    }
    (options.showStatus || showCardCommentRewriteStatus)(
        'cardCommentRewriteApplied',
        plan.edits.length,
    );
    return { notice, plan, edit };
}

async function handleInsertVerifiedMissingRecordsCommand(request, options: any = {}) {
    const editor = options.editor || vscode.window.activeTextEditor;
    const document = editor?.document;
    const editIsCurrent = documentEditGuard.createDocumentEditGuard(document, editor);
    const showStatus = options.showStatus || showCardCommentRewriteStatus;
    const keys = request && typeof request === 'object' && !Array.isArray(request)
        ? Object.keys(request).sort()
        : [];
    if (!document || !isLsdynaFile(document) ||
        keys.join(',') !== 'diagnosticIdentity,documentVersion,grammarId,keywordLine,line,sourceProfileId,uri' ||
        request.uri !== documentUriIdentity(document) ||
        request.documentVersion !== document.version ||
        typeof request.sourceProfileId !== 'string' ||
        typeof request.grammarId !== 'string' ||
        typeof request.diagnosticIdentity !== 'string' ||
        !Number.isInteger(request.keywordLine) || !Number.isInteger(request.line) ||
        request.keywordLine < 0 || request.keywordLine > request.line ||
        request.line >= document.lineCount ||
        !isKeywordLineText(document.lineAt(request.keywordLine).text)) {
        showStatus('keywordStructureRepairStale');
        return null;
    }
    const activeSourceProfileId = options.sourceProfileId !== undefined
        ? options.sourceProfileId
        : workspaceState.manualPackManagerRef?.peekCurrentAuthority?.()?.sourceProfileId ||
            DEFAULT_STRUCTURE_SOURCE_PROFILE_EN;
    if (!activeSourceProfileId || activeSourceProfileId !== request.sourceProfileId) {
        showStatus('keywordStructureRepairStale');
        return null;
    }
    const analysis = analyzeKeywordStructureForDocument(document, request.keywordLine, {
        ...options,
        bypassCache: true,
        sourceProfileId: activeSourceProfileId,
        expectedDocumentVersion: request.documentVersion,
        maximumPhysicalLines: CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
        blockIndex: options.blockIndex !== undefined
            ? options.blockIndex
            : readyCardEditBlockIndex(document, options.keywordIndexProvider),
    });
    const repairs = analysis?.repairCandidates || [];
    const insertionIndexes = repairs.map(candidate => candidate.insertionRecordIndex);
    const expectedStart = analysis?.observedDataRecords;
    const contiguousSuffix = insertionIndexes.length > 0 && insertionIndexes.every((value, index) =>
        value === expectedStart + index);
    if (analysis?.status !== 'definite-error' ||
        analysis.reason !== 'missing-required-records' ||
        analysis.verificationStatus !== 'verified-full' ||
        analysis.grammarId !== request.grammarId ||
        analysis.sourceProfileId !== request.sourceProfileId ||
        keywordStructureDiagnosticIdentity(analysis) !== request.diagnosticIdentity ||
        analysis.dependencies?.length > 0 || !contiguousSuffix ||
        repairs.some(candidate => candidate.kind !== 'insert-blank-record' ||
            candidate.format !== 'fixed' || typeof candidate.text !== 'string' ||
            candidate.text.length < 1 || candidate.text.length > 1024 ||
            candidate.text.trim() !== '') ||
        !Number.isInteger(analysis.endLine) ||
        (request.line !== request.keywordLine && request.line > analysis.endLine)) {
        showStatus(
            analysis?.reason === 'document-version-changed'
                ? 'keywordStructureRepairStale'
                : 'keywordStructureRepairUnavailable',
        );
        return null;
    }
    const eol = options.eol || (document.eol === 2 ? '\r\n' : '\n');
    const beforeNextLine = analysis.endLine + 1 < document.lineCount;
    const position = beforeNextLine
        ? new vscode.Position(analysis.endLine + 1, 0)
        : new vscode.Position(
            analysis.endLine,
            String(document.lineAt(analysis.endLine).text || '').length,
        );
    const insertionText = beforeNextLine
        ? `${repairs.map(candidate => candidate.text).join(eol)}${eol}`
        : `${eol}${repairs.map(candidate => candidate.text).join(eol)}`;
    if (!await canApplyDocumentEdit(document, editIsCurrent)) return null;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
        document.uri,
        new vscode.Range(position, position),
        insertionText,
    );
    try {
        const applyEdit = options.applyEdit || (workspaceEdit => vscode.workspace.applyEdit(workspaceEdit));
        if (!await applyEdit(edit)) {
            showStatus('keywordStructureRepairApplyFailed');
            return null;
        }
    } catch (_error) {
        showStatus('keywordStructureRepairApplyFailed');
        return null;
    }
    showStatus('keywordStructureRecordsInserted', repairs.length);
    return { analysis, edit };
}

function shouldPreserveTextCardLine(document, lineNum) {
    const info = getCardInfoForLine(document, lineNum);
    if (!info) return false;
    if (info.isTextCard) return true;
    if (!Array.isArray(info.card) || info.card.length !== 1) return false;

    const field = info.card[0];
    const fieldType = String(field?.t || '').toLowerCase();
    const keywordName = String(info.keywordName || '').toUpperCase();
    return Number(field?.w) >= 40 &&
        (fieldType === 'string' || fieldType === 'character' || fieldType === 'char') &&
        !keywordName.startsWith('INCLUDE');
}

export {
    CARD_COMMENT_REWRITE_MAX_EDITS, CARD_COMMENT_REWRITE_MAX_TEXT_BYTES,
    LsdynaKeywordCardsCodeActionProvider, buildOfficialFieldChoiceCompletionItems,
    buildOfficialFieldChoiceHoverMarkdown, buildVerifiedConditionalCardEditMarkdown, cardCommentLabelCase,
    cardNumbersLabel, editorQuickSuggestionsOtherEnabled, handleAddVerifiedConditionalCardsCommand,
    handleInsertVerifiedMissingRecordsCommand, handlePickOfficialFieldValueCommand,
    handleRebuildCardCommentsCommand, handleUpdateKeywordCardsCommand, keywordCardMaintenanceAction,
    mostCommonCardCommentValue, officialChoiceRoleLabel, planCardCommentRewriteForDocument,
    planKeywordCardMaintenance, planOfficialFieldChoicesForDocument, planPreparedOfficialFieldChoices,
    planVerifiedConditionalCardsForDocument, prepareCardCommentParameters, prepareFieldInteraction,
    shouldPreserveTextCardLine, showCardCommentRewriteStatus, showOfficialFieldChoiceStatus,
    showVerifiedCardEditStatus, tabMeaningCandidateDetail,
};
