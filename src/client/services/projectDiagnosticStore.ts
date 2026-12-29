import {
    clearStandaloneFormatContributions, getStandaloneFormatContribution, hasForegroundFormatOwnerKey,
    normalizePathKey, isFormatDiagnosticCode, onFormatDiagnosticStateChange, refreshDiagnosticLanguageInPlace, translateFormatDiagnostics,
} from './formatDiagnostics';
const path = require('path');
const vscode = require('vscode');
const i18n = require('../../core/i18n');

function visibleDiagnosticsForUriKey(uriKey: string, diagnostics: any[]): any[] {
    const hideFormat = hasForegroundFormatOwnerKey(uriKey);
    const result = [];
    for (const item of diagnostics) {
        if (hideFormat && isFormatDiagnosticCode(item?.code)) continue;
        result.push(refreshDiagnosticLanguageInPlace(item));
    }
    return result;
}

function normalizeDiagnosticsMap(diagnosticsByUri: Map<any, any[]>): Map<string, { filePath: string; diagnostics: any[] }> {
    const result = new Map();
    for (const [uriOrPath, diagnostics] of diagnosticsByUri || []) {
        const filePath = typeof uriOrPath === 'string' ? uriOrPath : uriOrPath?.fsPath;
        if (!filePath) continue;
        result.set(normalizePathKey(filePath), {
            filePath,
            diagnostics: Array.isArray(diagnostics) ? diagnostics : [],
        });
    }
    return result;
}

function collectTrackedProjectPaths(projects: Map<string, Map<string, { filePath: string; diagnostics: any[] }>>) {
    const uriKeys = new Set<string>();
    const fallbackPaths = new Map<string, string>();
    for (const projectDiagnostics of projects.values()) {
        for (const [uriKey, value] of projectDiagnostics) {
            uriKeys.add(uriKey);
            fallbackPaths.set(uriKey, value.filePath);
        }
    }
    return { uriKeys, fallbackPaths };
}

export function createProjectDiagnosticStore(
    collection: any,
    {
        onClear = undefined, resolveRootForFile = null,
    }: {
        onClear?: (root?: string) => void;
        resolveRootForFile?: ((filePath: string, rootFiles: string[]) => string | null | undefined) | null,
    } = {}
) {
    if (!collection || typeof collection.set !== 'function' || typeof collection.delete !== 'function') {
        throw new TypeError('createProjectDiagnosticStore requires a diagnostic collection');
    }

    const projects = new Map<string, Map<string, { filePath: string; diagnostics: any[] }>>();
    const projectRootFiles = new Map<string, string>();

    function republish(uriKeys: Set<string>, fallbackPaths = new Map<string, string>()): void {
        for (const uriKey of uriKeys) {
            const merged = [];
            let filePath = null;
            const contributions = [];
            for (const [rootKey, projectDiagnostics] of projects) {
                const contribution = projectDiagnostics.get(uriKey);
                if (!contribution) continue;
                filePath ||= contribution.filePath;
                contributions.push({ rootKey, contribution });
            }
            const resolvedFilePath = filePath || fallbackPaths.get(uriKey)!;
            const selectedRoot = typeof resolveRootForFile === 'function'
                ? resolveRootForFile(
                    resolvedFilePath,
                    contributions.map(({ rootKey }) => projectRootFiles.get(rootKey) || rootKey)
                )
                : undefined;
            const selectedRootKey = typeof selectedRoot === 'string'
                ? normalizePathKey(selectedRoot)
                : null;
            for (const { rootKey, contribution } of contributions) {
                if (selectedRoot === null) continue;
                if (selectedRootKey && rootKey !== selectedRootKey) continue;
                merged.push(...contribution.diagnostics);
            }
            if (!contributions.length) {
                const standalone = getStandaloneFormatContribution(uriKey);
                if (standalone) {
                    filePath ||= standalone.filePath;
                    merged.push(...standalone.diagnostics);
                }
            }
            const visible = visibleDiagnosticsForUriKey(uriKey, merged);
            const uri = vscode.Uri.file(filePath || resolvedFilePath);
            if (visible.length > 0) collection.set(uri, visible);
            else collection.delete(uri);
        }
    }

    function publish(rootFile: string, diagnosticsByUri: Map<any, any[]>): void {
        const rootKey = normalizePathKey(rootFile);
        const previous = projects.get(rootKey) || new Map();
        const next = normalizeDiagnosticsMap(diagnosticsByUri);
        projects.set(rootKey, next);
        projectRootFiles.set(rootKey, rootFile);
        const fallbackPaths = new Map();
        for (const [key, value] of previous) fallbackPaths.set(key, value.filePath);
        for (const [key, value] of next) fallbackPaths.set(key, value.filePath);
        republish(new Set([...previous.keys(), ...next.keys()]), fallbackPaths);
    }

    function clear(rootFile: string): void {
        onClear?.(rootFile);
        const rootKey = normalizePathKey(rootFile);
        const previous = projects.get(rootKey);
        if (!previous) return;
        projects.delete(rootKey);
        projectRootFiles.delete(rootKey);
        republish(new Set(previous.keys()), new Map([...previous].map(([key, value]) => [key, value.filePath])));
    }

    function refresh(filePath: string | null = null): void {
        if (filePath) {
            const uriKey = normalizePathKey(filePath);
            republish(new Set([uriKey]), new Map([[uriKey, filePath]]));
            return;
        }
        const { uriKeys, fallbackPaths } = collectTrackedProjectPaths(projects);
        republish(uriKeys, fallbackPaths);
    }

    function clearAll(): void {
        onClear?.();
        const { uriKeys, fallbackPaths } = collectTrackedProjectPaths(projects);
        projects.clear();
        projectRootFiles.clear();
        for (const standalonePath of clearStandaloneFormatContributions()) {
            const key = normalizePathKey(standalonePath);
            uriKeys.add(key);
            fallbackPaths.set(key, standalonePath);
        }
        republish(uriKeys, fallbackPaths);
    }

    const unsubscribeFormatState = onFormatDiagnosticStateChange(changedPath => {
        refresh(changedPath);
    });
    function dispose(): void {
        unsubscribeFormatState();
        clearAll();
    }

    return { publish, clear, clearAll, refresh, dispose };
}

