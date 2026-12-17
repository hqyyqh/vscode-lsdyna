import {
    buildProvisionalManualContext, inlineSemanticLabel, keywordOptionIsSupported, supportedKeywordOptions,
} from './keywordSupport';
import {
    getFieldData, normalizeOptionName, parseKeywordOptionOrder,
} from '../workspace';
const keywordSchema = require('../../../core/keywordSchema');
const i18n = require('../../../core/i18n');
const {
    getRelaxedModelEvidenceV1Catalog,
} = require('../../../core/semantics/relaxedModelEvidenceV1');
const {
    resolveProvisionalFieldHelp,
} = require('../../../core/semantics/provisionalFieldHelp');
const {
    selectFieldHelp,
    formatFieldHelpMarkdown,
} = require('../../../core/hover/fieldHelpPresentation');
const {
    stashFieldHelpEnglish,
    getFieldHelpEnglish,
} = require('../../../core/hover/fieldHelpEnglishStore');
const { generateCommentLine, resolveCommentCard } = require('../../../core/completion/fieldComment');

/**
 * Builds field help markdown for hover/completion, with zh-primary layout when UI is Chinese.
 *
 * @param {{ h?: string, n?: string, p?: number }} field
 * @returns {string} Markdown fragment (no leading blank lines); empty if no help.
 */
function buildFieldHelpMarkdown(field, context: any = {}) {
    if (!field) return '';
    const parameterHelp = keywordSchema.parameterFieldHelp(context.keyword || '', field.n || '');
    if (parameterHelp) field = { ...field, h: parameterHelp };
    const language = i18n.getLanguage();
    const englishHelp = keywordSchema.getEnglishFieldHelp(field);
    let relaxedRecord = null;
    if (!englishHelp) {
        try {
            const catalog = getRelaxedModelEvidenceV1Catalog();
            const physicalId = context.finalPhysicalFieldId || field.finalPhysicalFieldId;
            if (physicalId) {
                relaxedRecord = catalog.recordForField(physicalId);
            } else if (!field.nativeIdentity) {
                const candidates = catalog.recordsForFieldName(field.n || context.fieldName);
                // Name-only lookup is safe only for a unique physical field.
                relaxedRecord = candidates.length === 1 ? candidates[0] : null;
            }
        } catch (_error) {
            relaxedRecord = null;
        }
    }
    const manualContext = context.manualContext !== undefined
        ? context.manualContext
        : field.nativeIdentity ? null : buildProvisionalManualContext(field, context);
    const resolved = resolveProvisionalFieldHelp({
        language,
        field,
        strictText: englishHelp,
        relaxedRecord,
        manualContext,
        schemaText: context.schemaText,
        fieldName: context.fieldName,
        keyword: context.keyword,
        cardIndex: context.cardIndex,
        fieldIndex: context.fieldIndex,
    });
    const provisional = resolved.source !== 'strict';
    const sourceKeys = {
        'relaxed-model': 'fieldHelpSourceRelaxed',
        'manual-context': 'fieldHelpSourceManual',
        'lspp-schema': 'fieldHelpSourceSchema',
        'field-name': 'fieldHelpSourceName',
    };
    const localizedHelp = language === 'zh-cn'
        ? provisional
            ? keywordSchema.getLocalizedHelpForText(resolved.text)
            : keywordSchema.getLocalizedFieldHelp(field)
        : null;
    const prefix = provisional && !context.compact
        ? `$(warning) **${i18n.get('fieldHelpProvisional')}** · _${i18n.get(sourceKeys[resolved.source])}_\n\n`
            + (language === 'zh-cn' && !localizedHelp && !/[\u3400-\u9fff]/.test(resolved.text)
                ? `${i18n.get('fieldHelpUntranslated')}\n\n` : '')
        : '';
    const parts = selectFieldHelp(provisional ? resolved.text : englishHelp, localizedHelp, language);
    if (context.compact) {
        const paragraph = parts.primary.split(/\r?\n\s*\r?\n/)[0];
        const lines = paragraph.split(/\r?\n/);
        const shortened = lines.length > 3 || paragraph !== parts.primary;
        const expanded = context.hoverRequest?.fieldHelpExpanded === true;
        if (!expanded) parts.primary = lines.slice(0, 3).join('\n');
        const help = formatFieldHelpMarkdown({ primary: parts.primary, secondary: null });
        if (!shortened) return prefix + help;
        if (!context.hoverRequest) return prefix + help + ' …';
        const args = encodeURIComponent(JSON.stringify([context.hoverRequest.id]));
        const label = i18n.get(expanded ? 'fieldHelpCollapse' : 'fieldHelpExpand');
        return prefix + help + ` &nbsp; [$(chevron-${expanded ? 'up' : 'down'})](command:extension.toggleFieldHelp?${args} "${label}")`;
    }
    const summaryLabel = i18n.get('fieldHelpEnglishOriginal');
    if (parts.secondary) {
        const id = stashFieldHelpEnglish(parts.secondary);
        return prefix + formatFieldHelpMarkdown(parts, {
            summaryLabel,
            englishCommandHref:
                `command:extension.showFieldHelpEnglish?${encodeURIComponent(JSON.stringify([id]))}`,
        });
    }
    return prefix + formatFieldHelpMarkdown(parts, { summaryLabel });
}

