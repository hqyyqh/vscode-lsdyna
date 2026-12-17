import { OPTIONAL_CARD_COUNT_CONTROL, applyOptionalCardCountDraft, nativeSelectorDrafts, keywordManagerEditField } from './keywordManagerDrafts';
import { keywordOptionProductLabels, keywordOptionEmptyViewState, keywordOptionPlanDetails, buildKeywordOptionsViewState as projectViewState, keywordManagerHasStaging } from './keywordManagerViewState';
const { groupConditionalAdvice, nativeBranchSummary } = require('../../core/semantics/conditionalPresentation');
const { nativeConditionalBinding } = require('../../core/semantics/nativeConditionalLayout');
const keywordSchema = require('../../core/keywordSchema');
const i18n = require('../../core/i18n');
const LARGE_DOCUMENT_LINE_THRESHOLD = 100000;
const { keywordInputFormat } = require('../../core/parser/inputFormat');
import { createManagerRecords } from './keywordManagerRecords';
import { createManagerRules } from './keywordManagerRules';
import { createManagerInstances } from './keywordManagerInstances';
import { createManagerLayout } from './keywordManagerLayout';
import { createManagerFields } from './keywordManagerFields';
import { createManagerSwitch } from './keywordManagerSwitch';

export type KeywordManagerHost = {
    getKeywordSemanticAdviceForDocument?: (...args: any[]) => any;
    readyCardEditBlockIndex: (...args: any[]) => any;
    isKeywordLineText: (...args: any[]) => any;
    cardCommentLabelCase: (...args: any[]) => any;
    documentUriIdentity: (...args: any[]) => any;
    nativeParameterContextForDocument: (...args: any[]) => any;
    documentGlobalInputFormat: (...args: any[]) => any;
    legacyOptionRecord: (...args: any[]) => any;
    getFieldData: (...args: any[]) => any;
    lookupOperationalKeywordOptionGrammar: (...args: any[]) => any;
    isLsdynaFile: (...args: any[]) => any;
    isActiveLsdynaSemanticLocation: (...args: any[]) => any;
    findKeywordLineForLine: (...args: any[]) => any;
};

