import { matchesFieldLocation } from '../presentation/fieldLocation';
import {
    findEnclosingKeywordLine, getCardInfoForLine, keywordUsesNonStandardInputFormat,
} from '../hover/fieldContext';
import {
    isActiveLsdynaSemanticLocation,
} from '../presentation/documentPresentation';
import {
    documentUriIdentity, nativeParameterContextForDocument,
} from './parameterContext';
import {
    getActiveUri,
} from '../presentation/documentLinks';
import { isLsdynaUri, normalizeFileIndexKey, workspaceState } from '../workspace';
import { buildLiveRegistryReferenceFileIndex, lookupNormalizedFileIndex, overlayDirtyRegistryReferenceFiles } from '../project/liveReferenceFiles';
import { entityReferenceQueryService } from '../project/projectCache';
import {
    createReferenceReadGuard, getReferenceIndexForDocument,
} from '../hover/referenceHover';
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const cardCellModel = require('../../../core/edit/cardCellModel');
const { getCatalogFieldReferenceInfo } = require('../../../core/references/registryReferenceScanner');
const { getActionableFieldReferenceInfo, parseFieldReferenceValue } = require('../../../core/references/fieldReferenceClassifier');
const vscode = require('vscode');
const { LARGE_FILE_VIEW_TYPE } = require('../../LargeFileViewerProvider');
const fs = require('fs');
const { LARGE_FILE_THRESHOLD_BYTES } = require('../../../core/scanner/largeFileWindowReader');
const { mergeOnDemandDefinitions, queryOnDemandDefinitionAtPosition, runtimeDefinitionKeywords } = require('../../../core/references/onDemandDefinitionScanner');
const {
    buildReferenceNavigation,
} = require('../../../core/references/referenceNavigation');
const { buildProjectReferenceIndex, analyzeReference } = require('../../../core/references/projectReferenceIndex');
const { getDefinitionRegistryCatalog } = require('../../../core/references/definitionRegistry');
const { definitionAtPosition, definitionLocations, queryFromReferenceSource } = require('../../../core/references/registryReferenceNetwork');
const { familyDefinitionKeywords } = require('../../../core/references/familyDefinitionScannerCatalog');
import {
    findOpenDocumentByPath,
    scanReferenceBlockLines,
    resolveOnDemandFieldDefinitions,
} from './onDemandReferences';

function shouldResolveParameterDefinitionAtPosition(document, position) {
    if (!document || !position || !Number.isInteger(position.line) ||
        position.line < 0 || position.line >= document.lineCount) return false;
    const text = String(document.lineAt(position.line).text || '');
    const ampersandPattern = /-?&[A-Za-z_][A-Za-z0-9_]{0,8}/g;
    let match;
    while ((match = ampersandPattern.exec(text)) !== null) {
        if (position.character >= match.index &&
            position.character < match.index + match[0].length) return true;
    }

    const bareNamePattern = /[A-Za-z_][A-Za-z0-9_]{0,8}/g;
    let bareMatch = null;
    while ((match = bareNamePattern.exec(text)) !== null) {
        if (position.character >= match.index &&
            position.character < match.index + match[0].length) {
            bareMatch = match;
            break;
        }
    }
    if (!bareMatch) return false;

    const keywordLine = findEnclosingKeywordLine(document, position.line);
    if (keywordLine === null) return false;
    const keyword = classifyKeywordLine(document.lineAt(keywordLine).text);
    return keyword.isKeyword && keyword.normalizedKeyword.startsWith('*PARAMETER');
}

function fieldReferenceAuthorityScope(referenceInfo, semanticScope = 'prefer-registry') {
    if (referenceInfo?.source === "keyword-catalog") return "keyword-catalog";
    if (semanticScope === "keyword-catalog") {
        return referenceInfo?.source === "keyword-catalog" ? "keyword-catalog" : null;
    }
    const registryAvailable = !!referenceInfo?.definitionRegistry;
    if (semanticScope === 'registry-approved') return registryAvailable ? 'definition-registry' : null;
    if (semanticScope === 'manual-runtime') return 'manual-runtime';
    if (semanticScope !== 'prefer-registry') return null;
    return registryAvailable ? 'definition-registry' : 'manual-runtime';
}

