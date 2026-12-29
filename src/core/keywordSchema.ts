import { solidCardOrdinal } from './parser/solidCards';
import * as catalog from './keywordSchemaCatalog';
import {
    maximumFiniteRenderedCardCount, cardForObservedDataLine, keywordLineName, findTextCard, normalizeKeywordName,
    type KeywordCard, type KeywordSchema, type KeywordCardInfo,
} from './keywordSchemaCatalog';

export type * from './keywordSchemaCatalog';
export { readFieldContext, clearFieldContextCache } from './parser/fieldContext';

// Preserve the writable CommonJS exports used by existing language and editor adapters.
export const {
    STANDARD_NUMBERED_ALIASES, CONTACT_FIELD_LABEL_SYNONYMS, setPrefixLayoutRuntimeForTesting,
    isLongFormatKeyword, decodeFieldHelpDelta, buildLocalizedHelpCache, resetKeywordSchemaCache,
    prepareKeywordSchema, loadKeywordSchema, getEnglishFieldHelp, getLocalizedFieldHelp,
    prepareFieldHelpTextIndex, getLocalizedHelpForText, getFieldHelpLocalizationState, parameterFieldHelp,
    lookupKeywordSchema, keywordPrefixOptionDecision, getVerifiedPrefixLayoutSteps, getVerifiedPrefixLayout,
    getLeadingMaterialTitleCardCount, canonicalCommentFieldLabel, analyzeCardCommentHeader, getRenderedCards,
    getRenderedCardsForLookup, getFiniteRenderedCardsForLookup, assessCardComment,
} = catalog;
import { readFieldContext, type FieldContextOptions, type FieldContext } from './parser/fieldContext';
import { isKeywordCommentLine } from './parser/keywordLine';
import { isDeckHeader, keywordInputFormat } from './parser/inputFormat';
import { nativeFieldDefinitions } from './semantics/nativeFieldDefinitions';
import { resolveNativeFieldCard, nativeFieldsNeedOnlyOrdinal, hasNativeFileReader, nativeFieldDisplayOnly } from './semantics/nativeFieldResolution';

export type GetCardInfoOptions = FieldContextOptions & {
    keywordOverride?: string | null;
    cellEdit?: boolean;
};

export type CardResolution = {
    status: 'resolved' | 'unresolved' | 'unsupported' | 'truncated';
    reason: string;
    /** Separates incomplete input from a reader/evidence implementation gap. */
    failureKind?: 'input-uncertain' | 'implementation-gap';
    cardInfo?: KeywordCardInfo;
    unsupportedOptions?: string[];
};

// LS-DYNA *BOUNDARY_PRESCRIBED_MOTION_RIGID skips the offset card for DOF < 9 and VAD < 4.
function repeatedRigidMotion(rows: string[], ordinal: number) {
    if (ordinal < 2 || rows.length !== ordinal) return false;
    for (let i = 0; i < ordinal - 1; i++) {
        const row = rows[i];
        const [, dof, vad] = row.includes(',') ? row.split(',', 3) : ['', row.slice(10, 20), row.slice(20, 30)];
        if (!/^[1-8]$/.test(dof?.trim()) || !/^[0-3]$/.test(vad?.trim())) return false;
    }
    return true;
}

