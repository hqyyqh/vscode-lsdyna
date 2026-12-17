import { activeProjectReferenceIndexCache, createDocumentReadGuard, entityBudget, isLsdynaFile, isLsdynaUri, normalizeFileIndexKey, normalizeSnapshotRootKey } from '../workspace';
import { findOpenDocumentByPath, scanReferenceBlockLines } from './referenceNavigation';
import {
    getMainDeckContextForDocumentPath,
} from '../project/projectIndexes';
import {
    activeProjectScopeCache,
} from '../project/projectEviction';
import {
    getActiveUri,
} from '../presentation/documentLinks';
import {
    buildLiveRegistryReferenceFileIndex, fileIndexScopeEntries, lookupNormalizedFileIndex,
    replaceNormalizedFileIndex,
} from '../project/liveReferenceFiles';
import {
    findEnclosingKeywordLine, getCardInfoForLine,
} from '../hover/fieldContext';
import {
    documentUriIdentity,
} from './parameterContext';
import {
    entityReferenceQueryService, prepareReferenceDirectory,
} from '../project/projectCache';
import {
    liveEntityIndexCache,
} from '../presentation/documentPresentation';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const path = require('path');
const fs = require('fs');
const { indexedEntityKinds, normalizeIndexedEntityId } = require('../../../core/references/indexedEntityQuery');
const { isMeshEntityKind } = require('../../../core/scanner/scannerContracts');
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const { runtimeDefinitionKeywords } = require('../../../core/references/onDemandDefinitionScanner');
const { getDefinitionRegistryCatalog } = require('../../../core/references/definitionRegistry');
const cardCellModel = require('../../../core/edit/cardCellModel');
const { uncertaintyReasonLabel } = require('../../../core/references/fieldReferenceHover');
import {
    workspaceReferenceSearchPosition,
    resolveWorkspaceReferenceSearch,
    handleWorkspaceReferenceSearchCommand,
} from './workspaceSearch';

function validEntityQueryFilePath(filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) return null;
    const resolved = path.resolve(filePath);
    try {
        if (!fs.statSync(resolved).isFile() || !isLsdynaUri(vscode.Uri.file(resolved))) return null;
    } catch (_error) {
        return null;
    }
    return resolved;
}

async function resolveIndexedEntityQueryScope(target, indexClient, cancellationToken = null, options: any = {}) {
    if (options.scope?.snapshot) return options.scope;
    const identityOnly = options.identityOnly === true;
    const requestedScope = options.scopeIdentity;
    if (requestedScope?.kind === 'project' && requestedScope.rootFile) {
        const rootFile = validEntityQueryFilePath(requestedScope.rootFile);
        if (!rootFile) {
            return { unavailableReason: 'entity-query-source-missing', identityScope: requestedScope };
        }
        if (identityOnly) return { kind: 'project', rootFile };
        const snapshot = await indexClient.loadProjectSnapshot(rootFile, {}, null, cancellationToken);
        return snapshot ? {
            kind: 'project',
            rootFile,
            snapshot,
            label: i18n.get('entityIdQueryProjectScopeSummary', path.basename(rootFile), snapshot.files?.length || 0),
        } : null;
    }
    if (requestedScope?.kind === 'single-file' && requestedScope.filePath) {
        const filePath = validEntityQueryFilePath(requestedScope.filePath);
        if (!filePath) {
            return { unavailableReason: 'entity-query-source-missing', identityScope: requestedScope };
        }
        if (identityOnly) return { kind: 'single-file', filePath };
        const snapshot = await indexClient.loadProjectSnapshot(
            filePath,
            { singleFileOnly: true },
            null,
            cancellationToken,
        );
        return snapshot?.scope === 'single-file' ? {
            kind: 'single-file',
            filePath,
            snapshot,
            label: i18n.get('entityIdQueryCurrentFile', path.basename(filePath)),
        } : null;
    }
    if (typeof target?.rootFile === 'string') {
        const rootKey = normalizeSnapshotRootKey(target.rootFile);
        const project = activeProjectReferenceIndexCache.get(rootKey) ||
            activeProjectScopeCache.get(rootKey);
        if (project) {
            if (identityOnly) return { kind: 'project', rootFile: project.rootFile || target.rootFile };
            const snapshot = project.snapshot || await indexClient.loadProjectSnapshot(
                project.rootFile || target.rootFile,
                {},
                null,
                cancellationToken,
            );
            return {
                kind: 'project',
                rootFile: snapshot.rootFile,
                snapshot,
                label: i18n.get('entityIdQueryProject', path.basename(snapshot.rootFile)),
            };
        }
    }
    const requestedFile = validEntityQueryFilePath(target?.filePath);
    const activeFile = validEntityQueryFilePath(getActiveUri()?.fsPath);
    const filePath = requestedFile || activeFile;
    if (!filePath) {
        return { unavailableReason: 'entity-query-source-inactive' };
    }
    const mainDeckContext = getMainDeckContextForDocumentPath(filePath);
    if (mainDeckContext.state !== 'ambiguous' && mainDeckContext.project) {
        if (identityOnly) return { kind: 'project', rootFile: mainDeckContext.rootFile };
        const snapshot = mainDeckContext.project.snapshot || await indexClient.loadProjectSnapshot(
            mainDeckContext.rootFile,
            {},
            null,
            cancellationToken,
        );
        return {
            kind: 'project',
            rootFile: mainDeckContext.rootFile,
            snapshot,
            label: i18n.get(
                'entityIdQueryProjectScopeSummary',
                path.basename(mainDeckContext.rootFile),
                snapshot.files?.length || 0,
            ),
        };
    }
    if (identityOnly) return { kind: 'single-file', filePath };
    const loadSnapshot = options.loadSnapshot || ((filePath, token) =>
        indexClient.loadProjectSnapshot(
            filePath,
            { singleFileOnly: true },
            null,
            token,
        ));
    const snapshot = await loadSnapshot(filePath, cancellationToken);
    if (snapshot?.scope !== 'single-file') return null;
    return {
        kind: 'single-file',
        filePath,
        snapshot,
        label: i18n.get('entityIdQueryCurrentFile', path.basename(filePath)),
    };
}