function fieldReferenceAtPosition(document, position, options: any = {}) {
    if (!document || !position || !Number.isInteger(position.line) ||
        position.line < 0 || position.line >= document.lineCount) return null;
    const prepared = matchesFieldLocation(options.location, document, position.line);
    if (!prepared && !isActiveLsdynaSemanticLocation(document, position)) return null;
    const text = String(document.lineAt(position.line).text || '');
    const trimmed = text.trimStart();
    if (trimmed.startsWith('*') || trimmed.startsWith('$') || text.includes(',')) return null;

    const keywordLine = prepared ? options.location.keywordLine : findEnclosingKeywordLine(document, position.line);
    if (keywordLine === null) return null;
    const keywordText = String(document.lineAt(keywordLine).text || '');
    if (keywordUsesNonStandardInputFormat(document, keywordText)) {
        return null;
    }

    const cardInfo = prepared ? options.cardInfo : getCardInfoForLine(document, position.line);
    if (!cardInfo || cardInfo.isTextCard || !Array.isArray(cardInfo.card) ||
        !cardCellModel.isSafeCardGeometry(cardInfo.card)) return null;
    const fieldIndexes = [
        cardCellModel.fieldIndexAt(text, cardInfo.card, position.character),
        cardCellModel.fieldIndexForTabNav(text, cardInfo.card, position.character),
    ].filter((fieldIndex, index, values) => fieldIndex >= 0 && values.indexOf(fieldIndex) === index);
    for (const fieldIndex of fieldIndexes) {
        const field = cardInfo.card[fieldIndex];
        if (!field || text.length < field.p) continue;

        let referenceInfo;
        try {
            const resolveReferenceInfo = options.semanticScope === "keyword-catalog" ||
                (field.nativeIdentity && !field.nativeStaticBinding)
                ? getCatalogFieldReferenceInfo
                : getActionableFieldReferenceInfo;
            referenceInfo = resolveReferenceInfo({
                keyword: cardInfo.keywordName,
                cardIndex: cardInfo.cardIndex,
                field,
            });
        } catch (_error) {
            continue;
        }
        if (!referenceInfo) continue;
        if (referenceInfo.source === "keyword-catalog") {
            const sibling = referenceInfo.definitionRegistry?.operationalProjection?.siblingTargetBinding;
            if (field.nativeIdentity && sibling) {
                const controller = cardInfo.card.find(candidate => candidate.nativeIdentity?.fieldRecordId === sibling.nativeFieldAddress);
                if (!controller) continue;
                referenceInfo = { ...referenceInfo, definitionRegistry: { ...referenceInfo.definitionRegistry,
                    operationalProjection: { ...referenceInfo.definitionRegistry.operationalProjection,
                        siblingTargetBinding: { ...sibling, formats: { ...sibling.formats,
                            standard: { mode: 'fixed', position: controller.p, width: controller.w } } } } } };
            }
            const siblingState = require('../../../core/references/registryReferenceScanner')
                .resolveSiblingTargetBinding(referenceInfo, text, 'standard', undefined,
                    field.nativeIdentity?.cardIndex ?? cardInfo.cardIndex, nativeParameterContextForDocument(document), position.line);
            if (siblingState.state === 'indeterminate') continue;
            referenceInfo = siblingState.info;
        }
        const authorityScope = fieldReferenceAuthorityScope(
            referenceInfo,
            options.semanticScope || 'prefer-registry',
        );
        if (!authorityScope) continue;
        const rawValue = text.slice(field.p, field.p + field.w);
        const referenceValue = parseFieldReferenceValue(rawValue, referenceInfo);
        if (!referenceValue) continue;
        return {
            cardInfo,
            field,
            rawValue,
            referenceInfo,
            referenceValue,
            authorityScope,
            sourceRange: {
                line: position.line,
                startCharacter: field.p,
                endCharacter: field.p + field.w,
            },
        };
    }
    return null;
}