/**
 * Collects diagnostic warnings and errors (missing files, circular dependencies)
 * mapped to project snapshot results without mutating a collection.
 *
 * @param {import('../../core/project/projectIndexer').ProjectIndexResult} snapshot - snapshot to translate.
 * @returns {Map<string, import('vscode').Diagnostic[]>} Diagnostics grouped by source file.
 */
export function collectProjectDiagnostics(snapshot) {
    const fileDiagnostics = new Map();
    if (!snapshot) return fileDiagnostics;

    const addDiag = (filePath, diag) => {
        if (!fileDiagnostics.has(filePath)) fileDiagnostics.set(filePath, []);
        fileDiagnostics.get(filePath).push(diag);
    };

    for (const record of snapshot.missingFiles || []) {
        if (!record.fromFile) continue;
        const lineIdx = record.lineIndex !== undefined ? record.lineIndex : 0;
        const start = record.startChar !== undefined ? record.startChar : 0;
        const end = record.endChar !== undefined ? record.endChar : 80;
        const range = new vscode.Range(
            new vscode.Position(lineIdx, start),
            new vscode.Position(lineIdx, end)
        );
        const diagnostic = new vscode.Diagnostic(
            range,
            i18n.get('includedFileNotFound', record.fileName),
            vscode.DiagnosticSeverity.Warning
        );
        diagnostic.source = 'lsdyna';
        diagnostic.code = 'missing-include';
        addDiag(record.fromFile, diagnostic);
    }

    for (const record of snapshot.cycles || []) {
        if (!record.fromFile) continue;
        const lineIdx = record.lineIndex !== undefined ? record.lineIndex : 0;
        const start = record.startChar !== undefined ? record.startChar : 0;
        const end = record.endChar !== undefined ? record.endChar : 80;
        const range = new vscode.Range(
            new vscode.Position(lineIdx, start),
            new vscode.Position(lineIdx, end)
        );
        const cyclePathStr = record.path ? record.path.map(p => path.basename(p)).join(' -> ') : '';
        const diagnostic = new vscode.Diagnostic(
            range,
            i18n.get('circularIncludeDependency', cyclePathStr),
            vscode.DiagnosticSeverity.Error
        );
        diagnostic.source = 'lsdyna';
        diagnostic.code = 'circular-include';
        addDiag(record.fromFile, diagnostic);
    }

    const formatSource = snapshot.fileStates instanceof Map && snapshot.fileStates.size > 0
        ? snapshot.fileStates
        : snapshot.fileIndexes instanceof Map ? snapshot.fileIndexes : null;
    if (formatSource) {
        for (const [key, record] of formatSource.entries()) {
            if (!record?.formatIssues?.length && !record?.formatIssuesOmitted) continue;
            const targetFile = record.filePath || key;
            if (!targetFile) continue;
            for (const diag of translateFormatDiagnostics(record.formatIssues, record.formatIssuesOmitted || 0)) {
                addDiag(targetFile, diag);
            }
        }
    }

    return fileDiagnostics;
}

export function publishProjectDiagnostics(snapshot, diagnosticsCollection) {
    if (!snapshot || !snapshot.files) return;
    const fileDiagnostics = collectProjectDiagnostics(snapshot);
    for (const filePath of snapshot.files) diagnosticsCollection.delete(vscode.Uri.file(filePath));
    for (const [filePath, diags] of fileDiagnostics) diagnosticsCollection.set(vscode.Uri.file(filePath), diags);
}


/** Session cache: selected manuals root → Sumatra path (or null after miss). */
