const keywordSchema = require('../../core/keywordSchema');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../core/parser/keywordLine');
const { generateCommentLine } = require('../../core/completion/fieldComment');
const nodeCrypto = require('crypto');
const { OPTION_SWITCH_MAX_BYTES } = require('../../core/options/optionSwitchPlanner');
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
import type { KeywordManagerHost } from './keywordManager';

export function createManagerRecords(
    host: KeywordManagerHost,
) {
    const {
        readyCardEditBlockIndex, isKeywordLineText, cardCommentLabelCase,
        nativeParameterContextForDocument, documentGlobalInputFormat,
    } = host;

    function blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword, reason, metadata: any = {}) {
        return {
            status: 'blocked', reason, blockers: [reason], currentKeyword, targetKeyword,
            documentVersion: metadata.documentVersion ?? null,
            uri: metadata.uri || null,
            keywordLine: metadata.keywordLine || 0,
            sourceLockIdentity: metadata.sourceLockIdentity || null,
            replacementRecords: [], migratedFields: [], emptyTargetFields: [],
            discardedFields: [], commentChanges: [], estimatedBytes: 0,
            applicationMode: metadata.applicationMode || 'layout-migration',
            requiresLossConfirmation: false,
        };
    }

    const OPTION_SWITCH_MAX_PHYSICAL_LINES = 512;

    const OPTION_SWITCH_MAX_DATA_RECORDS = 256;

    function collectOptionSwitchBlock(document, keywordLine, options: any = {}) {
        const blockIndex = options.blockIndex !== undefined
            ? options.blockIndex
            : readyCardEditBlockIndex(document, options.keywordIndexProvider);
        const indexed = blockIndex?.lineCount === document.lineCount
            ? blockIndex.findBlockAtLine?.(keywordLine)
            : null;
        const indexedBlock = indexed?.startLine === keywordLine && Number.isInteger(indexed.endLine) &&
            indexed.endLine >= keywordLine && indexed.endLine < document.lineCount
            ? indexed : null;
        if (indexedBlock && (indexedBlock.endLine - keywordLine > OPTION_SWITCH_MAX_PHYSICAL_LINES ||
            Number(indexedBlock.dataLineCount) > OPTION_SWITCH_MAX_DATA_RECORDS)) {
            return {
                status: 'blocked', reason: 'edit-budget-exceeded', blockEnd: keywordLine + 1,
                indexedBlockEnd: indexedBlock.endLine + 1, records: [], trailingComments: [],
            };
        }

        const scanEnd = indexedBlock
            ? indexedBlock.endLine + 1
            : Math.min(document.lineCount, keywordLine + OPTION_SWITCH_MAX_PHYSICAL_LINES + 2);
        const records = [];
        let comments = [];
        let estimatedBytes = Buffer.byteLength(String(document.lineAt(keywordLine).text || ''), 'utf8');
        for (let line = keywordLine + 1; line < scanEnd; line++) {
            const text = String(document.lineAt(line).text || '');
            if (!indexedBlock && isKeywordLineText(text)) {
                return { status: 'ready', blockEnd: line, records, trailingComments: comments, estimatedBytes };
            }
            if (!indexedBlock && line - keywordLine > OPTION_SWITCH_MAX_PHYSICAL_LINES) {
                return {
                    status: 'blocked', reason: 'edit-budget-exceeded', blockEnd: keywordLine + 1,
                    records: [], trailingComments: [],
                };
            }
            estimatedBytes += Buffer.byteLength(text, 'utf8') + 2;
            if (estimatedBytes > OPTION_SWITCH_MAX_BYTES) {
                return {
                    status: 'blocked', reason: 'edit-budget-exceeded', blockEnd: keywordLine + 1,
                    records: [], trailingComments: [],
                };
            }
            if (isKeywordCommentLine(text)) {
                comments.push(text);
                continue;
            }
            records.push({ text, comments });
            comments = [];
            if (records.length > OPTION_SWITCH_MAX_DATA_RECORDS) {
                return {
                    status: 'blocked', reason: 'edit-budget-exceeded', blockEnd: keywordLine + 1,
                    records: [], trailingComments: [],
                };
            }
        }
        if (indexedBlock || scanEnd === document.lineCount) {
            return { status: 'ready', blockEnd: scanEnd, records, trailingComments: comments, estimatedBytes };
        }
        return {
            status: 'blocked', reason: 'edit-budget-exceeded', blockEnd: keywordLine + 1,
            records: [], trailingComments: [],
        };
    }

    function keywordOptionTarget(grammar, spelling) {
        const normalized = String(spelling || '').toUpperCase().replace(/[+%\-]$/, '');
        return (grammar?.targets || []).find(target =>
            String(target.spelling || '').toUpperCase() === normalized) || null;
    }

    function keywordOptionLayoutProfile(grammar, spelling, postCount = 0) {
        const target = keywordOptionTarget(grammar, spelling);
        if (!target) return null;
        const matches = (target.layouts || []).filter(candidate => candidate.postCount === postCount);
        return matches.length === 1 ? matches[0].layout : null;
    }

    function keywordOptionLayoutCandidate(grammar, spelling, postCount = 0) {
        const target = keywordOptionTarget(grammar, spelling);
        if (!target) return null;
        const matches = (target.layouts || []).filter(candidate => candidate.postCount === postCount);
        return matches.length === 1 ? matches[0] : null;
    }

    function optionSwitchCardFromRecord(record) {
        return (record.fields || []).map(field => ({
            n: field.name, t: field.type, displayType: field.displayType, p: field.position, w: field.width,
        }));
    }

    function optionSwitchCommentAnalysis(text, records) {
        const cards = records.map(optionSwitchCardFromRecord);
        const analysis = keywordSchema.analyzeCardCommentHeader(text, cards);
        if (!analysis) return null;
        return {
            recordIndex: analysis.cardIndex - 1,
            style: analysis.style,
            labelCase: cardCommentLabelCase(text),
            exactMatch: analysis.exactMatch,
            possibleVersionDrift: analysis.possibleVersionDrift,
        };
    }

    function optionSwitchCommentLine(record, style, labelCase) {
        return generateCommentLine(optionSwitchCardFromRecord(record), style, labelCase);
    }

    function optionSwitchSourceRanges(text: string, record, inputFormat: string) {
        const requested = inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard';
        const format = keywordRecordSerializer.detectRecordFormat(text, requested, record.fields);
        const ranges = keywordRecordSerializer.formattedReadRanges(record.fields, text, format);
        if (ranges.length !== record.fields.length) return null;
        // Commas separate verified fields; extra comma fields have no coverage.
        return format === 'comma' ? [...ranges, ...Array.from(text.matchAll(/,/g), match =>
            ({ start: match.index, end: match.index + 1 }))] : ranges;
    }

    function keywordSpellingFromLine(text) {
        const classification = classifyKeywordLine(String(text || ''));
        if (!classification.isKeyword) return '';
        return classification.normalizedKeyword.toUpperCase().replace(/[+%\-]$/, '');
    }

    function keywordOptionBlockSha256(document, keywordLine, blockEnd) {
        if (!document || !Number.isInteger(keywordLine) || !Number.isInteger(blockEnd) ||
            keywordLine < 0 || blockEnd <= keywordLine || blockEnd > document.lineCount) return null;
        const lines = [];
        for (let line = keywordLine; line < blockEnd; line++) lines.push(String(document.lineAt(line).text || ''));
        return nodeCrypto.createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
    }

    const { nativeSpellingBinding, nativeFilePrefixBinding, isVerifiedNativeSpelling, nativeFileCatalogKeyword, nativeFileLayoutKind: nativeReaderLayoutKind, nativeFileLayoutCards, readNativeFileField, selectVerifiedSourceRecords, nativeBatchFixedBinding } = require("../../core/semantics/catalogNativeFileLayout");
    const { contactThermalBinding, contactThermalSource, contactThermalRecordDefinition, equivalentContactThermalSpelling, expandContactThermalRecords } = require('../../core/semantics/contactThermal');

    // Verified descriptor grammars use the existing record-selection and instance paths.
    function nativeFileLayoutKind(rule, keyword) {
        const kind = nativeReaderLayoutKind(rule?.nativeForm || rule, keyword);
        return kind === 'verified-source-records' ? null : kind;
    }

    function keywordManagerNativeFileSelection(document, keywordLine, rule, records, drafts = {}, recordDrafts = {}, targetKeyword = null) {
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const canonical = keyword.replace(/^\*/, '');
        let physical = keywordLine + 1;
        const recordLines = records.map(record => { physical += (record.comments || []).length; return physical++; });
        const parameters =
            records.some(record => record.text.includes('&')) || [...Object.values(drafts), ...Object.values(recordDrafts)].some(value => String(value).includes('&'))
                ? nativeParameterContextForDocument(document) : undefined;
        const reading = require('../../core/semantics/nativeFileReadContext').nativeFileReadContext(
            rule.nativeForm || rule, document.lineAt(keywordLine).text, records.map(record => record.text),
            documentGlobalInputFormat(document), recordLines, parameters);
        if (!reading.kind) return null;
        const { read, cards, input } = reading;
        const selection = reading.select(false,
            (record, field, value) => {
                const key = reading.kind === 'conditional-sequence' ? record.key.replace(/^instance:0:/, '') : record.key;
                const id = `lspp-input:${canonical}:${key}`;
                const fieldId = `${id}:field:${field}`;
                if (Object.prototype.hasOwnProperty.call(drafts, fieldId)) return String(drafts[fieldId] ?? '');
                if (Object.prototype.hasOwnProperty.call(recordDrafts, id)) return read(recordDrafts[id], record.cardIndex, field);
                return value;
            }, /_TITLE$/.test(targetKeyword || canonical),
            (record, text) => {
                const key = reading.kind === 'conditional-sequence' ? record.key.replace(/^instance:0:/, '') : record.key;
                const id = `lspp-input:${canonical}:${key}`;
                let value = Object.prototype.hasOwnProperty.call(recordDrafts, id) ? String(recordDrafts[id] ?? '') : text;
                const fields = cards.get(record.cardIndex)?.fields || [];
                for (let index = 0; index < fields.length; index++) {
                    const fieldId = `${id}:field:${index}`;
                    if (Object.prototype.hasOwnProperty.call(drafts, fieldId)) value = keywordRecordSerializer.writeRecordField(
                        value, fields, index, String(drafts[fieldId] ?? ''), value.includes(',') ? 'comma' : input);
                }
                return value;
            });
        // Read-only identities still belong in the field view and instance directory.
        return selection?.current ? { ...selection, nativeInputFormat: reading.readInput, writeCompatible:
            nativeSpellingWriteCompatible(keyword, targetKeyword) &&
            reading.writeCompatible(selection.current) } : selection;
    }

    function nativeSpellingWriteCompatible(keyword, targetKeyword) {
        if (!isVerifiedNativeSpelling(keyword) || !targetKeyword || targetKeyword === keyword) return true;
        if (keyword.replace(/_TITLE$/, '') !== targetKeyword.replace(/_TITLE$/, '')) return false;
        const prefix = nativeFilePrefixBinding(keyword.endsWith('_TITLE') ? keyword : targetKeyword);
        return prefix?.prefixFormat === 'raw' && prefix.prefixCard?.fields?.length === 1 &&
            prefix.prefixCard.fields[0].name === 'TITLE';
    }

    function nativeReadWindowWriteCompatible(keyword, cards, inputFormat, records) {
        return isVerifiedNativeSpelling(keyword) || !nativeBatchFixedBinding(keyword)?.readWindows ||
            inputFormat === 'standard' && records.every(record => !record.text.includes(',')) &&
            cards.every(card => card.fields.every((field, index) => !index || field.position >= card.fields[index - 1].position));
    }

    function keywordManagerNativeInstanceCounts(grammar, count) {
        if (grammar?.repeatResolution === 'observed-single-instance-only' && count === grammar.recordCount) return [count];
        if (grammar?.repeatResolution === 'observed-single-instance-only' && Array.isArray(grammar.sourceCardCounts)) {
            if (!grammar.sourceCardCounts.includes(count)) return null;
            if (count === grammar.recordCount) return [count];
            const optional = grammar.optionalTrailingRecords;
            return optional?.scope === 'end-of-keyword-block-only' &&
                JSON.stringify(optional.cardIndexes) === JSON.stringify(Array.from({ length: grammar.recordCount - count }, (_, i) => count + i + 1))
                ? [count] : null;
        }
        if (grammar?.repeatResolution !== 'verified-fixed-record-instances' ||
            !Number.isInteger(grammar.recordsPerInstance) || grammar.recordsPerInstance < 1) return null;
        const size = grammar.recordsPerInstance;
        const counts = Array(Math.floor(count / size)).fill(size);
        const remainder = count % size;
        if (remainder) {
            const optional = grammar.optionalTrailingRecords;
            if (!grammar.sourceCardCounts?.includes(remainder) || optional?.scope !== 'end-of-keyword-block-only' ||
                JSON.stringify(optional.cardIndexes) !== JSON.stringify(Array.from({ length: size - remainder }, (_, i) => remainder + i + 1))) return null;
            counts.push(remainder);
        }
        return counts;
    }

    return {
        blockedKeywordOptionSwitchPlan, OPTION_SWITCH_MAX_PHYSICAL_LINES, OPTION_SWITCH_MAX_DATA_RECORDS,
        collectOptionSwitchBlock, keywordOptionTarget, keywordOptionLayoutProfile,
        keywordOptionLayoutCandidate, optionSwitchCardFromRecord, optionSwitchCommentAnalysis,
        optionSwitchCommentLine, optionSwitchSourceRanges, keywordSpellingFromLine,
        keywordOptionBlockSha256, nativeSpellingBinding, nativeFilePrefixBinding,
        isVerifiedNativeSpelling, nativeFileCatalogKeyword, nativeReaderLayoutKind, nativeFileLayoutCards,
        readNativeFileField, selectVerifiedSourceRecords, nativeBatchFixedBinding, contactThermalBinding,
        contactThermalSource, contactThermalRecordDefinition, equivalentContactThermalSpelling,
        expandContactThermalRecords, nativeFileLayoutKind, keywordManagerNativeFileSelection,
        nativeSpellingWriteCompatible, nativeReadWindowWriteCompatible,
        keywordManagerNativeInstanceCounts,
    };
}