/**
 * Searches the schema dictionary for a keyword definition, supporting aliases and variants.
 *
 * @param {string} name - Keyword string.
 * @returns {Object|null} Schema lookup descriptor, or null.
 */
function lookupKeywordInfo(name) {
    return keywordSchema.lookupKeywordSchema(name, getFieldData());
}

function lookupKeyword(name) {
    const lookup = lookupKeywordInfo(name);
    return lookup ? lookup.entry : null;
}

/**
 * Assembles Markdown text summarizing card structure for a keyword hover card.
 *
 * @param {string} kwName - Keyword name.
 * @param {Object} entry - Schema definition entry.
 * @returns {string} Markdown text.
 */
function keywordHoverMarkdown(
    kwName,
    entry,
    activeOptions = [],
    canonicalName = kwName,
    observedDataLines = [],
    nativeCards = undefined,
    cardContext = {},
) {
    const lookup = {
        inputName: kwName,
        canonicalName,
        entry,
        activeOptions,
    };
    const cards = nativeCards ?? keywordSchema.getRenderedCardsForLookup(lookup, observedDataLines, undefined, cardContext);
    const lines = [`### $(symbol-keyword) **\\*${kwName}**\n\n---\n`];
    let cardNum = 1;

    const tableHeader = `| ${i18n.get('keywordHoverCard')} | 1-10 | 11-20 | 21-30 | 31-40 | 41-50 | 51-60 | 61-70 | 71-80 |`;
    const tableSeparator = `| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`;
    const tableRows = [];

    for (const card of cards) {
        if (!card.length) continue;
        if (nativeCards) {
            tableRows.push(`| **${cardNum++}** | ${card.map(field => inlineSemanticLabel(field.n)).join(' · ')} |`);
            continue;
        }
        const isWide = card.length === 1 && card[0].w >= 40;
        if (isWide) {
            tableRows.push(`| **${cardNum}** | \`${card[0].n}\` | *(${i18n.get('keywordHoverTitle')})* | | | | | | |`);
        } else {
            const rowCells = Array(8).fill('');
            for (const f of card) {
                const bin = Math.floor(f.p / 10);
                if (bin >= 0 && bin < 8) {
                    rowCells[bin] = `\`${f.n}\``;
                    if (f.w > 10) {
                        const spanBins = Math.round(f.w / 10);
                        for (let i = 1; i < spanBins; i++) {
                            if (bin + i < 8) rowCells[bin + i] = `→`;
                        }
                    }
                }
            }
            tableRows.push(`| **${cardNum}** | ${rowCells.join(' | ')} |`);
        }
        cardNum++;
    }

    if (tableRows.length > 0) {
        lines.push(nativeCards ? `| ${i18n.get('keywordHoverCard')} | ${i18n.get('cardColumns')} |` : tableHeader);
        lines.push(nativeCards ? '| :--- | :--- |' : tableSeparator);
        lines.push(...tableRows);
        lines.push('');
    }

    if (nativeCards) lines.push(i18n.getLanguage() === 'zh-cn'
        ? '以上为当前数据前部已确定的记录。' : 'Resolved records from the beginning of the current data.');
    if (entry.o && entry.o.length) {
        const active = new Set((activeOptions || []).map(option => String(option || '').toUpperCase()));
        const options = supportedKeywordOptions(entry, canonicalName).map(option => {
            const name = String(option.n || '').toUpperCase();
            return active.has(name)
                ? `\`${option.n}\` *(${i18n.get('keywordHoverOptionActive')})*`
                : `\`${option.n}\``;
        });
        if (options.length) {
            lines.push(`$(gear) **${i18n.get('keywordHoverOptions')}:** ${options.join(' • ')}`);
        }
        const deniedActive = (entry.o || [])
            .filter(option => active.has(normalizeOptionName(option.n)))
            .filter(option => parseKeywordOptionOrder(option).position === 'pre')
            .filter(option => keywordSchema.keywordPrefixOptionDecision(
                canonicalName,
                normalizeOptionName(option.n),
            ) === 'deny')
            .map(option => normalizeOptionName(option.n));
        if (deniedActive.length) {
            lines.push(`$(warning) ${i18n.get('keywordPrefixOptionUnsupported', deniedActive.join(', '))}`);
        }
        const unverifiedActive = (entry.o || [])
            .filter(option => active.has(normalizeOptionName(option.n)))
            .filter(option => (option.to || 0) > 0 && (option.c || []).length > 0)
            .filter(option => keywordSchema.keywordPrefixOptionDecision(
                canonicalName,
                normalizeOptionName(option.n),
            ) === 'unverified');
        if (unverifiedActive.length) {
            lines.push(`$(warning) ${i18n.get('keywordPrefixLayoutUnavailable')}`);
        }
    }
    return lines.join('\n');
}

