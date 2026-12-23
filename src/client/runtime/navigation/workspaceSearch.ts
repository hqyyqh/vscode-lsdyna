import { prepareNavigationField } from '../hover/fieldContext';
import { getFileIndexForDocument, isLsdynaFile, logDebug, normalizeFileIndexKey } from '../workspace';
import { fieldReferenceAtPosition } from './referenceNavigation';
import {
    getMainDeckContextForDocumentPath,
} from '../project/projectIndexes';
import {
    getLsdynaConfigurationValue,
} from '../configuration';
const vscode = require('vscode');
const { buildProjectReferenceIndex, analyzeReference } = require('../../../core/references/projectReferenceIndex');
const {
    buildWorkspaceSearchFilesToInclude,
    effectiveWorkspaceSearchId,
} = require('../../../core/references/workspaceReferenceSearch');
const i18n = require('../../../core/i18n');

function workspaceReferenceSearchPosition(editor, target) {
    if (!editor || !editor.document) return null;
    const payload = target && typeof target === 'object' ? target : null;
    if (!payload) return editor.selection && editor.selection.active || null;

    const documentPath = editor.document.uri && editor.document.uri.fsPath;
    if (typeof payload.filePath !== 'string' || !documentPath ||
        normalizeFileIndexKey(payload.filePath) !== normalizeFileIndexKey(documentPath)) {
        return null;
    }
    if (Number.isInteger(payload.documentVersion) &&
        Number.isInteger(editor.document.version) &&
        payload.documentVersion !== editor.document.version) {
        return null;
    }
    if (!Number.isInteger(payload.lineIndex) || !Number.isInteger(payload.character) ||
        payload.lineIndex < 0 || payload.lineIndex >= editor.document.lineCount ||
        payload.character < 0) {
        return null;
    }
    return new vscode.Position(payload.lineIndex, payload.character);
}

function resolveWorkspaceReferenceSearch(document, position, options: any = {}) {
    const source = fieldReferenceAtPosition(document, position, options);
    if (!source) return null;

    const mainDeckContext = getMainDeckContextForDocumentPath(document.uri.fsPath);
    let analysis = null;
    if (mainDeckContext.state !== 'ambiguous' && mainDeckContext.project) {
        analysis = analyzeReference(
            mainDeckContext.project.referenceIndex,
            source.referenceValue,
            source.referenceValue.targetKinds || source.referenceInfo.targetKinds,
            {
                projectScoped: true,
                documentPath: document.uri.fsPath,
                lineIndex: position.line,
                targetDefinitions: source.referenceValue.targetDefinitions ||
                    source.referenceInfo.targetDefinitions,
            }
        );
    } else if (['parameter', 'expression'].includes(source.referenceValue.kind)) {
        const fileIndex = getFileIndexForDocument(document);
        const liveIndexIsCurrent = !document.isDirty ||
            (fileIndex && Number.isInteger(fileIndex.documentVersion) &&
                fileIndex.documentVersion === document.version);
        if (fileIndex && liveIndexIsCurrent && Array.isArray(fileIndex.parameterEvents)) {
            const referenceIndex = buildProjectReferenceIndex({
                rootFile: document.uri.fsPath,
                files: [document.uri.fsPath],
                fileIndexes: new Map([[document.uri.fsPath, fileIndex]]),
            });
            analysis = analyzeReference(
                referenceIndex,
                source.referenceValue,
                source.referenceValue.targetKinds || source.referenceInfo.targetKinds,
                {
                    projectScoped: false,
                    documentPath: document.uri.fsPath,
                    lineIndex: position.line,
                    targetDefinitions: source.referenceValue.targetDefinitions ||
                        source.referenceInfo.targetDefinitions,
                }
            );
        }
    }
    let id = effectiveWorkspaceSearchId(source.referenceValue, analysis);
    // Provisional workspace search may still use the literal numeric cell when
    // project roots are ambiguous; no semantic target is claimed by this search.
    if (id === null && !analysis && source.referenceValue.kind === 'numeric') {
        const literal = Number.parseInt(String(source.rawValue || '').trim(), 10);
        if (Number.isSafeInteger(literal) && literal > 0) id = literal;
    }
    if (id === null) {
        return { source, analysis, unavailableReason: 'reference-id-unresolved' };
    }
    return { source, analysis, id };
}

async function handleWorkspaceReferenceSearchCommand(target = null) {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isLsdynaFile(editor.document)) {
        vscode.window.setStatusBarMessage(i18n.get('workspaceReferenceSearchSourceInactive'), 6000);
        return null;
    }
    const position = workspaceReferenceSearchPosition(editor, target);
    if (!position) {
        vscode.window.setStatusBarMessage(i18n.get('workspaceReferenceSearchSourceInactive'), 6000);
        return null;
    }
    if (target && typeof target.projectRootFile === 'string' && target.projectRootFile) {
        const currentContext = getMainDeckContextForDocumentPath(editor.document.uri.fsPath);
        if (!currentContext.project ||
            normalizeFileIndexKey(currentContext.rootFile) !==
                normalizeFileIndexKey(target.projectRootFile)) {
            vscode.window.setStatusBarMessage(i18n.get('workspaceReferenceSearchUnavailable'), 6000);
            return null;
        }
    }

    if (!await prepareNavigationField(editor.document, position) || vscode.window.activeTextEditor !== editor) return null;
    const resolved = resolveWorkspaceReferenceSearch(editor.document, position);
    if (!resolved || !Number.isSafeInteger(resolved.id)) {
        const key = resolved && resolved.unavailableReason === 'project-root-ambiguous'
            ? 'workspaceReferenceSearchAmbiguousContext'
            : 'workspaceReferenceSearchUnavailable';
        vscode.window.setStatusBarMessage(i18n.get(key), 6000);
        return null;
    }

    const configuredExtensions = getLsdynaConfigurationValue(
        'additionalExtensions',
        ['.k', '.key', '.dyna'],
        editor.document.uri
    );
    const filesToInclude = buildWorkspaceSearchFilesToInclude(configuredExtensions);
    vscode.window.setStatusBarMessage(
        i18n.get('workspaceReferenceSearchStatus', resolved.id),
        8000
    );
    const searchArgs = {
        query: String(resolved.id),
        triggerSearch: true,
        isRegex: false,
        isCaseSensitive: false,
        matchWholeWord: true,
        filesToInclude,
    };
    try {
        await vscode.commands.executeCommand('workbench.action.findInFiles', searchArgs);
    } catch (error) {
        logDebug(`workspace reference search failed: ${error && error.message ? error.message : error}`);
        vscode.window.setStatusBarMessage(i18n.get('workspaceReferenceSearchFailed'), 6000);
        return null;
    }
    return { id: resolved.id, searchArgs };
}

export {
    workspaceReferenceSearchPosition,
    resolveWorkspaceReferenceSearch,
    handleWorkspaceReferenceSearchCommand,
};