async function prepareIndexedEntityQuerySnapshot(snapshot, cancellationToken = null) {
    const inputGuards = (vscode.workspace.textDocuments || []).map(doc => createDocumentReadGuard(doc, cancellationToken));
    if (!snapshot?.fileIndexes) {
        return { state: 'incomplete', snapshot: null, reasons: ['entity-query-snapshot-unavailable'] };
    }
    const fileIndexes = new Map(fileIndexScopeEntries(snapshot.fileIndexes));
    const indexedPaths = new Set([...fileIndexes.keys()].map(normalizeFileIndexKey));
    const dirtyDocuments = (vscode.workspace.textDocuments || []).filter(document =>
        document?.isDirty === true && document?.uri?.fsPath &&
        indexedPaths.has(normalizeFileIndexKey(document.uri.fsPath))
    );
    for (const document of dirtyDocuments) {
        if (cancellationToken?.isCancellationRequested) {
            return { state: 'cancelled', snapshot: null, reasons: ['cancelled'] };
        }
        const existing = lookupNormalizedFileIndex(fileIndexes, document.uri.fsPath);
        const live = await buildLiveRegistryReferenceFileIndex(
            document,
            existing,
            cancellationToken,
        );
        if (!live) return { state: 'cancelled', snapshot: null, reasons: ['cancelled'] };
        if (live.incompleteReason) {
            return {
                state: 'incomplete',
                snapshot: null,
                reasons: [`${document.uri.fsPath}:${live.incompleteReason}`],
            };
        }
        replaceNormalizedFileIndex(fileIndexes, document.uri.fsPath, live);
    }
    if (inputGuards.some(current => !current())) return { state: 'cancelled', snapshot: null, reasons: ['document-version-changed'] };
    return { state: 'ready', snapshot: { ...snapshot, fileIndexes }, reasons: [] };
}

function indexedEntityResultItems(result) {
    return (result?.locations || []).map(location => {
        const roleLabel = i18n.get(location.role === 'definition'
            ? 'entityIdQueryDefinition'
            : 'entityIdQueryReference');
        const identity = [location.keyword, location.fieldName].filter(Boolean).join('/') || roleLabel;
        return {
            label: `$(${location.role === 'definition' ? 'symbol-field' : 'references'}) ${roleLabel}: ${identity}`,
            description: `${path.basename(location.filePath)}:${location.line + 1}`,
            detail: location.filePath,
            location,
        };
    });
}

