const i18n = require('../../core/i18n');
const { evaluateOptionGrammar } = require('../../core/options/optionGrammarEvaluator');

export function keywordManagerHasStaging(model) {
    if (!model) return false;
    const normalizeKeyword = value => String(value || '').trim().toUpperCase();
    return Object.keys(model.fieldDrafts || {}).length > 0 ||
        Object.keys(model.recordDrafts || {}).length > 0 ||
        Object.keys(model.draftControlState || {}).length > 0 ||
        model.dynamicCardsSelected === true ||
        normalizeKeyword(model.targetKeyword) !== normalizeKeyword(model.currentKeyword) ||
        Number(model.targetPostCount || 0) !== Number(model.currentPostCount || 0) ||
        String(model.currentLayout?.profileId || '') !== String(model.targetLayout?.profileId || '');
}

export function keywordOptionProductLabels() {
    return {
        selectorReload: i18n.get('selectorReload'),
        selectorAppliedReselect: i18n.get('keywordManagerAppliedReselect'),
        selectorTitle: i18n.get('selectorTitle'),
        selectorSearch: i18n.get('selectorSearch'),
        selectorPrevious: i18n.get('selectorPrevious'),
        selectorNext: i18n.get('selectorNext'),
        selectorClear: i18n.get('selectorClear'),
        selectorClose: i18n.get('selectorClose'),
        selectorFileOrder: i18n.get('selectorFileOrder'),
        selectorIdOrder: i18n.get('selectorIdOrder'),
        selectorSort: i18n.get('selectorSort'),
        selectorCurrent: i18n.get('selectorCurrent'),
        selectorLine: i18n.get('selectorLine'),
        selectorRecord: i18n.get('selectorRecord'),
        selectorCount: i18n.get('selectorCount'),
        selectorCountSingle: i18n.get('selectorCountSingle'),
        selectorSelected: i18n.get('selectorSelected'),
        selectorMissing: i18n.get('selectorMissing'),
        selectorNoMatch: i18n.get('selectorNoMatch'),
        selectorOutside: i18n.get('selectorOutside'),
        selectorLoading: i18n.get('selectorLoading'),
        selectorError: i18n.get('selectorError'),
        selectorEmpty: i18n.get('selectorEmpty'),
        current: i18n.get('keywordOptionsCurrent'),
        result: i18n.get('keywordOptionsResult'),
        search: i18n.get('keywordOptionsSearch'),
        postCards: i18n.get('chooseConsecutiveOptionalCards'),
        apply: i18n.get('keywordOptionsApply'),
        reset: i18n.get('keywordOptionsReset'),
        pin: i18n.get('keywordOptionsPin'),
        unpin: i18n.get('keywordOptionsUnpin'),
        migrated: i18n.get('keywordOptionsMigrated'),
        added: i18n.get('keywordOptionsAdded'),
        discarded: i18n.get('keywordOptionsDiscarded'),
        details: i18n.get('keywordOptionsDetails'),
        keywordLine: i18n.get('keywordOptionsKeywordLine'),
        cards: i18n.get('keywordOptionsCards'),
        fields: i18n.get('keywordOptionsFields'),
        comments: i18n.get('keywordOptionsComments'),
        currentFile: i18n.get('keywordManagerCurrentFile'),
        dirty: i18n.get('keywordManagerDirty'),
        readonly: i18n.get('keywordManagerReadonly'),
        noOptions: i18n.get('keywordOptionsNoAlternatives'),
        provisional: i18n.get('keywordOptionsProvisional'),
        reviewed: i18n.get('verifiedCardEditSection'),
        capabilities: i18n.get('keywordManagerCapabilities'),
        available: i18n.get('keywordManagerCapabilityAvailable'),
        viewOnly: i18n.get('keywordManagerCapabilityViewOnly'),
        blocked: i18n.get('keywordManagerCapabilityBlocked'),
        locateSource: i18n.get('keywordManagerLocateSource'),
        openManual: i18n.get('keywordManagerOpenManual'),
        resetField: i18n.get('keywordManagerResetField'),
    };
}

