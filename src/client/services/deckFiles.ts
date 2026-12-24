import * as vscode from 'vscode';
import * as path from 'node:path';
import { associatedLanguage, deckExtensions, deckFilenames, deckPatterns, normalizeExtension } from '../../core/project/deckFiles';

export function customExtensions(values: unknown) {
    return Array.isArray(values) ? [...new Set(values.map(normalizeExtension)
        .filter(ext => ext && !deckExtensions.includes(ext)))] : [];
}

function legacyExtensions(uri?: vscode.Uri) {
    return customExtensions(vscode.workspace.getConfiguration('lsdyna', uri).get('additionalExtensions'));
}

function fileAssociations() {
    return vscode.workspace.getConfiguration('files').get<Record<string, string>>('associations') ?? {};
}

export function workspaceDeckPatterns() {
    return deckPatterns(legacyExtensions(), fileAssociations());
}

function matchesDeck(file: string, extensions: string[]) {
    const lower = file.toLowerCase();
    return deckFilenames.includes(path.basename(lower)) || deckExtensions.some(ext => lower.endsWith(ext)) ||
        extensions.some(ext => lower.endsWith(ext));
}

export function deckMatcher(uri: vscode.Uri, includeFragments = false) {
    const rules = fileAssociations(), extensions = legacyExtensions(uri);
    if (includeFragments) extensions.push('.inc');
    return (file: string) => {
        const language = associatedLanguage(file, rules);
        return language ? language === 'lsdyna' : matchesDeck(file, extensions);
    };
}

export function isLsdynaUri(uri: vscode.Uri) {
    return !!uri?.fsPath && deckMatcher(uri)(uri.fsPath);
}

export function isLsdynaFile(document: vscode.TextDocument) {
    return !!document?.uri && (document.languageId === 'lsdyna' || isLsdynaUri(document.uri));
}

// Only undo language changes made by the legacy setting. VS Code owns native associations.
const originalLanguage = new WeakMap<vscode.TextDocument, string>();

export function applyLegacyLanguage(doc: vscode.TextDocument) {
    const previous = originalLanguage.get(doc);
    if (!doc.uri?.fsPath || (doc.languageId === 'lsdyna' && !previous)) return;
    const language = associatedLanguage(doc.uri.fsPath, fileAssociations());
    let target: string;
    if (!language && matchesDeck(doc.uri.fsPath, legacyExtensions(doc.uri))) {
        if (doc.languageId === 'lsdyna') return;
        originalLanguage.set(doc, doc.languageId);
        target = 'lsdyna';
    } else {
        if (!previous) return;
        originalLanguage.delete(doc);
        target = language || previous;
        if (doc.languageId !== 'lsdyna' || target === doc.languageId) return;
    }
    vscode.languages.setTextDocumentLanguage(doc, target).then(undefined, err => {
        console.error('[lsdyna] Failed to set text document language:', err);
    });
}