/** Pure layout selection. Comments never enter this function's inputs. */
export function resolveCardFromContext(
    context: FieldContext,
    schema: KeywordSchema,
    keywordOverride?: string | null,
    geometryOnly: boolean | 'cell-edit' = false,
): CardResolution {
    const fail = (status: CardResolution['status'], reason: string): CardResolution => ({ status, reason });
    const keyword = keywordOverride || keywordLineName(context.keywordText);
    const lookup = lookupKeywordSchema(keyword, schema);
    // File identity is independent of whether the help schema contains this spelling.
    const native = resolveNativeFieldCard(context, keyword, schema, getEnglishFieldHelp, lookup?.activeOptions);
    const thermal = require('./semantics/contactThermalFieldResolution').resolveContactThermalFieldCard(context, lookup, getVerifiedPrefixLayout);
    const rejected = require("./semantics/catalogNativeFileLayout").nativeSpellingGap(keyword)?.nativeRejected;
    const sameGeometry = thermal?.cardInfo && native?.cardInfo && thermal.cardInfo.card.length === native.cardInfo.card.length &&
        thermal.cardInfo.card.every((field, index) => ['p', 'w', 't'].every(key => field[key] === native.cardInfo.card[index][key]));
    if (thermal && (!native || !rejected && (thermal.reason === 'contact-thermal-manual-extension' ||
        thermal.status !== 'resolved' && /condition-unresolved|parameter-count-unresolved/.test(thermal.reason) ||
        geometryOnly === true && sameGeometry))) {
        const format = thermal.cardInfo?.inputFormat;
        if (!geometryOnly || !thermal.cardInfo || format === 'standard' ||
            geometryOnly === 'cell-edit' && (format === 'long' || format === 'i10')) return thermal;
        return fail('unsupported', 'non-standard-input-format');
    }
    if (native) {
        if (geometryOnly === 'cell-edit') {
            if (!native.cardInfo || native.cardInfo.fixedCellLayout) return native;
            if (native.cardInfo.inputFormat !== 'comma') return fail('unsupported', 'native-format-edit-binding-unverified');
        }
        if (geometryOnly === true && nativeFieldDisplayOnly(keyword)) {
            return fail('unsupported', 'native-edit-binding-unverified');
        }
        if (geometryOnly && native.cardInfo && native.cardInfo.inputFormat !== 'standard') {
            // Preserve the existing explicit comma-to-fixed conversion picker.
            // Its target geometry is separate from the actual source ranges.
            if (['PART', 'NODE'].includes(keyword) && native.cardInfo.inputFormat === 'comma' &&
                keywordInputFormat(context.keywordText, context.globalInputFormat) === 'standard') {
                const target = resolveNativeFieldCard({ ...context, currentText: '' }, keyword, schema, getEnglishFieldHelp, lookup?.activeOptions);
                if (target?.cardInfo?.card.every(field => field.nativeStaticBinding)) return target;
            }
            return fail('unsupported', 'native-format-edit-binding-unverified');
        }
        return native;
    }
    if (!lookup) return fail('unsupported', 'keyword-schema-unavailable');
    // Command arguments belong to the header. Only ID and JOBID have a following record.
    if (keyword === 'KEYWORD' || keyword === 'CONTROL_SUBCYCLE') return fail('unsupported', 'header-arguments');
    if (geometryOnly && isDeckHeader(keyword)) return fail('unsupported', 'schema-spelling-edit-binding-unverified');
    // Restoring a display lookup must not also authorize fixed-column edits
    // for a spelling that previously had no operational schema binding.
    if (geometryOnly === true && !schema[normalizeKeywordName(lookup.canonicalName)]) {
        return fail('unsupported', 'schema-spelling-edit-binding-unverified');
    }
    if (keywordInputFormat(context.keywordText, context.globalInputFormat) !== 'standard') {
        return fail('unsupported', 'non-standard-input-format');
    }
    const layout = getVerifiedPrefixLayout(lookup, context.observedDataLines);
    if (layout.status === 'unsupported-option' || layout.status === 'unverified') {
        return { ...fail('unsupported', layout.status === 'unverified' ? 'prefix-layout-unverified' : 'unsupported-keyword-option'), unsupportedOptions: layout.unsupportedOptions };
    }
    if (layout.status === 'verified' && context.observedDataLines.length <
        Math.min(context.dataLineOrdinal, layout.cards.length + 1)) {
        return fail('unresolved', 'prefix-record-context-unavailable');
    }
    const prefix = layout.status === 'verified' ? layout.cards : undefined;
    // Only finite templates are materialized. Repeated instances share geometry.
    const rendered = getRenderedCardsForLookup(lookup, context.observedDataLines);
    const textCard = findTextCard(lookup.entry, rendered);
    if (context.dataLineOrdinal === undefined && !context.homogeneousRepeat) return fail('unresolved', 'record-position-unavailable');
    const ordinal = context.dataLineOrdinal ?? 1;
    const isTextCard = !!textCard && ordinal >= textCard.cardIndex;
    if (!isTextCard && isKeywordCommentLine(context.currentText)) return fail('unsupported', 'comment-line');
    const leadingText = ordinal <= (prefix?.length || 0) &&
        prefix![ordinal - 1].every(field => field.t === 'string');
    if (!geometryOnly && !isTextCard && !leadingText && context.currentText.includes(',')) return fail('unsupported', 'free-format-input');
    const cardOrdinal = keyword === 'ELEMENT_SOLID' || keyword === 'ELEMENT_SOLID_ORTHO'
        ? context.solidCard ?? solidCardOrdinal(context.observedDataLines, ordinal, keyword === 'ELEMENT_SOLID_ORTHO')
        : keyword === 'BOUNDARY_PRESCRIBED_MOTION_RIGID' && repeatedRigidMotion(context.observedDataLines, ordinal) ? 1 : ordinal;
    if (cardOrdinal === undefined) return fail('unresolved', 'record-position-unavailable');
    const bodyOrdinal = cardOrdinal - (prefix?.length || 0);
    const schemaCard = isTextCard ? textCard.card
        : cardForObservedDataLine(lookup.entry, lookup.activeOptions, cardOrdinal, prefix);
    let card = nativeFieldDefinitions(lookup.inputName, schema, schemaCard, bodyOrdinal);
    if (!card) return fail('unresolved', 'record-layout-unavailable');
    const finiteCount = maximumFiniteRenderedCardCount(lookup.entry, lookup.activeOptions, prefix);
    const cardIndex = isTextCard ? textCard.cardIndex : schemaCard ? Math.min(cardOrdinal, finiteCount) : ordinal;
    return {
        status: 'resolved', reason: 'data-layout',
        cardInfo: {
            card, cardIndex, keywordName: lookup.inputName, activeOptions: lookup.activeOptions,
            observedDataLineOrdinal: context.dataLineOrdinal, leadingOptionCardCount: prefix?.length || 0,
            isLeadingOptionCard: ordinal <= (prefix?.length || 0),
            ...(isTextCard ? { isTextCard: true } : {}), resolutionSource: isTextCard ? 'text-card' : ordinal <= (prefix?.length || 0)
                ? 'leading-option' : 'physical-order', prefixLayoutStatus: layout.status,
        },
    };
}