export function keywordOptionEmptyViewState(pinned = false) {
    return {
        revision: 0,
        status: 'empty',
        locale: i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en',
        pinned,
        provisional: false,
        currentKeyword: '',
        targetKeyword: '',
        currentPostCount: 0,
        targetPostCount: 0,
        mode: 'none',
        dimensions: [],
        targets: [],
        postChoices: [],
        controls: [],
        formCandidates: [],
        selectedFormRuleId: null,
        instances: [],
        selectedInstanceId: null,
        editLevel: 'view-only',
        capabilities: [],
        cards: [],
        inputFormSource: null,
        inputFormSourceError: '',
        selectedFieldId: null,
        help: { status: 'none', fieldId: null },
        preview: null,
        hasDrafts: false,
        canApply: false,
        message: i18n.get('noKeywordAtCursor'),
        labels: keywordOptionProductLabels(),
    };
}

export function keywordOptionPlanDetails(model) {
    const plan = model?.plan;
    const label = field => String(field?.name || field?.fieldMigrationId || field?.targetFieldMigrationId || '');
    const provisionalDiff = (entry) => {
        const kind = String(entry?.kind || 'provisional-fallback');
        const name = label(entry);
        const reason = String(entry?.reason || '').replace(/^lspp-/, '');
        const keywords = entry?.currentKeyword && entry?.targetKeyword
            ? `${entry.currentKeyword} → ${entry.targetKeyword}` : '';
        return [kind, name || keywords, reason].filter(Boolean).join(': ');
    };
    const currentProfile = String(model?.currentLayout?.profileId || '');
    const targetProfile = String(model?.targetLayout?.profileId || '');
    const keyword = plan?.currentKeyword && plan?.targetKeyword && plan.currentKeyword !== plan.targetKeyword
        ? [`L${Number(model?.keywordLine || 0) + 1}: ${plan.currentKeyword} → ${plan.targetKeyword}`]
        : [];
    const cards = [
        ...(currentProfile && targetProfile && currentProfile !== targetProfile
            ? [`layout: ${currentProfile} → ${targetProfile}`] : []),
        ...(model?.currentPostCount !== model?.targetPostCount
            ? [`post-count: ${model?.currentPostCount} → ${model?.targetPostCount}`] : []),
        ...(plan?.dynamicCardChanges || []).map(change =>
            `Card ${change.physicalCardIndex}: ${change.relation}`),
    ];
    return {
        keyword,
        cards,
        fields: [
            ...(plan?.fieldChanges || []).map(change =>
                `${change.name || change.fieldId}: ${change.before} → ${change.after}`),
            ...(plan?.previewDiff || []).map(provisionalDiff).filter(Boolean),
        ],
        migrated: (plan?.migratedFields || []).map(field => {
            const source = label(field.source || field);
            const target = label(field.target || field);
            const mapping = field?.mapping ? ` [${field.mapping}]` : '';
            const names = source && target && source !== target ? `${source} → ${target}` : source || target;
            return names ? `${names}${mapping}` : '';
        }).filter(Boolean),
        added: (plan?.emptyTargetFields || []).map(label).filter(Boolean),
        discarded: (plan?.discardedFields || []).map(field => {
            const name = label(field);
            return field?.value ? `${name} = ${field.value}` : name;
        }).filter(Boolean),
        comments: (plan?.commentChanges || []).map(change => {
            const source = String(change?.source || '').trimEnd();
            const target = String(change?.target || '').trimEnd();
            if (source && target && source !== target) return `${source} → ${target}`;
            return target || source || String(change?.kind || '');
        }).filter(Boolean),
    };
}