function isEntityReferenceNavigationPosition(editor, location) {
    const position = editor?.selection?.active;
    return !!location && !!position && !!editor.document?.uri?.fsPath &&
        normalizeFileIndexKey(editor.document.uri.fsPath) === normalizeFileIndexKey(location.filePath) &&
        position.line === location.line &&
        position.character >= (location.startCharacter || 0) &&
        position.character <= (location.endCharacter ?? location.startCharacter ?? 0);
}

function inferIndexedEntityQueryTarget(editor = vscode.window.activeTextEditor, options: { requireUnambiguous?: boolean } = {}) {
    if (!editor || !isLsdynaFile(editor.document)) return null;
    const position = editor.selection?.active;
    const kinds = indexedEntityKinds().filter(kind => !isMeshEntityKind(kind));
    if (!position) return null;

    // References are preferred when the cursor is on a reference field.
    const resolved = resolveWorkspaceReferenceSearch(editor.document, position, {
        semanticScope: "keyword-catalog",
    });
    if (resolved) {
        const targetKinds = [
            ...(resolved.source.referenceValue.targetKinds || []),
            ...(resolved.source.referenceInfo.targetKinds || []),
        ];
        const supportedKinds = [...new Set(targetKinds)]
            .map(value => kinds.find(kind => kind.toLowerCase() === String(value).toLowerCase()))
            .filter(Boolean);
        if (options.requireUnambiguous && new Set(supportedKinds).size !== 1) return null;
        const targetKind = supportedKinds[0];
        const id = normalizeIndexedEntityId(resolved.id);
        if (targetKind && id) return {
            targetKind,
            id,
            filePath: editor.document.uri.fsPath,
            line: position.line,
            character: position.character,
        };
    }

    // Definition IDs use the same scanner descriptors as the project index.
    const keywordLine = findEnclosingKeywordLine(editor.document, position.line);
    if (keywordLine === null) return null;
    const keyword = classifyKeywordLine(editor.document.lineAt(keywordLine).text);
    const descriptorKeyword = String(keyword.normalizedKeyword || '').replace(/^\*/, '');
    const definitionKeywords = runtimeDefinitionKeywords();
    const descriptor = definitionKeywords?.generic?.[descriptorKeyword] ||
        definitionKeywords?.onDemand?.[descriptorKeyword] ||
        getDefinitionRegistryCatalog().definitionDescriptorForKeyword(descriptorKeyword);
    if (!descriptor) return null;
    const cardInfo = getCardInfoForLine(editor.document, position.line);
    const lineText = String(editor.document.lineAt(position.line).text || '');
    const expectedFieldIndex = descriptor.physicalSelector?.fieldIndex ?? descriptor.fieldIndex;
    const geometricFieldIndex = Array.isArray(cardInfo?.card)
        ? cardCellModel.fieldIndexAt(lineText, cardInfo.card, position.character)
        : -1;
    const boundaryFieldIndex = Array.isArray(cardInfo?.card)
        ? cardCellModel.fieldIndexForTabNav(lineText, cardInfo.card, position.character)
        : -1;
    const fieldIndex = geometricFieldIndex === expectedFieldIndex
        ? geometricFieldIndex
        : boundaryFieldIndex;
    if (!Number.isInteger(fieldIndex) || fieldIndex !== expectedFieldIndex) return null;

    const recordMode = descriptor.physicalSelector?.recordMode || descriptor.recordMode;
    if (!recordMode && !['node', 'element'].includes(descriptor.targetKind) &&
        cardInfo.cardIndex !== descriptor.cardIndex) return null;
    if (recordMode === 'exact-data-record-ordinal') {
        let dataLineOrdinal = -1;
        for (let line = keywordLine + 1; line <= position.line; line++) {
            const text = String(editor.document.lineAt(line).text || '').trim();
            if (!text || text.startsWith('$') || text.startsWith('*')) continue;
            dataLineOrdinal += 1;
        }
        const expectedOrdinal = (descriptor.titleCardCount || 0) +
            (descriptor.physicalSelector?.dataRecordOrdinal ?? descriptor.dataRecordOrdinal ?? 0);
        if (dataLineOrdinal !== expectedOrdinal) return null;
    }

    const field = cardInfo.card[fieldIndex];
    const rawValue = lineText.slice(field.p, field.p + field.w);
    const id = normalizeIndexedEntityId(rawValue);
    const targetKind = kinds.find(kind =>
        kind.toLowerCase() === String(descriptor.targetKind || '').toLowerCase()
    );
    return targetKind && id ? {
        targetKind,
        id,
        filePath: editor.document.uri.fsPath,
        line: position.line,
        character: position.character,
    } : null;
}

