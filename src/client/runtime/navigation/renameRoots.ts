import { parameterKey } from '../../../core/parser/parameterSyntax';
import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { deckMatcher } from '../../services/deckFiles';
import { RenameProblem } from '../../../core/parser/parameterRename';
import { directoryHints } from '../../../shared/displayPathLabels';
import { getContainingReferenceProjects, getMainDeckContextForDocumentPath } from '../project/projectIndexes';
import { getDocumentParameterSymbols } from '../project/projectCache';
import { getIncludeDirectiveData } from '../project/includeDirectives';
import { shouldSkipAutomaticDocumentScan } from '../presentation/documentPresentation';
import { createParameterLineScanner } from '../../../core/parser/parameterScanner';
import { fieldScanBudget } from '../presentation/fieldLocation';
import { readSnapshot } from './renameDisk';
const { collectIncludeDirectivesForRename } = require('../../../core/parser/includeScanner');
const { projectRootFile } = require('../../../core/project/mainDeckContextSelection');
const i18n = require('../../../core/i18n');

// Navigation may prefer an exact root. Edits must also consider every containing project.
export async function otherRoots(file: string, root: string) {
    const context = getMainDeckContextForDocumentPath(file);
    const candidates = [...context.candidates, ...getContainingReferenceProjects(file)].map(project => projectRootFile(project) as string);
    if (context.rootFile) candidates.push(context.rootFile);
    return (await realRoots([...new Set(candidates)])).filter(f => f !== root);
}

const localChoice = new WeakSet<vscode.TextDocument>();
const folders = new WeakMap<vscode.TextDocument, string>();

async function localScope(document: vscode.TextDocument, from: string) {
    const includes = data => Boolean(data.includeEntries.length || data.pathEntries.length);
    if (!shouldSkipAutomaticDocumentScan(document)) {
        return { hasIncludes: includes(getIncludeDirectiveData(document)),
            local: () => getDocumentParameterSymbols(document).definitions.has(parameterKey(from)) };
    }
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true,
        title: i18n.get('renameAnalyzing') }, async (_, token) => {
        const file = document.uri.fsPath;
        const { lines, retained } = await readSnapshot(file, token, document);
        const data = await collectIncludeDirectivesForRename(lines, path.dirname(file), () => token.isCancellationRequested, retained)
            .catch(() => { throw token.isCancellationRequested ? new vscode.CancellationError() : new RenameProblem('renameUnsupported', file); });
        if (includes(data)) return { hasIncludes: true, local: () => false };
        const scan = createParameterLineScanner(false), yieldNeeded = fieldScanBudget();
        let found = false;
        for (const i of retained || lines.keys()) {
            if (yieldNeeded(lines[i])) {
                await new Promise<void>(resolve => setImmediate(resolve));
                if (token.isCancellationRequested) throw new vscode.CancellationError();
            }
            if (scan(lines[i], i, false).definitions.some(def => def.normalizedName === parameterKey(from))) { found = true; break; }
        }
        return { hasIncludes: false, local: () => found };
    });
}

export function searchDirectories(document: vscode.TextDocument, roots: string[]) {
    if (localChoice.has(document)) return [];
    const selected = folders.get(document);
    return [...new Set(roots.map(root => {
        const relative = selected && path.relative(selected, root);
        if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return selected;
        return vscode.workspace.getWorkspaceFolder?.(vscode.Uri.file(root))?.uri.fsPath || path.dirname(root);
    }))];
}

const realRoots = async (files: string[]) => [...new Set(await Promise.all(files.map(f => fs.realpath(f))))];
let memory: vscode.Memento;
export function setRenameStorage(storage: vscode.Memento) { memory = storage; }
const storageKey = (doc: vscode.TextDocument) => 'rename.roots.' + doc.uri.toString();
export function forgetRenameRoots(doc: vscode.TextDocument) { localChoice.delete(doc); return memory?.update(storageKey(doc), undefined); }

// Main decks are local files. Listing them must work even when VS Code's search service is unavailable.
export async function listDeckCandidates(folder: string, recursive: boolean, token?: vscode.CancellationToken, skipped?: Set<string>) {
    const matches = deckMatcher(vscode.Uri.file(folder), recursive);
    const dirs = [folder], files: string[] = [];

    while (dirs.length) {
        if (token?.isCancellationRequested) throw new vscode.CancellationError();
        const dir = dirs.pop()!;
        try {
            for await (const entry of await fs.opendir(dir)) {
                if (recursive && entry.isDirectory()) dirs.push(path.join(dir, entry.name));
                const file = path.join(dir, entry.name);
                if (!entry.isFile() || !matches(file)) continue;
                files.push(file);
                if (!recursive && files.length === 64) return files;
            }
        } catch {
            if (skipped) skipped.add(dir);
            else if (recursive) throw new RenameProblem('renameUnreadable', dir);
        }
    }
    return files.sort();
}