function activeUnsynchronizedLargeFileUri() {
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    if (activeTab?.input?.viewType === LARGE_FILE_VIEW_TYPE) return null;
    const uri = getActiveUri();
    if (!uri || uri.scheme !== 'file' || !isLsdynaUri(uri)) return null;
    if (vscode.window.activeTextEditor &&
        documentUriIdentity(vscode.window.activeTextEditor.document) === documentUriIdentity({ uri })) {
        return null;
    }
    try {
        return fs.statSync(uri.fsPath).size >= LARGE_FILE_THRESHOLD_BYTES ? uri : null;
    } catch {
        return null;
    }
}

function activeLargeFileViewerUri() {
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    if (activeTab?.input?.viewType !== LARGE_FILE_VIEW_TYPE) return null;
    return activeTab.input.uri || activeTab.input.resource || null;
}

async function resolveFieldReferenceNavigation(
    document,
    position,
    cancellationToken = null,
    options: any = {},
) {
    const isCurrent = createReferenceReadGuard(document, cancellationToken);
    if (!isCurrent()) return null;
    const source = fieldReferenceAtPosition(document, position, options);
    if (!source || !isCurrent()) return null;
    const referenceIndexState = await getReferenceIndexForDocument(document, cancellationToken);
    if (referenceIndexState?.unavailable) return null;
    if (!referenceIndexState || !isCurrent()) return null;
    if (referenceIndexState.remote) {
        const response = await workspaceState.referenceQueryClient.sourceAnalysis({ rootFile: referenceIndexState.rootFile,
            scope: referenceIndexState.projectScoped ? 'project' : 'single-file', filePath: document.uri.fsPath,
            line: position.line, character: position.character, documentVersion: document.version,
            mode: 'navigation', source, allowFamilyCandidate: options.allowFamilyCandidate === true }, cancellationToken);
        if (!isCurrent() || response.status === 'stale') return null;
        const analysis = response.analysis || { state: 'uncertain', definitions: [],
            reasons: response.reasons || ['project-scan-unavailable'] };
        if (referenceIndexState.projectContextAmbiguous) {
            analysis.state = 'uncertain'; analysis.reasons = [...new Set([...analysis.reasons, 'project-root-ambiguous'])];
        }
        return { ...buildReferenceNavigation(analysis), analysis, source, referenceIndexState,
            authorityScope: source.authorityScope, unifiedQuery: response.queryState };
    }
    let analysis = analyzeReference(
        referenceIndexState.referenceIndex,
        source.referenceValue,
        source.referenceValue.targetKinds || source.referenceInfo.targetKinds,
        {
            projectScoped: !!referenceIndexState.projectScoped,
            documentPath: document.uri.fsPath,
            lineIndex: position.line,
            targetDefinitions: source.referenceValue.targetDefinitions ||
                source.referenceInfo.targetDefinitions,
        }
    );
    const needsOnDemandLookup = analysis.reasons?.some(reason => [
        'target-kind-on-demand', 'target-definition-on-demand',
        'target-kind-unindexed', 'target-definition-unindexed',
    ].includes(reason));
    const targetKinds = source.referenceValue.targetKinds || source.referenceInfo.targetKinds || [];
    const targetDefinitions = new Set((source.referenceValue.targetDefinitions ||
        source.referenceInfo.targetDefinitions || []).map(normalizeReferenceTargetKeyword));
    const hasOnDemandDescriptor = needsOnDemandLookup && Object.values(runtimeDefinitionKeywords({
        allowCandidate: options.allowFamilyCandidate === true,
    }).onDemand || {}).some((descriptor: any) =>
        targetKinds.includes(descriptor.targetKind) || targetDefinitions.has(normalizeReferenceTargetKeyword(
            descriptor.target || descriptor.targetToken || descriptor.keyword)));
    if (hasOnDemandDescriptor) {
        const lookup = await resolveOnDemandFieldDefinitions(
            document,
            source,
            analysis,
            referenceIndexState,
            cancellationToken,
            options,
        );
        if ((lookup && lookup.state === 'cancelled') || !isCurrent()) {
            return null;
        }
        if (lookup) {
            analysis = mergeOnDemandDefinitions(analysis, lookup, referenceIndexState.referenceIndex);
            if (source.referenceValue.isSignedSwitch &&
                (lookup.definitions || []).some(definition =>
                    Number.isSafeInteger(definition.idfoffOffset) &&
                    definition.idfoffOffset !== 0
                )) {
                analysis = {
                    ...analysis,
                    state: 'uncertain',
                    reasons: [...new Set([
                        ...(analysis.reasons || []),
                        'signed-switch-transform-unverified',
                    ])],
                };
            }
        }
    }
    const unifiedQuery = entityReferenceQueryService.queryFromSource(
        referenceIndexState.referenceIndex,
        source,
        {
            rootFile: referenceIndexState.rootFile,
            documentPath: document.uri.fsPath,
            lineIndex: position.line,
            documentVersion: document.version,
        },
    );
    return {
        ...buildReferenceNavigation(analysis),
        analysis,
        referenceIndexState,
        source,
        authorityScope: source.authorityScope,
        queryIdentity: unifiedQuery.queryIdentity,
        unifiedQuery,
    };
}