function resolveEntityReferenceCursorEditor(lastEditor = null) {
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor && isLsdynaFile(activeEditor.document)) return activeEditor;
    const activeUri = getActiveUri();
    const visibleEditor = activeUri && (vscode.window.visibleTextEditors || []).find(editor =>
        isLsdynaFile(editor.document) &&
        documentUriIdentity(editor.document) === documentUriIdentity({ uri: activeUri })
    );
    if (visibleEditor) return visibleEditor;
    if (!lastEditor || !isLsdynaFile(lastEditor.document)) return null;
    const openDocuments = vscode.workspace.textDocuments;
    return !Array.isArray(openDocuments) || openDocuments.includes(lastEditor.document)
        ? lastEditor
        : null;
}

async function presentIndexedEntityQueryResult(result, target = null) {
    const locations = (result?.locations || []).map(location => new vscode.Location(
        vscode.Uri.file(location.filePath),
        new vscode.Range(location.line, location.startCharacter, location.line, location.endCharacter),
    ));
    if (locations.length === 0) return false;
    if (locations.length === 1) {
        await vscode.commands.executeCommand('vscode.open', locations[0].uri, {
            viewColumn: vscode.ViewColumn.Active,
            preview: true,
            selection: locations[0].range,
        });
        return true;
    }
    const editor = vscode.window.activeTextEditor;
    const sourceUri = editor?.document?.uri || vscode.Uri.file(target?.filePath || result.locations[0].filePath);
    const sourcePosition = editor?.selection?.active || new vscode.Position(
        Number.isInteger(target?.line) ? target.line : 0,
        Number.isInteger(target?.character) ? target.character : 0,
    );
    await vscode.commands.executeCommand('editor.action.peekLocations', sourceUri, sourcePosition, locations, 'peek');
    return true;
}

