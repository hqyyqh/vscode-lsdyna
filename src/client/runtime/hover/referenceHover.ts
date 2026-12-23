import {
    LARGE_DOCUMENT_LINE_THRESHOLD, activeFileIndexCache, createDocumentReadGuard, getFileIndexForDocument,
    normalizeFileIndexKey, normalizeSnapshotRootKey, workspaceState,
} from '../workspace';
import {
    activeProjectCacheEpoch,
} from '../project/projectCache';
import {
    getMainDeckContextForDocumentPath, snapshotContainsDocument,
} from '../project/projectIndexes';
import {
    overlayDirtyRegistryReferenceFiles, readLiveReferenceBlock,
} from '../project/liveReferenceFiles';
import {
    parseKeywordBlocksFromDocumentAsync,
} from '../presentation/documentPresentation';
const i18n = require('../../../core/i18n');
const path = require('path');
const {
    buildReferenceHoverSection,
    buildDefinitionHoverSection,
    buildCompactReferenceHover,
    uncertaintyReasonLabel,
} = require('../../../core/references/fieldReferenceHover');
const {
    createMainDeckContextSelector,
    projectRootFile,
} = require('../../../core/project/mainDeckContextSelection');
const {
    buildProjectReferenceIndex,
    analyzeReference,
    analyzeParameterReferenceAtLocation,
    attachResolvedTableChildren,
} = require('../../../core/references/projectReferenceIndex');
const { scanCurveTableDefinitionsFromFileIndex } = require('../../../core/references/curveTableDefinitionScanner');

function buildMainDeckContextHoverMarkdown(referenceIndexState, documentPath) {
    if (!referenceIndexState || !documentPath) return '';
    const isAmbiguous = referenceIndexState.projectContextAmbiguous === true;
    const isSelected = referenceIndexState.projectContextSelected === true;
    if (!isAmbiguous && !isSelected) return '';

    const args = encodeURIComponent(JSON.stringify([{ documentPath }]));
    const actionLabel = i18n.get(
        isSelected ? 'mainDeckContextChangeAction' : 'mainDeckContextChooseAction'
    );
    const action = `[$(root-folder) ${actionLabel}]` +
        `(command:extension.selectMainDeckContext?${args} "${actionLabel}")`;
    if (!isSelected) return action;

    const rootName = path.basename(referenceIndexState.rootFile || '');
    return `${i18n.get('mainDeckContextHoverSelected', rootName)} &nbsp;|&nbsp; ${action}`;
}

function buildParameterReferenceHoverMarkdown({
    parameterName,
    sourceDefinitions = [],
    effectiveAnalysis = null,
    mainDeckContextMarkdown = '',
}) {
    const lines = [`### $(symbol-variable) **&${parameterName}**`];
    for (const sourceDefinition of sourceDefinitions) {
        lines.push('', i18n.get(
            'parameterCurrentFileSourceDefinition',
            sourceDefinition.lineIndex + 1,
            sourceDefinition.value
        ));
    }
    if (sourceDefinitions.length > 0) {
        lines.push('', i18n.get('parameterSourceDefinitionOnly'));
    }
    if (effectiveAnalysis) {
        if (effectiveAnalysis.resolved) {
            lines.push('', i18n.get('parameterEffectiveValue', effectiveAnalysis.value));
        } else {
            lines.push('', i18n.get('parameterEffectiveValueUncertain'));
            for (const reason of [...new Set(effectiveAnalysis.reasons || [])]) {
                lines.push(`- ${uncertaintyReasonLabel(reason)}`);
            }
        }
    }
    if (mainDeckContextMarkdown) {
        lines.push('', mainDeckContextMarkdown);
    }
    return lines.join('\n');
}

