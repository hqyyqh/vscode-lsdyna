import {
    lookupKeywordInfo,
} from '../hover/keywordHelp';
import {
    documentUriIdentity, nativeParameterContextForDocument,
} from '../navigation/parameterContext';
import {
    documentGlobalInputFormat, keywordUsesNonStandardInputFormat,
} from '../hover/fieldContext';
import {
    getFieldData, isKeywordLineText, isLsdynaFile, workspaceState,
} from '../workspace';
import {
    inlineSemanticLabel,
} from '../hover/keywordSupport';
import {
    CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES, analyzeKeywordStructureForDocument,
    keywordStructureDiagnosticIdentity, semanticEvidencePageLinks,
} from './structureAnalysis';
import {
    planKeywordCardMaintenance,
} from '../editing/cardMaintenance';
import {
    readyCardEditBlockIndex,
} from '../presentation/documentPresentation';
const {
    getKeywordSemanticAdvice,
    predicateFieldsForCardAdvice,
} = require('../../../core/semantics/manualSemanticAdvisor');
const {
    buildSemanticDocumentContext,
} = require('../../../core/semantics/semanticDocumentContext');
const i18n = require('../../../core/i18n');
const { groupConditionalAdvice } = require('../../../core/semantics/conditionalPresentation');
const keywordSchema = require('../../../core/keywordSchema');
const {
    stashFieldHelpEnglish,
    getFieldHelpEnglish,
} = require('../../../core/hover/fieldHelpEnglishStore');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
const vscode = require('vscode');

const keywordSemanticAdviceCache = new WeakMap();

function getKeywordSemanticAdviceForDocument(document, keywordLine, lookup = null) {
    if (!lookup && document && Number.isInteger(keywordLine)) lookup = lookupKeywordInfo(document.lineAt(keywordLine).text.trim());
    if (!document || !lookup || !Number.isInteger(keywordLine)) return null;
    const version = Number.isInteger(document.version) ? document.version : null;
    const cached = version === null ? null : keywordSemanticAdviceCache.get(document);
    const parameterContext = nativeParameterContextForDocument(document);
    const cacheKey = `${keywordLine}:${lookup.canonicalName}:${(lookup.activeOptions || []).join(',')}`;
    if (cached && cached.version === version && cached.key === cacheKey && cached.parameterContext === parameterContext) return cached.advice;

    let advice;
    try {
        const catalogKeyword = `*${lookup.canonicalName}`;
        const optionContext = { keywordOptions: (lookup.activeOptions || []).slice() };
        const initial = getKeywordSemanticAdvice(catalogKeyword, optionContext);
        const predicateFields = predicateFieldsForCardAdvice(initial.cards);
        advice = { ...initial, contextReason: 'unsupported-format', unresolvedFields: predicateFields };

        // Fixed-width offsets are unsafe in effective long/I10 input. The current
        // keyword's `-` override can restore standard geometry under a long deck.
        const keywordText = String(document.lineAt(keywordLine).text || '');
        if (predicateFields.length > 0 &&
            !keywordUsesNonStandardInputFormat(document, keywordText)) {
            const built = buildSemanticDocumentContext(
                document,
                keywordLine,
                getFieldData(),
                predicateFields,
                { globalInputFormat: documentGlobalInputFormat(document), parameterContext },
            );
            if (built.catalogKeyword === catalogKeyword) {
                advice = { ...getKeywordSemanticAdvice(catalogKeyword, built.context),
                    contextReason: built.truncated ? 'scan-truncated' : built.unsupportedFormat ? 'unsupported-format' : 'field-unresolved',
                    unresolvedFields: built.unresolvedFields || [] };
            }
        }
    } catch (_error) {
        // Hover advice is auxiliary. A missing/corrupt optional catalog must not
        // interrupt ordinary field help or editing.
        return null;
    }

    if (version !== null) keywordSemanticAdviceCache.set(document, {
        version,
        key: cacheKey,
        parameterContext,
        advice,
    });
    return advice;
}

function semanticApplicabilityPresentation(applicability) {
    if (applicability === 'applicable') {
        return { icon: '$(pass-filled)', label: i18n.get('semanticApplicable') };
    }
    if (applicability === 'not-applicable') {
        return { icon: '$(circle-slash)', label: i18n.get('semanticNotApplicable') };
    }
    return { icon: '$(question)', label: i18n.get('semanticIndeterminate') };
}