async function handleIndexedEntityIdQueryCommand(indexClient, target: any = null, options: any = {}) {
    if (!indexClient || typeof indexClient.loadProjectSnapshot !== 'function') return null;
    const isCurrentRequest = typeof options.isCurrentRequest === 'function'
        ? options.isCurrentRequest
        : () => true;
    await prepareReferenceDirectory();
    if (!isCurrentRequest()) return null;
    const kinds = indexedEntityKinds().filter(kind => !isMeshEntityKind(kind));
    let normalizedTarget = kinds.includes(String(target?.targetKind || '').trim()) &&
        normalizeIndexedEntityId(target?.id)
        ? { ...target, targetKind: String(target.targetKind).trim(), id: normalizeIndexedEntityId(target.id) }
        : (options.inferTarget || inferIndexedEntityQueryTarget)();
    if (!normalizedTarget) {
        options.onInputRequired?.();
        return null;
    }
    target = { ...(target || {}), ...normalizedTarget };
    const targetKind = normalizedTarget.targetKind;
    const entityId = normalizedTarget.id;

    let loadingSession, loadingLocations, loadingPublication;
    const operation = async (_progress = null, cancellationToken = null) => {
        if (!isCurrentRequest() || cancellationToken?.isCancellationRequested) return null;
        const documentVersions = new Map((vscode.workspace.textDocuments || []).map(document =>
            [liveEntityIndexCache.identity(document), document.version]));
        const progressive = typeof indexClient.queryEntityProgressive === 'function';
        const documentsCurrent = () => {
            // Shared queries validate their actual disk/live source revisions in the worker.
            if (progressive) return true;
            const current = vscode.workspace.textDocuments || [];
            return current.length === documentVersions.size && current.every(document => !document.isClosed &&
                documentVersions.has(liveEntityIndexCache.identity(document)) &&
                documentVersions.get(liveEntityIndexCache.identity(document)) === document.version);
        };
        const background = typeof indexClient.queryEntity === 'function' && options.entityReferenceProvider &&
            options.presentResult === false && !options.query && !options.prepareSnapshot && (!options.scope || options.scope.snapshot?.structureOnly) &&
            !options.loadSnapshot && !options.scanBlockLines &&
            (typeof indexClient.queryEntityProgressive === 'function' ||
                !(vscode.workspace.textDocuments || []).some(document => document.isDirty));
        const scope = await resolveIndexedEntityQueryScope(
            target, indexClient, cancellationToken, { ...options, identityOnly: background || entityBudget.blocked },
        );
        if (!isCurrentRequest() || cancellationToken?.isCancellationRequested) return null;
        if (scope?.unavailableReason || (!background && !entityBudget.blocked && !scope?.snapshot) || !scope || cancellationToken?.isCancellationRequested) {
            if (scope?.unavailableReason && !cancellationToken?.isCancellationRequested &&
                options.silentStatus !== true) {
                vscode.window.showWarningMessage(i18n.get(
                    scope.unavailableReason === 'project-root-ambiguous'
                        ? 'entityIdQueryAmbiguousContext'
                        : scope.unavailableReason === 'entity-query-source-missing'
                            ? 'entityIdQuerySourceMissing'
                            : 'entityIdQuerySourceInactive',
                ));
            }
            if (scope?.identityScope && options.entityReferenceProvider) {
                const session = options.entityReferenceProvider.publish(
                    { targetKind, id: entityId, scope: scope.identityScope },
                    { state: 'incomplete', locations: [], reasons: [scope.unavailableReason] },
                );
                return { state: 'incomplete', locations: [], reasons: [scope.unavailableReason], querySession: session };
            }
            return null;
        }
        const identityScope = scope.kind === 'project'
            ? { kind: 'project', rootFile: scope.rootFile }
            : { kind: 'single-file', filePath: scope.filePath };
        if (entityBudget.blocked) {
            const result = { state: 'partial', locations: [], reasons: ['entity-query-low-memory'] };
            const querySession = options.entityReferenceProvider?.publish({ targetKind, id: entityId, scope: identityScope }, result);
            if (!options.entityReferenceProvider && options.silentStatus !== true)
                vscode.window.showWarningMessage(i18n.get('referenceReasonEntityLowMemory'));
            return { ...result, querySession };
        }
        if (!options.preserveResultsWhileLoading) loadingSession = options.entityReferenceProvider?.publish(
            { targetKind, id: entityId, scope: identityScope },
            { state: 'loading', locations: [], reasons: [] },
        );
        loadingLocations = loadingSession?.locations;
        loadingPublication = loadingSession?.publishRevision;
        if (background) {
            const request = { rootFile: scope.rootFile || scope.filePath, scope: scope.kind,
                id: entityId, targetKind, excludeMeshEntities: true };
            const publishProgress = response => {
                if (!isCurrentRequest() || cancellationToken?.isCancellationRequested || !documentsCurrent() || response?.status !== 'ready') return;
                options.entityReferenceProvider.publish({ targetKind, id: entityId, scope: identityScope }, response.result);
                loadingLocations = loadingSession?.locations;
                loadingPublication = loadingSession?.publishRevision;
            };
            let response = progressive ? await indexClient.queryEntityProgressive(request, publishProgress, cancellationToken, isCurrentRequest)
                : await indexClient.queryEntity(request, cancellationToken);
            // An editor change can retire the first lease while the worker opens it.
            if (progressive && response?.status === 'stale' && isCurrentRequest() &&
                !cancellationToken?.isCancellationRequested && scope.kind === 'single-file' &&
                findOpenDocumentByPath(scope.filePath)?.isDirty) {
                response = await indexClient.queryEntityProgressive(request, publishProgress, cancellationToken, isCurrentRequest);
            }
            if (!isCurrentRequest() || cancellationToken?.isCancellationRequested) {
                response?.result?.release?.(); return null;
            }
            if (!documentsCurrent()) response?.result?.release?.();
            const result = response?.status === 'ready' && documentsCurrent()
                ? { ...response.result, revision: response.revision,
                    loadPage: async cursor => {
                        if (!documentsCurrent()) return { status: 'stale' };
                        const page = progressive ? await response.result.loadPage(cursor)
                            : await indexClient.queryEntity({ ...request, cursor });
                        return documentsCurrent() ? page : { status: 'stale' };
                    } }
                : { state: 'incomplete', locations: [], reasons: ['entity-query-source-changed'] };
            const querySession = options.entityReferenceProvider.publish(
                { targetKind, id: entityId, scope: identityScope }, result);
            return { ...result, querySession };
        }
        const prepared = await (options.prepareSnapshot || prepareIndexedEntityQuerySnapshot)(
            scope.snapshot,
            cancellationToken,
        );
        if (!isCurrentRequest() || cancellationToken?.isCancellationRequested) return null;
        if (prepared?.state !== 'ready') {
            const incomplete = {
                state: prepared?.state === 'cancelled' ? 'cancelled' : 'incomplete',
                id: entityId,
                targetKind,
                locations: [],
                reasons: prepared?.reasons || ['entity-query-snapshot-unavailable'],
            };
            const session = options.entityReferenceProvider?.publish(
                { targetKind, id: entityId, scope: identityScope },
                incomplete,
            );
            if (incomplete.state !== 'cancelled' && options.silentStatus !== true) {
                vscode.window.showWarningMessage(i18n.get(
                    'entityIdQueryIncomplete',
                    incomplete.reasons.map(uncertaintyReasonLabel).join(', '),
                ));
            }
            return { ...incomplete, querySession: session };
        }
        const queryArguments = {
            snapshot: prepared.snapshot,
            id: entityId,
            targetKind,
            cancellationToken,
            scanBlockLines: options.scanBlockLines || scanReferenceBlockLines,
        };
        const result = options.query
            ? await options.query(queryArguments)
            : await entityReferenceQueryService.queryById(
                prepared.snapshot,
                entityId,
                targetKind,
                queryArguments,
            );
        if (!result || cancellationToken?.isCancellationRequested || !isCurrentRequest()) return null;
        const querySession = options.entityReferenceProvider?.publish(
            { targetKind, id: entityId, scope: identityScope },
            result,
        );
        if (options.silentStatus !== true && result.state === 'partial') {
            vscode.window.showWarningMessage(i18n.get(
                'entityIdQueryPartial',
                (result.reasons?.length ? result.reasons : [result.state]).map(uncertaintyReasonLabel).join(', '),
            ));
        } else if (options.silentStatus !== true && !['complete', 'exact', 'ambiguous', 'missing'].includes(result.state)) {
            vscode.window.showWarningMessage(i18n.get(
                'entityIdQueryIncomplete',
                (result.reasons?.length ? result.reasons : [result.state]).map(uncertaintyReasonLabel).join(', '),
            ));
        } else if (options.silentStatus !== true && (result.state === 'missing' || result.locations.length === 0)) {
            vscode.window.showInformationMessage(i18n.get(
                'entityIdQueryNoResults',
                targetKind,
                entityId,
            ));
        }
        if (options.presentResult !== false && result.locations?.length > 0) {
            const present = options.presentResult || presentIndexedEntityQueryResult;
            await present(result, target);
        }
        return { ...result, querySession };
    };

    const cancellableOperation = async (progress, token) => {
        let result;
        try { result = await operation(progress, token); }
        catch (error) { if (!token?.isCancellationRequested) throw error; }
        if (token?.isCancellationRequested && isCurrentRequest() && loadingSession &&
            loadingSession.publishRevision === loadingPublication &&
            options.entityReferenceProvider?.getSession(loadingSession) === loadingSession) {
            const session = options.entityReferenceProvider?.markStopped(loadingSession);
            return { state: 'partial', locations: session?.locations || [],
                reasons: ['entity-query-cancelled'], querySession: session };
        }
        return result;
    };
    try {
        if (typeof options.runWithProgress === 'function') return await options.runWithProgress(cancellableOperation);
        if (typeof vscode.window.withProgress === 'function') {
            return await require('../../services/viewScanProgress').withViewScanProgress(
                'lsdynaEntityReferences', i18n.get('entityIdQueryScanning'), cancellableOperation);
        }
        return await operation();
    } finally {
        // Only finish the loading state installed by this request, never a newer query's state.
        if (loadingSession?.state === 'loading' && loadingSession.locations === loadingLocations &&
            options.entityReferenceProvider?.getSession(loadingSession) === loadingSession) {
            options.entityReferenceProvider.markNeedsRefresh(loadingSession, ['entity-reference-query-interrupted']);
        }
    }
}