function createReferenceReadGuard(document, cancellationToken = null) {
    const current = createDocumentReadGuard(document, cancellationToken);
    const epoch = activeProjectCacheEpoch;
    const context = getMainDeckContextForDocumentPath(document?.uri?.fsPath);
    return () => {
        if (!current() || activeProjectCacheEpoch !== epoch) return false;
        const next = getMainDeckContextForDocumentPath(document.uri?.fsPath);
        return next.rootFile === context.rootFile && next.state === context.state;
    };
}

async function getReferenceIndexForDocument(document, cancellationToken = null) {
    const isCurrent = createReferenceReadGuard(document, cancellationToken);
    if (!document || !document.uri || !document.uri.fsPath) {
        return null;
    }
    if (!isCurrent()) return null;

    const mainDeckContext = getMainDeckContextForDocumentPath(document.uri.fsPath);
    if (workspaceState.referenceQueryClient) return {
        remote: true, projectScoped: !!mainDeckContext.project,
        rootFile: mainDeckContext.project ? mainDeckContext.rootFile : document.uri.fsPath,
        mainDeckContextState: mainDeckContext.state,
        projectContextSelected: mainDeckContext.state === 'selected',
        projectContextAmbiguous: mainDeckContext.state === 'ambiguous',
        candidateRootFiles: mainDeckContext.candidates.map(projectRootFile),
    };
    if (mainDeckContext.project) {
        let snapshot = mainDeckContext.project.snapshot;
        let referenceIndex = mainDeckContext.project.referenceIndex;
        if (!snapshot || !referenceIndex) {
            try {
                snapshot = await workspaceState.referenceSnapshotLoader?.(mainDeckContext.rootFile, {}, null, cancellationToken);
            } catch (error) {
                if (isCurrent()) console.error('[lsdyna] Failed to load reference snapshot:', error);
            }
            if (!isCurrent()) return null;
            if (!snapshot?.fileIndexes || !snapshot.rootFile || snapshot.scope === 'single-file' ||
                normalizeSnapshotRootKey(snapshot.rootFile) !== normalizeSnapshotRootKey(mainDeckContext.rootFile) ||
                !snapshotContainsDocument(snapshot, document.uri.fsPath)) {
                return { unavailable: true, rootFile: mainDeckContext.rootFile,
                    incompleteReasons: ['project-scan-unavailable'] };
            }
            referenceIndex = buildProjectReferenceIndex(snapshot);
        }
        const base = {
            referenceIndex,
            snapshot,
            projectScoped: true,
            rootFile: mainDeckContext.rootFile,
            mainDeckContextState: mainDeckContext.state,
            projectContextSelected: mainDeckContext.state === 'selected',
            candidateRootFiles: mainDeckContext.candidates.map(projectRootFile),
        };
        const overlay = await overlayDirtyRegistryReferenceFiles(base, cancellationToken);
        if (!isCurrent()) return null;
        return overlay.state === 'ready' ? overlay.referenceIndexState : {
            ...base, referenceIndex: null, unavailable: true, incompleteReasons: overlay.reasons,
        };
    }

    let fileIndex = getFileIndexForDocument(document);
    if (Number.isInteger(fileIndex?.documentVersion) && fileIndex.documentVersion !== document.version) fileIndex = null;
    if (!fileIndex || !fileIndex.referenceDefinitions) {
        try {
            const blocks = Array.isArray(fileIndex?.keywordBlocks)
                ? fileIndex.keywordBlocks
                : document.lineCount > LARGE_DOCUMENT_LINE_THRESHOLD
                    ? []
                    : await parseKeywordBlocksFromDocumentAsync(document, cancellationToken);
            if (!blocks || !isCurrent()) return null;
            const referenceDefinitions = await scanCurveTableDefinitionsFromFileIndex(
                { filePath: document.uri.fsPath, keywordBlocks: blocks },
                (block, headerDataRecords) => readLiveReferenceBlock(document, block, cancellationToken, headerDataRecords),
                undefined,
                { cancellationToken }
            );
            if (referenceDefinitions.cancelled || !isCurrent()) {
                return null;
            }
            fileIndex = {
                filePath: document.uri.fsPath,
                keywordBlocks: blocks,
                referenceDefinitions,
                documentVersion: Number.isInteger(document.version)
                    ? document.version
                    : undefined,
            };
            activeFileIndexCache.set(normalizeFileIndexKey(document.uri.fsPath), fileIndex);
        } catch (e) {
            console.error('[lsdyna] Failed to dynamically build file index:', e);
            return null;
        }
    }
    const localSnapshot = {
            rootFile: document.uri.fsPath,
            files: [document.uri.fsPath],
            fileIndexes: new Map([[document.uri.fsPath, fileIndex]]),
        };
    const referenceIndex = buildProjectReferenceIndex(localSnapshot);
    if (!isCurrent()) return null;
    if (mainDeckContext.state === 'ambiguous') {
        referenceIndex.completenessReasons.push('project-root-ambiguous');
    }
    return {
        referenceIndex,
        snapshot: localSnapshot,
        projectScoped: false,
        rootFile: document.uri.fsPath,
        mainDeckContextState: mainDeckContext.state,
        projectContextAmbiguous: mainDeckContext.state === 'ambiguous',
        candidateRootFiles: mainDeckContext.candidates.map(projectRootFile),
    };
}

