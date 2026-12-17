const vscode = require('vscode');
const keywordSchema = require('../../core/keywordSchema');
const cardCellModel = require('../../core/edit/cardCellModel');
const { classifyKeywordLine } = require('../../core/parser/keywordLine');
const { keywordInputFormat } = require('../../core/parser/inputFormat');
const { classifyOpaqueCommentDirective } = require('../../core/parser/opaqueCommentRange');
const {
    loadKeywordOptionGrammarRuntime,
} = require('../../core/options/keywordOptionGrammarCatalog');
const {
    OPTION_SWITCH_MAX_BYTES,
    planOptionSwitch,
    planProvisionalOptionSwitch,
} = require('../../core/options/optionSwitchPlanner');
import type { KeywordManagerHost } from './keywordManager';
import type { createManagerRecords } from './keywordManagerRecords';
import type { createManagerRules } from './keywordManagerRules';

export function createManagerSwitch(
    host: KeywordManagerHost,
    recordsService: ReturnType<typeof createManagerRecords>,
    rulesService: ReturnType<typeof createManagerRules>,
) {
    const {
        documentUriIdentity, nativeParameterContextForDocument, documentGlobalInputFormat,
        legacyOptionRecord, lookupOperationalKeywordOptionGrammar,
    } = host;
    const {
        blockedKeywordOptionSwitchPlan, collectOptionSwitchBlock, keywordOptionTarget,
        keywordOptionLayoutCandidate, optionSwitchCardFromRecord, optionSwitchCommentAnalysis,
        optionSwitchCommentLine, keywordSpellingFromLine, contactThermalBinding,
    } = recordsService;
    const {
        keywordManagerCatalogAllowsWrite, keywordManagerCatalogNativeFormRules,
        keywordManagerCatalogNativeFormRule, keywordManagerCatalogSelectorRule,
        keywordManagerResolveCatalogSelectorState,
    } = rulesService;

    function buildKeywordOptionSwitchPlan(document, keywordLine, targetKeyword, targetPostCount = null, options: any = {}) {
        const provisional = options.provisional === true;
        const keywordText = String(document.lineAt(keywordLine).text || '');
        const currentKeyword = keywordSpellingFromLine(keywordText);
        const metadata: any = {
            documentVersion: document.version,
            uri: documentUriIdentity(document),
            keywordLine,
            sourceLockIdentity: loadKeywordOptionGrammarRuntime()?.datasetReleaseId || null,
        };
        if (!currentKeyword || classifyOpaqueCommentDirective(keywordText)) {
            return { plan: blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword, 'opaque-or-invalid-keyword', metadata) };
        }
        const inputFormat = keywordInputFormat(keywordText, documentGlobalInputFormat(document));
        const block = collectOptionSwitchBlock(document, keywordLine, options);
        const currentGrammar = lookupOperationalKeywordOptionGrammar(currentKeyword);
        const targetGrammar = lookupOperationalKeywordOptionGrammar(targetKeyword);
        const currentTarget = keywordOptionTarget(currentGrammar, currentKeyword);
        const target = keywordOptionTarget(targetGrammar, targetKeyword);
        if (!currentGrammar || !targetGrammar || currentGrammar.grammarId !== targetGrammar.grammarId ||
            !currentTarget || !target) {
            const nativeForm = currentKeyword === String(targetKeyword || '').toUpperCase() && block.status === 'ready'
                ? keywordManagerCatalogNativeFormRule(currentKeyword) : null;
            const nativeCards = (nativeForm?.cards || []).map(card => (card.fields || []).map(field => ({
                n: /^(?:-|\s*)$/.test(String(field.name || '')) ? 'UNUSED' : field.name,
                t: field.type, displayType: field.displayType,
                p: field.position,
                w: field.width,
            })));
            if (inputFormat === 'standard' && nativeCards.length > 0 && nativeCards.length === block.records.length &&
                nativeCards.every(card => cardCellModel.isSafeCardGeometry(card))) {
                const canonical = String(currentKeyword).replace(/^\*/, '').toUpperCase();
                const layout = {
                    profileId: `lspp-v4-fixed-layout:${canonical}`,
                    keyword: currentKeyword,
                    inputFormat: 'standard-fixed',
                    sourceIdentity: {
                        canonicalKeyword: canonical,
                        fieldSchema: 'lspp-input-form-v4',
                        datasetSha256: nativeForm.catalogSource?.datasetSha256,
                    },
                    records: nativeCards.map((card, index) => {
                        const record: any = legacyOptionRecord(card, `lspp-v4:${canonical}:${index}`);
                        record.lsppCardIndex = Number(nativeForm.cards[index].cardIndex);
                        return record;
                    }),
                };
                metadata.sourceLockIdentity = [metadata.sourceLockIdentity, layout.profileId,
                    nativeForm.catalogSource?.datasetSha256 || ''].join(':');
                const plan = planOptionSwitch({
                    currentKeyword,
                    targetKeyword: currentKeyword,
                    currentLayout: layout,
                    targetLayout: layout,
                    records: block.records,
                    documentVersion: document.version,
                    uri: metadata.uri,
                    keywordLine,
                    sourceLockIdentity: metadata.sourceLockIdentity,
                    inputFormat: 'standard',
                    maxBytes: OPTION_SWITCH_MAX_BYTES,
                });
                return {
                    block, currentPostCount: 0, targetPostCount: 0,
                    currentLayout: layout, targetLayout: layout, plan,
                    trailingCommentInsertIndex: block.records.length,
                };
            }
            return { block, plan: blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword, 'official-field-migration-binding-unavailable', metadata) };
        }
        const preserveBlock = (fallbackReason, extra: any = {}) => {
            const readableBlock = block.status === 'ready' ? block : {
                status: 'ready', blockEnd: keywordLine + 1, records: [], trailingComments: [],
            };
            metadata.applicationMode = 'keyword-only-preserve-block';
            metadata.sourceLockIdentity = [metadata.sourceLockIdentity, currentGrammar.grammarId,
                'keyword-only-preserve-block'].join(':');
            const emptyCurrentLayout = { profileId: `keyword-only:${currentKeyword}`, keyword: currentKeyword, records: [] };
            const emptyTargetLayout = { profileId: `keyword-only:${targetKeyword}`, keyword: targetKeyword, records: [] };
            const plan = planOptionSwitch({
                currentKeyword,
                targetKeyword,
                currentLayout: emptyCurrentLayout,
                targetLayout: emptyTargetLayout,
                records: readableBlock.records,
                documentVersion: document.version,
                uri: metadata.uri,
                keywordLine,
                sourceLockIdentity: metadata.sourceLockIdentity,
                inputFormat,
                maxBytes: OPTION_SWITCH_MAX_BYTES,
                applicationMode: 'keyword-only-preserve-block',
            });
            plan.fallbackReason = fallbackReason;
            return {
                block: readableBlock, currentGrammar, targetGrammar, currentTarget, target,
                currentPostCount: 0, targetPostCount: 0,
                currentLayout: emptyCurrentLayout, targetLayout: emptyTargetLayout, plan,
                trailingCommentInsertIndex: readableBlock.records.length,
                ...extra,
            };
        };
        if (block.status !== 'ready') return preserveBlock(block.reason);
        if (inputFormat !== 'standard') return preserveBlock('non-standard-input');
        if (provisional && (/[+%\-]$/.test(keywordText.trim().split(/[\s,]/)[0] || '') ||
            block.records.some(record => String(record.text || '').includes(',')))) {
            return preserveBlock('marked-or-comma-input', { provisional: true });
        }
        if (provisional) {
            const currentCandidates = (currentTarget.layouts || []).filter(candidate =>
                candidate?.layout && Array.isArray(candidate.layout.records));
            const matchingCurrent = currentCandidates.filter(candidate =>
                candidate.layout.records.length === block.records.length);
            const currentCandidate = matchingCurrent.length === 1
                ? matchingCurrent[0]
                : currentCandidates.length === 1 ? currentCandidates[0] : null;
            const currentLayout = currentCandidate?.layout || {
                profileId: `provisional:${currentKeyword}`,
                keyword: currentKeyword,
                records: [],
            };
            const currentPostCount = Number.isInteger(currentCandidate?.postCount)
                ? currentCandidate.postCount
                : 0;
            const selectedPostCount = Number.isInteger(targetPostCount) ? targetPostCount : currentPostCount;
            const targetCandidates = (target.layouts || []).filter(candidate =>
                candidate?.layout && Array.isArray(candidate.layout.records));
            const matchingTarget = targetCandidates.filter(candidate => candidate.postCount === selectedPostCount);
            const targetCandidate = matchingTarget.length === 1
                ? matchingTarget[0]
                : targetCandidates.length === 1 ? targetCandidates[0] : null;
            const targetLayout = targetCandidate?.layout || {
                profileId: `provisional:${targetKeyword}`,
                keyword: targetKeyword,
                records: [],
            };
            metadata.sourceLockIdentity = [metadata.sourceLockIdentity, 'provisional-v1',
                currentLayout.profileId, targetLayout.profileId].join(':');
            const plan = planProvisionalOptionSwitch({
                currentKeyword,
                targetKeyword,
                currentLayout,
                targetLayout,
                records: block.records,
                documentVersion: document.version,
                uri: metadata.uri,
                keywordLine,
                sourceLockIdentity: metadata.sourceLockIdentity,
                inputFormat: 'standard',
                maxBytes: OPTION_SWITCH_MAX_BYTES,
            });
            if (plan.status === 'blocked') return preserveBlock(plan.reason, { provisional: true });
            const sourceRecordIds = new Set(currentLayout.records.map(record => record.recordMigrationId));
            const retainedTargetIndexes = targetLayout.records
                .map((record, index) => sourceRecordIds.has(record.recordMigrationId) ? index : -1)
                .filter(index => index >= 0);
            return {
                block, currentGrammar, targetGrammar, currentTarget, target,
                currentPostCount, targetPostCount: selectedPostCount,
                currentLayout, targetLayout, plan,
                trailingCommentInsertIndex: retainedTargetIndexes.length
                    ? Math.max(...retainedTargetIndexes) + 1
                    : block.records.length,
                provisional: true,
            };
        }
        if (currentTarget.applicationMode === 'keyword-only-preserve-block' ||
            target.applicationMode === 'keyword-only-preserve-block') {
            return preserveBlock('layout-unavailable');
        }
        const currentLayouts = currentTarget.layouts || [];
        const inferredLayouts = currentLayouts.filter(candidate =>
            candidate.layout?.records?.length === block.records.length);
        const currentPostCount = inferredLayouts.length === 1 ? inferredLayouts[0].postCount : null;
        if (!Number.isInteger(currentPostCount)) {
            return { block, plan: blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword,
                'record-count-unresolved', metadata) };
        }
        const selectedPostCount = Number.isInteger(targetPostCount) ? targetPostCount : currentPostCount;
        const currentCandidate = keywordOptionLayoutCandidate(currentGrammar, currentKeyword, currentPostCount);
        const targetCandidate = keywordOptionLayoutCandidate(targetGrammar, targetKeyword, selectedPostCount);
        const currentLayout = currentCandidate?.layout;
        const targetLayout = targetCandidate?.layout;
        if (!currentLayout || !targetLayout) {
            return { block, currentPostCount,
                plan: blockedKeywordOptionSwitchPlan(currentKeyword, targetKeyword,
                    'official-layout-unverified', metadata) };
        }
        const currentCanonical = String(currentLayout.sourceIdentity?.canonicalKeyword ||
            currentLayout.sourceIdentity?.canonicalSectionId || '').toUpperCase();
        const targetCanonical = String(targetLayout.sourceIdentity?.canonicalKeyword ||
            targetLayout.sourceIdentity?.canonicalSectionId || '').toUpperCase();
        if (!currentCanonical || !targetCanonical || currentCanonical !== targetCanonical) {
            return preserveBlock('layout-identity-mismatch', { currentPostCount, currentLayout, targetLayout });
        }
        metadata.sourceLockIdentity = [metadata.sourceLockIdentity, currentGrammar.grammarId,
            currentLayout.profileId, targetLayout.profileId].join(':');
        const plan = planOptionSwitch({
            currentKeyword,
            targetKeyword,
            currentLayout,
            targetLayout,
            records: block.records,
            documentVersion: document.version,
            uri: metadata.uri,
            keywordLine,
            sourceLockIdentity: metadata.sourceLockIdentity,
            inputFormat: 'standard',
            maxBytes: OPTION_SWITCH_MAX_BYTES,
            analyzeComment: optionSwitchCommentAnalysis,
            generateComment: optionSwitchCommentLine,
            bindings: targetCandidate.bindings || [],
        });
        if (plan.status === 'blocked') return { block, currentPostCount, currentLayout, targetLayout, plan };
        const sourceRecordIds = new Set(currentLayout.records.map(record => record.recordMigrationId));
        const retainedTargetIndexes = targetLayout.records
            .map((record, index) => sourceRecordIds.has(record.recordMigrationId) ? index : -1)
            .filter(index => index >= 0);
        const trailingCommentInsertIndex = retainedTargetIndexes.length
            ? Math.max(...retainedTargetIndexes) + 1
            : 0;
        return {
            block, currentGrammar, targetGrammar, currentTarget, target, currentPostCount,
            targetPostCount: selectedPostCount, currentLayout, targetLayout, plan,
            trailingCommentInsertIndex,
        };
    }

    function buildKeywordManagerCatalogPlan(document, keywordLine, targetKeyword, options: any = {}) {
        const currentKeyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
        const block = collectOptionSwitchBlock(document, keywordLine, options);
        const nativeForms = keywordManagerCatalogNativeFormRules(currentKeyword);
        const nativeForm = keywordManagerCatalogNativeFormRule(currentKeyword);
        const metadata: any = {
            documentVersion: document.version,
            uri: documentUriIdentity(document),
            keywordLine,
            sourceLockIdentity: nativeForms[0]?.catalogSource?.datasetSha256 || null,
        };
        if (nativeForms.length === 0 || block.status !== 'ready') {
            return { block, plan: blockedKeywordOptionSwitchPlan(
                currentKeyword, targetKeyword, nativeForms.length ? block.reason : 'lspp-input-form-catalog-unavailable', metadata,
            ) };
        }
        const canonical = String(currentKeyword).replace(/^\*/, '').toUpperCase();
        const records = (nativeForm?.cards || []).map(card => {
            const record: any = legacyOptionRecord((card.fields || []).map(field => ({
                n: /^(?:-|\s*)$/.test(String(field.name || '')) ? 'UNUSED' : field.name,
                t: field.type, displayType: field.displayType,
                p: field.position,
                w: field.width,
            })), `lspp-input:${canonical}:card:${card.cardIndex}`, true);
            record.lsppCardIndex = Number(card.cardIndex);
            return record;
        });
        const layout = {
            profileId: `lspp-input-form:${canonical}:catalog-base`,
            keyword: currentKeyword,
            inputFormat: 'standard-fixed',
            sourceIdentity: {
                canonicalKeyword: canonical,
                fieldSchema: 'lspp-native-input-form',
                datasetSha256: nativeForms[0]?.catalogSource?.datasetSha256,
            },
            records,
        };
        const plan = planOptionSwitch({
            currentKeyword,
            targetKeyword,
            currentLayout: layout,
            targetLayout: layout,
            records: block.records,
            documentVersion: document.version,
            uri: metadata.uri,
            keywordLine,
            sourceLockIdentity: metadata.sourceLockIdentity,
            inputFormat: keywordInputFormat(
                String(document.lineAt(keywordLine).text || ''), documentGlobalInputFormat(document),
            ),
            maxBytes: OPTION_SWITCH_MAX_BYTES,
            analyzeComment: optionSwitchCommentAnalysis,
            generateComment: optionSwitchCommentLine,
        });
        plan.provisional = options.provisional === true;
        return {
            block, currentPostCount: 0, targetPostCount: 0,
            currentLayout: layout, targetLayout: layout, plan,
            trailingCommentInsertIndex: block.records.length,
        };
    }

    function keywordLineWithTargetSpelling(originalLine, targetKeyword) {
        const line = String(originalLine || '');
        const { rawKeyword: originalToken, indent } = classifyKeywordLine(line);
        if (!originalToken) return String(targetKeyword || '');
        const formatMarker = /[+%\-]$/.test(originalToken) ? originalToken.slice(-1) : '';
        return `${line.slice(0, indent)}${targetKeyword}${formatMarker}${line.slice(indent + originalToken.length)}`;
    }

    function optionSwitchReplacement(document, model, result) {
        if (result.plan.applicationMode === 'keyword-only-preserve-block') {
            const line = String(document.lineAt(model.keywordLine).text || '');
            const { rawKeyword, indent } = classifyKeywordLine(line);
            if (!rawKeyword) throw new Error('keyword-token-unavailable');
            const marker = /[+%\-]$/.test(rawKeyword) ? rawKeyword.slice(-1) : '';
            return {
                range: new vscode.Range(model.keywordLine, indent,
                    model.keywordLine, indent + rawKeyword.length),
                text: `${result.plan.targetKeyword}${marker}`,
            };
        }
        const eol = document.eol === 2 ? '\r\n' : '\n';
        const keywordText = keywordLineWithTargetSpelling(
            document.lineAt(model.keywordLine).text,
            result.plan.targetKeyword,
        );
        const lines = [keywordText];
        const records = result.plan.replacementRecords || [];
        const trailingAt = !result.plan.trailingComments?.length && Number.isInteger(result.trailingCommentInsertIndex)
            ? result.trailingCommentInsertIndex
            : records.length;
        for (let index = 0; index < records.length; index++) {
            if (index === trailingAt) lines.push(...(result.block?.trailingComments || []));
            const record = records[index];
            lines.push(...(record.comments || []), record.text);
        }
        for (const record of result.preservedTrailingRecords || []) lines.push(...(record.comments || []), record.text);
        lines.push(...(result.plan.trailingComments || []));
        if (trailingAt >= records.length) lines.push(...(result.block?.trailingComments || []));
        const blockEnd = result.block.blockEnd;
        const beforeNextKeyword = blockEnd < document.lineCount;
        const range = beforeNextKeyword
            ? new vscode.Range(model.keywordLine, 0, blockEnd, 0)
            : new vscode.Range(
                model.keywordLine,
                0,
                document.lineCount - 1,
                document.lineAt(document.lineCount - 1).text.length,
            );
        return { range, text: lines.join(eol) + (beforeNextKeyword ? eol : '') };
    }

    function keywordManagerReplacementMatchesTarget(document, model, result, replacement) {
        if (result.inputFormProjection?.branchEvidence !== 'selector') return true;
        const lines = replacement.text.replace(/\r?\n$/, '').split(/\r?\n/);
        const keyword = keywordSpellingFromLine(lines[0]);
        if (keyword !== result.plan.targetKeyword) return false;
        if (contactThermalBinding(keyword) && (!keywordManagerCatalogAllowsWrite(keyword) || !keywordSchema.lookupKeywordSchema(keyword))) return false;
        const virtual = { ...document, lineCount: lines.length + 1,
            lineAt: index => ({ text: index < lines.length ? lines[index] : '*END' }) };
        const block = collectOptionSwitchBlock(virtual, 0, { blockIndex: null });
        if (block.status !== 'ready' || block.records.length !== result.targetLayout.records.length +
            (result.preservedTrailingRecords?.length || 0)) return false;
        const expectedRecords = [...result.plan.replacementRecords, ...(result.preservedTrailingRecords || [])];
        if (block.records.some((record, index) => record.text !== expectedRecords[index]?.text)) return false;
        const expectedComments = [...expectedRecords.flatMap(record => record.comments || []),
            ...(result.plan.trailingComments || []), ...(result.block.trailingComments || [])];
        if (JSON.stringify(lines.slice(1).filter(line => line.trimStart().startsWith('$'))) !==
            JSON.stringify(expectedComments)) return false;
        block.records = block.records.slice(0, result.targetLayout.records.length);
        let physical = model.keywordLine + 1;
        Object.assign(block, {parameterContext:nativeParameterContextForDocument(document),
            recordLines:block.records.map(r=>{physical += (r.comments || []).length; return physical++;})});
        const resolved = keywordManagerResolveCatalogSelectorState(keywordManagerCatalogSelectorRule(keyword), keyword,
            { ...block, inputFormat: keywordInputFormat(lines[0], documentGlobalInputFormat(document)) });
        return !!resolved && Object.entries(model.resolvedTargetState || {}).every(([id, value]) =>
            String(resolved.selections[id] || '') === String(value || '')) &&
            JSON.stringify(resolved.layout.records.map(optionSwitchCardFromRecord)) ===
            JSON.stringify(result.targetLayout.records.map(optionSwitchCardFromRecord));
    }

    return {
        buildKeywordOptionSwitchPlan, buildKeywordManagerCatalogPlan, keywordLineWithTargetSpelling,
        optionSwitchReplacement, keywordManagerReplacementMatchesTarget,
    };
}
