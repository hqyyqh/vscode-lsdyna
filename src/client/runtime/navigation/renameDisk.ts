import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import type { Deck } from '../../../core/parser/parameterRename';
import { LARGE_FILE_THRESHOLD_BYTES } from '../../../core/scanner/largeFileWindowReader';
import { readRenameDeck } from '../../../core/scanner/renameDeck';
import { saveRenameBatch, type RenameBatch, type UndoBatch } from '../../../core/edit/renameBatch';
import { RenameProblem } from '../../../core/parser/parameterRename';
import { shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { fieldScanBudget } from '../presentation/fieldLocation';
import { isDocumentReadonlyForAutomaticEdit } from '../workspace';
const i18n = require('../../../core/i18n');

export type Snapshot = Deck & { document?: vscode.TextDocument; version: number; stamp: string; large: boolean };

export async function stamp(file: string) {
    const stat = await fs.stat(file, { bigint: true });
    if (!stat.isFile()) throw new RenameProblem('renameUnreadable', file);
    return { size: Number(stat.size), key: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/') };
}

// At most one large disk projection survives between commands. Never cache live documents.
let projection: { file: string; stamp: string; deck: Deck } | undefined;
export async function readSnapshot(file: string, token: vscode.CancellationToken): Promise<Snapshot> {
    if (token.isCancellationRequested) throw new vscode.CancellationError();
    const { key: before, size } = await stamp(file);
    const live = vscode.workspace.textDocuments.find(doc => !doc.isClosed && doc.uri.scheme === 'file' &&
        path.relative(doc.uri.fsPath, file) === '');
    const large = size >= LARGE_FILE_THRESHOLD_BYTES;
    const deferred = live && shouldSkipAutomaticDocumentScan(live);
    if (deferred && live.isDirty && !large) {
        const version = live.version, lines: string[] = [], yieldNeeded = fieldScanBudget();
        for (let i = 0; i < live.lineCount; i++) {
            const text = live.lineAt(i).text;
            if (text.includes('\uFFFD')) throw new RenameProblem('renameUnreadable', file);
            lines.push(text);
            if (yieldNeeded(text)) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (token.isCancellationRequested) throw new vscode.CancellationError();
                if (live.isClosed || live.version !== version) throw new RenameProblem('renameChanged', file);
            }
        }
        return { file, document: live, version, stamp: before, large, lines };
    }
    if (large || deferred || !live && size > 8 * 1024 * 1024) {
        if (live?.isDirty) throw new RenameProblem('renameDirty', file);
        const version = live?.version ?? -1;
        const deck = projection?.file === file && projection.stamp === before ? projection.deck :
            await readRenameDeck(file, token).catch(() => {
                if (token.isCancellationRequested) throw new vscode.CancellationError();
                throw new RenameProblem('renameUnreadable', file);
            });
        if ((await stamp(file)).key !== before) throw new RenameProblem('renameChanged', file);
        projection = { file, stamp: before, deck };
        if (live && (live.isClosed || live.version !== version || deck.retained.some(line =>
            line >= live.lineCount || live.lineAt(line).text !== deck.lines[line])))
            throw new RenameProblem('renameChanged', file);
        return { ...deck, document: live, version, stamp: before, large };
    }
    const document = live ?? await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const text = document.getText();
    if (text.includes('\uFFFD')) throw new RenameProblem('renameUnreadable', file);
    return { file, document, version: document.version, stamp: before, large, lines: text.split(/\r\n|\r|\n/) };
}

let last: UndoBatch | undefined;
let saving = false;

export function dirtyTarget(file: string) {
    const matches = (uri?: vscode.Uri) => uri?.scheme === 'file' && !path.relative(uri.fsPath, file);
    return vscode.workspace.textDocuments.some(d => d.isDirty && matches(d.uri)) ||
        vscode.window.tabGroups.all.some(group => group.tabs.some(t =>
            t.isDirty && matches((t.input as { uri?: vscode.Uri })?.uri)));
}

export function diskReadonly(file: string) {
    return isDocumentReadonlyForAutomaticEdit({ uri: vscode.Uri.file(file), languageId: 'lsdyna', version: 0, isClosed: false });
}

async function runBatch(rows: RenameBatch, validate: () => Promise<void>, cancelled: () => boolean, undo?: UndoBatch) {
    if (saving) throw new vscode.CancellationError();
    saving = true;
    try {
        return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
            title: i18n.get(undo ? 'renameUndoing' : 'renameSaving') }, async (progress, token) => {
            let reported = '', written = 0, lastUpdate = 0;
            const check = (file: string) => {
                if (token.isCancellationRequested || cancelled()) throw new vscode.CancellationError();
                if (dirtyTarget(file)) throw new RenameProblem('renameDirty', file);
            };
            for (const file of rows.keys()) {
                check(file);
                if (await diskReadonly(file)) throw new RenameProblem('renameReadOnly', file);
            }
            return saveRenameBatch(rows, {
                validate, check,
                progress(file, bytes) {
                    written += bytes;
                    if (reported === file && Date.now() - lastUpdate < 200) return;
                    reported = file;
                    lastUpdate = Date.now();
                    progress.report({ message: path.basename(file) + ' · ' + (written / 1048576).toFixed(1) + ' MiB' });
                },
            }, undo?.hashes);
        });
    } catch (error) {
        if (error instanceof RenameProblem || error instanceof vscode.CancellationError) throw error;
        const e = error as NodeJS.ErrnoException;
        const reason = e.code === 'ENOSPC' || e.code === 'EDQUOT' ? 'renameSpace' : 'renameWriteFailed';
        throw new RenameProblem(reason, e.path || rows.keys().next().value, -1, e.message);
    } finally { saving = false; }
}

export async function saveDirect(rows: RenameBatch, validate: () => Promise<void>, cancelled: () => boolean, from: string, to: string) {
    const saved = last = await runBatch(rows, validate, cancelled);
    const undo = i18n.get('renameUndo');
    void vscode.window.showInformationMessage(i18n.get('renameSaved', from, to, rows.size), undo).then(action => {
        if (action === undo && last === saved) void vscode.commands.executeCommand('extension.undoSavedRename');
    });
}

export async function undoSavedRename() {
    if (saving) return;
    if (!last) { void vscode.window.showInformationMessage(i18n.get('renameNoUndo')); return; }
    await runBatch(last.rows, async () => {}, () => false, last);
    last = undefined;
    void vscode.window.showInformationMessage(i18n.get('renameUndone'));
}