export function createKeywordManagerServices(host: KeywordManagerHost) {
    const catalogState = { failure: '', forms: null as WeakMap<object, Map<string, any>> | null };
    const recordsService = createManagerRecords(host);
    const rulesService = createManagerRules(host, recordsService, catalogState);
    const instancesService = createManagerInstances(host, recordsService, rulesService);
    const layoutService = createManagerLayout(host, recordsService, rulesService);
    const fieldsService = createManagerFields(host, recordsService, rulesService, instancesService);
    const switchService = createManagerSwitch(host, recordsService, rulesService);
    const {
        readyCardEditBlockIndex, isKeywordLineText, documentUriIdentity,
        nativeParameterContextForDocument, documentGlobalInputFormat, isLsdynaFile,
        isActiveLsdynaSemanticLocation, findKeywordLineForLine,
    } = host;
    const {
        blockedKeywordOptionSwitchPlan, OPTION_SWITCH_MAX_PHYSICAL_LINES, OPTION_SWITCH_MAX_DATA_RECORDS,
        collectOptionSwitchBlock, keywordOptionTarget, keywordOptionLayoutProfile,
        keywordOptionLayoutCandidate, optionSwitchCardFromRecord, optionSwitchCommentAnalysis,
        optionSwitchCommentLine, keywordSpellingFromLine, keywordOptionBlockSha256, nativeFileLayoutCards,
        readNativeFileField, selectVerifiedSourceRecords, nativeBatchFixedBinding, nativeFileLayoutKind,
        keywordManagerNativeFileSelection, nativeSpellingWriteCompatible, nativeReadWindowWriteCompatible,
        keywordManagerNativeInstanceCounts,
    } = recordsService;
    const {
        isKeywordManagerUnauditedCatalogAllowed, keywordManagerCatalogCatalogForm,
        keywordManagerCatalogAllowsWrite, keywordManagerCatalogRules, keywordManagerCatalogFormFingerprint,
        keywordManagerCatalogNativeFormRules, keywordManagerCatalogNativeFormRule,
        keywordManagerCatalogEffectiveFormRules, keywordManagerCatalogEquivalentSpellings,
        preserveEquivalentNativeSpelling, keywordManagerCatalogSelectorRule,
        keywordManagerCatalogSelectorSpelling, keywordManagerLayoutDiagnostics,
        keywordManagerCatalogSourceRecordCompatible, keywordManagerContactIdentitySelector,
        keywordManagerResolveCatalogSelectorState, keywordManagerInferCatalogSelectorSelections,
        keywordManagerCatalogExplicitSpellingSelections,
    } = rulesService;
    const {
        keywordOptionsEditorForModel, locateKeywordManagerSource, openKeywordManagerManual,
        keywordManagerDisplayName, keywordManagerReadonlyUri, keywordManagerInstanceFileState,
        keywordManagerExpandNativeInstances, keywordManagerInstanceDirectories,
        cachedKeywordManagerDirectory, keywordManagerTypeKey, keywordManagerInstances,
        prepareKeywordManagerInstances, completeKeywordManagerInstances,
    } = instancesService;
    const {
        keywordManagerPrepareCatalogSelectorLayout, keywordManagerPrepareCatalogInputFormLayout,
        keywordManagerPrepareCatalogInputFormLayoutForRule,
    } = layoutService;
    const {
        keywordManagerFieldProjection, keywordManagerResolveSchemaField, managerHelpLookups,
        keywordManagerReadFieldHelp, keywordManagerHelpState, keywordManagerCapabilityProjection,
        keywordManagerStageFieldDrafts,
    } = fieldsService;
    const {
        buildKeywordOptionSwitchPlan, buildKeywordManagerCatalogPlan, keywordLineWithTargetSpelling,
        optionSwitchReplacement, keywordManagerReplacementMatchesTarget,
    } = switchService;

    function buildKeywordOptionViewModel(editor, requestedLine = null, staged: any = {}) {
        const previous = catalogState.forms;
        catalogState.forms = new WeakMap();
        try {
            return buildKeywordOptionViewModelInScope(editor, requestedLine, staged);
        } finally {
            catalogState.forms = previous;
        }
    }

    function buildKeywordOptionViewModelInScope(editor, requestedLine = null, staged: any = {}, evaluateControls = true) {
        const document = editor?.document;
        if (!document || !isLsdynaFile(document)) return null;
        const line = Number.isInteger(requestedLine)
            ? requestedLine
            : Number.isInteger(editor.selection?.active?.line) ? editor.selection.active.line : 0;
        if (!isActiveLsdynaSemanticLocation(document, { line, character: 0 }, { requireLiveSnapshot: true })) return null;
        const candidateIndex = staged.blockIndex !== undefined ? staged.blockIndex : readyCardEditBlockIndex(document);
        const blockIndex = candidateIndex?.lineCount === document.lineCount ? candidateIndex : null;
        const indexed = blockIndex?.lineCount === document.lineCount ? blockIndex.findBlockAtLine?.(line) : null;
        const keywordLine = isKeywordLineText(document.lineAt(line).text)
            ? line
            : indexed && Number.isInteger(indexed.startLine)
                ? indexed.startLine
                : document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD ? null : findKeywordLineForLine(document, line);
        if (!Number.isInteger(keywordLine)) return null;
        const currentKeyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        if (!currentKeyword) return null;
        catalogState.failure = '';
        const catalogForm = keywordManagerCatalogCatalogForm(currentKeyword);
        const grammar = null;
        // Native geometry owns fields; source-locked prefix rules add file syntax.
        const dimensions = [];
        let selection = staged.selection && typeof staged.selection === 'object'
            ? Object.fromEntries(Object.entries(staged.selection).map(([slot, values]) => [
                slot, (Array.isArray(values) ? values : [values]).map(value => String(value).toUpperCase()),
            ]))
            : null;
        let selectionState = 'exact';
        let targetKeyword = String(staged.targetKeyword || currentKeyword).toUpperCase();
        const selectorRule = keywordManagerCatalogSelectorRule(currentKeyword);
        const selectorSeedBlock = selectorRule ? collectOptionSwitchBlock(document, keywordLine, { blockIndex }) : null;
        if (selectorSeedBlock) {
            let physical = keywordLine + 1;
            Object.assign(selectorSeedBlock, {inputFormat:keywordInputFormat(document.lineAt(keywordLine).text, documentGlobalInputFormat(document)),
                parameterContext:nativeParameterContextForDocument(document),
                recordLines:selectorSeedBlock.records.map(r=>{physical += (r.comments || []).length; return physical++;})});
        }
        const inferredInputFormSelections = keywordManagerInferCatalogSelectorSelections(
            selectorRule, currentKeyword, grammar, selectorSeedBlock,
        );
        const currentControlState = Object.fromEntries(Object.entries(inferredInputFormSelections)
            .map(([controlId, value]) => [controlId, typeof value === 'boolean' ? value : String(value ?? '')]));
        const draftControlState = staged.draftControlState && typeof staged.draftControlState === 'object'
            ? Object.fromEntries(Object.entries(staged.draftControlState).map(([controlId, value]) =>
                [controlId, typeof value === 'boolean' ? value : String(value ?? '')])) : {};
        const resolvedTargetState = { ...currentControlState, ...draftControlState };
        if (selectorRule?.selectors.some(selector => Object.prototype.hasOwnProperty.call(resolvedTargetState, selector.controlId))) {
            const selectorSpelling = keywordManagerCatalogSelectorSpelling(selectorRule, resolvedTargetState);
            // An unchanged selector must preserve a verified native alias. A real
            // form transition (for example TITLE) still determines the spelling.
            targetKeyword = preserveEquivalentNativeSpelling(
                keywordManagerCatalogNativeFormRule(currentKeyword), currentKeyword, targetKeyword, selectorSpelling,
            );
        }
        let requestedPostCount = staged.targetPostCount;
        const provisional = staged.provisional === true;
        const baseResult: any = buildKeywordManagerCatalogPlan(
            document,
            keywordLine,
            targetKeyword,
            { provisional, blockIndex },
        );
        const currentPostCount = baseResult.currentPostCount || 0;
        const targetPostCount = Number.isInteger(requestedPostCount) ? requestedPostCount : currentPostCount;
        const choices = [];
        const blockEnd = Number.isInteger(baseResult.block?.blockEnd)
            ? baseResult.block.blockEnd
            : keywordLine + 1;
        const dynamicPlan = null;
        const dynamicPreparation: any = { staged: false, changes: [] };
        const dynamicCardsSelected = false;
        const fieldDrafts = staged.fieldDrafts && typeof staged.fieldDrafts === 'object'
            ? Object.fromEntries(Object.entries(staged.fieldDrafts).map(([fieldId, value]) => [fieldId, String(value ?? '')]))
            : {};
        const recordDrafts = staged.recordDrafts && typeof staged.recordDrafts === 'object'
            ? Object.fromEntries(Object.entries(staged.recordDrafts).map(([recordId, text]) => [recordId, String(text ?? '')]))
            : {};
        const selectedFormRuleId = typeof staged.selectedFormRuleId === 'string' ? staged.selectedFormRuleId : null;
        applyOptionalCardCountDraft(baseResult, draftControlState);
        const preparedInputForm = keywordManagerPrepareCatalogInputFormLayout(
            document, keywordLine, baseResult, fieldDrafts, recordDrafts, selectedFormRuleId,
        );
        const preparedSelectors = keywordManagerPrepareCatalogSelectorLayout(
            document, keywordLine, baseResult,
            nativeSelectorDrafts(resolvedTargetState),
            false, fieldDrafts,
        );
        // A selector draft needs an evaluated layout, including controls that keep the same spelling.
        const changedSelectors = Object.entries(draftControlState).filter(([id, value]) =>
            id !== OPTIONAL_CARD_COUNT_CONTROL && value !== currentControlState[id]);
        const targetSelectors = keywordManagerCatalogSelectorRule(targetKeyword);
        const explicitTarget = keywordManagerCatalogExplicitSpellingSelections(targetSelectors, targetKeyword);
        if (changedSelectors.length && ((!preparedSelectors &&
            changedSelectors.some(([id, value]) => explicitTarget?.[id] !== value)) ||
            !targetSelectors && baseResult.inputFormProjection?.branchEvidence !== 'native-file-reader')) {
            baseResult.plan = blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword, 'lspp-prefix-layout-unverified', baseResult.plan);
        }
        if (catalogForm && !preparedInputForm && !preparedSelectors) {
            baseResult.plan.status = 'blocked';
            baseResult.plan.reason = baseResult.inputFormResolution?.status === 'ambiguous'
                ? 'lspp-input-form-source-layout-ambiguous' : 'lspp-input-form-source-layout-unresolved';
            baseResult.plan.blockers = [baseResult.plan.reason];
            baseResult.plan.replacementRecords = [];
        }
        const stagedFields = keywordManagerStageFieldDrafts(baseResult, fieldDrafts, recordDrafts);
        if (stagedFields === null && baseResult.plan.status !== 'blocked') {
            baseResult.plan.status = 'blocked';
            baseResult.plan.reason = 'lspp-input-form-field-draft-invalid';
            baseResult.plan.blockers = [baseResult.plan.reason];
        }
        const targetNativeForm = targetKeyword !== currentKeyword ? keywordManagerCatalogNativeFormRule(targetKeyword) : null;
        const nativeTransition = targetKeyword !== currentKeyword && (baseResult.inputFormProjection?.branchEvidence === 'native-file-reader' ||
            targetNativeForm && nativeFileLayoutKind(targetNativeForm, targetKeyword));
        if ((baseResult.inputFormProjection?.nativeConditionalCommaWriter || nativeTransition) && baseResult.plan.status !== 'blocked') {
            const records = baseResult.plan.replacementRecords;
            let physical = keywordLine + 1;
            const recordLines = records.map(record => { physical += (record.comments || []).length; return physical++; });
            const { nativeFileReadContext, nativeKeywordReadContext } = require('../../core/semantics/nativeFileReadContext');
            const args = [
                keywordLineWithTargetSpelling(document.lineAt(keywordLine).text, targetKeyword),
                records.map(record => record.text), documentGlobalInputFormat(document), recordLines,
                nativeParameterContextForDocument(document)];
            const reading = nativeTransition ? nativeKeywordReadContext(...args)
                : nativeFileReadContext(baseResult.inputFormProjection.nativeForm, ...args);
            const reread = reading?.select(false);
            if (!reread?.current || reading.controls.reasons.size || !reading.writeCompatible(reread.current) ||
                !nativeReadWindowWriteCompatible(targetKeyword, [...reading.cards.values()], reading.readInput, records) ||
                reread.current.length !== baseResult.targetLayout.records.length ||
                reread.current.some((record, index) => record.cardIndex !== baseResult.targetLayout.records[index].lsppCardIndex)) {
                baseResult.plan.status = 'blocked';
                baseResult.plan.reason = 'native-file-write-unverified';
                baseResult.plan.blockers = [baseResult.plan.reason];
                baseResult.plan.replacementRecords = [];
            }
        }
        const nativeForm = baseResult.inputFormProjection?.nativeForm || keywordManagerCatalogNativeFormRule(currentKeyword);
        const nativeSpellings = keywordManagerCatalogEquivalentSpellings(nativeForm, currentKeyword);
        const targets = catalogForm && nativeForm
            ? nativeSpellings.map(spelling => ({ spelling: `*${String(spelling).replace(/^\*/, '')}` }))
            : [];
        for (const optionTarget of targets) {
            const spelling = optionTarget.spelling;
            choices.push({
                id: `spelling:${spelling}`,
                kind: 'spelling',
                slotId: 'official-concrete-spelling',
                label: spelling,
                targetKeyword: spelling,
                selected: spelling === targetKeyword,
                provisional,
                enabled: true,
                description: i18n.get('keywordOptionsTreeEditable'),
            });
        }
        for (const requestedSpelling of new Set([targetKeyword,
            ...(staged.targetKeyword ? [String(staged.targetKeyword).toUpperCase()] : [])])) {
            if (!catalogForm || requestedSpelling === currentKeyword) continue;
            const isEquivalentSpelling = targets.some(target => target.spelling === requestedSpelling);
            const isValidSelectorSpelling = selectorRule && (
                keywordManagerCatalogSelectorSpelling(selectorRule, resolvedTargetState) === requestedSpelling ||
                (selectorRule.selectors || []).reduce((states, selector) => states.flatMap(state => [
                    { ...state, [selector.controlId]: '' },
                    ...(selector.values || []).map(value => ({ ...state, [selector.controlId]: String(value.value) })),
                ]), [{}]).some(selections => keywordManagerCatalogSelectorSpelling(selectorRule, selections) === requestedSpelling)
            );
            if ((!isEquivalentSpelling && !isValidSelectorSpelling) || !keywordManagerCatalogCatalogForm(requestedSpelling)) {
                baseResult.plan.status = 'blocked';
                baseResult.plan.reason = 'lspp-input-form-target-spelling-unavailable';
                baseResult.plan.blockers = [baseResult.plan.reason];
                baseResult.plan.replacementRecords = [];
            }
        }
        const fieldProjection = keywordManagerFieldProjection(
            document,
            keywordLine,
            baseResult,
            fieldDrafts,
            staged.selectedFieldId,
        );
        if (Object.entries(draftControlState).some(([id, value]) => id === OPTIONAL_CARD_COUNT_CONTROL
            ? !baseResult.inputFormProjection?.optionalCards ||
                baseResult.inputFormProjection.optionalCards.targetCount !== (value === '' ? 0 : Number(value))
            : value !== '' && !selectorRule?.selectors.some(s => s.controlId === id && s.values.some(v => v.value === value)))) {
            baseResult.plan=blockedKeywordOptionSwitchPlan(currentKeyword,targetKeyword,'lspp-selector-spelling-unverified',baseResult.plan);
        }
        for (const field of fieldProjection.cards.flatMap(card => card.fields)) {
            if (field.draft !== undefined && String(field.draft).trim() === String(field.value || '').trim()) {
                delete fieldDrafts[field.fieldId];
                delete field.draft;
            }
        }
        const selectedFieldLine = staged.selectedFieldId
            ? fieldProjection.cards.flatMap(card => card.fields).find(field => field.fieldId === staged.selectedFieldId)?.line ?? line : line;
        // Newly added cards have target positions, not source lines in the next keyword.
        const selectedSourceLine = selectedFieldLine < blockEnd ? selectedFieldLine : keywordLine;
        const directoryUnavailable = !blockIndex && document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD;
        const deferInstances = staged.deferInstances === true && !directoryUnavailable &&
            !cachedKeywordManagerDirectory(document, blockIndex, currentKeyword);
        // Use the same block descriptor and native instance reader as the complete directory.
        const selectedBlock = deferInstances ? indexed || {
            keyword: currentKeyword, startLine: keywordLine, endLine: blockEnd - 1,
        } : null;
        const localInstances = keywordManagerInstances(document, selectedSourceLine, blockIndex, selectedBlock);
        const instances = localInstances;
        const selectedInstance = instances.find(instance => instance.selected);
        if (selectedInstance?.recordStartIndex !== undefined && selectedInstance.headerLine === keywordLine) {
            const nativeRecords = baseResult.targetLayout?.records || [];
            fieldProjection.cards = nativeRecords.some(record => record.lsppInstanceStart !== undefined)
                ? fieldProjection.cards.filter((_card, index) =>
                    nativeRecords[index]?.lsppInstanceStart === selectedInstance.recordStartIndex)
                : fieldProjection.cards.slice(selectedInstance.recordStartIndex,
                    selectedInstance.recordStartIndex + selectedInstance.dataLineCount);
            if (!fieldProjection.cards.some(card => card.fields.some(field => field.fieldId === fieldProjection.selectedFieldId))) {
                fieldProjection.selectedFieldId = fieldProjection.cards[0]?.fields[0]?.fieldId || null;
            }
        }
        const manualAdvice = host.getKeywordSemanticAdviceForDocument?.(document, keywordLine);
        const rawConditions = groupConditionalAdvice(manualAdvice);
        const manualConditions = rawConditions.map(group => ({
            ...group,
            summaries: (group.summaries || []).map((summary: any) => {
                const english = typeof summary === 'string' ? summary : String(summary?.english || '');
                return {
                    english,
                    localized: keywordSchema.getLocalizedHelpForText(english) || null,
                };
            }),
        }));
        const showBranch = manualConditions.length > 0 || !!nativeConditionalBinding(currentKeyword) || baseResult.inputFormProjection?.branchEvidence === 'predicate';
        const model: any = {
            manualConditionKeyword: manualAdvice?.keyword,
            manualConditions,
            branchSummary: showBranch && baseResult.inputFormProjection ? nativeBranchSummary(
                (baseResult.currentLayout?.records || []).map(record => record.lsppCardIndex).filter(Number.isFinite),
                (baseResult.targetLayout?.records || []).map(record => record.lsppCardIndex).filter(Number.isFinite),
            ) : null,
            managerInstances: instances,
            managerInstanceContext: { ...keywordManagerInstanceFileState(document), typeKey: keywordManagerTypeKey(currentKeyword) },
            managerSelectionLine: selectedSourceLine,
            directoryStatus: directoryUnavailable ? 'error' : deferInstances ? 'loading' : 'ready',
            managerCards: fieldProjection.cards,
            selectedInstanceId: selectedInstance?.instanceId || null,
            readonly: selectedInstance?.readonly === true || keywordManagerReadonlyUri(document?.uri),
            selectedFieldId: fieldProjection.selectedFieldId,
            fieldDrafts,
            recordDrafts,
            selectedFormRuleId,
            sharedByteChanges: (stagedFields?.details || [])
                .filter((d: any) => d.sharedByte)
                .map((d: any) => `${d.name}: ${d.before || '∅'} → ${d.after || '∅'}`),
            currentControlState,
            draftControlState,
            resolvedTargetState,
            controls: (selectorRule?.selectors || []).map(selector => {
                const controlId = String(selector.controlId || '');
                const currentValue = resolvedTargetState[controlId] ?? '';
                const identity = keywordManagerContactIdentitySelector(selectorRule, selector);
                const identityValue = currentValue || currentControlState[controlId] || 'ID';
                return {
                    controlId,
                    kind: 'selector',
                    label: selector.values.length === 1 ? String(selector.values[0].value) : String(selector.label || controlId),
                    value: currentValue,
                    choices: identity ? [{ value: identityValue, label: identityValue, enabled: true }]
                        : selector.values.map(value => ({ value: value.value, label: value.value, enabled: true })),
                    visible: true,
                    enabled: !catalogState.failure,
                };
            }),
            fieldChanges: stagedFields?.details || [],
            dynamicCardsSelected,
            dynamicCardChanges: dynamicPreparation.changes || [],
            currentLayout: baseResult.currentLayout,
            targetLayout: baseResult.targetLayout,
            block: baseResult.block,
            // Host-only identity; buildKeywordOptionsViewState never transports it.
            sourceDocument: document,
            uri: documentUriIdentity(document),
            documentVersion: document.version,
            keywordLine,
            currentKeyword,
            targetKeyword,
            targetPostCount,
            currentPostCount,
            grammarId: grammar?.grammarId || null,
            grammarStatus: grammar?.status || 'editable',
            grammarKind: grammar?.grammarKind || (catalogForm ? 'lspp-input-form' : 'compatibility-indeterminate'),
            grammar,
            dimensions,
            selection: selection || {},
            selectionState,
            sourceLabel: `${grammar
                ? `${grammar.manualId || ''} · ${grammar.canonicalSectionId}`
                : i18n.get('keywordOptionsTreeInventoryUnavailable')}`,
            inputFormSource: catalogForm ? {
                schemaVersion: catalogForm.source.schemaVersion,
                datasetVersion: catalogForm.source.datasetVersion,
                datasetSha256: catalogForm.source.datasetSha256,
                keyword: catalogForm.keyword,
            } : null,
            inputFormSourceUnavailable: !!catalogState.failure,
            inputFormSourceError: catalogState.failure ||
                (!catalogForm ? 'The form catalog has no entry for this keyword.' : ''),
            inputFormResolution: baseResult.inputFormResolution || null,
            structureDiagnostic: baseResult.structureDiagnostic,
            unresolvedRecords: baseResult.unresolvedRecords || [],
            // Host-only: help consumes the same final projection as the editor.
            helpContext: baseResult.inputFormProjection || null,
            choices,
            slots: grammar?.slots || [],
            plan: baseResult.plan,
            blockEnd,
            session: {
                uri: documentUriIdentity(document),
                documentVersion: document.version,
                keywordLine,
                blockEnd,
                blockSha256: keywordOptionBlockSha256(document, keywordLine, blockEnd),
                grammarId: grammar?.grammarId || null,
                sourceLockIdentity: baseResult.plan?.sourceLockIdentity || null,
                currentLayoutProfileId: baseResult.currentLayout?.profileId || null,
                targetLayoutProfileId: baseResult.targetLayout?.profileId || null,
                dynamicLayoutId: dynamicPlan?.layoutId || null,
                dynamicRuleId: dynamicPlan?.ruleId || null,
                dynamicStatus: dynamicPlan?.status || null,
                dynamicPredicateState: dynamicPlan?.predicateState || null,
                dynamicExistingPhysicalCards: dynamicPlan?.existingPhysicalCards ?? null,
                dynamicTargetPhysicalCard: dynamicPlan?.targetPhysicalCard ?? null,
                dynamicCardsSelected,
            },
            trailingComments: baseResult.block?.trailingComments || [],
            stale: false,
            pinned: !!staged.pinned,
            provisional,
        };
        model.help = keywordManagerHelpState(model);
        const optionalCards = baseResult.inputFormProjection?.optionalCards;
        if (optionalCards) {
            const zh = i18n.getLanguage() === 'zh-cn';
            currentControlState[OPTIONAL_CARD_COUNT_CONTROL] = optionalCards.currentCount ? String(optionalCards.currentCount) : '';
            model.controls.push({ controlId: OPTIONAL_CARD_COUNT_CONTROL, kind: 'selector',
                label: zh ? '可选卡片' : 'Optional cards', emptyLabel: zh ? '无' : 'None',
                value: optionalCards.targetCount ? String(optionalCards.targetCount) : '',
                choices: Array.from({ length: optionalCards.maximum }, (_, index) => ({
                    value: String(index + 1), label: String(index + 1), enabled: true })),
                visible: true, enabled: !model.readonly });
        }
        model.readonly = model.readonly || !!model.inputFormSourceError;
        if (evaluateControls) for (const control of model.controls) {
            const available = (value: string) => {
                if (model.readonly) return false;
                if (value === String(currentControlState[control.controlId] ?? '')) return true;
                const nextState = { ...resolvedTargetState, [control.controlId]: value };
                const nextSpelling = control.controlId === OPTIONAL_CARD_COUNT_CONTROL ? currentKeyword : preserveEquivalentNativeSpelling(nativeForm, currentKeyword, currentKeyword,
                    keywordManagerCatalogSelectorSpelling(selectorRule, nextState));
                if (!nativeSpellingWriteCompatible(currentKeyword, nextSpelling)) return false;
                // Use the final edit plan, including source and native write guards, for every offered transition.
                const candidate = buildKeywordOptionViewModelInScope(editor, requestedLine, {
                    ...staged, targetKeyword: currentKeyword,
                    draftControlState: { ...draftControlState, [control.controlId]: value },
                }, false);
                return candidate?.plan?.status === 'ready' && buildKeywordOptionsViewState(candidate).canApply;
            };
            control.emptyEnabled = available('');
            for (const choice of control.choices) choice.enabled = available(choice.value);
            control.enabled = !model.readonly && (control.emptyEnabled && control.value !== '' ||
                control.choices.some(choice => choice.enabled && choice.value !== control.value));
            control.visible = Boolean(control.value) || control.enabled;
            const activeChoices = control.choices.filter(choice => choice.enabled || choice.value === control.value);
            if (control.choices.length > 1 && activeChoices.length === 1) control.label = String(activeChoices[0].label);
            control.reason = control.enabled ? undefined : i18n.get(model.readonly ? 'keywordManagerReadonly' : 'keywordManagerReasonNoAlternative');
        }
        // Candidate previews share this model's source snapshot; the completed model and Apply recheck authority.
        if (evaluateControls && catalogForm && !keywordManagerCatalogAllowsWrite(currentKeyword)) {
            model.inputFormSourceError = 'The catalog source is not verified for editing.';
            model.readonly = true;
        }
        if (model.readonly) {
            for (const field of model.managerCards.flatMap(card => card.fields)) {
                field.editable = false;
                field.reason = model.inputFormSourceError ? 'lspp-input-form-source-error' : 'document-readonly';
            }
            for (const control of model.controls) {
                control.enabled = control.emptyEnabled = false;
                control.visible = Boolean(control.value);
                control.reason = i18n.get('keywordManagerReadonly');
                for (const choice of control.choices) choice.enabled = false;
            }
        }
        const capabilityProjection = keywordManagerCapabilityProjection(model);
        model.capabilities = capabilityProjection.capabilities;
        model.editLevel = capabilityProjection.editLevel;
        if (selectedInstance) {
            selectedInstance.editLevel = capabilityProjection.editLevel;
            selectedInstance.reason = capabilityProjection.reason;
            selectedInstance.message = capabilityProjection.message;
        }
        return model;
    }

    const buildKeywordOptionsViewState = model => projectViewState(model, keywordManagerLayoutDiagnostics);

    return {
        blockedKeywordOptionSwitchPlan,
        OPTION_SWITCH_MAX_PHYSICAL_LINES,
        OPTION_SWITCH_MAX_DATA_RECORDS,
        collectOptionSwitchBlock,
        keywordOptionTarget,
        keywordOptionLayoutProfile,
        keywordOptionLayoutCandidate,
        optionSwitchCardFromRecord,
        optionSwitchCommentAnalysis,
        optionSwitchCommentLine,
        keywordSpellingFromLine,
        keywordOptionBlockSha256,
        keywordOptionsEditorForModel,
        locateKeywordManagerSource,
        openKeywordManagerManual,
        keywordManagerDisplayName,
        keywordManagerReadonlyUri,
        keywordManagerInstanceFileState,
        nativeFileLayoutKind,
        nativeFileLayoutCards,
        readNativeFileField,
        selectVerifiedSourceRecords,
        nativeBatchFixedBinding,
        keywordManagerNativeFileSelection,
        keywordManagerNativeInstanceCounts,
        keywordManagerExpandNativeInstances,
        keywordManagerInstanceDirectories,
        keywordManagerInstances,
        keywordManagerTypeKey,
        prepareKeywordManagerInstances,
    completeKeywordManagerInstances,
        get keywordManagerCatalogCatalogFailure() { return catalogState.failure; },
        getCatalogFailure: () => catalogState.failure,
        isKeywordManagerUnauditedCatalogAllowed,
        keywordManagerCatalogCatalogForm,
        keywordManagerCatalogRules,
        keywordManagerCatalogFormFingerprint,
        keywordManagerCatalogNativeFormRules,
        keywordManagerCatalogNativeFormRule,
        keywordManagerCatalogEffectiveFormRules,
        keywordManagerCatalogEquivalentSpellings,
        keywordManagerCatalogSelectorRule,
        keywordManagerCatalogSelectorSpelling,
        keywordManagerCatalogSourceRecordCompatible,
        keywordManagerResolveCatalogSelectorState,
        keywordManagerInferCatalogSelectorSelections,
        keywordManagerCatalogExplicitSpellingSelections,
        keywordManagerPrepareCatalogSelectorLayout,
        keywordManagerPrepareCatalogInputFormLayout,
        keywordManagerPrepareCatalogInputFormLayoutForRule,
        keywordManagerFieldProjection,
        keywordManagerResolveSchemaField,
        managerHelpLookups,
        keywordManagerReadFieldHelp,
        keywordManagerHelpState,
        keywordManagerHasStaging,
        keywordManagerCapabilityProjection,
        keywordManagerEditField,
        keywordManagerStageFieldDrafts,
        buildKeywordOptionSwitchPlan,
        buildKeywordManagerCatalogPlan,
        buildKeywordOptionViewModel,
        keywordOptionProductLabels,
        keywordOptionEmptyViewState,
        keywordOptionPlanDetails,
        buildKeywordOptionsViewState,
        keywordManagerCatalogAllowsWrite,
        keywordLineWithTargetSpelling,
        optionSwitchReplacement,
        keywordManagerReplacementMatchesTarget,
    };
}