function beginEntityReferenceRefresh(state) {
    state.revision = Number.isInteger(state.revision) ? state.revision + 1 : 1;
    const revision = state.revision;
    return { revision, isCurrent: () => state.revision === revision };
}

async function refreshCurrentEntityReferenceQuery(
    indexClient,
    entityReferenceProvider,
    refreshState,
    options: any = {},
) {
    const request = beginEntityReferenceRefresh(refreshState);
    const inferTarget = options.inferTarget || inferIndexedEntityQueryTarget;
    const target = inferTarget();
    if (!target) {
        entityReferenceProvider?.clearCurrent?.();
        return null;
    }
    const current = entityReferenceProvider?.getCurrentSession?.();
    if (current) entityReferenceProvider.markLoading(current);
    const runQuery = options.runQuery || handleIndexedEntityIdQueryCommand;
    try {
        const result = await runQuery(indexClient, target, {
            ...(options.queryOptions || {}),
            entityReferenceProvider,
            presentResult: false,
            isCurrentRequest: request.isCurrent,
        });
        if (!request.isCurrent()) return null;
        if (!result) entityReferenceProvider?.clearCurrent?.();
        return result;
    } catch (error) {
        if (!request.isCurrent()) return null;
        entityReferenceProvider?.clearCurrent?.();
        (options.logError || console.error)(
            '[lsdyna] Failed to refresh the current object-reference query:', error,
        );
        return null;
    }
}