function titleKeywordOptions(entry, canonicalName = '') {
    return (entry.o || [])
        .filter(option => (option.to || 0) > 0)
        .filter(option => parseKeywordOptionOrder(option).position === 'pre')
        .filter(option => keywordOptionIsSupported(option, canonicalName))
        .filter(option => keywordSchema.keywordPrefixOptionDecision(
            canonicalName,
            normalizeOptionName(option.n),
        ) === 'allow')
        .sort((a, b) => (a.to || 0) - (b.to || 0));
}

function postKeywordOptions(entry) {
    return (entry.o || [])
        .filter(option => parseKeywordOptionOrder(option).position === 'post')
        .sort((a, b) => parseKeywordOptionOrder(a).index - parseKeywordOptionOrder(b).index);
}

function keywordOptionCardCount(options) {
    return options.reduce((count, option) => count + (option.c || []).length, 0);
}

function keywordOptionCardSkeleton(card) {
    if (!card || card.length === 0) return '';
    const lastField = card[card.length - 1];
    const width = (lastField.p || 0) + (lastField.w || 0);
    if (card.length === 1 && width >= 40) return '';
    return ' '.repeat(Math.max(0, width));
}

function keywordOptionCards(options) {
    const cards = [];
    for (const option of options) {
        for (const card of option.c || []) {
            cards.push(card);
        }
    }
    return cards;
}

function managedCommentLineForCard(card) {
    return generateCommentLine(card).toLowerCase();
}

function strictCommentKey(text) {
    return String(text || '').trimEnd().toLowerCase();
}

function strictCommentTextForCard(card) {
    return strictCommentKey(managedCommentLineForCard(card));
}

function isStrictManagedCommentForCard(text, card) {
    return strictCommentKey(text) === strictCommentTextForCard(card);
}

function keywordOptionManagedLines(options, startCardIndex = 0) {
    const lines = [];
    for (const card of keywordOptionCards(options).slice(startCardIndex)) {
        lines.push(managedCommentLineForCard(card));
        lines.push(keywordOptionCardSkeleton(card));
    }
    return lines;
}

function keywordOptionRangeLabel(options, count) {
    if (count <= 0) return i18n.get('keywordOptionNone');
    const names = options.slice(0, count).map(option => normalizeOptionName(option.n));
    const singleLetters = names.every(name => /^[A-Z]$/.test(name));
    if (singleLetters && names.length > 1) {
        return `${names[0]}-${names[names.length - 1]}`;
    }
    return names.join(', ');
}

function keywordOptionSummary(entry, canonicalName = '') {
    const titleNames = titleKeywordOptions(entry, canonicalName).map(option => normalizeOptionName(option.n));
    const postOptions = postKeywordOptions(entry);
    const parts = [];
    if (titleNames.length) parts.push(titleNames.join(', '));
    if (postOptions.length) parts.push(keywordOptionRangeLabel(postOptions, postOptions.length));
    return parts.join(', ');
}

export {
    buildFieldHelpMarkdown, isStrictManagedCommentForCard, keywordHoverMarkdown, keywordOptionCardCount,
    keywordOptionCardSkeleton, keywordOptionCards, keywordOptionManagedLines, keywordOptionRangeLabel,
    keywordOptionSummary, lookupKeywordInfo, managedCommentLineForCard, postKeywordOptions,
    strictCommentKey, strictCommentTextForCard, titleKeywordOptions,
};
