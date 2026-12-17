import { readyCardEditBlockIndex } from '../presentation/documentPresentation';
import { findKeywordLineForLine, isKeywordLineText, isLsdynaFile, normalizeSnapshotRootKey } from '../workspace';
import { handleOpenSemanticEvidenceCommand } from '../diagnostics/structureAnalysis';
import { activeProjectCacheEpoch, keywordManagerRefreshLine, trackKeywordManagerSourceChange } from '../project/projectCache';
import {
    documentUriIdentity, keywordStructureCatalog, nativeParameterContextForDocument,
    nativeParameterRootVersions,
} from '../navigation/parameterContext';
import {
    applyKeywordOptionViewModel, buildKeywordOptionViewModel, buildKeywordOptionsViewState,
    completeKeywordManagerInstances, isKeywordManagerUnauditedCatalogAllowed, keywordManagerEditField,
    keywordManagerHasStaging, keywordManagerInstances, keywordManagerReadFieldHelp,
    keywordManagerTypeKey, keywordOptionBlockSha256, keywordOptionEmptyViewState,
    keywordOptionsEditorForModel, keywordOptionsState, keywordSpellingFromLine,
    locateKeywordManagerSource, openKeywordManagerManual, prepareKeywordManagerInstances,
} from './keywordOptions';
import { lookupKeywordInfo } from '../hover/keywordHelp';
import { getMainDeckContextForDocumentPath } from '../project/projectIndexes';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { getCatalogInputFormCatalogV4 } = require("../../../core/semantics/catalogInputFormCatalogV4");
const { getManualSemanticCatalog } = require('../../../core/semantics/manualSemanticCatalog');
const { KeywordOptionsWebviewProvider } = require('../../KeywordOptionsWebviewProvider');