async function refreshStoredEntityReferenceQuery(
    indexClient,
    entityReferenceProvider,
    refreshState,
    target,
    options: any = {},
) {
    const session = entityReferenceProvider?.getSession?.(target);
    if (!session) return null;
    const request = beginEntityReferenceRefresh(refreshState);
    entityReferenceProvider.markLoading(session);
    const runQuery = options.runQuery || handleIndexedEntityIdQueryCommand;
    try {
        const result = await runQuery(
            indexClient,
            { targetKind: session.identity.targetKind, id: session.identity.id },
            {
                ...(options.queryOptions || {}),
                entityReferenceProvider,
                scopeIdentity: session.identity.scope,
                presentResult: false,
                isCurrentRequest: request.isCurrent,
            },
        );
        if (!request.isCurrent()) return null;
        if (!result) {
            entityReferenceProvider.markNeedsRefresh(
                session,
                ['entity-reference-refresh-cancelled'],
            );
        }
        return result;
    } catch (error) {
        if (!request.isCurrent()) return null;
        entityReferenceProvider.markNeedsRefresh(
            session,
            ['entity-reference-refresh-failed'],
        );
        (options.logError || console.error)(
            '[lsdyna] Failed to refresh the stored object-reference query:', error,
        );
        return null;
    }
}

async function refreshCurrentEntityQueryAfterProjectScan(
    scanResult,
    entityReferenceProvider,
    refreshQuery,
) {
    if (!scanResult?.rootFile || !scanResult?.snapshot ||
        !entityReferenceProvider || typeof refreshQuery !== 'function') return null;
    const session = entityReferenceProvider.getActiveSession?.();
    if (!session || session.pinned) return null;
    const scope = session.identity?.scope;
    const priorScopePath = scope?.kind === 'project' ? scope.rootFile : scope?.filePath;
    if (!priorScopePath ||
        normalizeFileIndexKey(priorScopePath) !== normalizeFileIndexKey(scanResult.rootFile)) return null;
    return refreshQuery(session, scanResult);
}

export {
    beginEntityReferenceRefresh, handleIndexedEntityIdQueryCommand, handleWorkspaceReferenceSearchCommand,
    indexedEntityResultItems, inferIndexedEntityQueryTarget, isEntityReferenceNavigationPosition,
    prepareIndexedEntityQuerySnapshot, presentIndexedEntityQueryResult,
    refreshCurrentEntityQueryAfterProjectScan, refreshCurrentEntityReferenceQuery,
    refreshStoredEntityReferenceQuery, resolveEntityReferenceCursorEditor, resolveIndexedEntityQueryScope,
    resolveWorkspaceReferenceSearch, validEntityQueryFilePath, workspaceReferenceSearchPosition,
};