async function browseRoots(document: vscode.TextDocument, directory = false) {
    const file = document.uri.fsPath;
    if (directory) {
        const folder = (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false,
            defaultUri: vscode.Uri.file(path.dirname(file)) }))?.[0];
        if (!folder || folder.scheme !== 'file') return;
        const files = await listDeckCandidates(folder.fsPath, true);
        if (!files.length) {
            void vscode.window.showInformationMessage(i18n.get('renameFolderEmpty'));
            return;
        }
        const items = files.map(file => ({ label: path.basename(file), description: path.relative(folder.fsPath, file), file }));
        const selected = await vscode.window.showQuickPick(items, { canPickMany: true, title: i18n.get('renameRoot'),
            placeHolder: i18n.get('renameSelectRoots') });
        if (selected?.length) folders.set(document, folder.fsPath);
        return selected?.map(item => item.file);
    }
    return (await vscode.window.showOpenDialog({ canSelectMany: true, defaultUri: vscode.Uri.file(path.dirname(file)),
        filters: { 'LS-DYNA': ['k', 'key', 'dyn', 'dyna', 'inc'], All: ['*'] } }))?.map(uri => uri.fsPath);
}

export function updateRoots(action: string, document: vscode.TextDocument, from: string,
    { roots, shared }: { roots: string[]; shared: { roots: string[] }[] }) {
    const related = shared.flatMap(item => item.roots);
    if (action === 'changeRoot') return chooseRoot(document, from, roots, related);
    return action === 'join' ? [...new Set([...roots, ...related])] : roots;
}

export async function chooseRoot(document: vscode.TextDocument, from: string, current?: string[], related: string[] = []): Promise<string[] | undefined> {
    const file = document.uri.fsPath;
    const context = getMainDeckContextForDocumentPath(file);
    const known = await otherRoots(file, '');
    const key = storageKey(document);
    const prior = memory?.get<string[]>(key, []) || [];
    const forcePick = !!current;
    const { hasIncludes, local } = await localScope(document, from);
    if (!known.length && !hasIncludes && !prior.length && !forcePick) {
        const defined = local();
        if (defined && localChoice.has(document)) return [await fs.realpath(file)];
        localChoice.delete(document);
        const choice = await vscode.window.showQuickPick([
            ...defined ? [{ label: i18n.get('renameLocal'), description: path.basename(file), detail: i18n.get('renameUnchecked'), mode: 'local' }] : [],
            { label: i18n.get('renamePickMain'), mode: 'files' },
            { label: i18n.get('renameFolder'), mode: 'folder' },
        ], { title: i18n.get('renameInputTitle'), placeHolder: i18n.get('renameScope') });
        if (!choice) return;
        if (choice.mode === 'local') { localChoice.add(document); return [await fs.realpath(file)]; }
        const picked = await browseRoots(document, choice.mode === 'folder');
        if (!picked?.length) return;
        const result = await realRoots(picked);
        await memory?.update(key, result);
        return result;
    }
    if (known.length || hasIncludes || prior.length) localChoice.delete(document);
    const roots = new Set<string>([...known, ...prior, ...current || [], ...related]);
    if (hasIncludes || !roots.size) roots.add(await fs.realpath(file));
    // Sibling decks are suggestions only. Never silently enlist backups or previous versions.
    if (hasIncludes || forcePick) {
        for (const f of await listDeckCandidates(path.dirname(file), false)) {
            const stat = await fs.stat(f).catch(() => undefined);
            if (!stat?.isFile() || stat.size > 512 * 1024) continue;
            const text = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && !path.relative(d.uri.fsPath, f))?.getText()
                ?? await fs.readFile(f, 'utf8').catch(() => '');
            if (/^\*INCLUDE(?:_TRANSFORM|[+-])?[ \t]*(?:\$.*)?\r?$/im.test(text)) roots.add(await fs.realpath(f));
        }
    }
    if (!forcePick && context.rootFile && roots.size === 1) return [...roots];
    if (!forcePick && prior.length === roots.size && prior.every(root => roots.has(root))) return prior;
    let selected = new Set(current || (prior.length ? prior : [...known, await fs.realpath(file)]));
    const folder = { iconPath: new vscode.ThemeIcon('folder-opened'), tooltip: i18n.get('renameFolder') };
    const browse = { iconPath: new vscode.ThemeIcon('new-file'), tooltip: i18n.get('renameBrowse') };
    while (true) {
        const picker = vscode.window.createQuickPick<vscode.QuickPickItem & { root: string }>();
        picker.buttons = [browse, folder];
        picker.canSelectMany = true;
        picker.title = i18n.get('renameRoot');
        picker.placeholder = i18n.get('renameSelectRoots');
        const hints = directoryHints([...roots]);
        picker.items = [...roots].map(root => ({ label: path.basename(root), description: hints.get(root),
            detail: root, root }));
        picker.selectedItems = picker.items.filter(item => selected.has(item.root));
        const action = await new Promise<'accept' | vscode.QuickInputButton | undefined>(resolve => {
            picker.onDidAccept(() => resolve('accept'));
            picker.onDidTriggerButton(resolve);
            picker.onDidHide(() => resolve(undefined));
            picker.show();
        });
        selected = new Set(picker.selectedItems.map(item => item.root));
        picker.dispose();
        if (!action) return;
        if (action === 'accept') break;
        const extra = await browseRoots(document, action === folder);
        for (const root of await realRoots(extra || [])) { roots.add(root); selected.add(root); }
    }
    if (!selected.size) return;
    const result = await realRoots([...selected]);
    localChoice.delete(document);
    await memory?.update(key, result);
    return result;
}
