import * as vscode from 'vscode';
import * as path from 'path';
import { LargeFileEditDocument } from '../core/edit/largeFileEditDocument';
const i18n = require('../core/i18n');

export class LargeFileDocument implements vscode.CustomDocument {
    readonly edits: LargeFileEditDocument;
    constructor(readonly uri: vscode.Uri, storage: string) { this.edits = new LargeFileEditDocument(uri.fsPath, storage); }
    static async open(uri: vscode.Uri, storage: string, context?: vscode.CustomDocumentOpenContext): Promise<LargeFileDocument> {
        const document = new LargeFileDocument(uri, storage);
        try {
            if (context?.backupId) {
                const pending = await document.edits.restore(context.backupId);
                if (pending !== undefined) {
                    if (!pending || !Number.isSafeInteger(pending.firstLine) || !Number.isSafeInteger(pending.lastLine) || typeof pending.text !== 'string')
                        throw new Error(i18n.get('largeFileEditConflict'));
                    const record = await document.edits.prepare(pending.firstLine, pending.lastLine);
                    await document.edits.apply(record, pending.text);
                }
            }
            return document;
        } catch (error) { await document.edits.dispose(); throw error; }
    }

    private assertWritable() {
        if (hasDirtyText(this.uri))
            throw new Error(i18n.get('largeFileUnsavedText'));
    }
    async save(): Promise<void> {
        // Restored unapplied drafts must not overwrite the source through auto-save.
        if (this.edits.dirty) throw new Error(i18n.get('largeFileRecoverySaveAs'));
    }
    async saveAs(destination: vscode.Uri, token: vscode.CancellationToken): Promise<void> {
        try {
            if (keyForUri(destination) === keyForUri(this.uri)) {
                if (this.edits.dirty) throw new Error('largeFileRecoverySaveAs');
                this.assertWritable();
            }
            if (destination.scheme !== 'file' || hasDirtyText(destination)) throw new Error('largeFileEditConflict');
            await this.edits.save(destination.fsPath, () => token.isCancellationRequested);
        } catch (error) { throw editError(error); }
    }
    dispose(): void { void this.edits.dispose().catch(console.error); }
}

export function keyForUri(uri: vscode.Uri): string {
    const value = path.resolve(uri.fsPath);
    return process.platform === 'win32' ? value.toLocaleLowerCase() : value;
}

export function hasDirtyText(uri: vscode.Uri): boolean {
    return vscode.workspace.textDocuments.some(doc => doc.isDirty && keyForUri(doc.uri) === keyForUri(uri)) ||
        !!vscode.window.tabGroups?.all?.some(group => group.tabs.some(tab => tab.isDirty &&
            typeof vscode.TabInputText === 'function' && tab.input instanceof vscode.TabInputText &&
            keyForUri(tab.input.uri) === keyForUri(uri)));
}

export function editError(error: unknown): Error {
    const key = error instanceof Error ? error.message : '';
    if (!/^largeFile(?:Edit[A-Za-z]+|RecoverySaveAs)$/.test(key)) console.error('[lsdyna] Large-file edit operation failed:', error);
    return new Error(/^largeFile(?:Edit[A-Za-z]+|RecoverySaveAs)$/.test(key) ? i18n.get(key) : i18n.get('largeFileEditFailed'));
}