export function buildKeywordOptionsViewState(model, keywordManagerLayoutDiagnostics) {
    if (!model) return keywordOptionEmptyViewState(false);
    const grammar = model.grammar;
    const dimensions = model.dimensions || [];
    const locale = i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en';
    const targetsBySelection = new Map();
    for (const target of grammar?.targets || []) {
        const key = target.semanticSelectionId || target.spelling;
        const current = targetsBySelection.get(key);
        if (!current || target.spelling === model.currentKeyword || target.preferredForSelection === true) {
            targetsBySelection.set(key, target);
        }
    }
    const productTargets = grammar
        ? [...targetsBySelection.values()]
        : (model.choices || []).filter(choice => choice.kind === 'spelling').map(choice => ({
            spelling: choice.targetKeyword,
            writePermission: choice.enabled,
        }));
    const postChoices = model.choices.filter(choice => choice.kind === 'post-range');
    const hasAlternatives = productTargets.some(target => target.spelling !== model.currentKeyword) ||
        postChoices.length > 1;
    const hasFieldChanges = (model.fieldChanges || []).length > 0;
    const hasDynamicCardChanges = (model.dynamicCardChanges || []).length > 0;
    const hasInputFormChanges = String(model?.currentLayout?.profileId || '') !==
        String(model?.targetLayout?.profileId || '');
    const hasRecordChanges = (model.plan?.replacementRecords?.length ?? 0) !== (model.block?.records?.length ?? 0);
    const hasCommentChanges = (model.plan?.commentChanges || []).length > 0;
    const hasFormFields = (model.managerCards || []).some(card => (card.fields || []).length > 0);
    const hasEditableFields = (model.managerCards || []).some(card =>
        (card.fields || []).some(field => field.editable));
    let status = !hasAlternatives && !hasFieldChanges && !hasFormFields && !model.dynamicCards
        ? 'no-options' : 'configuring';
    let message = '';
    if (status === 'no-options') message = i18n.get('keywordOptionsNoAlternatives');
    if (model.stale) {
        status = 'stale';
        message = i18n.get(model.sourceAnchorInvalid ? 'keywordManagerSourceLocationChanged' : 'keywordManagerSourceChanged');
    } else if (dimensions.length > 0 && model.selectionState !== 'exact') {
        status = 'configuring';
        message = i18n.get('keywordOptionsChooseValid');
    } else if (model.plan?.status === 'blocked' && model.plan.reason === 'lspp-input-form-field-draft-invalid') {
        status = 'error';
        message = i18n.get('keywordManagerDraftLayoutUnavailable');
    } else if (model.plan?.status === 'blocked' &&
        ((hasAlternatives || hasFormFields) ||
            String(model.plan.reason || '').startsWith('lspp-input-form-source-layout-')) && !hasFieldChanges) {
        status = 'error';
        const ambiguousCandidates = model.inputFormResolution?.status === 'ambiguous'
            ? (model.inputFormResolution.candidateSummaries || []).join('; ') : '';
        message = ambiguousCandidates
            ? i18n.get('keywordOptionsLayoutAmbiguous', ambiguousCandidates)
            : model.plan.reason === 'lspp-selector-spelling-unverified'
                ? i18n.get('keywordOptionsContactTransitionUnverified')
                : ['unmodeled-source-text', 'source-record-coverage-unproven'].includes(model.plan.reason)
                ? i18n.get('keywordManagerRecordContentUnverified')
                : String(model.plan.reason || '').startsWith('lspp-input-form-source-layout-')
                ? i18n.get('keywordOptionsLayoutUnresolved')
                : ['native-file-write-unverified', 'native-read-window-write-unverified', 'conditional-comma-write-unverified'].includes(model.plan.reason)
                ? i18n.get('keywordManagerWriteLayoutUnverified')
                : i18n.get('keywordOptionsTargetUnavailable');
        console.warn(`[lsdyna] Keyword option target unavailable: ${String(model.plan.reason || 'unknown').replace(/^lspp-/, '')}`);
    } else if (model.plan?.status === 'ready' &&
        (model.targetKeyword !== model.currentKeyword || model.targetPostCount !== model.currentPostCount ||
            hasFieldChanges || hasDynamicCardChanges || hasInputFormChanges || hasRecordChanges || hasCommentChanges)) {
        status = 'ready';
    }
    const fieldDiagnostics = (model.managerCards || []).flatMap(card => card.fields)
        .map(field => field.diagnostic).filter(Boolean);
    const layoutDiagnostics = keywordManagerLayoutDiagnostics(model);
    if (layoutDiagnostics.length) message = layoutDiagnostics.map(item => item.message).join(' ') +
        (model.inputFormResolution?.status === 'ambiguous' ? ` ${(model.inputFormResolution.candidateSummaries || []).join('; ')}` : '');
    if (fieldDiagnostics.some(item => item.blocksApply)) {
        status = 'error';
        message = i18n.get('keywordManagerInvalidDraft');

    }
    if (!model.stale && model.inputFormSourceUnavailable) {
        status = 'error';
        message = i18n.get('keywordManagerFieldInfoLoadFailed');
    }
    const dimensionStates = dimensions.map(dimension => {
        const selected = model.selection?.[dimension.dimensionId] || [];
        return {
            dimensionId: dimension.dimensionId,
            label: dimension.labels?.[locale] || dimension.labels?.en || dimension.dimensionId,
            selectionMode: dimension.selectionMode,
            required: dimension.required,
            values: (dimension.values || []).map(value => {
                const valueId = String(value.valueId).toUpperCase();
                const next = { ...model.selection };
                if (dimension.selectionMode === 'single') {
                    next[dimension.dimensionId] = [valueId];
                } else {
                    const values = new Set(selected.map(item => String(item).toUpperCase()));
                    if (values.has(valueId)) values.delete(valueId); else values.add(valueId);
                    next[dimension.dimensionId] = dimension.values
                        .map(item => String(item.valueId).toUpperCase()).filter(item => values.has(item));
                }
                const evaluation = evaluateOptionGrammar(grammar, next, { currentSpelling: model.currentKeyword });
                return {
                    valueId,
                    label: value.labels?.[locale] || value.labels?.en || valueId,
                    selected: selected.map(item => String(item).toUpperCase()).includes(valueId),
                    enabled: evaluation.state !== 'invalid',
                };
            }),
        };
    });
    const plan = model.plan;
    const discarded = plan?.discardedFields?.length || 0;
    const structural = model.targetKeyword !== model.currentKeyword ||
        model.targetPostCount !== model.currentPostCount || hasDynamicCardChanges ||
        String(model?.currentLayout?.profileId || '') !== String(model?.targetLayout?.profileId || '');
    const reviewLevel = discarded > 0 ? 'destructive'
        : structural ? 'structural'
            : hasFieldChanges ? 'field' : 'none';
    const preview = status !== 'no-options' && plan && plan.status !== 'blocked' ? {
        targetKeyword: model.targetKeyword,
        changedFields: (model.fieldChanges || []).length,
        reviewLevel,
        migrated: plan.migratedFields?.length || 0,
        added: plan.emptyTargetFields?.length || 0,
        discarded,
        comments: (plan.commentChanges?.length || 0) + (plan.dynamicCardChanges?.length || 0),
        details: keywordOptionPlanDetails(model),
        ...(Array.isArray(model.sharedByteChanges) && model.sharedByteChanges.length > 0
            ? { sharedByteChanges: model.sharedByteChanges }
            : {}),
    } : null;
    return {
        revision: 0,
        status,
        locale,
        pinned: !!model.pinned,
        provisional: model.provisional === true,
        currentKeyword: model.currentKeyword,
        targetKeyword: model.targetKeyword,
        currentPostCount: model.currentPostCount,
        targetPostCount: model.targetPostCount,
        mode: status === 'no-options' ? 'none' : dimensions.length > 0 ? 'dimensions'
            : hasAlternatives ? 'search' : 'fields',
        dimensions: dimensionStates,
        targets: dimensions.length > 0 ? [] : productTargets.map(target => ({
            targetKeyword: target.spelling,
            selected: target.spelling === model.targetKeyword,
        })),
        postChoices: postChoices.map(choice => ({
            targetPostCount: choice.targetPostCount,
            label: choice.label,
            selected: choice.selected,
            enabled: choice.enabled,
            reason: choice.reason,
        })),
        manualConditions: model.manualConditions || [],
        branchSummary: model.branchSummary || null,
        controls: model.controls || [],
        formCandidates: (model?.inputFormResolution?.candidateRuleIds || []).map((ruleId, index) => ({
            ruleId,
            label: model?.inputFormResolution?.candidateSummaries?.[index] || `${locale === 'zh' ? '表单' : 'Form'} ${index + 1}`,
        })),
        selectedFormRuleId: typeof model?.selectedFormRuleId === 'string' ? model.selectedFormRuleId : null,
        instances: model.managerInstances || [],
        instanceContext: model.managerInstanceContext,
        directoryStatus: model.directoryStatus || 'ready',
        selectedInstanceId: model.selectedInstanceId || null,
        editLevel: (model.readonly === true || model.managerInstances?.find(i => i.selected)?.readonly === true)
            ? 'recovery'
            : (model.editLevel || 'view-only'),
        capabilities: model.capabilities || [],
        cards: model.managerCards || [],
        layoutDiagnostics,
        unresolvedRecords: model.unresolvedRecords || [],
        selectedFieldId: model.selectedFieldId || null,
        help: model.help || { status: 'none', fieldId: null },
        preview,
        hasDrafts: keywordManagerHasStaging(model),
        canApply: model.readonly !== true && model.stale !== true && status === 'ready' &&
            (model.targetKeyword !== model.currentKeyword ||
                model.targetPostCount !== model.currentPostCount ||
                (model.fieldChanges || []).length > 0 ||
                hasDynamicCardChanges || hasInputFormChanges || hasRecordChanges || hasCommentChanges),
        message,
        labels: keywordOptionProductLabels(),
    };
}
