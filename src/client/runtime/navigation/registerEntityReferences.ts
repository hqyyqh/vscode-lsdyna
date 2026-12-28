import { prepareNavigationField } from '../hover/fieldContext';
import { shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { getActiveUri } from '../presentation/documentLinks';
import { beginEntityReferenceRefresh, handleIndexedEntityIdQueryCommand, inferIndexedEntityQueryTarget, isEntityReferenceNavigationPosition, refreshStoredEntityReferenceQuery, resolveEntityReferenceCursorEditor, validEntityQueryFilePath } from './entityQueries';
import { isLsdynaFile, isLsdynaUri, normalizeSnapshotRootKey, workspaceState } from '../workspace';
import { prepareReferenceDirectory } from '../project/projectCache';
import { keywordManagerInstanceDirectories } from '../keywordOptions/keywordOptions';
import { getMainDeckContextForDocumentPath } from '../project/projectIndexes';
import { activeLargeFileViewerUri, activeUnsynchronizedLargeFileUri } from './referenceNavigation';
import { fileIndexScopeEntries, lookupNormalizedFileIndex } from '../project/liveReferenceFiles';
import { invalidateParameterReferences, parameterNavigationState } from './parameterNavigation';
import { publishStandaloneFormatDiagnostics } from '../../services/formatDiagnostics';

async function loadLargeViewerFileIndex(indexClient, filePath, cancellationToken, onProgress) {
    const result = indexClient.projectSession
        ? await require('../../services/projectSessionClient').followLargeFileIndex(
            (request, token) => indexClient.projectSession(request, token), filePath, onProgress, cancellationToken)
        : lookupNormalizedFileIndex(
            new Map(fileIndexScopeEntries((await indexClient.loadProjectSnapshot(
                filePath, { singleFileOnly: true, largeFileThresholdBytes: 0 }, null, cancellationToken,
            ))?.fileIndexes)),
            filePath,
        );
    if (result) publishStandaloneFormatDiagnostics(filePath, result.formatIssues || [], result.formatIssuesOmitted || 0);
    return result;
}
async function preparedEntityTarget(editor, requireUnambiguous = false, token?) {
    const position = editor?.selection?.active;
    if (!position || !await prepareNavigationField(editor.document, position, token) ||
        position.line !== editor.selection.active.line || position.character !== editor.selection.active.character) return null;
    return inferIndexedEntityQueryTarget(editor, { requireUnambiguous });
}

const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const fs = require('fs');
const { LsdynaEntityReferenceProvider } = require('../../providers/entityReferenceProvider');
const { indexedEntityKinds, normalizeIndexedEntityId } = require('../../../core/references/indexedEntityQuery');
const { LARGE_FILE_THRESHOLD_BYTES } = require('../../../core/scanner/largeFileWindowReader');
const { LargeFileViewerProvider, LARGE_FILE_VIEW_TYPE } = require('../../LargeFileViewerProvider');
const { hasDirtyText } = require('../../largeFileDocument');
const { EntityReferencesWebviewProvider } = require('../../EntityReferencesWebviewProvider');
const { isMeshEntityKind } = require('../../../core/scanner/scannerContracts');

export function registerEntityReferences({
    context, indexClient, entityReferenceProvider, lastEntityReferenceCursorEditor, logDebug,
    getKeywordIndexProvider, getIncludeTreeProvider,
}) {
    let largeFileViewerProvider = null;
    let entityReferencesWebviewProvider = null;
    const entityReferenceRefreshState = { revision: 0 };
    const refreshStoredObjectReference = (target, options: any = {}) =>
        refreshStoredEntityReferenceQuery(
            indexClient,
            entityReferenceProvider,
            entityReferenceRefreshState,
            target,
            options,
    );
    let selectedProjectRoot = '';
    const refreshEntityReferenceScopeContext = () => {
        if (!entityReferencesWebviewProvider) return;
        const filePath = validEntityQueryFilePath(getActiveUri()?.fsPath);
        const contextState = filePath ? getMainDeckContextForDocumentPath(filePath) : null;
        entityReferencesWebviewProvider.setScopeContext({
            filePath: filePath || undefined,
            projectRoot: selectedProjectRoot || (filePath && contextState?.state !== 'ambiguous'
                ? contextState?.rootFile || filePath
                : undefined),
            autoProject: !!selectedProjectRoot,
        });
    };
    const scopeIdentityForPreference = preference => {
        const filePath = validEntityQueryFilePath(getActiveUri()?.fsPath);
        if (preference === 'file') {
            return filePath ? { kind: 'single-file', filePath } : null;
        }
        if (preference === 'project') {
            if (selectedProjectRoot) return { kind: 'project', rootFile: selectedProjectRoot };
            const contextState = filePath ? getMainDeckContextForDocumentPath(filePath) : null;
            return filePath && contextState?.state !== 'ambiguous'
                ? { kind: 'project', rootFile: contextState?.rootFile || filePath }
                : null;
        }
        return undefined;
    };
    let manualObjectReferenceQueries = 0;
    const runObjectReferenceQuery = async (target, scopePreference = 'auto', options: any = {}) => {
        if (scopePreference === 'auto') scopePreference = entityReferencesWebviewProvider?.getScopePreference() || 'auto';
        const effectiveScope = scopePreference === 'auto' ? (selectedProjectRoot ? 'project' : 'file') : scopePreference;
        if (!options.automatic) {
            stopObjectReferenceFollow();
            lastObjectFollowKey = '';
            objectReferenceNavigation = null;
        }
        const normalized = target?.targetKind && normalizeIndexedEntityId(target?.id)
            ? { ...target, id: normalizeIndexedEntityId(target.id) }
            : null;
        if (!normalized) {
            entityReferencesWebviewProvider?.setMessage(i18n.get('entityReferencesCursorUnavailable'));
            entityReferencesWebviewProvider?.focusForm();
            return null;
        }
        const scopeIdentity = scopeIdentityForPreference(effectiveScope);
        if (!scopeIdentity) {
            entityReferencesWebviewProvider?.setMessage(i18n.get(
                effectiveScope === 'project' ? 'entityIdQuerySourceInactive' : 'entityIdQuerySourceMissing',
            ));
            return null;
        }
        if (scopeIdentity.kind === 'project' && !selectedProjectRoot) selectProject(scopeIdentity.rootFile);
        entityReferencesWebviewProvider?.setInput(
            normalized.targetKind,
            normalized.id,
            effectiveScope,
        );
        refreshEntityReferenceScopeContext();
        const request = beginEntityReferenceRefresh(entityReferenceRefreshState);
        if (!options.automatic) manualObjectReferenceQueries++;
        return handleIndexedEntityIdQueryCommand(indexClient, normalized, {
            entityReferenceProvider,
            isCurrentRequest: () => request.isCurrent() && (options.isCurrent?.() ?? true),
            presentResult: false,
            silentStatus: true,
            preserveResultsWhileLoading: options.automatic === true,
            ...(options.automatic ? { runWithProgress: operation => operation(null, options.cancellationToken) } : {}),
            ...(scopeIdentity ? { scopeIdentity } : {}),
        }).finally(() => { if (!options.automatic) manualObjectReferenceQueries--; });
    };
    const offerActiveLargeFile = () => {
        const uri = activeUnsynchronizedLargeFileUri();
        if (!uri) {
            entityReferencesWebviewProvider?.setLargeFileOffer();
            return false;
        }
        entityReferencesWebviewProvider?.setMessage('');
        entityReferencesWebviewProvider?.setLargeFileOffer(
            uri,
            i18n.get('entityReferencesLargeFileReason'),
        );
        entityReferencesWebviewProvider?.focusForm();
        return true;
    };
    const inferAndQueryObjectReference = async () => {
        stopObjectReferenceFollow();
        manualObjectReferenceQueries++;
        try { await prepareReferenceDirectory(); }
        finally { manualObjectReferenceQueries--; }
        const largeFileUri = activeLargeFileViewerUri();
        const largeFileTarget = largeFileUri
            ? largeFileViewerProvider?.selectedQueryTarget(largeFileUri)
            : null;
        if (largeFileTarget) {
            return runObjectReferenceQuery(
                largeFileTarget,
                entityReferencesWebviewProvider?.getScopePreference?.() || 'auto',
            ).then(Boolean);
        }
        if (offerActiveLargeFile()) return Promise.resolve(false);
        const editor = resolveEntityReferenceCursorEditor(lastEntityReferenceCursorEditor);
        if (editor) lastEntityReferenceCursorEditor = editor;
        const target = await preparedEntityTarget(editor);
        if (!target) {
            entityReferencesWebviewProvider?.setMessage(i18n.get('entityReferencesCursorUnavailable'));
            entityReferencesWebviewProvider?.focusForm();
            return Promise.resolve(false);
        }
        return runObjectReferenceQuery(
            target,
            entityReferencesWebviewProvider?.getScopePreference?.() || 'auto',
        ).then(Boolean);
    };
    let objectFollowTimer: ReturnType<typeof setTimeout> | undefined;
    let objectFollowGeneration = 0;
    let objectFollowCancellation: InstanceType<typeof vscode.CancellationTokenSource> | undefined;
    const stopObjectReferenceFollow = () => {
        clearTimeout(objectFollowTimer);
        objectFollowGeneration++;
        objectFollowCancellation?.cancel();
        objectFollowCancellation?.dispose();
        objectFollowCancellation = undefined;
    };
    let lastObjectFollowKey = '';
    let objectReferenceOpening = 0;
    let objectReferenceNavigation: any = null;
    const scheduleObjectReferenceFollow = () => {
        if (objectReferenceOpening || isEntityReferenceNavigationPosition(vscode.window.activeTextEditor, objectReferenceNavigation)) return;
        stopObjectReferenceFollow();
        const generation = objectFollowGeneration;
        if (manualObjectReferenceQueries || !entityReferencesWebviewProvider?.isFollowingCursor()) return;
        objectFollowTimer = setTimeout(async () => {
            const editor = vscode.window.activeTextEditor;
            if (manualObjectReferenceQueries || !editor || !isLsdynaFile(editor.document) || editor.document.isClosed ||
                shouldSkipAutomaticDocumentScan(editor.document) ||
                !entityReferencesWebviewProvider?.isFollowingCursor()) return;
            if (isEntityReferenceNavigationPosition(editor, objectReferenceNavigation)) return;
            objectReferenceNavigation = null;
            const cancellation = new vscode.CancellationTokenSource();
            objectFollowCancellation = cancellation;
            const isCurrent = () => generation === objectFollowGeneration &&
                !cancellation.token.isCancellationRequested &&
                (objectReferenceOpening || isEntityReferenceNavigationPosition(vscode.window.activeTextEditor, objectReferenceNavigation) ||
                    editor === vscode.window.activeTextEditor && !editor.document.isClosed) &&
                entityReferencesWebviewProvider?.isFollowingCursor();
            try { await prepareReferenceDirectory(); } catch (error) { logDebug(`Object reference preparation failed: ${error}`); return; }
            if (!isCurrent()) return;
            const target = await preparedEntityTarget(editor, true, cancellation.token);
            if (!target || !isCurrent()) return; // Whitespace and unrelated fields keep the last useful result.
            const preference = entityReferencesWebviewProvider.getScopePreference();
            const scope = preference === 'auto' ? (selectedProjectRoot ? 'project' : 'file') : preference;
            const scopeIdentity = scopeIdentityForPreference(scope);
            if (!scopeIdentity) return;
            const key = JSON.stringify([target.targetKind, target.id, scopeIdentity, editor.document.version]);
            const current = entityReferenceProvider.getActiveSession?.();
            if (key === lastObjectFollowKey && current?.identity.targetKind === target.targetKind &&
                String(current.identity.id) === String(target.id) && ['ready', 'partial'].includes(current.state)) return;

            try {
                const result = await runObjectReferenceQuery(target, scope, { automatic: true, isCurrent, cancellationToken: cancellation.token });
                if (result && isCurrent()) lastObjectFollowKey = key;
            } catch (error) {
                logDebug(`Object reference follow failed: ${error}`);
            }
        }, 250);
    };
    context.subscriptions.push({ dispose: stopObjectReferenceFollow });
    const refreshCurrentObjectReference = () => {
        stopObjectReferenceFollow();
        const session = entityReferenceProvider.getActiveSession?.();
        if (!session) return inferAndQueryObjectReference();
        manualObjectReferenceQueries++;
        return refreshStoredObjectReference(session, {
            queryOptions: { presentResult: false, silentStatus: true },
        }).finally(() => { manualObjectReferenceQueries--; });
    };
    const openLsdynaLocation = async (
        filePath,
        line = 0,
        side = false,
        startCharacter = 0,
        endCharacter = startCharacter,
    ) => {
        const uri = vscode.Uri.file(filePath);
        const lineNumber = Math.max(0, Number(line) || 0);
        const start = new vscode.Position(lineNumber, Math.max(0, Number(startCharacter) || 0));
        const end = new vscode.Position(lineNumber, Math.max(start.character, Number(endCharacter) || 0));
        try {
            const stat = await fs.promises.stat(filePath);
            if (!stat.isFile()) throw new Error('not-a-file');
            if (stat.size >= LARGE_FILE_THRESHOLD_BYTES && !hasDirtyText(uri)) {
                return await largeFileViewerProvider.openAt(uri, lineNumber,
                    side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
                    start.character, end.character);
            }
            await vscode.commands.executeCommand('vscode.open', uri, {
                selection: new vscode.Range(start, end),
                ...(side ? { viewColumn: vscode.ViewColumn.Beside } : {}),
            });
            return true;
        } catch (error) {
            logDebug(`Open LS-DYNA location failed: ${error}`);
            vscode.window.showWarningMessage(i18n.get('treeSearchOpenFileWarning', filePath));
            return false;
        }
    };
    context.subscriptions.push(vscode.commands.registerCommand('extension.openLsdynaLocation',
        (target, line = 0, side = false, start = 0, end = start) => {
            const filePath = typeof target === 'string' ? target : target?.fsPath;
            if (typeof filePath !== 'string') return false;
            return openLsdynaLocation(filePath, line, side, start, end);
        }));
    const openEntityReferenceNode = async (node, side) => {
        let activeNode = node;
        if (['stale', 'needs-refresh'].includes(node?.session?.state)) {
            const roleIndex = (node.session.locations || [])
                .slice(0, node.index + 1)
                .filter(location => location.role === node.role)
                .length - 1;
            const refreshed = await refreshStoredObjectReference(node);
            if (!refreshed) return false;
            const locations = refreshed?.querySession?.locations || [];
            const sameRole = locations.filter(location => location.role === node.role);
            const location = roleIndex >= 0 ? sameRole[roleIndex] : null;
            if (location) {
                activeNode = {
                    ...node,
                    session: refreshed.querySession,
                    location,
                };
            } else {
                entityReferenceProvider.markNeedsRefresh(
                    refreshed?.querySession || node.session,
                    ['entity-reference-location-changed'],
                );
                return false;
            }
        }
        const args = LsdynaEntityReferenceProvider.openArguments(activeNode, side);
        if (!args) {
            vscode.window.showWarningMessage(i18n.get('entityReferencesRefreshBeforeOpen'));
            return false;
        }
        entityReferenceProvider.setActive(activeNode);
        if (!activeNode.session.scanning) stopObjectReferenceFollow();
        const navigation = activeNode.location;
        objectReferenceNavigation = navigation;
        objectReferenceOpening++;
        let opened = false;
        try {
            opened = await openLsdynaLocation(
                navigation.filePath, navigation.line, side,
                navigation.startCharacter, navigation.endCharacter,
            );
            return opened;
        } finally {
            objectReferenceOpening--;
            if (!opened && objectReferenceNavigation === navigation) objectReferenceNavigation = null;
        }
    };
    largeFileViewerProvider = new LargeFileViewerProvider(
        context.extensionPath,
        context.workspaceState,
        {
            loadFileIndex: (filePath, cancellationToken, onProgress) =>
                loadLargeViewerFileIndex(indexClient, filePath, cancellationToken, onProgress),
            readFileIndex: (index, request) => indexClient.projectSession({ ...request, action: 'file-view', lease: index.lease, generation: index.generation }),
            releaseFileIndex: index => { if (index?.remote) void indexClient.projectSession({ action: 'release', lease: index.lease }).catch(() => {}); },
            queryObject: target => {
                void vscode.commands.executeCommand('lsdynaEntityReferences.focus');
                return runObjectReferenceQuery(
                    target,
                    entityReferencesWebviewProvider?.getScopePreference?.() || 'auto',
                ).then(Boolean);
            },
        },
        context.storageUri?.fsPath || context.globalStorageUri?.fsPath,
    );
    context.subscriptions.push(
        largeFileViewerProvider,
        typeof vscode.window.registerCustomEditorProvider === 'function'
            ? vscode.window.registerCustomEditorProvider(
                LARGE_FILE_VIEW_TYPE,
                largeFileViewerProvider,
                { supportsMultipleEditorsPerDocument: false },
            )
            : { dispose() {} },
        vscode.commands.registerCommand('extension.openLargeFileInTextEditor', target => largeFileViewerProvider.openNative(target)),
        vscode.commands.registerCommand('extension.copyLargeFileField', target => largeFileViewerProvider.copy(target, true)),
        vscode.commands.registerCommand('extension.copyLargeFileLine', target => largeFileViewerProvider.copy(target, false)),
        vscode.commands.registerCommand('extension.openLsdynaLargeFileViewer', async target => {
            const uri = target instanceof vscode.Uri ? target
                : target?.uri instanceof vscode.Uri ? target.uri
                    : getActiveUri();
            if (!uri || uri.scheme !== 'file' || !isLsdynaUri(uri)) return false;
            return largeFileViewerProvider.openAt(
                uri,
                Math.max(0, Number(target?.line ?? (
                    vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()
                    ? vscode.window.activeTextEditor.selection.active.line : 0)) || 0),
                target?.side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
                target?.startCharacter ?? (vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()
                    ? vscode.window.activeTextEditor.selection.active.character : 0),
                target?.endCharacter,
            );
        }),
    );
    const detectCursorEntityTarget = async () => {
        const largeFileUri = activeLargeFileViewerUri();
        const largeFileTarget = largeFileUri ? largeFileViewerProvider?.selectedQueryTarget(largeFileUri) : null;
        if (largeFileTarget) return largeFileTarget;
        const editor = resolveEntityReferenceCursorEditor(lastEntityReferenceCursorEditor);
        if (editor) lastEntityReferenceCursorEditor = editor;
        return preparedEntityTarget(editor);
    };
    entityReferencesWebviewProvider = new EntityReferencesWebviewProvider(
        context.extensionPath,
        entityReferenceProvider,
        () => indexedEntityKinds().filter(kind => !isMeshEntityKind(kind)),
        {
            stopFollow: stopObjectReferenceFollow,
            follow: () => { lastObjectFollowKey = ''; objectReferenceNavigation = null; scheduleObjectReferenceFollow(); },
            query: (targetKind, id, scopePreference) =>
                runObjectReferenceQuery({ targetKind, id }, scopePreference).then(Boolean),
            cursorTarget: detectCursorEntityTarget,
            infer: inferAndQueryObjectReference,
            refresh: refreshCurrentObjectReference,
            togglePin: async sessionKey => {
                const session = entityReferenceProvider.getSession(sessionKey);
                if (!session) return false;
                if (session.pinned) {
                    const result = Boolean(await entityReferenceProvider.unpin(session));
                    lastObjectFollowKey = '';
                    scheduleObjectReferenceFollow();
                    return result;
                }
                const pinned = await entityReferenceProvider.pin(session);
                if (!pinned.ok && pinned.reason === 'limit') {
                    vscode.window.showWarningMessage(i18n.get('entityReferencesPinnedLimit', pinned.limit));
                }
                return pinned.ok;
            },
            selectSession: sessionKey => {
                const session = entityReferenceProvider.setActive(sessionKey);
                if (!session) return false;
                entityReferencesWebviewProvider.setInput(
                    session.identity.targetKind,
                    session.identity.id,
                    session.identity.scope.kind === 'project' ? 'project' : 'file',
                );
                return true;
            },
            removeSession: sessionKey => entityReferenceProvider.remove(sessionKey),
            clear: () => entityReferenceProvider.clear().then(() => true),
            open: (session, location, side) => {
                const index = (session.locations || []).indexOf(location);
                return openEntityReferenceNode({
                    type: 'location', session, location, index,
                    role: location.role,
                }, side);
            },
            openLargeFile: uri => largeFileViewerProvider.openAt(uri, 0),
        },
        prepareReferenceDirectory,
        context.workspaceState,
    );
    context.subscriptions.push(
        entityReferencesWebviewProvider,
        vscode.window.registerWebviewViewProvider(
            'lsdynaEntityReferences',
            entityReferencesWebviewProvider,
        ),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            invalidateParameterReferences();
            if (editor && isLsdynaFile(editor.document)) lastEntityReferenceCursorEditor = editor;
            entityReferencesWebviewProvider.setLargeFileOffer();
            refreshEntityReferenceScopeContext();
            scheduleObjectReferenceFollow();
        }),
        vscode.window.onDidChangeTextEditorSelection(event => {
            if (event.textEditor === vscode.window.activeTextEditor &&
                isLsdynaFile(event.textEditor.document)) {
                lastEntityReferenceCursorEditor = event.textEditor;
                // Edits can move the cursor; keep the active query until its changed sources reconcile.
                if (!event.kind && entityReferenceProvider.getActiveSession()?.scanning) return;
                scheduleObjectReferenceFollow();
            }
        }),
        vscode.workspace.onDidCloseTextDocument(document => {
            if (document === parameterNavigationState.parameterReferenceDocument) invalidateParameterReferences();
            getKeywordIndexProvider()?.disposeDocument(document);
            keywordManagerInstanceDirectories.delete(document);
            if (lastEntityReferenceCursorEditor?.document === document) {
                lastEntityReferenceCursorEditor = null;
                if (!objectReferenceOpening) stopObjectReferenceFollow();
            }
        }),
        vscode.window.tabGroups.onDidChangeTabs?.(() => {
            entityReferencesWebviewProvider.setLargeFileOffer();
            refreshEntityReferenceScopeContext();
        }) || { dispose() {} },
    );
    refreshEntityReferenceScopeContext();
    const markEntityReferenceQueriesStaleForFile = filePath => {
        if (!filePath) return;
        if (parameterNavigationState.parameterReferenceDocument) invalidateParameterReferences();
        if (!entityReferenceProvider.getActiveSession()?.scanning) stopObjectReferenceFollow();
        entityReferenceProvider.markStaleForPath(filePath);
        const contextState = getMainDeckContextForDocumentPath(filePath);
        if (contextState?.state !== 'ambiguous' && contextState?.rootFile) {
            entityReferenceProvider.markStaleForRoot(contextState.rootFile);
        }
    };
    const toggleFollow = () => entityReferencesWebviewProvider.toggleFollowCursor();
    const chooseScope = () => {
        refreshEntityReferenceScopeContext();
        return entityReferencesWebviewProvider.chooseScope();
    };
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.queryLsdynaEntityId', target => {
            entityReferencesWebviewProvider.focusForm();
            if (!target?.targetKind) return inferAndQueryObjectReference();
            const normalized = normalizeIndexedEntityId(target?.id) ? target : null;
            if (normalized) return runObjectReferenceQuery(normalized, 'auto');
            entityReferencesWebviewProvider.setMessage(() => i18n.get('entityReferencesCursorUnavailable'));
            return null;
        }),
        vscode.commands.registerCommand(
            'extension.entityReferences.refresh',
            refreshCurrentObjectReference,
        ),

        vscode.commands.registerCommand('extension.entityReferences.search', () => entityReferencesWebviewProvider.search()),
        vscode.commands.registerCommand('extension.entityReferences.toggleFollow', toggleFollow),
        vscode.commands.registerCommand('extension.entityReferences.toggleFollowActive', toggleFollow),
        vscode.commands.registerCommand('extension.entityReferences.chooseScope', chooseScope),
        vscode.commands.registerCommand('extension.entityReferences.chooseProjectScope', chooseScope),
        vscode.commands.registerCommand('extension.entityReferences.setScopeFile', () => {
            refreshEntityReferenceScopeContext();
            return entityReferencesWebviewProvider.setScopePreference('file');
        }),
        vscode.commands.registerCommand('extension.entityReferences.setScopeProject', () => {
            refreshEntityReferenceScopeContext();
            return entityReferencesWebviewProvider.setScopePreference('project');
        }),
        vscode.commands.registerCommand('extension.entityReferences.pin', async target => {
            const pinned = await entityReferenceProvider.pin(target);
            if (!pinned.ok && pinned.reason === 'limit') {
                vscode.window.showWarningMessage(i18n.get('entityReferencesPinnedLimit', pinned.limit));
            }
            return pinned;
        }),
        vscode.commands.registerCommand('extension.entityReferences.unpin', async target => {
            const session = await entityReferenceProvider.unpin(target);
            if (session) { lastObjectFollowKey = ''; scheduleObjectReferenceFollow(); }
            return session;
        }),
        vscode.commands.registerCommand('extension.entityReferences.remove', target => entityReferenceProvider.remove(target)),
        vscode.commands.registerCommand('extension.entityReferences.clear', () => entityReferenceProvider.clear()),
        vscode.commands.registerCommand('extension.entityReferences.openSide', node => openEntityReferenceNode(node, true)),
        vscode.commands.registerCommand('extension.entityReferences.openCurrent', node => openEntityReferenceNode(node, false)),
        vscode.commands.registerCommand('extension.entityReferences.next', async () => {
            const next = entityReferenceProvider.nextReference();
            return next ? openEntityReferenceNode({ ...next, type: 'location', role: 'reference' }, false) : false;
        }),
        vscode.commands.registerCommand('extension.entityReferences.previous', async () => {
            const previous = entityReferenceProvider.previousReference();
            return previous ? openEntityReferenceNode({ ...previous, type: 'location', role: 'reference' }, false) : false;
        }),
    );
    const selectProject = (rootFile: string, source?: 'includes' | 'keywords') => {
        if (normalizeSnapshotRootKey(selectedProjectRoot) === normalizeSnapshotRootKey(rootFile)) return;
        selectedProjectRoot = rootFile;
        entityReferenceRefreshState.revision++;
        refreshEntityReferenceScopeContext();
        const reportError = error => logDebug(`Shared project selection failed: ${error?.message || error}`);
        if (source !== 'includes' && getIncludeTreeProvider()?.root) void getIncludeTreeProvider()?.scan(rootFile).catch(reportError);
        if (source !== 'keywords' && getKeywordIndexProvider()?._mode === 'recursive') void getKeywordIndexProvider()?.scan({ rootFile, replace: true }).catch(reportError);
    };
    return {
        entityReferencesWebviewProvider, largeFileViewerProvider, selectProject,
        refreshEntityReferenceScopeContext, markEntityReferenceQueriesStaleForFile,
        refreshStoredObjectReference, openLsdynaLocation, getSelectedProjectRoot: () => selectedProjectRoot,
    };
}