function buildControlConditionMarkdown(document, keywordLine, fieldNames) {
    const advice = getKeywordSemanticAdviceForDocument(document, keywordLine);
    const names = new Set(fieldNames.map(name => String(name).toUpperCase()));
    return groupConditionalAdvice(advice).filter(group => group.fields.some(name => names.has(name.toUpperCase())))
        .map(group => `${inlineSemanticLabel(group.condition || group.cards.join(', '))} → ${group.cards.map(inlineSemanticLabel).join(', ')} · ${semanticApplicabilityPresentation(group.applicability).label}`)
        .join('\n\n');
}

function buildKeywordSemanticAdviceMarkdown(advice) {
    if (!advice) return '';
    const optionSlots = Array.isArray(advice.optionSlots) ? advice.optionSlots : [];
    if (optionSlots.length === 0) return '';

    const lines = ['---'];
    if (optionSlots.length > 0) {
        lines.push(`**${i18n.get('officialKeywordOptionSlots')}:**`);
        const isZh = i18n.getLanguage() === 'zh-cn';
        for (const slot of optionSlots) {
            const requirement = slot.required
                ? i18n.get('semanticRequired')
                : i18n.get('semanticOptional');
            let summaryText = slot.summary;
            if (isZh) {
                const localized = keywordSchema.getLocalizedHelpForText(slot.summary);
                if (localized) {
                    const id = stashFieldHelpEnglish(slot.summary);
                    const originalLink = `[${i18n.get('fieldHelpEnglishOriginal')}](command:extension.showFieldHelpEnglish?${encodeURIComponent(JSON.stringify([id]))})`;
                    summaryText = `${localized} · ${originalLink}`;
                } else {
                    summaryText = `${slot.summary} *(${i18n.get('fieldHelpUntranslatedInline')})*`;
                }
            }
            lines.push(`- ${inlineSemanticLabel(slot.slot)} — **${requirement}** · ${summaryText}`);
        }
    }

    const evidencePages = semanticEvidencePageLinks(advice.keyword, optionSlots);
    if (evidencePages.length > 0) {
        lines.push('', evidencePages.join(' · '));
    }
    return lines.join('\n');
}

const MAXIMUM_PREFIX_CARD_POSITION_LINES = 32;

function collectBoundedPrefixDataRecords(document, keywordLine) {
    const records = [];
    const end = Math.min(
        document.lineCount,
        keywordLine + MAXIMUM_PREFIX_CARD_POSITION_LINES + 1,
    );
    for (let line = keywordLine + 1; line < end && records.length < 8; line++) {
        const text = String(document.lineAt(line).text || '');
        if (classifyKeywordLine(text).isKeyword) break;
        if (isKeywordCommentLine(text)) continue;
        records.push({ text, line });
    }
    return records;
}

function cardCommentNoticeAppliesToField(notice, field) {
    if (!notice) return false;
    if (notice.kind !== 'definition-mismatch') return false;
    if (!field) return true;
    return notice.differences.some(difference =>
        difference.position === field.p && difference.width === field.w,
    );
}

function cardCommentRewriteRequest(document, keywordLine, line) {
    const uri = documentUriIdentity(document);
    if (!uri || !Number.isInteger(keywordLine) || !Number.isInteger(line) ||
        !Number.isInteger(document?.version)) return null;
    return { uri, keywordLine, line, documentVersion: document.version };
}

function buildCardCommentNoticeMarkdown(cardInfo, document, keywordLine, line, field = null) {
    const notice = cardInfo?.cardCommentNotice;
    if (!cardCommentNoticeAppliesToField(notice, field)) return '';
    const request = cardCommentRewriteRequest(document, keywordLine, line);
    const label = i18n.get(
        notice.kind === 'definition-mismatch'
            ? 'cardCommentVersionHint'
            : 'cardCommentShiftHint',
    );
    if (!request || planKeywordCardMaintenance(document, keywordLine)?.kind !== 'comments') return `$(info) ${label}`;
    const args = encodeURIComponent(JSON.stringify([request]));
    const action = i18n.get(
        notice.kind === 'definition-mismatch'
            ? 'cardCommentUpdateCurrentAction'
            : 'cardCommentRebuildAction',
    );
    const tooltip = i18n.get(
        notice.kind === 'definition-mismatch'
            ? 'cardCommentUpdateCurrentTooltip'
            : 'cardCommentRebuildTooltip',
    );
    return `$(info) ${label} &nbsp;·&nbsp; ` +
        `[$(wrench) ${action}]` +
        `(command:extension.rebuildCardComments?${args} "${tooltip}")`;
}

