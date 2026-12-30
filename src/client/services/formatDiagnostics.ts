import type { FormatIssue } from '../../core/diagnostics/lightweightFormatScanner';

const path = require('path');
const vscode = require('vscode');
const i18n = require('../../core/i18n');

export function normalizePathKey(filePath: string): string {
    const normalized = path.normalize(filePath);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function isFormatDiagnosticCode(code: unknown): boolean {
    return typeof code === 'string' && code.startsWith('format-');
}

export function formatIssueMessage(issue: FormatIssue): string {
    switch (issue.code) {
        case 'format-utf8-bom':
            return i18n.get('formatUtf8Bom');
        case 'format-leading-nbsp':
            return i18n.get('formatLeadingNbsp');
        case 'format-keyword-leading-space':
            return i18n.get('formatKeywordLeadingSpace', issue.keyword || '*');
        case 'format-tab':
            return i18n.get(issue.keyword ? 'formatTabHeader' : 'formatTabFixed');
        case 'format-comment-indent':
            return i18n.get('formatCommentIndent');
        case 'format-solid-blank-continuation':
            return i18n.get('formatSolidBlankContinuation');
        case 'format-split-number':
            if (issue.sample && /^\d+( +\d+)+$/.test(issue.sample)) {
                return i18n.get('formatJoinedDigits', issue.field, issue.colStart, issue.colEnd, issue.sample, issue.sample.replace(/ /g, ''));
            }
            return i18n.get('formatSplitNumber', issue.field || '#', issue.colStart ?? 1, issue.colEnd ?? 1, issue.sample || '');
        case 'format-field-overflow':
            if (issue.colEnd && !issue.field) return i18n.get('formatExtraNumber', issue.startChar + 1, issue.colEnd);
            if (issue.colEnd) return i18n.get('formatPastField', issue.startChar + 1, issue.field, issue.colStart, issue.colEnd);
            return i18n.get('formatFieldOverflow', issue.field || '#', issue.width ?? 8);
    }
}

export function formatOmittedMessage(omittedCount: number): string {
    return omittedCount === 1
        ? i18n.get('formatIssuesOmittedSingular')
        : i18n.get('formatIssuesOmittedPlural', omittedCount);
}

export function translateFormatDiagnostics(issues: FormatIssue[] = [], omittedCount = 0): any[] {
    const diagnostics = [];
    for (const issue of issues || []) {
        const range = new vscode.Range(
            new vscode.Position(issue.line, issue.startChar),
            new vscode.Position(issue.line, Math.max(issue.startChar, issue.endChar)),
        );
        const severity = issue.severity === 'warning'
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Error;
        const diag = new vscode.Diagnostic(range, formatIssueMessage(issue), severity);
        diag.code = issue.code;
        diag.source = 'lsdyna';
        Object.defineProperty(diag, '_formatIssue', { value: issue, enumerable: false });
        diagnostics.push(diag);
    }
    if (omittedCount > 0) {
        const summary = new vscode.Diagnostic(
            new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0)),
            formatOmittedMessage(omittedCount),
            vscode.DiagnosticSeverity.Information,
        );
        summary.code = 'format-issues-omitted';
        summary.source = 'lsdyna';
        Object.defineProperty(summary, '_formatOmittedCount', { value: omittedCount, enumerable: false });
        diagnostics.push(summary);
    }
    return diagnostics;
}

export function refreshDiagnosticLanguageInPlace(diagnostic: any): any {
    if (diagnostic?._formatIssue) {
        diagnostic.message = formatIssueMessage(diagnostic._formatIssue);
    } else if (typeof diagnostic?._formatOmittedCount === 'number') {
        diagnostic.message = formatOmittedMessage(diagnostic._formatOmittedCount);
    }
    return diagnostic;
}

const foregroundFormatOwners = new Set<string>();
const standaloneFormatFiles = new Map<string, { filePath: string; diagnostics: any[] }>();
const listeners = new Set<(filePath: string) => void>();

export function setForegroundFormatOwner(filePath: string | null | undefined, owned: boolean): void {
    if (!filePath || typeof filePath !== 'string') return;
    const key = normalizePathKey(filePath);
    if (owned === foregroundFormatOwners.has(key)) return;
    if (owned) foregroundFormatOwners.add(key);
    else foregroundFormatOwners.delete(key);
    for (const listener of listeners) listener(filePath);
}

export function hasForegroundFormatOwnerKey(uriKey: string): boolean {
    return foregroundFormatOwners.has(uriKey);
}

export function publishStandaloneFormatDiagnostics(
    filePath: string | null | undefined,
    issues: FormatIssue[] = [],
    omittedCount = 0,
): void {
    if (!filePath || typeof filePath !== 'string') return;
    const key = normalizePathKey(filePath);
    const diagnostics = translateFormatDiagnostics(issues, omittedCount);
    if (diagnostics.length > 0) standaloneFormatFiles.set(key, { filePath, diagnostics });
    else standaloneFormatFiles.delete(key);
    for (const listener of listeners) listener(filePath);
}

export function getStandaloneFormatContribution(uriKey: string) {
    return standaloneFormatFiles.get(uriKey);
}

export function clearStandaloneFormatContributions(): string[] {
    const paths = [...standaloneFormatFiles.values()].map(item => item.filePath);
    standaloneFormatFiles.clear();
    return paths;
}

export function onFormatDiagnosticStateChange(listener: (filePath: string) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