function resolveHoverAnalysis(
    referenceIndexState,
    referenceValue,
    referenceInfo,
    location: { documentPath?: string, lineIndex?: number } = {}
) {
    const referenceIndex = referenceIndexState && referenceIndexState.referenceIndex;
    const analysis = analyzeReference(
        referenceIndex,
        referenceValue,
        referenceValue.targetKinds || referenceInfo.targetKinds,
        {
            projectScoped: !!(referenceIndexState && referenceIndexState.projectScoped),
            documentPath: location.documentPath,
            lineIndex: location.lineIndex,
            targetDefinitions: referenceValue.targetDefinitions || referenceInfo.targetDefinitions,
        }
    );
    return {
        ...analysis,
        definitions: (analysis.definitions || []).map(definition =>
            definition.kind === 'table' && referenceIndex
                ? attachResolvedTableChildren(definition, referenceIndex, {
                    projectScoped: !!(referenceIndexState && referenceIndexState.projectScoped),
                })
                : definition
        ),
    };
}

export function parameterHoverContext(context) {
    if (context.project) return { referenceIndex: context.project.referenceIndex, projectScoped: true,
        rootFile: context.rootFile, projectContextSelected: context.state === 'selected' };
    return context.state === 'ambiguous' ? { projectScoped: false, rootFile: null, projectContextAmbiguous: true } : null;
}

export function parameterHoverActions(document, position, parameterAtCursor, editable: boolean, count?: number) {
    const target = { uri: document.uri.toString(), version: document.version, line: position.line,
        character: parameterAtCursor.range.start.character, name: parameterAtCursor.name };
    const link = (action: string, label: string, key?: string) => {
        const args = encodeURIComponent(JSON.stringify([[target], action]));
        const hint = key ? ' "' + i18n.get('parameterDefaultKey', key) + '"' : '';
        return '[' + label + '](command:extension.parameterAction?' + args + hint + ')' + (key ? ' `' + key + '`' : '');
    };
    const references = count === undefined ? i18n.get('parameterFindReferences')
        : i18n.get(count === 1 ? 'renameRefOne' : 'renameRefMany', count);
    return [parameterAtCursor.kind !== 'definition' && link('definition', i18n.get('renameGoDefinition')),
        link('references', references, 'Shift+F12'), editable && link('rename', i18n.get('renameHoverAction'), 'F2')]
        .filter(Boolean).join(' · ');
}

export {
    buildMainDeckContextHoverMarkdown, buildParameterReferenceHoverMarkdown, createReferenceReadGuard,
    getReferenceIndexForDocument, resolveHoverAnalysis,
};