function keywordStructureRepairRequest(document, keywordLine, line, analysis) {
    const base = cardCommentRewriteRequest(document, keywordLine, line);
    const diagnosticIdentity = keywordStructureDiagnosticIdentity(analysis);
    if (!base || !analysis?.sourceProfileId || !analysis?.grammarId || !diagnosticIdentity) return null;
    return {
        ...base,
        sourceProfileId: analysis.sourceProfileId,
        grammarId: analysis.grammarId,
        diagnosticIdentity,
    };
}

function keywordStructureCheckRequest(document, keywordLine) {
    const uri = documentUriIdentity(document);
    if (!uri || !Number.isInteger(document?.version)) return null;
    return { uri, documentVersion: document.version, keywordLine };
}

function keywordStructureCheckLink(document, keywordLine) {
    const request = keywordStructureCheckRequest(document, keywordLine);
    if (!request) return '';
    const args = encodeURIComponent(JSON.stringify([request]));
    return `[$(inspect) ${i18n.get('keywordStructureCheckAction')}]` +
        `(command:extension.checkKeywordStructure?${args} "${i18n.get('keywordStructureCheckTooltip')}")`;
}

function keywordStructureDefiniteLabel(analysis) {
    const count = analysis?.diagnostics?.length || 0;
    if (analysis?.reason === 'missing-required-records') {
        const labels = [...new Set((analysis.diagnostics || []).map(edit => edit.cardLabel).filter(Boolean))];
        return labels.length > 0
            ? i18n.get('keywordStructureMissingNamed', labels.join(', '))
            : i18n.get('keywordStructureMissingCount', count);
    }
    if (analysis?.reason === 'extra-records') return i18n.get('keywordStructureExtraCount', count);
    return i18n.get('keywordStructureDefiniteMismatch');
}

function buildKeywordStructureIssueMarkdown(analysis, document, keywordLine, line, options: any = {}) {
    if (!analysis || analysis.status === 'valid' || analysis.status === 'profile-unverified' ||
        analysis.status === 'unsupported-input') return '';
    const checkLink = keywordStructureCheckLink(document, keywordLine);
    if (analysis.status === 'context-dependent') {
        return `$(question) ${i18n.get('keywordStructureContextDependent')}` +
            (checkLink ? ` &nbsp;·&nbsp; ${checkLink}` : '');
    }
    if (analysis.status === 'ambiguous') {
        return `$(info) ${i18n.get('keywordStructureAmbiguous')}` +
            (checkLink ? ` &nbsp;·&nbsp; ${checkLink}` : '');
    }
    if (analysis.status === 'definite-error') {
        const label = keywordStructureDefiniteLabel(analysis);
        const request = options.allowRepair === false
            ? null
            : keywordStructureRepairRequest(document, keywordLine, line, analysis);
        let markdown = `$(warning) ${label}`;
        if (checkLink) markdown += ` &nbsp;·&nbsp; ${checkLink}`;
        if (!request) return markdown;
        const args = encodeURIComponent(JSON.stringify([request]));
        const action = i18n.get('keywordStructureInsertBlankRecords', analysis.repairCandidates.length);
        const tooltip = i18n.get(
            'keywordStructureInsertBlankRecordsTooltip',
            analysis.repairCandidates.length,
            analysis.observedDataRecords,
            analysis.expectedDataRecords,
        );
        markdown += ` &nbsp;·&nbsp; [$(add) ${action}]` +
            `(command:extension.insertVerifiedMissingRecords?${args} "${tooltip}")`;
        return markdown;
    }
    return '';
}