function normalizeReferenceTargetKeyword(value) {
    return String(value || '').trim().replace(/^\*/, '').toUpperCase().split(/[\s,$]/)[0]
        .replace(/[+%\-]$/, '');
}

async function buildSingleDocumentRegistryReferenceIndexState(
    document,
    referenceIndexState,
    cancellationToken = null,
) {
    if (referenceIndexState?.mainDeckContextState === 'ambiguous') {
        return { state: 'incomplete', reasons: ['project-root-ambiguous'] };
    }
    const existing = lookupNormalizedFileIndex(
        referenceIndexState?.snapshot?.fileIndexes,
        document.uri.fsPath,
    );
    const live = await buildLiveRegistryReferenceFileIndex(
        document,
        existing,
        cancellationToken,
        { allowIncludeControlBlocks: true },
    );
    if (!live) return { state: 'cancelled', reasons: ['cancelled'] };
    if (live.incompleteReason) {
        return { state: 'incomplete', reasons: [live.incompleteReason] };
    }
    const snapshot = {
        rootFile: document.uri.fsPath,
        files: [document.uri.fsPath],
        graph: { includeOccurrences: [] },
        fileIndexes: new Map([[document.uri.fsPath, live]]),
    };
    return {
        state: 'ready',
        referenceIndexState: {
            ...referenceIndexState,
            snapshot,
            referenceIndex: buildProjectReferenceIndex(snapshot),
            rootFile: document.uri.fsPath,
            projectScoped: false,
            singleDocumentScoped: true,
            liveReferenceOverlay: true,
        },
    };
}

function mergePhysicalReferenceLocations(...groups) {
    const seen = new Set();
    const result = [];
    for (const location of groups.flat()) {
        if (!location?.filePath || !Number.isInteger(location.line) ||
            !Number.isInteger(location.startCharacter) || !Number.isInteger(location.endCharacter)) continue;
        const key = [
            normalizeFileIndexKey(location.filePath),
            location.line,
            location.startCharacter,
            location.endCharacter,
        ].join(':');
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(location);
    }
    return result.sort((left, right) =>
        normalizeFileIndexKey(left.filePath).localeCompare(normalizeFileIndexKey(right.filePath)) ||
        left.line - right.line || left.startCharacter - right.startCharacter
    );
}

