const cardCellModel = require('../../core/edit/cardCellModel');
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
const { isVerifiedNativeSpelling, nativeFileLayoutCards } = require("../../core/semantics/catalogNativeFileLayout");

// A draft key for the verified optional-card count; it is not an LSPP spelling selector.
export const OPTIONAL_CARD_COUNT_CONTROL = 'optional-cards';

export function applyOptionalCardCountDraft(plan, state) {
    if (!Object.prototype.hasOwnProperty.call(state || {}, OPTIONAL_CARD_COUNT_CONTROL)) return;
    const count = String(state[OPTIONAL_CARD_COUNT_CONTROL]);
    plan.requestedOptionalCardCount = count === '' ? 0 : /^[1-9]\d*$/.test(count) ? Number(count) : NaN;
}

export function nativeSelectorDrafts(state) {
    return Object.fromEntries(Object.entries(state || {}).filter(([id]) => id !== OPTIONAL_CARD_COUNT_CONTROL));
}

export function keywordManagerEditField(model, fieldId: string, value: string) {
    if (!model || typeof fieldId !== 'string') return null;
    if (['native-read-window-write-unverified', 'native-file-write-unverified'].includes(model.plan?.reason)) return null;
    const rawValue = String(value ?? '');
    if (/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(rawValue)) {
        return null;
    }
    const flatFields = (model.managerCards || []).flatMap((c: any) => c.fields || []);
    const field = flatFields.find((f: any) => f.fieldId === fieldId);
    if (!field || field.editable === false) return null;
    if (rawValue.length > Number(field.width)) {
        return null;
    }
    const targetRecords = model.targetLayout?.records || [];
    let recordIndex = -1;
    let fieldIndex = -1;
    for (let rIdx = 0; rIdx < targetRecords.length; rIdx++) {
        const rec = targetRecords[rIdx];
        const fIdx = (rec.fields || []).findIndex((f: any) => f.fieldMigrationId === fieldId);
        if (fIdx >= 0) {
            recordIndex = rIdx;
            fieldIndex = fIdx;
            break;
        }
    }
    if (recordIndex < 0) return null;
    const record = targetRecords[recordIndex];
    if (rawValue.includes(',') && !(record.fields.length === 1 &&
        (record.lsppCardIndex === 0 || record.fields[0].nativeRecordFormat === 'raw' || record.fields[0].type === 'raw-text') &&
        ['0', 'string', 'raw-text'].includes(String(record.fields[0].type)) &&
        !['comma', 'free'].includes(keywordRecordSerializer.detectRecordFormat(rawValue, model.inputFormat || 'standard', record.fields)))) return null;
    const isShared = record.sharedByteEditing === 'native-shared-bytes-v1';
    const fieldDrafts = { ...(model.fieldDrafts || {}) };
    const recordDrafts = { ...(model.recordDrafts || {}) };

    if (model.helpContext?.branchEvidence === 'record-selection') {
        const selection = model.helpContext.nativeForm.recordSelection;
        if (!selection.prefixCardIndexes?.includes(record.lsppCardIndex) && fieldIndex === selection.controllerFieldIndex) {
            const normalize = input => selection.caseInsensitive ? String(input).trim().toUpperCase() : String(input).trim();
            const target = selection.cases.find(item => normalize(item.value) === normalize(rawValue));
            if (!target) return null;
            if (target.cardIndex !== record.lsppCardIndex) {
                for (const index of selection.clearedFieldIndexesOnCardChange) {
                    const cleared = record.fields[index];
                    if (!cleared) return null;
                    fieldDrafts[cleared.fieldMigrationId] = '';
                }
            }
        }
        if (rawValue.trim() === String(field.value ?? '').trim()) delete fieldDrafts[fieldId];
        else fieldDrafts[fieldId] = rawValue;
        return { fieldDrafts, recordDrafts };
    }

    if (!isShared) {
        if (rawValue === '') {
            delete fieldDrafts[fieldId];
        } else {
            fieldDrafts[fieldId] = rawValue;
        }
        return { fieldDrafts, recordDrafts };
    }

    const originalText = model.block?.records?.[recordIndex]?.text || ' '.repeat(80);
    const currentText = recordDrafts[record.recordMigrationId] ||
        model.plan?.replacementRecords?.[recordIndex]?.text ||
        originalText;
    const nextText = keywordRecordSerializer.editSharedRecord(
        currentText,
        record.fields || [],
        fieldIndex,
        rawValue,
        'standard'
    );
    if (nextText === null) {
        return null;
    }
    if (nextText === originalText) {
        delete recordDrafts[record.recordMigrationId];
    } else {
        recordDrafts[record.recordMigrationId] = nextText;
    }
    return { fieldDrafts, recordDrafts };
}