export function registerKeywordManager({ context, logDebug }) {
    let keywordOptionsWebviewProvider;
    let refreshKeywordOptionsProductView;

    let keywordOptionsModel = null;
    const keywordOptionsPinned = true;
    let keywordOptionsRefreshGeneration = 0;
    let keywordManagerDirectoryTask = null;
    const completeKeywordManagerDirectory = (document, blockIndex) => {
        const version = document.version, epoch = activeProjectCacheEpoch;
        const keyword = keywordOptionsModel?.currentKeyword;
        const previous = keywordManagerDirectoryTask;
        if (previous?.document === document && previous.version === version &&
            previous.blockIndex === blockIndex && previous.epoch === epoch && previous.keyword === keyword) return;
        const task = { document, version, blockIndex, epoch, keyword };
        keywordManagerDirectoryTask = task;
        const current = () => keywordManagerDirectoryTask === task && !document.isClosed &&
            document.version === version && activeProjectCacheEpoch === epoch &&
            keywordOptionsWebviewProvider.isOpen() && keywordOptionsModel?.uri === documentUriIdentity(document);
        void (async () => {
            await new Promise(resolve => setTimeout(resolve, 0));
            if (!current()) return;
            try {
                const prepared = await prepareKeywordManagerInstances(document, blockIndex, current, keyword);
                if (!current()) return;
                if (!prepared || !completeKeywordManagerInstances(keywordOptionsModel, document, blockIndex))
                    throw new Error('Keyword instance directory did not complete');
                keywordOptionsWebviewProvider.publishInstances(keywordOptionsModel.managerInstances, 'ready');
            } catch (error) {
                if (current()) {
                    keywordOptionsModel.directoryStatus = 'error';
                    keywordOptionsWebviewProvider.publishInstances(keywordOptionsModel.managerInstances, 'error');
                    console.warn(`[lsdyna] Keyword Manager directory failed: ${String(error)}`);
                }
            } finally {
                if (keywordManagerDirectoryTask === task) keywordManagerDirectoryTask = null;
            }
        })();
    };
    const refreshKeywordOptionsView = async (editor = vscode.window.activeTextEditor, line = null, staged: any = {}) => {
        const generation = ++keywordOptionsRefreshGeneration;
        if (!editor || !isLsdynaFile(editor.document)) {
            if (!keywordOptionsPinned) {
                keywordOptionsModel = null;
                keywordOptionsWebviewProvider?.publish(keywordOptionEmptyViewState(false));
            }
            return null;
        }
        const document = editor.document, version = document.version, epoch = activeProjectCacheEpoch;
        const requestedLine = Number.isInteger(line) ? line : editor.selection?.active?.line ?? 0;
        const blockIndex = staged.blockIndex !== undefined ? staged.blockIndex : readyCardEditBlockIndex(document);
        const isCurrent = () => generation === keywordOptionsRefreshGeneration && !document.isClosed &&
            document.version === version && editor.document === document && epoch === activeProjectCacheEpoch;
        await require('../../../core/keywordSchema').prepareKeywordSchema();
        await keywordStructureCatalog.prepare();
        if (!isCurrent()) return null;
        const keywordLine = findKeywordLineForLine(document, requestedLine);
        if (Number.isInteger(keywordLine)) {
            const keyword = keywordSpellingFromLine(document.lineAt(keywordLine).text);
            try { await getCatalogInputFormCatalogV4({ allowUnaudited: isKeywordManagerUnauditedCatalogAllowed() })
                .prepareKeyword(require("../../../core/semantics/catalogNativeFileLayout").nativeFileCatalogKeyword(keyword)); }
            catch { /* Model construction reports the catalog error without authorizing writes. */ }
            if (!isCurrent()) return null;
            const canonical = lookupKeywordInfo(keyword)?.canonicalName;
            if (canonical) {
                try { await getManualSemanticCatalog().prepareKeyword(`*${canonical}`); }
                catch { /* Model construction preserves unavailable semantic advice and planner guards. */ }
            }
        }
        await require('../../../core/keywordSchema').prepareFieldHelpTextIndex();
        // Let UI work run between cold catalog decoding and synchronous model construction.
        await new Promise(resolve => setTimeout(resolve, 0));
        if (!isCurrent()) return null;
        const sameBlock = Boolean(keywordOptionsModel && documentUriIdentity(document) === keywordOptionsModel.uri && keywordLine === keywordOptionsModel.keywordLine);
        const modelOptions = { ...staged, blockIndex, deferInstances: true, provisional: staged.provisional !== false,
            draftControlState: staged.draftControlState !== undefined ? staged.draftControlState : (sameBlock ? keywordOptionsModel?.draftControlState : {}) };
        let model = buildKeywordOptionViewModel(editor, requestedLine, modelOptions);
        const parameterContext = nativeParameterContextForDocument(document);
        for (let attempt = 0; attempt < 64 && await parameterContext.flush?.(); attempt++) {
            if (!isCurrent() || nativeParameterContextForDocument(document) !== parameterContext || attempt === 63) return null;
            model = buildKeywordOptionViewModel(editor, requestedLine, modelOptions);
        }
        if (!isCurrent() || nativeParameterContextForDocument(document) !== parameterContext) return null;
        if (!model) return null;
        model.pinned = true;
        keywordOptionsModel = model;
        if (model.inputFormSourceUnavailable) logDebug(`Field catalog loading failed: ${model.inputFormSourceError}`);
        keywordOptionsWebviewProvider?.publish(buildKeywordOptionsViewState(model));
        if (model.directoryStatus === 'loading') completeKeywordManagerDirectory(document, blockIndex);
        return model;
    };
    const refreshSelectedKeywordOptions = async () => {
        const model = keywordOptionsModel;
        const editor = keywordOptionsEditorForModel(model);
        if (!model || !editor) return null;
        const line = keywordManagerRefreshLine(model, editor.document);
        if (line === null) return null;
        const main = getMainDeckContextForDocumentPath(editor.document.uri.fsPath);
        nativeParameterRootVersions.delete(normalizeSnapshotRootKey(main.rootFile || editor.document.uri.fsPath));
        return await refreshKeywordOptionsView(editor, line, {
            fieldDrafts: {}, recordDrafts: {}, draftControlState: {},
            selectedFieldId: null, selectedFormRuleId: null, provisional: true,
        });
    };
    const keywordOptionsModelAdapter = {
        getModel: () => keywordOptionsModel,
        refreshModel: async (editor, model) => await refreshKeywordOptionsView(editor, model.keywordLine, {
            targetKeyword: model.targetKeyword,
            selection: model.selection,
            targetPostCount: model.targetPostCount,
            fieldDrafts: model.fieldDrafts,
            recordDrafts: model.recordDrafts,
            selectedFormRuleId: model.selectedFormRuleId,
            dynamicCardsSelected: model.dynamicCardsSelected,
            selectedFieldId: model.selectedFieldId,
            pinned: keywordOptionsPinned,
            provisional: true,
        }),
        markStale: (uri = null) => {
            if (!keywordOptionsModel || (uri && keywordOptionsModel.uri !== uri)) return false;
            keywordOptionsModel.stale = true;
            keywordOptionsWebviewProvider?.publish(buildKeywordOptionsViewState(keywordOptionsModel));
            return true;
        },
    };
    const validKeywordOptionsModel = async () => {
        const editor = keywordOptionsEditorForModel(keywordOptionsModel);
        if (!keywordOptionsModel || !editor) return null;
        if (keywordOptionsModel.stale || editor.document.version !== keywordOptionsModel.documentVersion) {
            keywordOptionsModelAdapter.markStale();
            return null;
        }
        return editor;
    };
    const confirmKeywordManagerTransition = async () => {
        const model = keywordOptionsModel;
        if (!keywordManagerHasStaging(model)) return 'proceed';
        const applyLabel = i18n.get('keywordOptionsApply');
        const discardLabel = i18n.get('keywordManagerDiscardDraftConfirm');
        const choice = await vscode.window.showWarningMessage(
            i18n.get('keywordManagerDiscardDraftWarning'),
            { modal: true },
            applyLabel,
            discardLabel,
        );
        if (keywordOptionsModel !== model) return null;
        if (choice === discardLabel) return 'discard';
        if (choice !== applyLabel) return false;
        const editor = keywordOptionsEditorForModel(model);
        return editor && await applyKeywordOptionViewModel(keywordOptionsModelAdapter, editor)
            ? 'applied' : null;
    };
    keywordOptionsWebviewProvider = new KeywordOptionsWebviewProvider(context.extensionPath, {
        selectDimension: async (dimensionId, values) => {
            const editor = await validKeywordOptionsModel();
            if (!editor) return false;
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                selection: { ...keywordOptionsModel.selection, [dimensionId]: values },
                targetPostCount: keywordOptionsModel.targetPostCount,
                fieldDrafts: keywordOptionsModel.fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                dynamicCardsSelected: keywordOptionsModel.dynamicCardsSelected,
                selectedFieldId: keywordOptionsModel.selectedFieldId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        selectTarget: async targetKeyword => {
            const editor = await validKeywordOptionsModel();
            if (!editor) return false;
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                targetKeyword,
                targetPostCount: keywordOptionsModel.targetPostCount,
                fieldDrafts: keywordOptionsModel.fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                dynamicCardsSelected: keywordOptionsModel.dynamicCardsSelected,
                selectedFieldId: keywordOptionsModel.selectedFieldId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        selectPostCount: async targetPostCount => {
            const editor = await validKeywordOptionsModel();
            const choice = keywordOptionsModel?.choices?.find(candidate =>
                candidate.kind === 'post-range' && candidate.targetPostCount === targetPostCount);
            if (!editor || !choice?.enabled) return false;
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                targetKeyword: keywordOptionsModel.targetKeyword,
                selection: keywordOptionsModel.selection,
                targetPostCount,
                fieldDrafts: keywordOptionsModel.fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                dynamicCardsSelected: keywordOptionsModel.dynamicCardsSelected,
                selectedFieldId: keywordOptionsModel.selectedFieldId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        updateControl: async (controlId, value) => {
            const editor = await validKeywordOptionsModel();
            const control = keywordOptionsModel?.controls?.find(candidate => candidate.controlId === controlId);
            const validBoolean = control?.kind === 'boolean' && typeof value === 'boolean';
            const validChoice = control?.kind !== 'boolean' &&
                control?.kind !== 'field' && typeof value === 'string' && (value === '' && control.emptyEnabled !== false ||
                control?.choices?.some(candidate => candidate.value === value && candidate.enabled));
            if (!editor || !control || !control.enabled || (!validBoolean && !validChoice)) {
                return false;
            }
            const draftControlState = { ...(keywordOptionsModel.draftControlState || {}) };
            if (String(value) === String(keywordOptionsModel.currentControlState?.[controlId] ?? '')) {
                delete draftControlState[controlId];
            } else {
                draftControlState[controlId] = value;
            }
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                targetKeyword: keywordOptionsModel.targetKeyword,
                selection: keywordOptionsModel.selection,
                targetPostCount: typeof value === 'string'
                    ? control.targetPostCountByValue?.[value] ?? keywordOptionsModel.targetPostCount
                    : keywordOptionsModel.targetPostCount,
                fieldDrafts: keywordOptionsModel.fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                draftControlState,
                selectedFieldId: keywordOptionsModel.selectedFieldId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        selectForm: async ruleId => {
            const editor = await validKeywordOptionsModel();
            if (!editor) return false;
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                targetKeyword: keywordOptionsModel.targetKeyword,
                selection: keywordOptionsModel.selection,
                targetPostCount: keywordOptionsModel.targetPostCount,
                fieldDrafts: keywordOptionsModel.fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                draftControlState: keywordOptionsModel.draftControlState,
                dynamicCardsSelected: keywordOptionsModel.dynamicCardsSelected,
                selectedFieldId: keywordOptionsModel.selectedFieldId,
                selectedFormRuleId: ruleId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        selectInstance: async instanceId => {
            const model = keywordOptionsModel;
            const editor = await validKeywordOptionsModel();
            if (!model || !editor || model.directoryStatus === 'error') return false;
            const document = editor.document;
            if (instanceId === model.selectedInstanceId) return model.managerInstances.some(candidate =>
                candidate.instanceId === instanceId && candidate.uri === model.uri &&
                keywordManagerTypeKey(candidate.keyword) === keywordManagerTypeKey(model.currentKeyword));
            if (model.directoryStatus === 'loading') {
                const version = document.version, blockIndex = readyCardEditBlockIndex(document);
                const isCurrent = () => keywordOptionsModel === model && !model.stale && !document.isClosed &&
                    document.version === version && model.documentVersion === version;
                if (!await prepareKeywordManagerInstances(document, blockIndex, isCurrent, model.currentKeyword) || !isCurrent() ||
                    !completeKeywordManagerInstances(model, document, blockIndex)) return false;
                keywordOptionsWebviewProvider.publishInstances(model.managerInstances, 'ready');
            }
            if (model.directoryStatus !== 'ready') return false;
            const instance = keywordManagerInstances(document, model.managerSelectionLine)
                .find(candidate => candidate.instanceId === instanceId && candidate.uri === model.uri &&
                    keywordManagerTypeKey(candidate.keyword) === keywordManagerTypeKey(model.currentKeyword));
            if (!instance) return false;
            const transition = await confirmKeywordManagerTransition();
            if (transition === false) return 'cancelled';
            if (!transition) return false;
            if (transition === 'applied') {
                // ponytail: no edit-position mapping, reconsider when switching after structural Apply is required.
                const refreshed = await refreshKeywordOptionsView(editor, model.keywordLine, {
                    fieldDrafts: {}, recordDrafts: {}, draftControlState: {}, dynamicCardsSelected: false,
                    selectedFieldId: null, provisional: true,
                });
                if (refreshed) {
                    const isCurrent = () => keywordOptionsModel === refreshed && !document.isClosed &&
                        document.version === refreshed.documentVersion;
                    await prepareKeywordManagerInstances(document, readyCardEditBlockIndex(document), isCurrent, refreshed.currentKeyword);
                    completeKeywordManagerInstances(refreshed, document, readyCardEditBlockIndex(document));
                    if (keywordOptionsModel === refreshed) keywordOptionsWebviewProvider.publish(buildKeywordOptionsViewState(refreshed));
                }
                vscode.window.showInformationMessage(i18n.get('keywordManagerAppliedReselect'));
                keywordOptionsWebviewProvider.showPanel(i18n.get('keywordManagerTitle'));
                return 'applied-reselect';
            }
            if (keywordOptionsModel !== model || model.stale || document.isClosed ||
                document.version !== model.documentVersion || keywordOptionsEditorForModel(model)?.document !== document) return false;
            const target = keywordManagerInstances(document, model.managerSelectionLine)
                .find(candidate => candidate.instanceId === instanceId && candidate.uri === model.uri &&
                    keywordManagerTypeKey(candidate.keyword) === keywordManagerTypeKey(model.currentKeyword));
            if (!target) return false;
            const refreshed = await refreshKeywordOptionsView(editor, target.line, {
                fieldDrafts: {}, recordDrafts: {}, draftControlState: {}, dynamicCardsSelected: false,
                selectedFieldId: null, provisional: true,
            });
            if (refreshed) keywordOptionsWebviewProvider.showPanel(i18n.get('keywordManagerTitle'));
            return !!refreshed;
        },
        selectField: request => keywordManagerReadFieldHelp(
            keywordOptionsModel, keywordOptionsEditorForModel(keywordOptionsModel), request),
        updateField: async (fieldId, value) => {
            const editor = await validKeywordOptionsModel();
            const field = keywordOptionsModel?.managerCards?.flatMap(card => card.fields)
                .find(candidate => candidate.fieldId === fieldId);
            if (!editor || !field?.editable || typeof value !== 'string') return false;
            if (keywordOptionsModel.helpContext?.branchEvidence === 'record-selection' ||
                keywordOptionsModel.targetLayout?.records?.some(record =>
                    record.sharedByteEditing === 'native-shared-bytes-v1' &&
                    record.fields?.some(candidate => candidate.fieldMigrationId === fieldId))) {
                const staged = keywordManagerEditField(keywordOptionsModel, fieldId, value);
                if (!staged) return false;
                return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                    targetKeyword: keywordOptionsModel.targetKeyword,
                    selection: keywordOptionsModel.selection,
                    targetPostCount: keywordOptionsModel.targetPostCount,
                    ...staged,
                    selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                    selectedFieldId: fieldId,
                    pinned: keywordOptionsPinned,
                    provisional: true,
                });
            }
            const fieldDrafts = { ...keywordOptionsModel.fieldDrafts };
            if (value.trim() === String(field.value || '').trim()) delete fieldDrafts[fieldId];
            else fieldDrafts[fieldId] = value;
            return !!await refreshKeywordOptionsView(editor, keywordOptionsModel.keywordLine, {
                targetKeyword: keywordOptionsModel.targetKeyword,
                selection: keywordOptionsModel.selection,
                targetPostCount: keywordOptionsModel.targetPostCount,
                fieldDrafts,
                recordDrafts: keywordOptionsModel.recordDrafts,
                selectedFormRuleId: keywordOptionsModel.selectedFormRuleId,
                dynamicCardsSelected: keywordOptionsModel.dynamicCardsSelected,
                selectedFieldId: fieldId,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        locateSource: async () => {
            const model = keywordOptionsModel;
            const editor = keywordOptionsEditorForModel(model);
            if (!model || !editor) return false;
            const line = keywordManagerRefreshLine(model, editor.document);
            if (line === null) return false;
            if (!model.stale) return locateKeywordManagerSource(model, editor);
            const source = await vscode.window.showTextDocument(editor.document, { preserveFocus: false });
            source.selection = new vscode.Selection(line, 0, line, 0);
            source.revealRange(new vscode.Range(line, 0, line, 0));
            return true;
        },
        openManual: async (conditionId, evidenceId) => {
            const editor = await validKeywordOptionsModel();
            if (!editor) return false;
            if (conditionId !== undefined || evidenceId !== undefined) {
                const group = keywordOptionsModel.manualConditions?.find(item => item.id === conditionId);
                const evidence = group?.evidence.find(item => item.evidenceId === evidenceId);
                if (!evidence) return false;
                const result = await handleOpenSemanticEvidenceCommand(context, {
                    keyword: keywordOptionsModel.manualConditionKeyword, ruleId: evidence.ruleId, evidenceId: evidence.evidenceId });
                return result?.status === 'resolved';
            }
            return openKeywordManagerManual(keywordOptionsModel);
        },
        apply: async () => {
            const editor = await validKeywordOptionsModel();
            if (!editor) return false;
            const keywordLine = keywordOptionsModel.keywordLine;
            if (!await applyKeywordOptionViewModel(keywordOptionsModelAdapter, editor)) return false;
            return !!await refreshKeywordOptionsView(editor, keywordLine, {
                fieldDrafts: {},
                draftControlState: {},
                dynamicCardsSelected: false,
                selectedFieldId: null,
                pinned: keywordOptionsPinned,
                provisional: true,
            });
        },
        reset: async () => {
            if (keywordOptionsModel?.directoryStatus === 'error' && keywordManagerHasStaging(keywordOptionsModel)) {
                if (!await confirmKeywordManagerTransition()) return false;
            }
            return !!await refreshSelectedKeywordOptions();
        },
        togglePin: () => {
            return true;
        },
        panelDisposed: () => { keywordOptionsRefreshGeneration++; keywordManagerDirectoryTask = null; },
    }, keywordOptionEmptyViewState(false));
    context.subscriptions.push(keywordOptionsWebviewProvider);
    refreshKeywordOptionsProductView = () => {
        keywordOptionsWebviewProvider.setPanelTitle(i18n.get('keywordManagerTitle'));
        if (keywordOptionsModel) keywordOptionsWebviewProvider.publish(buildKeywordOptionsViewState(keywordOptionsModel));
        else keywordOptionsWebviewProvider.publish(keywordOptionEmptyViewState(keywordOptionsPinned));
    };
    keywordOptionsState.keywordOptionsViewControllerRef = {
        open: async (editor = vscode.window.activeTextEditor, requestedLine = null) => {
            const requested = Number.isInteger(requestedLine)
                ? requestedLine : editor?.selection?.active?.line ?? 0;
            const nextKeywordLine = editor && isKeywordLineText(editor.document.lineAt(requested).text)
                ? requested : editor ? findKeywordLineForLine(editor.document, requested) : null;
            const sameDraftBlock = keywordManagerHasStaging(keywordOptionsModel) && editor &&
                documentUriIdentity(editor.document) === keywordOptionsModel.uri &&
                nextKeywordLine === keywordOptionsModel.keywordLine &&
                keywordOptionsModel.session?.blockSha256 === keywordOptionBlockSha256(
                    editor.document, keywordOptionsModel.keywordLine, keywordOptionsModel.blockEnd,
                );
            if (sameDraftBlock) {
                const resumeDirectory = keywordOptionsModel.directoryStatus !== 'ready';
                if (resumeDirectory) keywordOptionsModel.directoryStatus = 'loading';
                keywordOptionsWebviewProvider.publish(buildKeywordOptionsViewState(keywordOptionsModel));
                keywordOptionsWebviewProvider.showPanel(i18n.get('keywordManagerTitle'));
                if (resumeDirectory) completeKeywordManagerDirectory(editor.document, readyCardEditBlockIndex(editor.document));
                return keywordOptionsModel;
            }
            if (keywordManagerHasStaging(keywordOptionsModel) && !await confirmKeywordManagerTransition()) return null;
            keywordOptionsWebviewProvider.publish({ ...keywordOptionEmptyViewState(keywordOptionsPinned), status: 'loading' });
            const openingGeneration = keywordOptionsRefreshGeneration + 1;
            try {
                keywordOptionsWebviewProvider.showPanel(i18n.get('keywordManagerTitle'));
                const model = await refreshKeywordOptionsView(editor, requestedLine, {
                    pinned: keywordOptionsPinned, draftControlState: {}, fieldDrafts: {}, recordDrafts: {}, selectedFormRuleId: null, selectedFieldId: null,
                });
                if (!model && openingGeneration === keywordOptionsRefreshGeneration) {
                    keywordOptionsWebviewProvider.publish(keywordOptionEmptyViewState(keywordOptionsPinned));
                    vscode.window.showInformationMessage(i18n.get('noKeywordAtCursor'));
                }
                return model;
            } catch (error) {
                console.warn(`[lsdyna] Keyword Manager panel unavailable: ${String(error)}`);
                if (openingGeneration === keywordOptionsRefreshGeneration) keywordOptionsWebviewProvider.publish({
                    ...keywordOptionEmptyViewState(keywordOptionsPinned), status: 'error',
                    message: `${i18n.get('keywordManagerTitle')}: ${String(error)}`,
                });
                return null;
            }
        },
    };
    context.subscriptions.push({ dispose: () => {
        keywordOptionsState.keywordOptionsViewControllerRef = null;
    } });
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.keywordOptions.stage', async choiceId => {
            const model = keywordOptionsModel;
            const editor = vscode.window.activeTextEditor;
            if (!model || !editor || model.stale || documentUriIdentity(editor.document) !== model.uri ||
                editor.document.version !== model.documentVersion) {
                keywordOptionsModelAdapter.markStale();
                return null;
            }
            const choice = model.choices.find(candidate => candidate.id === choiceId);
            if (!choice?.enabled) return null;
            const staged = {
                targetKeyword: choice.kind === 'spelling' ? choice.targetKeyword : model.targetKeyword,
                targetPostCount: choice.kind === 'post-range' ? choice.targetPostCount : model.targetPostCount,
                selection: choice.kind === 'spelling' ? undefined : model.selection,
                fieldDrafts: model.fieldDrafts,
                dynamicCardsSelected: model.dynamicCardsSelected,
                selectedFieldId: model.selectedFieldId,
                pinned: keywordOptionsPinned,
                provisional: model.provisional === true,
            };
            return await refreshKeywordOptionsView(editor, model.keywordLine, staged);
        }),
        vscode.commands.registerCommand('extension.keywordOptions.apply', async () => {
            const editor = await validKeywordOptionsModel();
            return editor ? applyKeywordOptionViewModel(keywordOptionsModelAdapter, editor) : false;
        }),
        vscode.commands.registerCommand('extension.keywordOptions.reset', refreshSelectedKeywordOptions),
        vscode.commands.registerCommand('extension.keywordOptions.refresh', async () => {
            if (keywordManagerHasStaging(keywordOptionsModel) && !await confirmKeywordManagerTransition()) return null;
            return await refreshSelectedKeywordOptions();
        }),
        vscode.commands.registerCommand('extension.keywordOptions.togglePin', () => {
            return true;
        }),
        vscode.commands.registerCommand('extension.keywordOptions.openEvidence', () => {
            const model = keywordOptionsModel;
            return model ? vscode.commands.executeCommand('extension.manual.pickPackChapter', model.targetKeyword, 'reader') : null;
        }),
        vscode.workspace.onDidChangeTextDocument(event => {
            const model = keywordOptionsModel;
            if (!model || documentUriIdentity(event.document) !== model.uri || !event.contentChanges.length) return;
            keywordOptionsRefreshGeneration++;
            keywordManagerDirectoryTask = null;
            trackKeywordManagerSourceChange(model, event);
            if (!model.stale) keywordOptionsModelAdapter.markStale(model.uri);
        }),
    );
    return { keywordOptionsWebviewProvider, refreshKeywordOptionsProductView };
}