async function resolveRegistryReferenceNetwork(
    document,
    position,
    context: any = {},
    cancellationToken = null,
    options: any = {},
) {
    const isCurrent = createReferenceReadGuard(document, cancellationToken);
    if (!isCurrent() ||
        !isActiveLsdynaSemanticLocation(document, position)) return null;
    const keywordLine = findEnclosingKeywordLine(document, position.line);
    if (keywordLine !== null && require('../../../core/semantics/nativeFieldResolution').nativeFieldDisplayOnly(
        classifyKeywordLine(document.lineAt(keywordLine).text).normalizedKeyword.replace(/^\*/, ''),
    )) return { state: 'disabled', locations: [], reasons: ['native-reference-binding-unverified'] };
    const registry = getDefinitionRegistryCatalog();
    if (!options.allowWhenPermissionDisabled && !registry.permission('referenceProviderPermission')) {
        return { state: 'disabled', locations: [], reasons: ['reference-provider-not-authorized'] };
    }
    let referenceIndexState = await getReferenceIndexForDocument(document, cancellationToken);
    if (!referenceIndexState || !isCurrent()) return null;
    if (referenceIndexState.unavailable) return { state: 'incomplete', locations: [], reasons: referenceIndexState.incompleteReasons };
    if (referenceIndexState.remote) {
        if (referenceIndexState.projectContextAmbiguous) return { state: 'incomplete', locations: [], reasons: ['project-root-ambiguous'] };
        const source = fieldReferenceAtPosition(document, position, { semanticScope: 'registry-approved' });
        const response = await workspaceState.referenceQueryClient.sourceAnalysis({ rootFile: referenceIndexState.rootFile,
            scope: referenceIndexState.projectScoped ? 'project' : 'single-file', filePath: document.uri.fsPath,
            line: position.line, character: position.character, documentVersion: document.version, mode: 'network', source }, cancellationToken);
        if (!isCurrent() || response.status === 'stale') return null;
        const query = response.queryState?.query;
        if (response.queryState?.state !== 'ready' || !query) return { state: response.queryState?.state === 'none' ? 'none' : 'incomplete',
            locations: [], reasons: response.queryState?.reasons || response.reasons || ['project-scan-unavailable'] };
        const locations = [], reasons = new Set<string>();
        for (const targetKind of query.targetKinds) {
            const result = await workspaceState.referenceQueryClient.queryEntityProgressive({ rootFile: referenceIndexState.rootFile,
                scope: referenceIndexState.projectScoped ? 'project' : 'single-file', id: query.id, targetKind,
                targetDefinitions: query.targetDefinitions }, null, cancellationToken);
            try {
                if (!isCurrent() || result.status !== 'ready') return null;
                for (const reason of result.result.reasons || []) reasons.add(reason);
                if (result.state !== 'complete') reasons.add('on-demand-reference-scan-incomplete');
                if (Object.keys(result.result.page.next || {}).length) reasons.add('source-result-page-limit');
                locations.push(...result.result.locations.filter(row => context.includeDeclaration || row.role === 'reference'));
            } finally { result.result?.release?.(); }
        }
        const unique = mergePhysicalReferenceLocations(locations);
        const page = require('../../../shared/indexPages').boundedIndexPage(unique, { state: 'partial', reasons: [...reasons] });
        if (page.length !== unique.length) reasons.add('source-result-page-limit');
        return { state: reasons.size ? 'partial' : 'complete', locations: page, reasons: [...reasons], queryState: response.queryState };
    }
    if (!referenceIndexState.projectScoped) {
        const local = await buildSingleDocumentRegistryReferenceIndexState(
            document,
            referenceIndexState,
            cancellationToken,
        );
        if (local.state !== 'ready') {
            return {
                state: local.state,
                locations: [],
                reasons: local.reasons || [],
                referenceIndexState,
            };
        } else {
            referenceIndexState = local.referenceIndexState;
        }
    }
    const completenessReasons = referenceIndexState.referenceIndex?.completenessReasons || [];
    if (completenessReasons.length > 0) {
        return {
            state: 'incomplete',
            locations: [],
            reasons: [...new Set(completenessReasons)].sort(),
            referenceIndexState,
        };
    }
    const liveOverlay = (referenceIndexState as any).singleDocumentScoped
        ? { state: 'ready', referenceIndexState }
        : await overlayDirtyRegistryReferenceFiles(referenceIndexState, cancellationToken);
    if (liveOverlay.state !== 'ready') {
        return {
            state: liveOverlay.state,
            locations: [],
            reasons: liveOverlay.reasons || [],
            referenceIndexState,
        };
    }
    referenceIndexState = liveOverlay.referenceIndexState;

    const source = fieldReferenceAtPosition(
        document,
        position,
        { semanticScope: 'registry-approved' },
    );
    let queryState = source
        ? queryFromReferenceSource(referenceIndexState.referenceIndex, source, {
            documentPath: document.uri.fsPath,
            lineIndex: position.line,
        })
        : definitionAtPosition(
            referenceIndexState.referenceIndex,
            document.uri.fsPath,
            position,
        );
    if (!source && queryState?.state === 'none') {
        const fileIndex = lookupNormalizedFileIndex(
            referenceIndexState.snapshot?.fileIndexes,
            document.uri.fsPath,
        );
        if (fileIndex && (!Number.isInteger(fileIndex.documentVersion) ||
            fileIndex.documentVersion === document.version)) {
            queryState = queryOnDemandDefinitionAtPosition({
                referenceIndex: referenceIndexState.referenceIndex,
                fileIndex,
                filePath: document.uri.fsPath,
                position,
                projectScoped: true,
                lineAt: line => line >= 0 && line < document.lineCount
                    ? document.lineAt(line).text
                    : undefined,
                definitionKeywords: {
                    onDemand: familyDefinitionKeywords({
                        allowCandidate: options.allowWhenPermissionDisabled === true,
                        requiredPermission: 'referenceProviderPermission',
                    }).onDemand,
                },
            });
        } else if (fileIndex) {
            queryState = {
                state: 'incomplete',
                query: null,
                definitions: [],
                declarations: [],
                reasons: ['definition-origin-live-structure-stale'],
            };
        }
    }
    if (!queryState || queryState.state !== 'ready') {
        return {
            state: queryState?.state === 'none' ? 'none' : 'incomplete',
            locations: [],
            reasons: queryState?.reasons || [],
            queryState,
            referenceIndexState,
            source,
        };
    }
    const matches = await require('../../../core/references/onDemandReferenceScanner').queryRegistryReferences({
        referenceIndex: referenceIndexState.referenceIndex,
        fileIndexes: referenceIndexState.snapshot?.fileIndexes,
        query: queryState.query,
        cancellationToken,
        scanBlockLines: options.scanBlockLines || scanReferenceBlockLines,
    });
    if (matches.state !== 'complete' || !isCurrent()) {
        return {
            state: matches.state,
            locations: [],
            reasons: matches.reasons,
            matches,
            queryState,
            referenceIndexState,
            source,
        };
    }
    const declarations = context?.includeDeclaration
        ? mergePhysicalReferenceLocations(
            definitionLocations(referenceIndexState.referenceIndex, queryState.query),
            queryState.declarations || [],
        )
        : [];
    return {
        state: 'complete',
        locations: mergePhysicalReferenceLocations(declarations, matches.locations),
        references: matches.locations,
        declarations,
        reasons: [],
        matches,
        queryState,
        referenceIndexState,
        source,
    };
}

export {
    activeLargeFileViewerUri, activeUnsynchronizedLargeFileUri, fieldReferenceAtPosition,
    findOpenDocumentByPath, resolveFieldReferenceNavigation, resolveRegistryReferenceNetwork,
    scanReferenceBlockLines, shouldResolveParameterDefinitionAtPosition,
};