export function readCardContext(document: any, lineNum: number, schema: KeywordSchema, options: GetCardInfoOptions = {}) {
    return readFieldContext(document, lineNum, schema, {
        ...options,
        recordOrdinalOnly: keywordText => nativeFieldsNeedOnlyOrdinal(keywordLineName(keywordText)),
        segmentedRecords: keywordText => hasNativeFileReader(keywordLineName(keywordText)),
        homogeneousRepeat: keywordText => {
            const lookup = lookupKeywordSchema(keywordLineName(keywordText), schema);
            return !!lookup?.entry.r && lookup.entry.c.length === 1 && !lookup.entry.tc?.length &&
                !lookup.entry.o?.length && getVerifiedPrefixLayout(lookup).status === 'none';
        },
    });
}

export function resolveCardForDocumentLine(
    document: any, lineNum: number, schema: KeywordSchema = loadKeywordSchema(),
    options: GetCardInfoOptions = {},
): CardResolution {
    const result = readCardContext(document, lineNum, schema, options);
    if (result.status !== 'resolved') return result;
    return resolveCardFromContext(result.context, schema, options.keywordOverride, options.cellEdit ? 'cell-edit' : false);
}

/** Continue bounded native record scans without blocking cancellation or mixing versions. */
export async function resolveCardForDocumentLineAsync(
    document: any, lineNum: number, schema: KeywordSchema = loadKeywordSchema(), options: GetCardInfoOptions = {},
): Promise<CardResolution> {
    const version = document.version;
    for (;;) {
        if (options.cancellationToken?.isCancellationRequested) return { status: 'truncated', reason: 'field-context-cancelled' };
        if (document.version !== version) return { status: 'truncated', reason: 'field-context-version-changed' };
        const result = resolveCardForDocumentLine(document, lineNum, schema, options);
        if (document.version !== version) return { status: 'truncated', reason: 'field-context-version-changed' };
        if (result.reason !== 'field-context-checkpoint-pending') return result;
        await new Promise<void>(resolve => setImmediate(resolve));
    }
}

export function getCardInfoForDocumentLine(
    document: any, lineNum: number, schema: KeywordSchema = loadKeywordSchema(),
    options: GetCardInfoOptions = {},
): KeywordCardInfo | null {
    return resolveCardForDocumentLine(document, lineNum, schema, options).cardInfo || null;
}

export function getCardForDocumentLine(
    document: any,
    lineNum: number,
    schema: KeywordSchema = loadKeywordSchema(),
    options: GetCardInfoOptions = {},
): KeywordCard | null {
    const info = getCardInfoForDocumentLine(document, lineNum, schema, options);
    return info ? info.card : null;
}
