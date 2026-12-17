import {
    getManualChapterPresentation, getStructuredManualContext,
} from './manualContext';
import {
    normalizeOptionName, parseKeywordOptionOrder,
} from '../workspace';
const i18n = require('../../../core/i18n');
const keywordSchema = require('../../../core/keywordSchema');

function buildProvisionalManualContext(field, context: any = {}) {
    const keyword = context.keyword || context.keywordName;
    if (!keyword) return null;
    try {
        const structured = getStructuredManualContext(keyword);
        if (!structured || !structured.locations?.length) return null;
        const location = structured.locations[0];
        const chapter = getManualChapterPresentation(structured.repository, location);
        return {
            manualLabel: chapter.manualLabel,
            manualId: location.manualId,
            sectionId: location.sectionId,
            sectionTitle: i18n.getLanguage() === 'zh-cn' ? chapter.titleZh || chapter.titleEn : chapter.titleEn,
            pdfPage: chapter.pdfPage,
            keyword,
            cardIndex: context.cardIndex,
            fieldName: field?.n,
            position: field?.p,
            width: field?.w,
        };
    } catch (_error) {
        return null;
    }
}

function inlineSemanticLabel(value) {
    return `\`${String(value || '').replace(/`/g, "'")}\``;
}

function keywordOptionIsSupported(option, canonicalName) {
    if (parseKeywordOptionOrder(option).position !== 'pre') return true;
    return keywordSchema.keywordPrefixOptionDecision(
        canonicalName,
        normalizeOptionName(option.n),
    ) !== 'deny';
}

function supportedKeywordOptions(entry, canonicalName) {
    return (entry.o || []).filter(option => keywordOptionIsSupported(option, canonicalName));
}

export {
    buildProvisionalManualContext, inlineSemanticLabel, keywordOptionIsSupported, supportedKeywordOptions,
};