function keywordStructureCheckMessage(analysis) {
    let message;
    const { userFacingReason } = require('../../../core/userFacingReason');
    const reasonText = analysis.reason ? userFacingReason(analysis.reason, i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en') : '';
    const native = analysis.sourceProfileOrigin === "keyword-catalog" || analysis.sourceProfileId?.startsWith('lspp:');
    if (native && analysis.status === 'valid') {
        message = i18n.get('keywordStructureCheckNativeValid', analysis.observedDataRecords);
    } else if (native && analysis.status === 'profile-unverified') {
        message = i18n.get('keywordStructureCheckNativeUnverified', reasonText);
    } else if (native && analysis.status === 'context-dependent') {
        message = i18n.get('keywordStructureCheckNativeUnresolved');
    } else if (analysis.status === 'valid') {
        message = i18n.get('keywordStructureCheckValid', analysis.observedDataRecords);
    } else if (analysis.status === 'definite-error') {
        message = keywordStructureDefiniteLabel(analysis);
    } else if (analysis.status === 'context-dependent') {
        message = i18n.get('keywordStructureContextDependent');
    } else if (analysis.status === 'ambiguous') {
        message = i18n.get('keywordStructureAmbiguous');
    } else if (analysis.status === 'profile-unverified') {
        message = i18n.get('keywordStructureCheckProfileUnverified', reasonText);
    } else if (analysis.reason === 'integer-value-unrepresentable') {
        return i18n.get('keywordStructureCheckIntegerUnsupported');
    } else {
        message = i18n.get('keywordStructureCheckUnsupported', reasonText);
    }
    return analysis.sourceProfileOrigin === 'builtin-default'
        ? `${message} · ${i18n.get('keywordStructureCheckBundledProfile')}`
        : message;
}

async function handleCheckKeywordStructureCommand(request = null, options: any = {}) {
    const editor = options.editor || vscode.window.activeTextEditor;
    const document = editor?.document;
    const positionLine = Number.isInteger(editor?.selection?.active?.line)
        ? editor.selection.active.line
        : 0;
    const blockIndex = document
        ? options.blockIndex !== undefined
            ? options.blockIndex
            : readyCardEditBlockIndex(document, options.keywordIndexProvider)
        : null;
    let keywordLine = Number.isInteger(request?.keywordLine) ? request.keywordLine : null;
    if (!Number.isInteger(keywordLine) && document) {
        const indexed = blockIndex?.lineCount === document.lineCount
            ? blockIndex.findBlockAtLine?.(positionLine)
            : null;
        if (Number.isInteger(indexed?.startLine)) {
            keywordLine = indexed.startLine;
        } else {
            const minimumLine = Math.max(
                0,
                positionLine - CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
            );
            for (let line = positionLine; line >= minimumLine; line--) {
                if (isKeywordLineText(document.lineAt(line).text)) {
                    keywordLine = line;
                    break;
                }
            }
        }
    }
    if (!document || !isLsdynaFile(document) || !Number.isInteger(keywordLine) || keywordLine < 0 ||
        keywordLine >= document.lineCount ||
        !isKeywordLineText(document.lineAt(keywordLine).text) ||
        (request && (
            Object.keys(request).sort().join(',') !== 'documentVersion,keywordLine,uri' ||
            request.uri !== documentUriIdentity(document) ||
            request.documentVersion !== document.version
        ))) {
        (options.showInformationMessage || vscode.window.showInformationMessage)(
            i18n.get('keywordStructureRepairStale'),
        );
        return null;
    }
    const analysis = analyzeKeywordStructureForDocument(document, keywordLine, {
        ...options,
        bypassCache: true,
        maximumPhysicalLines: CARD_COMMENT_REWRITE_MAX_PHYSICAL_LINES,
        blockIndex,
    });
    workspaceState.keywordStructureDiagnosticsRef?.publishManual(document, keywordLine, analysis, document.version);
    const message = keywordStructureCheckMessage(analysis);
    if (analysis.status === 'definite-error') {
        (options.showWarningMessage || vscode.window.showWarningMessage)(message);
    } else {
        (options.showInformationMessage || vscode.window.showInformationMessage)(message);
    }
    return analysis;
}

function buildPrefixLayoutIssueMarkdown(status, unsupportedOptions = []) {
    if (status === 'unsupported-option') {
        const options = unsupportedOptions.length
            ? unsupportedOptions.map(option => `\`${option}\``).join(', ')
            : i18n.get('keywordHoverOptions');
        return `$(warning) ${i18n.get('keywordPrefixOptionUnsupported', options)}`;
    }
    if (status === 'unverified') {
        return `$(warning) ${i18n.get('keywordPrefixLayoutUnavailable')}`;
    }
    return '';
}

export {
    MAXIMUM_PREFIX_CARD_POSITION_LINES, buildCardCommentNoticeMarkdown, buildControlConditionMarkdown,
    buildKeywordSemanticAdviceMarkdown, buildKeywordStructureIssueMarkdown, buildPrefixLayoutIssueMarkdown,
    cardCommentNoticeAppliesToField, cardCommentRewriteRequest, collectBoundedPrefixDataRecords,
    getKeywordSemanticAdviceForDocument, handleCheckKeywordStructureCommand, keywordSemanticAdviceCache,
    keywordStructureCheckLink, keywordStructureCheckMessage, keywordStructureCheckRequest,
    keywordStructureDefiniteLabel, keywordStructureRepairRequest, semanticApplicabilityPresentation,
};
