import { OPTIONAL_CARD_COUNT_CONTROL, stageFieldDrafts } from './keywordManagerDrafts';
import { supplementalTypes } from '../../core/fieldDisplayCatalog';
const keywordSchema = require('../../core/keywordSchema');
const cardCellModel = require('../../core/edit/cardCellModel');
const i18n = require('../../core/i18n');
const { keywordInputFormat } = require('../../core/parser/inputFormat');
const nodeCrypto = require('crypto');
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
import type { KeywordManagerHost } from './keywordManager';
import type { createManagerRecords } from './keywordManagerRecords';
import type { createManagerRules } from './keywordManagerRules';
import type { createManagerInstances } from './keywordManagerInstances';

export function createManagerFields(
    host: KeywordManagerHost,
    recordsService: ReturnType<typeof createManagerRecords>,
    rulesService: ReturnType<typeof createManagerRules>,
    instancesService: ReturnType<typeof createManagerInstances>,
) {
    const {
        documentUriIdentity, documentGlobalInputFormat, getFieldData,
    } = host;
    const {
        keywordSpellingFromLine, nativeSpellingBinding, isVerifiedNativeSpelling, nativeFileLayoutCards,
        contactThermalRecordDefinition,
    } = recordsService;
    const {
        keywordManagerValueIssue, keywordManagerUnresolvedSource,
        keywordManagerCatalogSourceRecordCompatible,
    } = rulesService;
    const {
        keywordManagerReadonlyUri,
    } = instancesService;

    function keywordManagerFieldProjection(document, keywordLine, result, drafts = {}, selectedFieldId = null) {
        if (String(result.plan?.reason || '').startsWith('lspp-input-form-source-layout-')) {
            const unresolved = keywordManagerUnresolvedSource(document, keywordLine, result);
            result.structureDiagnostic = unresolved.diagnostic;
            result.unresolvedRecords = unresolved.unresolvedRecords;
            return { cards: unresolved.cards, selectedFieldId: unresolved.selectedFieldId };
        }
        const inputFormat = keywordInputFormat(
            String(document.lineAt(keywordLine).text || ''),
            documentGlobalInputFormat(document),
        );
        const inputFormProjection = result?.inputFormProjection;
        const records = inputFormProjection ? result?.targetLayout?.records || [] : result?.currentLayout?.records || [];
        const sourceRecords = result?.block?.records || [];
        const nativeForm = inputFormProjection?.nativeForm || null;
        const nativeReading = nativeForm
            ? require('../../core/semantics/nativeFileReadContext').nativeFileReadContext(
                nativeForm, document.lineAt(keywordLine).text, sourceRecords.map(record => record.text),
                documentGlobalInputFormat(document))
            : null;
        if (nativeReading?.readInputFailure) return { cards: [], selectedFieldId: null, reason: nativeReading.readInputFailure };
        const readInput = nativeReading?.readInput || inputFormat;
        const nativeCards = nativeReading?.cards || new Map<number, any>();
        const nativeControlStates = new Map<string, any>((inputFormProjection?.targetSnapshot?.controls || [])
            .map(control => [String(control.controlId || ''), control]));
        const supportedFormats = ['standard', 'long', 'i10', 'comma', 'free'];
        const documentReadonly = result?.readonly === true || keywordManagerReadonlyUri(document?.uri);
        const formatReadonly = readInput !== inputFormat &&
            !(isVerifiedNativeSpelling(keywordSpellingFromLine(document.lineAt(keywordLine).text)) && inputFormProjection?.nativeWriteCompatible);
        const isReadonly = documentReadonly || formatReadonly;
        const nativeSuffixWrite = isVerifiedNativeSpelling(keywordSpellingFromLine(document.lineAt(keywordLine).text)) &&
            inputFormProjection?.nativeWriteCompatible;
        const editableLayout = !isReadonly && supportedFormats.includes(inputFormat) &&
            (result?.plan?.status !== 'blocked' || result?.plan?.reason === 'lspp-input-form-field-draft-invalid') &&
            result?.plan?.applicationMode === 'layout-migration' &&
            (inputFormProjection || records.length >= sourceRecords.length) && records.every(record =>
                record?.occurrence?.kind === 'exactly-once' && (
                    cardCellModel.isSafeCardGeometry(
                        (record.fields || []).map(field => ({
                            n: field.name,
                            p: field.position,
                            w: field.width,
                            t: field.type,
                        }))) ||
                    record.sharedByteEditing === 'native-shared-bytes-v1' ||
                    nativeSuffixWrite && keywordRecordSerializer.safeRecordGeometry(record.fields)
                ));
        const readonlyReason = documentReadonly
            ? 'document-readonly'
            : formatReadonly || !supportedFormats.includes(inputFormat)
                ? `input-format-${inputFormat}`
                : result?.plan?.status === 'blocked' ? result.plan.reason : 'field-geometry-unsupported';
        const physicalLines = [];
        let nextPhysicalLine = keywordLine + 1;
        for (const sourceRecord of sourceRecords) {
            nextPhysicalLine += (sourceRecord.comments || []).length;
            physicalLines.push(nextPhysicalLine++);
        }
        const cards = [];
        for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
            const record = records[recordIndex];
            const grammarTypes = record.recordMigrationId?.startsWith('option-record:')
                ? supplementalTypes(result.plan?.targetKeyword, 'grammar/' + record.recordMigrationId) : undefined;
            const thermalDefinition = contactThermalRecordDefinition(result.plan?.targetKeyword, record);
            const officialCardIndex = Number.isInteger(record?.lsppCardIndex)
                ? Number(record.lsppCardIndex)
                : recordIndex + 1;
            const sourceIndex = inputFormProjection?.currentRecordIds
                ? inputFormProjection.currentRecordIds.indexOf(record.recordMigrationId)
                : inputFormProjection ? inputFormProjection.currentCardIndexes.indexOf(officialCardIndex) : recordIndex;
            const sourceRecord = sourceIndex >= 0 ? sourceRecords[sourceIndex] : null;
            const physicalLine = sourceIndex >= 0 ? physicalLines[sourceIndex] : keywordLine + 1 + sourceRecords.length;
            const fields = Array.isArray(record?.fields) ? record.fields : [];
            const cardEditable = editableLayout && !!record;
            cards.push({
                cardId: String(record.recordMigrationId),
                title: record.prefixRole === 'identity' ? i18n.get('keywordManagerIdAndTitle')
                    : /^mpp[12]$/.test(record.prefixRole || '') ? i18n.get('keywordManagerMppCard', record.prefixRole.slice(-1))
                    : record.prefixRole === 'base' ? i18n.get('keywordManagerBaseCard', officialCardIndex) : undefined,
                cardIndex: officialCardIndex,
                ...(Number.isInteger(record?.lsppOccurrenceIndex)
                    ? { occurrenceIndex: Number(record.lsppOccurrenceIndex) } : {}),
                line: physicalLine,
                editable: cardEditable,
                reason: cardEditable ? undefined : readonlyReason,
                fields: fields.map((field, fieldIndex) => {
                    const fieldId = String(field.fieldMigrationId || `${recordIndex}:${fieldIndex}`);
                    const syntaxField = fieldIndex === record.recordMarker?.fieldIndex;
                    const geometry = { n: field.name, p: field.position, w: field.width, t: field.type };
                    const recordFormat = sourceRecord ? keywordRecordSerializer.detectRecordFormat(
                        sourceRecord.text,
                        inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard',
                        fields,
                    ) : 'standard';
                    const sourceFormat = sourceRecord ? keywordRecordSerializer.detectRecordFormat(
                        sourceRecord.text, readInput, fields) : 'standard';
                    const value = sourceRecord
                        ? keywordRecordSerializer.readRecordField(sourceRecord.text, fields, fieldIndex, sourceFormat)
                        : '';
                    const readGeometry = sourceRecord && (field.nativeReadGeometry || ['long', 'i10'].includes(sourceFormat))
                        ? keywordRecordSerializer.formattedReadFields(fields, sourceRecord.text, sourceFormat)[fieldIndex] : field;
                    const isSharedByte = record?.sharedByteEditing === 'native-shared-bytes-v1';
                    const overlapIndexes = isSharedByte
                        ? keywordRecordSerializer.overlappingFieldIndexes(fields, fieldIndex)
                        : [];
                    const linkedFields = overlapIndexes.map(idx => String(fields[idx]?.name || ''));
                    let draftVal = Object.prototype.hasOwnProperty.call(drafts, fieldId) ? drafts[fieldId] : undefined;
                    const recordDraft = result.recordDrafts?.[record.recordMigrationId];
                    if (draftVal === undefined && recordDraft !== undefined) {
                        const draftValue = keywordRecordSerializer.readRecordField(recordDraft, fields, fieldIndex, recordFormat);
                        if (draftValue !== value) draftVal = draftValue;
                    }
                    if (draftVal === undefined && isSharedByte && result?.plan?.replacementRecords?.[recordIndex]?.text) {
                        const repl = cardCellModel.readCellValue(result.plan.replacementRecords[recordIndex].text, [geometry], 0);
                        if (repl !== value) {
                            draftVal = repl;
                        }
                    }
                    const verifiedPlaceholder = candidate => /^(?:-|\s*)$/.test(String(candidate.name || '')) &&
                        (inputFormProjection?.branchEvidence === 'native-file-reader' ||
                        (nativeForm?.nativeDescriptorExtent?.consumption === 'static-descriptor-records' &&
                        nativeForm.occurrenceGrammar?.sourceSha256 === nativeForm.nativeDescriptorExtent.datasetSha256 &&
                        (nativeForm.occurrenceGrammar?.normalizations || []).some(item =>
                            item.fieldRecordId === candidate.fieldRecordId && item.cardIndex === officialCardIndex &&
                            item.fieldIndex === candidate.fieldIndex && item.output === '')));
                    const nativeField = (nativeCards.get(officialCardIndex)?.fields || []).find(candidate =>
                        Number(candidate.fieldIndex) === fieldIndex &&
                        (String(candidate.name || '').toUpperCase() === String(field.name || '').toUpperCase() ||
                            (String(field.name).toUpperCase() === 'UNUSED' && verifiedPlaceholder(candidate))) &&
                        String(candidate.type) === String(field.type) &&
                        (nativeSuffixWrite || Number(candidate.position) === Number(field.position) &&
                        Number(candidate.width) === Number(field.width)));
                    const controlState = nativeControlStates.get(
                        `card-${officialCardIndex}-field-${Number(nativeField?.fieldIndex ?? fieldIndex)}`,
                    );
                    const choices = Array.isArray(controlState?.choices)
                        ? controlState.choices.map(String)
                        : Array.isArray(nativeField?.choices) ? nativeField.choices.map(String) : [];
                    const fieldDefault = nativeField?.defaultValue ?? thermalDefinition?.[fieldIndex]?.d;
                    const defaultValue = fieldDefault == null ? undefined : String(fieldDefault);
                    const controlEnabled = !syntaxField && controlState?.enabled !== false && !(nativeField && verifiedPlaceholder(nativeField));
                    return {
                        fieldId,
                        cardIndex: officialCardIndex,
                        line: physicalLine,
                        name: String(controlState?.label || field.name || ''),
                        type: String(field.type ?? ''),
                        displayType: controlState?.label && controlState.label !== field.name
                            ? nativeField?.inputDisplayType ?? field.inputDisplayType
                            : nativeField?.displayType ?? field.displayType ?? grammarTypes?.[fieldIndex] ?? thermalDefinition?.[fieldIndex]?.displayType,
                        position: Number(readGeometry.position),
                        width: Number(readGeometry.width),
                        value,
                        diagnostic: keywordManagerValueIssue({ ...field, choices, width: ['comma', 'free'].includes(recordFormat) ? Number(field.width) : Number(readGeometry.width) },
                            draftVal ?? value, draftVal === undefined ? 'original' : 'draft', document, physicalLine),
                        ...(linkedFields.length > 0 ? { linkedFields } : {}),
                        ...(draftVal !== undefined ? { draft: draftVal } : {}),
                        ...(choices.length > 0 ? { choices } : {}),
                        ...(defaultValue !== undefined ? { defaultValue } : {}),
                        visible: !syntaxField && controlState?.visible !== false,
                        enabled: controlEnabled,
                        editable: cardEditable && controlEnabled,
                        reason: cardEditable && controlEnabled ? undefined : controlEnabled
                            ? readonlyReason
                            : 'lspp-control-disabled',
                    };
                }),
            });
        }
        const flat = cards.flatMap(card => card.fields);
        const selected = flat.some(field => field.fieldId === selectedFieldId)
            ? selectedFieldId : flat[0]?.fieldId || null;
        return { cards, selectedFieldId: selected };
    }

    const { resolveManagerSchemaField: keywordManagerResolveSchemaField,
        managerHelpLookups } = require('../../core/hover/managerFieldHelpResolution');

    function keywordManagerReadFieldHelp(model, editor, request) {
        if (!model || !editor || model.stale || editor.document.version !== model.documentVersion ||
            documentUriIdentity(editor.document) !== model.uri || request.instanceId !== model.selectedInstanceId ||
            !model.managerCards?.some(card => card.fields.some(field => field.fieldId === request.fieldId))) return null;
        return keywordManagerHelpState({ ...model, selectedFieldId: request.fieldId });
    }

    function keywordManagerHelpState(model) {
        const context = model?.helpContext;
        const unresolvedForm = model?.inputFormResolution && model.inputFormResolution.status !== 'resolved' && !context;
        const selectedCard = (model?.managerCards || []).find(card =>
            (card.fields || []).some(field => field.fieldId === model?.selectedFieldId));
        const selected = selectedCard?.fields.find(field => field.fieldId === model.selectedFieldId);
        if (!selected) return { status: 'none', fieldId: null,
            ...(unresolvedForm ? { reason: 'form-unresolved' } : {}) };
        const records = model.targetLayout?.records || model.currentLayout?.records || [];
        const record = records.find(record => record.fields?.some(field => field.fieldMigrationId === selected.fieldId));
        if (context?.optionalCards || context?.branchEvidence === 'record-selection' || context?.branchEvidence === 'native-file-reader' ||
            context?.nativeForm?.nativeDescriptorExtent?.consumption === 'static-descriptor-records') {
            const nativeCards = nativeFileLayoutCards(context.nativeForm, model.currentKeyword || model.targetKeyword);
            const nativeCard = record?.lsppCardIndex === 0
                ? nativeSpellingBinding(model.currentKeyword || model.targetKeyword, true)?.prefixCard || nativeCards.find(card => card.cardIndex === 0)
                : nativeCards.find(card => card.cardIndex === record?.lsppCardIndex);
            const index = record?.fields?.findIndex(field => field.fieldMigrationId === selected.fieldId);
            const nativeField = nativeCard?.fields?.find(field => field.fieldIndex === index &&
                (field.name === selected.name || (selected.name === 'UNUSED' && /^(?:-|\s*)$/.test(String(field.name || '')))));
            const english = String(nativeField?.help || '').trim();
            const description = /^[\s.-]*$/.test(english) ? undefined : english;
            const defaultValue = selected.defaultValue == null ? undefined : String(selected.defaultValue);
            const choices = Array.isArray(selected.choices) ? selected.choices.map(String) : [];
            const controller = !context.nativeForm.recordSelection || context.nativeForm.recordSelection.prefixCardIndexes?.includes(record?.lsppCardIndex)
                ? undefined : selectedCard.fields[context.nativeForm.recordSelection.controllerFieldIndex];
            const contextKey = nodeCrypto.createHash('sha256').update(JSON.stringify([
                context.nativeForm.catalogSource?.datasetSha256, selected.fieldId,
                nativeField?.fieldRecordId, controller?.draft ?? controller?.value, description,
            ])).digest('hex');
            return { status: description || defaultValue !== undefined || choices.length ? 'ready' : 'unavailable',
                fieldId: selected.fieldId, name: selected.name, schemaName: nativeField?.name,
                schemaKeyword: String(context.nativeForm.recordSelection?.keyword || model.targetKeyword || model.currentKeyword).replace(/^\*/, ''), english: description,
                localized: description ? keywordSchema.getLocalizedHelpForText(description) || undefined : undefined,
                reason: description ? undefined : 'description-missing', defaultValue, choices, contextKey };
        }
        const originalNames = new Map(records.flatMap(record => (record.fields || [])
            .map(field => [field.fieldMigrationId, field.name])));
        const withOriginalName = field => ({ ...field, originalName: originalNames.get(field.fieldId) });
        const keyword = model.targetKeyword || model.currentKeyword;
        const lookupCandidates = managerHelpLookups(keyword, getFieldData(), context?.nativeForm);
        const currentRecord = (model.currentLayout?.records || []).some(source => source.recordMigrationId === record?.recordMigrationId);
        let reason = unresolvedForm ? 'form-unresolved' : undefined;
        // A raw static form can contain every alternate card. A padded target record
        // is not evidence that its branch is active; predicates/selectors are evidence.
        if (!reason && context?.branchEvidence === 'static' && record && !currentRecord &&
            model.currentLayout?.records?.length > 0) reason = 'branch-unverified';
        const option = selectedCard.fields.find(field => field.name === 'OPTION');
        const optionValue = String(option?.draft ?? option?.value ?? '').trim().toUpperCase();
        // The TRIM schema's last four slots describe PARTSET. SPHERE/PLANE/etc.
        // re-use them with different meanings even if the generic UI says PSID/DIST.
        if (!reason && keyword.replace(/^\*/, '').replace(/_(ID|TITLE)$/, '') === 'ALE_STRUCTURED_MESH_TRIM' &&
            selected.position >= 40 && optionValue !== 'PARTSET') reason = 'branch-help-missing';
        const results = reason ? [] : lookupCandidates.map(lookup => ({ lookup,
            field: keywordManagerResolveSchemaField(lookup, withOriginalName(selected),
                { ...selectedCard, fields: selectedCard.fields.map(withOriginalName) }, !!context),
        })).filter(result => result.field);
        const definition = result => JSON.stringify([result.field.n, result.field.t,
            keywordSchema.getEnglishFieldHelp(result.field), keywordSchema.getLocalizedFieldHelp(result.field)]);
        const resolved = results.length && results.every(result => definition(result) === definition(results[0])) ? results[0] : null;
        const schemaField = resolved?.field;
        const english = keywordSchema.getEnglishFieldHelp(schemaField);
        const localized = keywordSchema.getLocalizedFieldHelp(schemaField);
        if (!reason && !schemaField) reason = context ? 'branch-help-missing' : 'field-unmatched';
        if (!reason && !english && !localized) reason = 'description-missing';
        const choices = Array.isArray(selected.choices) ? selected.choices.map(String) : [];
        const defaultValue = selected.defaultValue == null ? undefined : String(selected.defaultValue);
        const contextKey = nodeCrypto.createHash('sha256').update(JSON.stringify([
            keyword, context?.nativeForm?.catalogRuleId, context?.nativeForm?.catalogSource?.datasetSha256,
            context?.ruleId, context?.controlValues, context?.targetSnapshot, model.targetLayout?.profileId,
            record?.recordMigrationId, selected.fieldId, selectedCard.fields.map(field => field.name),
            optionValue, resolved?.lookup.inputName, schemaField?.hi, english, localized, reason,
        ])).digest('hex');
        return {
            status: english || localized || defaultValue !== undefined || choices.length ? 'ready' : 'unavailable',
            fieldId: selected.fieldId, name: selected.name, schemaName: schemaField?.n,
            schemaKeyword: resolved?.lookup.canonicalName, reason, contextKey,
            english: english || undefined, localized: localized || undefined, defaultValue, choices,
        };
    }

    function keywordManagerCapabilityProjection(model) {
        const evidence = (...values) => [...new Set(values.flat().filter(value => typeof value === 'string' && value))];
        const claim = (capabilityId, labelKey, availability, write, reason, messageKey, evidenceIds = []) => ({
            capabilityId,
            label: i18n.get(labelKey),
            availability,
            write,
            ...(reason ? { reason } : {}),
            message: i18n.get(messageKey),
            evidenceIds: evidence(evidenceIds),
        });
        const hasSpellingAlternative = (model?.controls || []).some(control => control.kind === 'selector' && control.controlId !== OPTIONAL_CARD_COUNT_CONTROL && control.enabled &&
            ((control.emptyEnabled && model.currentControlState?.[control.controlId]) ||
                control.choices?.some(choice => choice.enabled && choice.value !== (model.currentControlState?.[control.controlId] ?? '')))) || (model?.choices || []).some(choice =>
            choice.kind === 'spelling' && choice.enabled === true &&
            String(choice.targetKeyword).toUpperCase() !== model.currentKeyword);
        const plan = model?.plan;
        const fields = (model?.managerCards || []).flatMap(card => card.fields || []);
        const editableFields = fields.filter(field => field.editable);
        const choiceFields = fields.filter(field => Array.isArray(field.choices) && field.choices.length > 0);
        const editableChoiceFields = choiceFields.filter(field => field.editable);
        const layoutEvidence = evidence(model?.grammarId, model?.currentLayout?.profileId, model?.targetLayout?.profileId);
        const dynamicEvidence = evidence(model?.dynamicCards?.layoutId, model?.dynamicCards?.ruleId);
        let capabilities = [
            hasSpellingAlternative
                ? claim('spelling-switch', 'keywordManagerCapabilitySpelling', 'available', true,
                    'ready', 'keywordManagerReasonAvailable', [model?.grammarId])
                : claim('spelling-switch', 'keywordManagerCapabilitySpelling', 'view-only', true,
                    'option-target-unavailable', 'keywordManagerReasonNoAlternative', [model?.grammarId]),
            plan?.applicationMode === 'layout-migration' && plan.status !== 'blocked'
                ? claim('layout-migration', 'keywordManagerCapabilityLayout', 'available', true,
                    'ready', 'keywordManagerReasonAvailable', layoutEvidence)
                : claim('layout-migration', 'keywordManagerCapabilityLayout', plan?.status === 'blocked' ? 'blocked' : 'view-only', true,
                    plan?.reason || 'layout-migration-unavailable', 'keywordManagerReasonLayoutUnavailable', layoutEvidence),
            editableFields.length > 0
                ? claim('fixed-field-edit', 'keywordManagerCapabilityField', 'available', true,
                    'ready', 'keywordManagerReasonAvailable', [model?.currentLayout?.profileId])
                : claim('fixed-field-edit', 'keywordManagerCapabilityField', 'view-only', true,
                    fields[0]?.reason || 'field-geometry-unsupported', 'keywordManagerReasonFieldUnavailable',
                    [model?.currentLayout?.profileId]),
            editableChoiceFields.length > 0
                ? claim('field-choice', 'keywordManagerCapabilityChoice', 'available', true,
                    'ready', 'keywordManagerReasonAvailable', [model?.currentLayout?.profileId,
                        ...editableChoiceFields.map(field => field.fieldId)])
                : claim('field-choice', 'keywordManagerCapabilityChoice', 'view-only', true,
                    'field-choice-unavailable', 'keywordManagerReasonChoiceUnavailable', [model?.currentLayout?.profileId,
                        ...choiceFields.map(field => field.fieldId)]),
            model?.help?.status === 'ready'
                ? claim('field-help', 'keywordManagerCapabilityHelp', 'available', false,
                    'ready', 'keywordManagerReasonAvailable', [model.help.fieldId])
                : claim('field-help', 'keywordManagerCapabilityHelp', 'view-only', false,
                    'field-help-unavailable', 'keywordManagerReasonHelpUnavailable', [model?.selectedFieldId]),
            model?.dynamicCards?.enabled || model?.dynamicCards?.selected
                ? claim('field-driven-card-visibility', 'keywordManagerCapabilityDynamic', 'available', true,
                    'ready', 'keywordManagerReasonAvailable', dynamicEvidence)
                : claim('field-driven-card-visibility', 'keywordManagerCapabilityDynamic',
                    model?.dynamicCards?.status === 'schema-mismatch' || model?.dynamicCards?.status === 'stale'
                        ? 'blocked' : 'view-only', true,
                    model?.dynamicCards?.reason || 'reviewed-dynamic-layout-unavailable',
                    'keywordManagerReasonDynamicUnavailable', dynamicEvidence),
            ...((model?.managerCards || []).some(card => Number.isInteger(card.occurrenceIndex) && card.editable) ? [
                claim('repeat-card-edit', 'keywordManagerCapabilityRepeat', 'available', true,
                    'ready', 'keywordManagerReasonAvailable'),
            ] : []),
        ];
        if (model?.readonly === true) {
            capabilities = capabilities.map(item => item.write ? {
                ...item,
                availability: 'recovery',
                reason: 'document-readonly',
                message: i18n.get('keywordOptionsDocumentReadonly'),
            } : item);
        }
        const editable = capabilities.some(item => item.write && item.availability === 'available');
        const blocked = !editable && capabilities.some(item => item.write && item.availability === 'blocked');
        const editLevel = model?.readonly === true ? 'recovery' : editable ? 'editable' : blocked ? 'blocked' : 'view-only';
        const primary = capabilities.find(item => item.write && item.availability === (blocked ? 'blocked' : 'view-only'));
        return {
            capabilities,
            editLevel,
            reason: editable ? 'ready' : primary?.reason || 'no-reviewed-writer',
            message: editable ? i18n.get('keywordManagerReasonAvailable') :
                primary?.message || i18n.get('keywordOptionsTreeReadOnly'),
        };
    }

    function keywordManagerStageFieldDrafts(result, drafts = {}, recordDrafts: Record<string, string> = {}) {
        return stageFieldDrafts(result, drafts, recordDrafts, keywordManagerCatalogSourceRecordCompatible, keywordManagerValueIssue);
    }

    return {
        keywordManagerFieldProjection, keywordManagerResolveSchemaField, managerHelpLookups,
        keywordManagerReadFieldHelp, keywordManagerHelpState, keywordManagerCapabilityProjection,
        keywordManagerStageFieldDrafts,
    };
}