export function stageFieldDrafts(result, drafts, recordDrafts: Record<string, string>, keywordManagerCatalogSourceRecordCompatible, keywordManagerValueIssue) {
    const fieldEntries = Object.entries(drafts || {});
    const recordEntries = Object.entries(recordDrafts || {});
    if (fieldEntries.length === 0 && recordEntries.length === 0) return { changed: 0, details: [] };
    const plan = result?.plan;
    const currentRecords = result?.currentLayout?.records || [];
    const targetRecords = result?.targetLayout?.records || [];
    if (!plan || !Array.isArray(plan.replacementRecords) || targetRecords.length !== plan.replacementRecords.length) {
        return null;
    }
    const details = [];
    const nativeForm = result.inputFormProjection?.nativeForm;
    const nativeCards = recordEntries.length && nativeForm
        ? nativeFileLayoutCards(nativeForm, result.currentKeyword || result.plan.currentKeyword) : [];

    for (const [recordId, draftText] of recordEntries) {
        const recordIndex = targetRecords.findIndex(r => r.recordMigrationId === recordId);
        if (recordIndex < 0) return null;
        const targetRecord = targetRecords[recordIndex];
        if (result.inputFormat && result.inputFormat !== 'standard' && targetRecord.sharedByteInputFormat !== result.inputFormat) return null;
        const sourceText = result?.block?.records?.[recordIndex]?.text ?? plan.replacementRecords[recordIndex]?.text ?? '';

        const fields = targetRecord.fields || [];
        const recordFormat = keywordRecordSerializer.detectRecordFormat(sourceText,
            result.inputFormat || 'standard', fields);
        if (targetRecord.recordMarker && !keywordManagerCatalogSourceRecordCompatible({ text: draftText }, targetRecord, true, result.inputFormat || 'standard')) return null;
        if (/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(draftText) ||
            (recordFormat === 'comma' && draftText.split(',').length > fields.length)) return null;
        const allowedMask = new Array(Math.max(draftText.length, sourceText.length)).fill(false);
        for (const field of fields) {
            for (let i = field.position; i < field.position + field.width; i++) {
                allowedMask[i] = true;
            }
        }
        for (let i = 0; i < Math.max(draftText.length, sourceText.length); i++) {
            const c1 = draftText[i] || ' ';
            const c2 = sourceText[i] || ' ';
            if (c1 !== c2 && !allowedMask[i]) {
                return null;
            }
        }

        plan.replacementRecords[recordIndex].text = draftText;

        for (const [fieldIndex, field] of fields.entries()) {
            const beforeSlice = recordFormat === 'comma'
                ? keywordRecordSerializer.readRecordField(sourceText, fields, fieldIndex, recordFormat)
                : sourceText.slice(field.position, field.position + field.width);
            const afterSlice = recordFormat === 'comma'
                ? keywordRecordSerializer.readRecordField(draftText, fields, fieldIndex, recordFormat)
                : draftText.slice(field.position, field.position + field.width);
            if (beforeSlice !== afterSlice) {
                const card = nativeCards.find(card => card.cardIndex === targetRecord.lsppCardIndex);
                const nativeField = card?.fields?.find(candidate => candidate.position === field.position && candidate.width === field.width);
                const sourceLine = (result.plan.keywordLine || 0) + 1 + (result.block?.records || []).slice(0, recordIndex)
                    .reduce((n, record) => n + 1 + (record.comments || []).length, 0) + (result.block?.records?.[recordIndex]?.comments || []).length;
                const issue = keywordManagerValueIssue({ ...field, choices: nativeField?.choices }, afterSlice,
                    'draft', result.validationDocument, sourceLine);
                if (issue?.blocksApply) return null;
                const beforeTrimmed = beforeSlice.trim();
                const afterTrimmed = afterSlice.trim();
                let beforeDisplay: string;
                let afterDisplay: string;
                if (beforeTrimmed === afterTrimmed) {
                    beforeDisplay = beforeSlice.replace(/ /g, '·');
                    afterDisplay = afterSlice.replace(/ /g, '·');
                } else {
                    beforeDisplay = beforeTrimmed;
                    afterDisplay = afterTrimmed;
                }
                details.push({
                    fieldId: field.fieldMigrationId,
                    name: field.name,
                    before: beforeDisplay,
                    after: afterDisplay,
                    sharedByte: true,
                });
            }
        }
    }

    const targetIdBySourceId = new Map((plan.migratedFields || []).map(field => [
        field.sourceFieldMigrationId,
        field.targetFieldMigrationId,
    ]));
    const currentByFieldId = new Map();
    for (let recordIndex = 0; recordIndex < currentRecords.length; recordIndex++) {
        const record = currentRecords[recordIndex];
        for (const field of record.fields || []) {
            currentByFieldId.set(field.fieldMigrationId, { field, recordIndex });
        }
    }
    const targetLocations = new Map();
    for (let recordIndex = 0; recordIndex < targetRecords.length; recordIndex++) {
        for (let fieldIndex = 0; fieldIndex < (targetRecords[recordIndex].fields || []).length; fieldIndex++) {
            const field = targetRecords[recordIndex].fields[fieldIndex];
            targetLocations.set(field.fieldMigrationId, { recordIndex, fieldIndex, field });
        }
    }
    for (const [sourceFieldId, rawValue] of fieldEntries) {
        const sourceEntry = currentByFieldId.get(sourceFieldId);
        const targetFieldId = targetIdBySourceId.get(sourceFieldId) || sourceFieldId;
        const location = targetLocations.get(targetFieldId);
        if (!location) return null;
        if (location.fieldIndex === targetRecords[location.recordIndex].recordMarker?.fieldIndex) return null;
        const sourceField = sourceEntry?.field || location.field;
        const value = String(rawValue ?? '').trim();
        const recordFields = targetRecords[location.recordIndex].fields;
        const sourceLine = (result.plan.keywordLine || 0) + 1 + (result.block?.records || []).slice(0, location.recordIndex)
            .reduce((n, record) => n + 1 + (record.comments || []).length, 0) +
            (result.block?.records?.[location.recordIndex]?.comments || []).length;
        const validationFormat = keywordRecordSerializer.detectRecordFormat(plan.replacementRecords[location.recordIndex].text,
            result.inputFormat || 'standard', recordFields);
        const validationField = ['comma', 'free', 'raw'].includes(validationFormat) ? location.field : keywordRecordSerializer.formattedReadFields(recordFields,
            plan.replacementRecords[location.recordIndex].text, validationFormat)[location.fieldIndex];
        const valueIssue = keywordManagerValueIssue({ ...location.field, width: validationField.width },
            String(rawValue ?? ''), 'draft', result.validationDocument, sourceLine);
        if (valueIssue?.blocksApply) return null;
        if (!sourceField || /[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ||
            value.length > Number(validationField.width)) return null;
        const targetCard = targetRecords[location.recordIndex].fields.map(field => ({
            n: field.name, p: field.position, w: field.width, t: field.type, displayType: field.displayType,
        }));
        const forwardGeometry = cardCellModel.isSafeCardGeometry(targetCard);
        if (!forwardGeometry && !(isVerifiedNativeSpelling(result.currentKeyword || plan.currentKeyword) &&
            result.inputFormProjection?.nativeWriteCompatible && keywordRecordSerializer.safeRecordGeometry(recordFields))) return null;
        const replacement = plan.replacementRecords[location.recordIndex];
        const targetRecordFields = targetRecords[location.recordIndex].fields || [];
        const recordFormat = keywordRecordSerializer.detectRecordFormat(
            replacement.text,
            result?.inputFormat === 'long' ? 'long' : result?.inputFormat === 'i10' ? 'i10' : 'standard',
            targetRecordFields,
        );
        const simpleFixed = recordFormat === 'standard' && !targetRecords[location.recordIndex].sharedByteEditing && forwardGeometry;
        const before = simpleFixed
            ? cardCellModel.readCellValue(replacement.text, targetCard, location.fieldIndex)
            : keywordRecordSerializer.readRecordField(replacement.text, targetRecordFields, location.fieldIndex, recordFormat);
        const writtenText = simpleFixed
            ? cardCellModel.writeCellR1(replacement.text, targetCard, location.fieldIndex, value)
            : keywordRecordSerializer.writeRecordField(replacement.text, targetRecordFields, location.fieldIndex, value, recordFormat);
        if (writtenText === null) return null;
        if (isVerifiedNativeSpelling(result.currentKeyword || plan.currentKeyword) &&
            (keywordRecordSerializer.detectRecordFormat(writtenText, result.inputFormat || 'standard', targetRecordFields) !== recordFormat ||
                targetRecordFields.some((_field, index) => index !== location.fieldIndex &&
                    keywordRecordSerializer.readRecordField(writtenText, targetRecordFields, index, recordFormat) !==
                    keywordRecordSerializer.readRecordField(replacement.text, targetRecordFields, index, recordFormat)))) return null;
        replacement.text = writtenText;
        const after = simpleFixed
            ? cardCellModel.readCellValue(replacement.text, targetCard, location.fieldIndex)
            : keywordRecordSerializer.readRecordField(replacement.text, targetRecordFields, location.fieldIndex, recordFormat);
        if (after !== value) return null;
        if (before !== after) details.push({ fieldId: sourceFieldId, name: sourceField.name, before, after });
    }
    if (details.length > 0 && (plan.status === 'no-change' || plan.status === 'ready')) {
        plan.status = 'ready';
        plan.reason = 'fixed-field-drafts';
        plan.blockers = [];
    }
    plan.fieldChanges = details;
    return { changed: details.length, details };
}
