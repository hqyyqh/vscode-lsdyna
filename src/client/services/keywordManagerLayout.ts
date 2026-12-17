const { nativeConditionalBinding } = require('../../core/semantics/nativeConditionalLayout');
const cardCellModel = require('../../core/edit/cardCellModel');
const { keywordInputFormat } = require('../../core/parser/inputFormat');
const { OPTION_SWITCH_MAX_BYTES, planOptionSwitch } = require('../../core/options/optionSwitchPlanner');
const { evaluatePredicate } = require('../../core/semantics/predicateEvaluator');
const { getLegalSelectorValues } = require("../../core/semantics/catalogPriorRules");
const keywordRecordSerializer = require('../../core/edit/keywordRecordSerializer');
const { nativeOptionalCardControl } = require('../../core/semantics/nativeOptionalCards');
import type { KeywordManagerHost } from './keywordManager';
import type { createManagerRecords } from './keywordManagerRecords';
import type { createManagerRules } from './keywordManagerRules';

export function createManagerLayout(
    host: KeywordManagerHost,
    recordsService: ReturnType<typeof createManagerRecords>,
    rulesService: ReturnType<typeof createManagerRules>,
) {
    const {
        documentUriIdentity, nativeParameterContextForDocument, documentGlobalInputFormat,
        legacyOptionRecord,
    } = host;
    const {
        blockedKeywordOptionSwitchPlan, optionSwitchCardFromRecord, optionSwitchCommentAnalysis,
        optionSwitchCommentLine, optionSwitchSourceRanges, keywordSpellingFromLine,
        nativeFilePrefixBinding, isVerifiedNativeSpelling, nativeFileCatalogKeyword,
        selectVerifiedSourceRecords, nativeBatchFixedBinding, expandContactThermalRecords,
        nativeFileLayoutKind, keywordManagerNativeFileSelection, nativeReadWindowWriteCompatible,
        keywordManagerNativeInstanceCounts,
    } = recordsService;
    const {
        keywordManagerCatalogRules, keywordManagerCatalogNativeFormRules, keywordManagerCatalogEffectiveFormRules,
        preserveEquivalentNativeSpelling, keywordManagerCatalogSelectorRule, keywordManagerStaticSource,
        keywordManagerCatalogSelectorLayout, keywordManagerVerifiedTrailingRepeat,
        keywordManagerResolveCatalogSelectorState, keywordManagerCatalogExplicitSpellingSelections,
    } = rulesService;

    function keywordManagerPrepareCatalogSelectorLayout(
        document, keywordLine, result, selections: any = {}, selectionsDescribeCurrentLayout = false,
        fieldDrafts = {},
    ) {
        let physical = keywordLine + 1;
        if (result.block) {
            result.block = {...result.block, inputFormat:keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document)),
                parameterContext:nativeParameterContextForDocument(document),
                recordLines:result.block.records.map(r=>{physical += (r.comments || []).length; return physical++;})};
        }
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        // A source-row relation owns its records. Static spelling layouts must not
        // replace it (or rescue a rejected relation) with the all-cards snapshot.
        if (keywordManagerCatalogNativeFormRules(keyword).some(form => form.recordSelection || nativeFileLayoutKind(form, keyword))) return null;
        const rule = keywordManagerCatalogSelectorRule(keyword);
        const resolved = keywordManagerResolveCatalogSelectorState(rule, keyword, result?.block) ||
            (result.inputFormProjection?.branchEvidence === 'predicate' ? {
                nativeForm: result.inputFormProjection.nativeForm,
                selections: keywordManagerCatalogExplicitSpellingSelections(rule, keyword),
            } : null);
        const nativeForm = resolved?.nativeForm;
        const selectors = Array.isArray(rule?.selectors) ? rule.selectors : [];
        const hasSelection = selectors.some(selector =>
            Object.prototype.hasOwnProperty.call(selections, selector.controlId));
        if (!rule || !hasSelection || !nativeForm || !result.currentLayout || !result.targetLayout) return null;
        // An unchanged spelling selection must not replace an already evaluated
        // field-state layout with the native all-cards snapshot.
        if (result.inputFormProjection?.branchEvidence === 'predicate' && selectors.every(selector =>
            String(selections[selector.controlId] ?? '') === String(resolved.selections[selector.controlId] ?? ''))) return null;
        const predicateProjection = result.inputFormProjection?.branchEvidence === 'predicate'
            ? result.inputFormProjection : null;
        // Spelling selectors cannot authorize a layout whose field conditions
        // failed validation. This also runs during application revalidation.
        if (!result.inputFormProjection && keywordManagerCatalogRules(keyword, 'fieldRuleIds').length) return null;
        const layoutFor = (selected, evaluatedRecords = null, drafts = {}, recordDrafts = {}) => {
            const layout = keywordManagerCatalogSelectorLayout(rule, keyword, nativeForm, selected, evaluatedRecords);
            if (!layout) return null;
            let records = expandContactThermalRecords(keyword, layout.records, result.block.records, result.block.inputFormat || 'standard',
                (card, identity) => legacyOptionRecord(card, identity, true), drafts, resolved?.layout?.records || layout.records,
                result.block.parameterContext, result.block.recordLines, recordDrafts);
            if (!records) return null;
            if (keywordManagerVerifiedTrailingRepeat(keyword, nativeForm) && !evaluatedRecords && result?.block?.records && result.block.records.length > records.length) {
                const extra = result.block.records.length - records.length;
                const repeatAt = records.length - 1;
                records = records.flatMap((record, index) => index === repeatAt
                    ? Array.from({ length: extra + 1 }, (_unused, occurrenceIndex) => ({
                        ...record,
                        recordMigrationId: `${record.recordMigrationId}:occurrence:${occurrenceIndex + 1}`,
                        occurrence: { kind: 'exactly-once' },
                        lsppOccurrenceIndex: occurrenceIndex + 1,
                        fields: (record.fields || []).map(field => ({
                            ...field,
                            fieldMigrationId: `${field.fieldMigrationId}:occurrence:${occurrenceIndex + 1}`,
                        })),
                    })) : [record]);
            }
            return {
                spelling: layout.spelling,
                records,
            };
        };
        const inferred = resolved?.selections || {};
        const currentState = layoutFor(selectionsDescribeCurrentLayout ? selections : inferred,
            predicateProjection ? result.currentLayout.records : null);
        const targetState = layoutFor(selections, predicateProjection ? result.targetLayout.records : null, fieldDrafts, result.recordDrafts || {});
        if (!currentState || !targetState) {
            result.plan = blockedKeywordOptionSwitchPlan(keyword, result.plan?.targetKeyword, 'lspp-prefix-layout-unverified', result.plan);
            return null;
        }
        targetState.spelling = preserveEquivalentNativeSpelling(
            nativeForm, keyword, result.plan?.targetKeyword || keyword, targetState.spelling,
        );
        if (selectors.some(selector => !getLegalSelectorValues(targetState.spelling, selector)
            .includes(String(selections[selector.controlId] || '')))) {
            result.plan = blockedKeywordOptionSwitchPlan(keyword, targetState.spelling, 'lspp-selector-spelling-unverified', result.plan);
            return null;
        }
        const sourceIdentity = result.targetLayout.sourceIdentity;
        const targetLayout = {
            ...result.targetLayout,
            profileId: `${result.targetLayout.profileId}:lspp-selectors:${selectors.map(selector =>
                String(selections[selector.controlId] || '-')).join(':')}`,
            records: targetState.records,
            sourceIdentity,
        };
        const currentLayout = { ...targetLayout, records: currentState.records };
        const inputFormat = keywordInputFormat(
            String(document.lineAt(keywordLine).text || ''), documentGlobalInputFormat(document),
        );
        const plan = planOptionSwitch({
            currentKeyword: keyword,
            targetKeyword: targetState.spelling,
            currentLayout,
            targetLayout,
            records: result.block.records,
            documentVersion: document.version,
            uri: documentUriIdentity(document),
            keywordLine,
            sourceLockIdentity: [result.plan.sourceLockIdentity || '', rule.catalogRuleId,
                rule.catalogSource?.datasetSha256 || ''].join(':'),
            inputFormat,
            readField: (text, record, index) => keywordRecordSerializer.readRecordField(
                text, record.fields, index,
                keywordRecordSerializer.detectRecordFormat(text, inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard', record.fields),
            ),
            readRecordRanges: (text, record) => optionSwitchSourceRanges(text, record, inputFormat),
            writeField: (text, record, index, value) => keywordRecordSerializer.writeRecordField(
                text, record.fields, index, value,
                keywordRecordSerializer.detectRecordFormat(text, inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard', record.fields),
            ),
            createRecord: targetRecord => keywordRecordSerializer.blankRecord(
                targetRecord.fields,
                inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : inputFormat === 'comma' ? 'comma' : inputFormat === 'free' ? 'free' : 'standard',
            ),
            maxBytes: OPTION_SWITCH_MAX_BYTES,
            analyzeComment: optionSwitchCommentAnalysis,
            generateComment: optionSwitchCommentLine,
        });
        Object.assign(result, {
            currentLayout,
            targetLayout,
            inputFormat,
            plan,
            trailingCommentInsertIndex: targetState.records.length,
            inputFormProjection: {
                ...predicateProjection,
                currentRecordIds: currentLayout.records.map(record => record.recordMigrationId),
                targetRecordIds: targetState.records.map(record => record.recordMigrationId),
                ruleId: rule.catalogRuleId,
                nativeForm: predicateProjection?.nativeForm || nativeForm,
                branchEvidence: predicateProjection ? 'predicate' : 'selector',
                controlValues: { ...predicateProjection?.controlValues, ...selections },
            },
        });
        return result.inputFormProjection;
    }

    function keywordManagerPrepareCatalogInputFormLayout(document, keywordLine, result, drafts = {}, recordDrafts = {}, selectedFormRuleId = null) {
        result.validationDocument = document;
        result.recordDrafts = recordDrafts;
        keywordManagerStaticSource(document, keywordLine, result);
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const formRules = nativeConditionalBinding(keyword)
            ? keywordManagerCatalogNativeFormRules(keyword) : keywordManagerCatalogEffectiveFormRules(keyword);
        let matches = formRules.flatMap(rule => {
            const trial = { ...result, plan: { ...(result?.plan || {}), targetKeyword: keyword } };
            const projection = keywordManagerPrepareCatalogInputFormLayoutForRule(
                document, keywordLine, trial, rule,
            );
            if (!projection) return [];
            return [{ projection, rule, trial }];
        });
        if (nativeConditionalBinding(keyword)) {
            // Physical file readers are authoritative, regardless of comment contents.
            matches = matches.filter(match => match.projection.branchEvidence === 'native-file-reader');
        }
        const groups = new Map<string, any>();
        for (const match of matches) {
            const fingerprint = JSON.stringify({
                current: (match.trial.currentLayout?.records || []).map(optionSwitchCardFromRecord),
                target: (match.trial.targetLayout?.records || []).map(optionSwitchCardFromRecord),
                currentSnapshot: match.projection.currentSnapshot || null,
                targetSnapshot: match.projection.targetSnapshot || null,
            });
            if (!groups.has(fingerprint)) groups.set(fingerprint, match);
        }
        if (groups.size !== 1) {
            result.inputFormResolution = {
                status: groups.size === 0 ? 'unmatched' : 'ambiguous',
                candidateRuleIds: matches.map(match => match.rule.catalogRuleId),
                candidateSummaries: matches.map(match => {
                    const records = match.trial.currentLayout?.records || [];
                    const fields = records.map(record => (record.fields || [])
                        .map(field => field.name).filter(Boolean).join('/')).join(' | ');
                    return `${match.rule.catalogRuleId}: ${records.length} Card${records.length === 1 ? '' : 's'} [${fields}]`;
                }),
            };
            result.plan.status = 'blocked';
            result.plan.reason = groups.size === 0
                ? 'lspp-input-form-source-layout-unresolved' : 'lspp-input-form-source-layout-ambiguous';
            result.plan.replacementRecords = [];
            return null;
        }
        const selected = [...groups.values()][0];
        let prepared = selected.trial;
        if (Object.keys(drafts).length || Object.keys(recordDrafts).length || result.plan.targetKeyword !== keyword ||
            result.requestedOptionalCardCount !== undefined) {
            const targets = matches.map(match => {
                const trial = { ...result, plan: { ...result.plan } };
                const projection = keywordManagerPrepareCatalogInputFormLayoutForRule(
                    document, keywordLine, trial, match.rule, drafts, recordDrafts);
                return projection ? trial : null;
            });
            const targetLayouts = new Set(targets.map(trial => JSON.stringify({
                records: trial?.targetLayout?.records.map(optionSwitchCardFromRecord),
                snapshot: trial?.inputFormProjection?.targetSnapshot || null,
            })));
            if (targets.every(Boolean) && targetLayouts.size === 1) prepared = targets[0];
            else {
                prepared.plan = { ...prepared.plan, targetKeyword: result.plan.targetKeyword,
                    status: 'blocked', reason: 'lspp-input-form-field-draft-invalid', replacementRecords: [] };
            }
        }
        Object.assign(result, prepared, {
            inputFormResolution: {
                status: 'resolved',
                ruleId: selected.rule.catalogRuleId,
                equivalentRuleIds: matches.map(match => match.rule.catalogRuleId),
            },
        });
        return result.inputFormProjection;
    }

    function keywordManagerPrepareCatalogInputFormLayoutForRule(
        document, keywordLine, result, rule, drafts = {}, recordDrafts: Record<string, string> = {},
    ) {
        const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const allSourceRecords = result?.block?.records || [];
        let sourceRecords = allSourceRecords;
        if (!rule || result?.block?.status !== 'ready' || !Array.isArray(rule.cards)) return null;
        // A projected form must keep the source identity of the original descriptor.
        if (rule.nativeForm && (rule.catalogSource?.datasetSha256 !== rule.nativeForm.catalogSource?.datasetSha256 ||
            rule.cardSetId !== rule.nativeForm.cardSetId)) return null;
        const prefixRecordsFor = spelling => {
            const records: any[] = [];
            const spellingRule = keywordManagerCatalogSelectorRule(keyword);
            const selected = keywordManagerCatalogExplicitSpellingSelections(spellingRule, spelling);
            for (const selector of selected ? spellingRule.selectors : []) {
                const value = selector.values.find(value => value.value === selected[selector.controlId]);
                for (const [index, card] of (value?.cards || []).entries()) {
                    records.push({ ...legacyOptionRecord(card.fields.map(field => ({
                        n: field.name, t: field.type, displayType: field.displayType, p: field.position, w: field.width,
                    })), `lspp-input:${keyword.replace(/^\*/, '')}:selector:${selector.controlId}:card:${index + 1}`, true),
                    lsppCardIndex: 0 });
                }
            }
            const nativeSpelling = nativeFilePrefixBinding(spelling, true);
            if (nativeSpelling) {
                records.length = 0;
                if (nativeSpelling.prefixCard) {
                    const record = { ...legacyOptionRecord(nativeSpelling.prefixCard.fields.map(field => ({
                    n: field.name, t: field.type, displayType: field.displayType, p: field.position, w: field.width,
                    })), `lspp-input:${keyword}:prefix:0`, true), lsppCardIndex: 0 };
                    record.fields.forEach((field, index) => {
                        field.nativeLongWidth = nativeSpelling.prefixCard.fields[index].nativeLongWidth;
                        field.nativeRecordFormat = nativeSpelling.prefixFormat;
                    });
                    records.push(record);
                }
            }
            return records;
        };
        let currentPrefixRecords: any[] = prefixRecordsFor(keyword);
        let targetPrefixRecords: any[] = prefixRecordsFor(result.plan?.targetKeyword || keyword);
        const fileKind = nativeFileLayoutKind(rule, keyword);
        let parameterLine = keywordLine + 1;
        const parameterLines = new Map(allSourceRecords.map(record => {
            parameterLine += (record.comments || []).length;
            return [record, parameterLine++];
        }));
        if (sourceRecords.length && currentPrefixRecords.length > sourceRecords.length) return null;
        if (!fileKind) {
            sourceRecords = sourceRecords.slice(currentPrefixRecords.length);
            if (!allSourceRecords.length) currentPrefixRecords = [];
        }
        const cardsByIndex = new Map<number, any>(rule.cards.map(card => [Number(card.cardIndex), card]));
        const effectiveCards = new Map([...cardsByIndex].map(([index, card]: any) => {
            if (!Array.isArray(card.fields) || (card.fields.length === 0 &&
                !(['ordinal-fixed', 'batch-fixed'].includes(fileKind) && card.nativeZeroFieldRecord))) return [index, null];
            return [index, card.fields.map(field => ({
                n: /^(?:-|\s*)$/.test(String(field.name || '')) ? 'UNUSED' : field.name,
                t: field.type, displayType: field.displayType,
                p: field.position,
                w: field.width,
            }))];
        }));
        if ([...effectiveCards.values()].some(card => !card)) return null;
        const canonical = String(keyword).replace(/^\*/, '').toUpperCase();
        const recordSelection = rule.recordSelection;
        const optionalCards = !fileKind ? nativeOptionalCardControl(keyword, rule) : null;
        if (recordSelection && (recordSelection.kind !== 'native-string-tail-replacement' ||
            recordSelection.keyword !== nativeFileCatalogKeyword(canonical) ||
            recordSelection.scope !== 'source-row' ||
            recordSelection.datasetSha256 !== rule.catalogSource?.datasetSha256)) return null;
        const schemaRecords = new Map([...cardsByIndex].map(([cardIndex, card]: any) => {
            const record: any = legacyOptionRecord(effectiveCards.get(cardIndex), `lspp-input:${canonical}:card:${cardIndex}`);
            record.lsppCardIndex = cardIndex;
            record.fields.forEach((field, index) => {
                if (card.fields[index].nativeReadGeometry) field.nativeReadGeometry = card.fields[index].nativeReadGeometry;
                if (isVerifiedNativeSpelling(keyword)) field.nativeLongWidth = card.fields[index].nativeLongWidth;
            });
            if (card?.sharedByteEditing?.mode === 'native-shared-bytes-v1' ||
                keywordRecordSerializer.hasSharedByteContract(card, rule.catalogSource?.datasetSha256)) {
                record.sharedByteEditing = 'native-shared-bytes-v1';
            }
            return [cardIndex, record];
        }));
        const acceptsSource = (record, source) => {
            // These fixed readers retain field identity even when a numeric view
            // shares bytes with another type. Value validity is separate from layout.
            if (nativeBatchFixedBinding(keyword)?.readWindows) return true;
            const text = String(source?.text || '');
            const fields = record?.fields || [];
            const input = keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document));
            const format = keywordRecordSerializer.detectRecordFormat(text, input, fields);
            return fields.every((field, index) => {
                let value = format === 'standard'
                    ? text.slice(Number(field.position), Number(field.position) + Number(field.width)).trim()
                    : keywordRecordSerializer.readRecordField(text, fields, index, format);
                if (!value) return true;
                const type = String(field.type || '').toLowerCase();
                if (Number(field.type) === 0 || type === 'string') return true;
                if (fileKind && value.includes('&')) {
                    const parameter = nativeParameterContextForDocument(document).resolve(value, parameterLines.get(source));
                    if (!parameter.resolved) return false;
                    value = String(parameter.value);
                }
                const numeric = Number(value.replace(/[dD]/g, 'e'));
                if (!Number.isFinite(numeric)) return false;
                return !(Math.abs(Number(field.type)) === 1 || type === 'integer' || type === 'bool') ||
                    Number.isInteger(numeric);
            });
        };
        const expandTrailingRepeat = records => {
            if (sourceRecords.length <= records.length) return records;
            if (!keywordManagerVerifiedTrailingRepeat(keyword, rule)) return null;
            const extra = sourceRecords.length - records.length;
            const repeatAt = records.length - 1;
            const expanded = records.flatMap((record, index) => index === repeatAt
                ? Array.from({ length: extra + 1 }, (_unused, occurrenceIndex) => ({
                    ...record,
                    recordMigrationId: `${record.recordMigrationId}:occurrence:${occurrenceIndex + 1}`,
                    occurrence: { kind: 'exactly-once' },
                    lsppOccurrenceIndex: occurrenceIndex + 1,
                    fields: (record.fields || []).map(field => ({
                        ...field,
                        fieldMigrationId: `${field.fieldMigrationId}:occurrence:${occurrenceIndex + 1}`,
                    })),
                })) : [record]);
            return expanded.every((record, index) => acceptsSource(record, sourceRecords[index]))
                ? expanded : null;
        };
        let controllerValues = {};
        const controllers = !fileKind && Array.isArray(rule.controllerFields) ? rule.controllerFields : [];
        const controllerKey = controller => String(controller.controllerId || controller.name || '').toUpperCase();
        const readController = (controller, source, target = controllerValues) => {
            const record = schemaRecords.get(Number(controller.cardIndex));
            const field = record?.fields?.[Number(controller.fieldIndex)];
            if (!field || !source) return false;
            const input = keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document));
            const format = keywordRecordSerializer.detectRecordFormat(source.text, input, record.fields);
            target[controllerKey(controller)] = keywordRecordSerializer.readRecordField(
                source.text, record.fields, Number(controller.fieldIndex), format) || controller.defaultValue || 0;
            return true;
        };
        const numeric = value => {
            const parsed = Number(String(value ?? '').trim().replace(/[dD]/g, 'e'));
            return Number.isFinite(parsed) ? parsed : null;
        };
        const inInterval = (value, interval) => {
            const number = numeric(value);
            if (number === null) return false;
            if (interval.min !== undefined && (number < Number(interval.min) ||
                (number === Number(interval.min) && interval.minInclusive === false))) return false;
            if (interval.max !== undefined && (number > Number(interval.max) ||
                (number === Number(interval.max) && interval.maxInclusive === false))) return false;
            return true;
        };
        const stateFor = fields => {
            if (!Array.isArray(rule.domains) || !Array.isArray(rule.states)) return null;
            const indexes = rule.domains.map(domain => (domain.intervals || []).findIndex(interval =>
                inInterval(fields[String(domain.controllerId || domain.field || '').toUpperCase()], interval)));
            if (indexes.some(index => index < 0)) return null;
            const state = rule.states.find(candidate => Array.isArray(candidate.domainIndexes) &&
                candidate.domainIndexes.length === indexes.length &&
                candidate.domainIndexes.every((value, index) => Number(value) === indexes[index]));
            return state || null;
        };
        const stateLayout = fields => stateFor(fields)?.cardIndexes?.map(Number) || null;
        if (!fileKind && Array.isArray(rule.states) && Array.isArray(rule.domains)) {
            const matches = [];
            const layouts = new Map<string, number[]>((rule.states || []).map(state => [
                (state.cardIndexes || []).map(Number).join(','), (state.cardIndexes || []).map(Number),
            ]));
            for (const layout of layouts.values()) {
                if (layout.length !== sourceRecords.length) continue;
                const values = {};
                let valid = true;
                for (const controller of controllers) {
                    const sourceIndex = layout.indexOf(Number(controller.cardIndex));
                    if (sourceIndex < 0) {
                        values[controllerKey(controller)] = Number(controller.defaultValue) || 0;
                    } else if (!readController(controller, sourceRecords[sourceIndex], values)) {
                        valid = false;
                        break;
                    }
                }
                const evaluated = valid ? stateLayout(values) : null;
                if (evaluated && evaluated.join(',') === layout.join(',')) {
                    matches.push({ layout, values });
                }
            }
            if (matches.length === 1) {
                controllerValues = matches[0].values;
            } else {
                return null;
            }
        } else {
            for (const controller of controllers.filter(item => Number.isInteger(Number(item.sourceOrdinal)))) {
                if (!readController(controller, sourceRecords[Number(controller.sourceOrdinal) - 1])) return null;
            }
            for (let pass = 0; pass <= rule.cards.length; pass++) {
                const before = Object.keys(controllerValues).length;
                let sourceIndex = 0;
                let blocked = false;
                for (const card of rule.cards) {
                    const state = !card.when ? 'true' : evaluatePredicate(card.when, { fields: controllerValues });
                    if (state === 'indeterminate') {
                        blocked = true;
                        continue;
                    }
                    if (state !== 'true') continue;
                    if (blocked) break;
                    const source = sourceRecords[sourceIndex++];
                    for (const controller of controllers.filter(item =>
                        Number(item.cardIndex) === Number(card.cardIndex) &&
                        !Object.prototype.hasOwnProperty.call(controllerValues, controllerKey(item)))) {
                        if (!readController(controller, source)) return null;
                    }
                }
                if (Object.keys(controllerValues).length === before) break;
            }
        }
        if (controllers.some(controller => !Object.prototype.hasOwnProperty.call(
            controllerValues, controllerKey(controller)))) return null;
        const targetValues = { ...controllerValues };
        for (const controller of rule.controllerFields || []) {
            const fieldId = `lspp-input:${canonical}:card:${controller.cardIndex}:field:${controller.fieldIndex}`;
            if (Object.prototype.hasOwnProperty.call(drafts, fieldId)) {
                targetValues[controllerKey(controller)] = String(drafts[fieldId] ?? '').trim() || controller.defaultValue || 0;
            }
            const record = schemaRecords.get(Number(controller.cardIndex));
            if (record && recordDrafts && Object.prototype.hasOwnProperty.call(recordDrafts, record.recordMigrationId)) {
                const draftText = recordDrafts[record.recordMigrationId];
                const field = record.fields?.[Number(controller.fieldIndex)];
                if (field) {
                    const cellVal = cardCellModel.readCellValue(draftText, [{ n: field.name, p: field.position, w: field.width, t: field.type }], 0);
                    targetValues[controllerKey(controller)] = cellVal !== undefined ? (cellVal || 0) : 0;
                }
            }
        }
        const visible = fields => {
            if (fileKind) return rule.cards.map(card => Number(card.cardIndex));
            if (Array.isArray(rule.states) && Array.isArray(rule.domains)) {
                return stateLayout(fields);
            }
            return stateLayout(fields) || rule.cards.filter(card => !card.when ||
                evaluatePredicate(card.when, { fields }) === 'true').map(card => Number(card.cardIndex));
        };
        let currentCardIndexes = visible(controllerValues);
        let targetCardIndexes = visible(targetValues);
        const currentState = fileKind ? null : stateFor(controllerValues);
        const targetState = fileKind ? null : stateFor(targetValues);
        if (!currentCardIndexes || currentCardIndexes.length === 0 || !targetCardIndexes || targetCardIndexes.length === 0) return null;
        let currentRecords = currentCardIndexes.map(index => schemaRecords.get(index));
        let targetRecords = targetCardIndexes.map(index => schemaRecords.get(index));
        let nativeWriteCompatible = true;
        if (currentRecords.some(r => !r) || targetRecords.some(r => !r)) return null;
        if (fileKind) {
            const selected = keywordManagerNativeFileSelection(document, keywordLine, rule, sourceRecords, drafts, recordDrafts,
                result.plan?.targetKeyword);
            if (!selected) return null;
            // A spelling change must materialize its prefix, not just rename the keyword.
            if (result.plan?.targetKeyword !== keyword &&
                (Boolean(currentPrefixRecords.length) !== selected.current.some(item => item.cardIndex === 0) ||
                 Boolean(targetPrefixRecords.length) !== selected.target.some(item => item.cardIndex === 0))) return null;
            nativeWriteCompatible = selected.writeCompatible;
            const makeRecord = (item, prefixRecords) => {
                const key = fileKind === 'conditional-sequence' ? item.key.replace(/^instance:0:/, '') : item.key;
                const id = `lspp-input:${canonical}:${key}`;
                const template = item.cardIndex === 0 ? prefixRecords[0] : schemaRecords.get(item.cardIndex);
                if (!template) return null;
                const nativeBody = isVerifiedNativeSpelling(keyword) && item.cardIndex !== 0;
                const sourceIndex = selected.current.findIndex(record => record.key === item.key);
                const nativeFormat = sourceRecords[sourceIndex]?.text.includes(',') ? 'comma' : selected.nativeInputFormat;
                const standardShared = nativeBody && selected.writeCompatible && template.sharedByteEditing && nativeFormat === 'i10' &&
                    template.fields.every(field => field.nativeReadGeometry?.i10.position === field.position && field.nativeReadGeometry.i10.width === field.width);
                // Planner geometry follows the actual native windows; comma fields have independent slots.
                const projected = nativeBody && selected.writeCompatible
                    ? nativeFormat === 'comma' ? template.fields.map((field, index, fields) => ({
                        position: fields.slice(0, index).reduce((sum, previous) => sum + previous.width, 0), width: field.width,
                    })) : keywordRecordSerializer.formattedReadFields(template.fields, '', nativeFormat) : [];
                return { ...template, recordMigrationId: id, lsppInstanceStart: item.instanceStart,
                    sharedByteEditing: nativeBody && nativeFormat !== 'standard' && !standardShared ? undefined : template.sharedByteEditing,
                    ...(standardShared ? { sharedByteInputFormat: 'i10' } : {}),
                    fields: template.fields.map((field, index) => ({ ...field,
                        ...(projected[index] ? { position: projected[index].position, width: projected[index].width } : {}),
                        ...(nativeBody ? {
                            nativeRecordFormat: standardShared ? 'standard' : 'input', nativeInputFormat: selected.nativeInputFormat,
                            ...(selected.writeCompatible && field.nativeReadGeometry ? { nativeWriteGeometry: field.nativeReadGeometry } : {}),
                        } : {}),
                        ...(fileKind === 'mat213' && [8,12,14,16,18].includes(item.cardIndex) && index === 0
                            ? { nativeReadWidth: 10 } : {}),
                        fieldMigrationId: `${id}:field:${index}${fileKind === 'mat213' && item.cardIndex >= 8 &&
                            item.cardIndex !== 10 && item.cardIndex !== 11 && field.name !== 'FTYPE' ? `:${field.name}` : ''}` })) };
            };
            currentRecords = selected.current.map(item => makeRecord(item, currentPrefixRecords));
            targetRecords = selected.target.map(item => makeRecord(item, targetPrefixRecords));
            if (currentRecords.some((record, index) => !record || !acceptsSource(record, sourceRecords[index])) ||
                targetRecords.some(record => !record)) return null;
            currentCardIndexes = selected.current.map(item => item.cardIndex);
            targetCardIndexes = selected.target.map(item => item.cardIndex);
            currentPrefixRecords = [];
            targetPrefixRecords = [];
        } else if (recordSelection) {
            const controllerIndex = recordSelection.controllerFieldIndex;
            const selectionPrefix = recordSelection.prefixCardIndexes || [];
            if (!Array.isArray(selectionPrefix) || new Set(selectionPrefix).size !== selectionPrefix.length ||
                selectionPrefix.some(index => !Number.isInteger(index) || !schemaRecords.has(index) ||
                    recordSelection.cases.some(item => item.cardIndex === index)) ||
                (selectionPrefix.length > 0 && recordSelection.sourceRowCount !== 1) ||
                (recordSelection.controllerCardIndex !== undefined &&
                    !recordSelection.cases.some(item => item.cardIndex === recordSelection.controllerCardIndex)) ||
                (recordSelection.sourceRowCount !== undefined &&
                    (!Number.isInteger(recordSelection.sourceRowCount) || recordSelection.sourceRowCount !== 1 ||
                     sourceRecords.length !== selectionPrefix.length + recordSelection.sourceRowCount))) return null;
            const template: any = recordSelection.controllerCardIndex !== undefined
                ? schemaRecords.get(recordSelection.controllerCardIndex) : [...schemaRecords.values()][0];
            if (!Number.isInteger(controllerIndex) || !template?.fields?.[controllerIndex]) return null;
            if (recordSelection.controllerReadWidth !== undefined &&
                (!Number.isInteger(recordSelection.controllerReadWidth) || recordSelection.controllerReadWidth <= 0 ||
                 recordSelection.controllerReadWidth > template.fields[controllerIndex].width)) return null;
            const normalize = value => recordSelection.caseInsensitive
                ? String(value).trim().toUpperCase() : String(value).trim();
            const selectCard = value => recordSelection.cases.find(item => normalize(item.value) === normalize(value))?.cardIndex;
            currentCardIndexes = [...selectionPrefix];
            targetCardIndexes = [...selectionPrefix];
            currentRecords = selectionPrefix.map(index => schemaRecords.get(index));
            targetRecords = [...currentRecords];
            const input = keywordInputFormat(String(document.lineAt(keywordLine).text || ''), documentGlobalInputFormat(document));
            const nativeSource = selectVerifiedSourceRecords(rule, keyword, sourceRecords.map(record => record.text), input);
            if (nativeSource && nativeSource.length !== sourceRecords.length) return null;
            for (let ordinal = 0; ordinal < sourceRecords.length - selectionPrefix.length; ordinal++) {
                const id = `lspp-input:${canonical}:row:${ordinal + 1}`;
                const source = sourceRecords[ordinal + selectionPrefix.length];
                const format = keywordRecordSerializer.detectRecordFormat(source.text,
                    input === 'long' ? 'long' : input === 'i10' ? 'i10' : 'standard', template.fields);
                const original = keywordRecordSerializer.readRecordField(source.text, template.fields, controllerIndex, format);
                if (recordSelection.controllerReadWidth !== undefined &&
                    (format === 'standard' || format === 'long' || format === 'i10')) {
                    const physical = keywordRecordSerializer.formattedFields(template.fields, source.text, format)[controllerIndex];
                    if (!physical) return null;
                    const nativeValue = source.text.slice(physical.position,
                        physical.position + recordSelection.controllerReadWidth);
                    // Native selection must see the same token as the full field.
                    // A LONG token entirely in the second half selects native ALL.
                    if (normalize(nativeValue) !== normalize(original)) return null;
                }
                const fieldId = `${id}:field:${controllerIndex}`;
                const draft = Object.prototype.hasOwnProperty.call(drafts, fieldId) ? drafts[fieldId] : original;
                const currentIndex = Number(nativeSource?.[ordinal + selectionPrefix.length]?.cardIndex ?? selectCard(original));
                const targetIndex = Number(selectCard(draft) ?? (nativeSource && normalize(draft) === '' ? recordSelection.defaultCardIndex : undefined));
                if (!cardsByIndex.has(currentIndex) || !cardsByIndex.has(targetIndex)) return null;
                const recordFor = cardIndex => ({
                    ...legacyOptionRecord(effectiveCards.get(cardIndex), id),
                    lsppCardIndex: cardIndex,
                    lsppOccurrenceIndex: ordinal + 1,
                });
                currentCardIndexes.push(currentIndex);
                targetCardIndexes.push(targetIndex);
                currentRecords.push(recordFor(currentIndex));
                targetRecords.push(recordFor(targetIndex));
            }
        } else if (rule.nativeDescriptorExtent?.consumption === 'static-descriptor-records' &&
            rule.occurrenceGrammar?.kind === 'native-fixed-records') {
            const counts = keywordManagerNativeInstanceCounts(rule.occurrenceGrammar, sourceRecords.length);
            if (!counts) return null;
            currentRecords = []; targetRecords = [];
            const input = keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document));
            const nativeSource = selectVerifiedSourceRecords(rule, keyword, sourceRecords.map(record => record.text), input);
            if (!nativeSource || nativeSource.length !== sourceRecords.length) return null;
            for (const [index, item] of nativeSource.entries()) {
                const cardIndex = item.cardIndex;
                const id = `lspp-input:${canonical}:${item.key}`;
                const record = { ...legacyOptionRecord(effectiveCards.get(cardIndex), id), lsppCardIndex: cardIndex };
                if (!acceptsSource(record, sourceRecords[index])) return null;
                currentRecords.push(record); targetRecords.push(record);
            }
        } else if (optionalCards) {
            const required = optionalCards.firstCard - 1;
            const currentCount = sourceRecords.length ? sourceRecords.length - required : 0;
            const targetCount = result.requestedOptionalCardCount ?? currentCount;
            if (!Number.isInteger(currentCount) || currentCount < 0 || currentCount > optionalCards.maximum ||
                !Number.isInteger(targetCount) || targetCount < 0 || targetCount > optionalCards.maximum ||
                !sourceRecords.every((source, index) => acceptsSource(currentRecords[index], source))) return null;
            currentRecords = currentRecords.slice(0, sourceRecords.length);
            targetRecords = targetRecords.slice(0, required + targetCount);
            currentCardIndexes = currentRecords.map(record => record.lsppCardIndex);
            targetCardIndexes = targetRecords.map(record => record.lsppCardIndex);
        } else if (sourceRecords.length === 0) {
            currentRecords = [];
        } else if (currentRecords.length !== sourceRecords.length) {
            if (sourceRecords.length < currentRecords.length) {
                if (sourceRecords.every((src, idx) => acceptsSource(currentRecords[idx], src))) {
                    currentRecords = currentRecords.slice(0, sourceRecords.length);
                } else {
                    return null;
                }
            } else {
                if (currentCardIndexes.join(',') !== targetCardIndexes.join(',')) return null;
                const expanded = expandTrailingRepeat(currentRecords);
                if (!expanded) return null;
                currentRecords = expanded;
                targetRecords = expanded;
            }
        }
        currentRecords = [...currentPrefixRecords, ...currentRecords];
        targetRecords = [...targetPrefixRecords, ...targetRecords];
        sourceRecords = allSourceRecords;
        const currentLayout = {
            profileId: `lspp-input-form:${canonical}:${currentCardIndexes.join('-')}`,
            keyword,
            inputFormat: 'standard-fixed',
            sourceIdentity: { canonicalKeyword: canonical, fieldSchema: 'lspp-native-input-form' },
            records: currentRecords,
        };
        const targetLayout = {
            ...currentLayout,
            profileId: `lspp-input-form:${canonical}:${targetCardIndexes.join('-')}`,
            records: targetRecords,
        };
        const sourceLockIdentity = [result.plan?.sourceLockIdentity || '', rule.catalogRuleId,
            rule.catalogSource?.datasetSha256 || ''].join(':');
        const requestedKeyword = String(result.plan?.targetKeyword || keyword).toUpperCase();
        const inputFormat = keywordInputFormat(
            String(document.lineAt(keywordLine).text || ''), documentGlobalInputFormat(document),
        );
        const conditional = nativeConditionalBinding(keyword);
        const nativeConditionalCommaWriter = fileKind === 'conditional-sequence' &&
            !!conditional?.reader && !conditional.displayOnly && nativeWriteCompatible;
        const commaBody = sourceRecords.some((record, index) =>
            currentRecords[index]?.lsppCardIndex > 0 && record.text.includes(','));
        const plan = planOptionSwitch({
            currentKeyword: keyword,
            targetKeyword: requestedKeyword,
            allowOrdinalRecordMatch: fileKind !== 'conditional-sequence',
            currentLayout,
            targetLayout,
            records: sourceRecords,
            documentVersion: document.version,
            uri: documentUriIdentity(document),
            keywordLine,
            sourceLockIdentity,
            inputFormat,
            readField: (text, record, index) => keywordRecordSerializer.readRecordField(
                text, record.fields, index,
                keywordRecordSerializer.detectRecordFormat(text, inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard', record.fields),
            ),
            readRecordRanges: (text, record) => optionSwitchSourceRanges(text, record, inputFormat),
            writeField: (text, record, index, value) => keywordRecordSerializer.writeRecordField(
                text, record.fields, index, value,
                keywordRecordSerializer.detectRecordFormat(text, inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : 'standard', record.fields),
            ),
            createRecord: targetRecord => keywordRecordSerializer.blankRecord(
                targetRecord.fields,
                nativeConditionalCommaWriter && commaBody && targetRecord.lsppCardIndex > 0 ? 'comma' :
                inputFormat === 'long' ? 'long' : inputFormat === 'i10' ? 'i10' : inputFormat === 'comma' ? 'comma' : inputFormat === 'free' ? 'free' : 'standard',
            ),
            maxBytes: OPTION_SWITCH_MAX_BYTES,
            analyzeComment: optionSwitchCommentAnalysis,
            generateComment: optionSwitchCommentLine,
        });
        // Native grammars use the existing token writer and must reread the actual
        // staged records below. GUI-only and display-only layouts keep their guard.
        const unverifiedConditionalWriter = fileKind === 'conditional-sequence'
            ? !nativeConditionalCommaWriter && keyword.replace(/^\*/, '') !== 'CONTROL_IMPLICIT_RESIDUAL_VECTOR' &&
                !nativeConditionalBinding(keyword)?.steps.some(step => step?.tagged) &&
                keywordManagerCatalogRules(keyword, 'fieldRuleIds').some(candidate => Array.isArray(candidate.states) && Array.isArray(candidate.domains))
            : !fileKind && Array.isArray(rule.states);
        if (unverifiedConditionalWriter && sourceRecords.some(record => record.text.includes(','))) {
            plan.status = 'blocked';
            plan.reason = 'conditional-comma-write-unverified';
            plan.replacementRecords = [];
        }
        if (!nativeWriteCompatible || !nativeReadWindowWriteCompatible(keyword, rule.cards, inputFormat, sourceRecords)) {
            plan.status = 'blocked';
            plan.reason = nativeWriteCompatible ? 'native-read-window-write-unverified' : 'native-file-write-unverified';
            plan.replacementRecords = [];
        }
        if (plan.status !== 'blocked' && currentRecords.length === targetRecords.length &&
            currentRecords.every((record, index) =>
                record.recordMigrationId === targetRecords[index]?.recordMigrationId &&
                record.lsppCardIndex === targetRecords[index]?.lsppCardIndex)) {
            for (let index = 0; index < plan.replacementRecords.length; index++) {
                const rec = targetRecords[index];
                if (recordDrafts && Object.prototype.hasOwnProperty.call(recordDrafts, rec.recordMigrationId)) {
                    plan.replacementRecords[index].text = recordDrafts[rec.recordMigrationId];
                } else if (sourceRecords[index]) {
                    plan.replacementRecords[index].text = sourceRecords[index].text;
                }
            }
        }
        Object.assign(result, {
            currentLayout,
            targetLayout,
            inputFormat,
            plan,
            currentPostCount: 0,
            targetPostCount: 0,
            trailingCommentInsertIndex: targetLayout.records.length,
            inputFormProjection: {
                nativeWriteCompatible,
                nativeConditionalCommaWriter: nativeConditionalCommaWriter && commaBody,
                currentCardIndexes,
                targetCardIndexes,
                currentRecordIds: currentRecords.map(record => record.recordMigrationId),
                targetRecordIds: targetRecords.map(record => record.recordMigrationId),
                currentSnapshot: currentState?.formSnapshot,
                targetSnapshot: targetState?.formSnapshot,
                ruleId: rule.catalogRuleId,
                nativeForm: rule.nativeForm || rule,
                ...(optionalCards ? { optionalCards: { ...optionalCards,
                    currentCount: Math.max(0, currentRecords.length - currentPrefixRecords.length - optionalCards.firstCard + 1),
                    targetCount: targetRecords.length - targetPrefixRecords.length - optionalCards.firstCard + 1 } } : {}),
                branchEvidence: fileKind ? 'native-file-reader' : recordSelection ? 'record-selection' :
                    (rule.states?.length || rule.cards.some(card => card.when)) ? 'predicate' : 'static',
                controlValues: targetValues,
            },
        });
        return result.inputFormProjection;
    }

    return {
        keywordManagerPrepareCatalogSelectorLayout, keywordManagerPrepareCatalogInputFormLayout,
        keywordManagerPrepareCatalogInputFormLayoutForRule,
    };
}
