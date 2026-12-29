import * as fs from 'fs';
import * as vscode from 'vscode';
import * as path from 'path';
import { checkIncludes, sameBytes, type Conflict } from '../../core/project/includeConflicts';
import { directoryHints, displayPathLabels } from '../../shared/displayPathLabels';
import { normalizePathKey } from './formatDiagnostics';
import { collectProjectDiagnostics } from './projectDiagnosticStore';
import { pathAction } from './pathQuickPick';
const i18n = require('../../core/i18n');
const t = (...args: any[]) => i18n.get(...args);

type Location = { root: string; file: string; line: number; resolved?: string };
const command = 'extension.includeMatch';
const setting = 'lsdyna.diagnostics.includePathConflicts';
const enabled = () => vscode.workspace.getConfiguration().get(setting, true);
const key = (file, line) => normalizePathKey(file) + ':' + line;
const escapeTitle = (text: string) => String(text || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
type Changes = readonly vscode.TextDocumentContentChangeEvent[];
const projects = new Map<string, {
    matches: Map<string, Conflict>;
    refresh(): void;
    start(): void;
    edit(file: string, changes: Changes): void;
}>();

export function conflictAt(at: Location) {
    return at && projects.get(normalizePathKey(at.root))?.matches.get(key(at.file, at.line));
}

export function appendMatchHover(md: vscode.MarkdownString, at: Location, row: Conflict) {
    const labels = displayPathLabels([row.filePath, ...row.alternatives]);
    const args = (action: string, file?: string) => 'command:' + command + '?' +
        encodeURIComponent(JSON.stringify([{ ...at, resolved: row.filePath }, action, file]));
    const fileLink = (file: string) => {
        md.appendMarkdown('  \n[$(folder-opened)](' + args('folder', file) + ' "' + escapeTitle(t('openFolder')) + '") ');
        md.appendMarkdown('[').appendText(labels.get(file)).appendMarkdown('](' + args('open', file) + ' "' + escapeTitle(file) + '")');
        if (file !== row.filePath) {
            md.appendMarkdown(' &nbsp; [$(diff)](' + args('compare', file) + ' "' + escapeTitle(t('matchCompareWithCurrent')) + '")');
        }
    };
    if (row.identical) md.appendMarkdown('$(check) ' + t('matchIdenticalBadge') + '\n\n');
    md.appendMarkdown('**' + t('matchCurrent') + '**');
    fileLink(row.filePath);
    md.appendMarkdown('\n\n**' + t('matchOthers') + '**');
    row.alternatives.slice(0, 2).forEach(fileLink);
    if (row.alternatives.length > 2) {
        md.appendMarkdown('\n\n[' + t('matchAll', row.alternatives.length + 1) + '](' + args('list') + ')');
    }
    return md;
}

export function matchHover(at: Location, row: Conflict) {
    const md = new vscode.MarkdownString();
    md.isTrusted = { enabledCommands: [command] };
    md.supportThemeIcons = true;
    return appendMatchHover(md, at, row);
}

function publish(store, root, base, matches: Map<string, Conflict>, unavailable, declarations) {
    const result = new Map<string, any[]>(base);
    function add(file, diag) {
        if (result.get(file) === base.get(file)) result.set(file, [...(base.get(file) || [])]);
        result.get(file).push(diag);
    }
    for (const dir of unavailable) {
        const at = declarations.get(normalizePathKey(dir));
        if (!at) continue;
        const diag = new vscode.Diagnostic(new vscode.Range(at.lineIndex, at.startChar, at.lineIndex, at.endChar),
            t('matchUnavailable', dir), vscode.DiagnosticSeverity.Information);
        diag.source = 'lsdyna';
        diag.code = 'include-path-unavailable';
        add(at.file, diag);
    }
    for (const row of matches.values()) {
        const { fromFile, lineIndex, startChar, endChar, alternatives, fileName } = row;
        const diag = new vscode.Diagnostic(new vscode.Range(lineIndex, startChar ?? 0, lineIndex, endChar ?? fileName.length),
            t(row.identical ? 'matchSame' : 'matchWarning', alternatives.length + 1, path.basename(fileName)),
            row.identical ? vscode.DiagnosticSeverity.Information : vscode.DiagnosticSeverity.Warning);
        diag.source = 'lsdyna';
        diag.code = 'include-path-conflict';
        add(fromFile, diag);
    }
    store.publish(root, result);
}

async function ensureFile(file: string): Promise<boolean> {
    try {
        if ((await fs.promises.stat(file)).isFile()) return true;
    } catch {}
    vscode.window.showWarningMessage?.(t('matchMissing', path.basename(file)));
    return false;
}

async function pickMatchFile(files: string[], action: string) {
    const candidates = files.slice(action === 'list' ? 0 : 1);
    const labels = displayPathLabels(files);
    const currentLabel = labels.get(files[0]);
    const placeHolder = action === 'list'
        ? t('matchPickOpenPlaceholder')
        : t('matchPickComparePlaceholder', currentLabel);
    const title = path.basename(files[0]);
    const folderBtn = { iconPath: new vscode.ThemeIcon('folder-opened'), tooltip: t('openFolder'), kind: 'folder' };
    const compareBtn = { iconPath: new vscode.ThemeIcon('diff'), tooltip: t('matchCompareWithCurrent'), kind: 'compare' };
    const items = candidates.map(file => {
        const copy = pathAction(file);
        return {
            label: labels.get(file),
            description: file === files[0] ? t('matchCurrent') : '',
            file,
            buttons: [
                ...(action === 'list' && file !== files[0] ? [compareBtn] : []),
                folderBtn,
                ...copy.buttons.map(button => ({ ...button, kind: 'copy' })),
            ],
        };
    });
    const pick = vscode.window.createQuickPick<typeof items[number]>();
    pick.title = title;
    pick.placeholder = placeHolder;
    pick.matchOnDescription = true;
    pick.items = items;
    try {
        return await new Promise<{ file: string; action: string } | undefined>(resolve => {
            pick.onDidTriggerItemButton(async ({ item, button }: any) => {
                if (button.kind === 'copy') {
                    try { await vscode.env.clipboard.writeText(item.file); }
                    catch { void vscode.window.showErrorMessage?.(t('pickerCopyPathFailed')); }
                    return;
                }
                resolve({ file: item.file, action: button.kind });
                pick.hide();
            });
            pick.onDidAccept(() => {
                const selected = pick.selectedItems[0];
                resolve(selected ? { file: selected.file, action } : undefined);
                pick.hide();
            });
            pick.onDidHide(() => resolve(undefined));
            pick.show();
        });
    } finally {
        pick.dispose();
    }
}

async function act(arg, action = 'compare', target?: string) {
    const at: Location = arg?.matchLocation || arg;
    const row = at?.root && at.file && conflictAt(at);
    if (!row || (at.resolved && at.resolved !== row.filePath) ||
        (arg.matchLocation && normalizePathKey(arg.filePath) !== normalizePathKey(row.filePath))) return;
    const files = [row.filePath, ...row.alternatives];
    if (!target && (action === 'list' || action === 'compare' && files.length > 2)) {
        const picked = await pickMatchFile(files, action);
        if (!picked || conflictAt(at) !== row) return;
        target = picked.file;
        action = picked.action;
    }
    const other = target ?? (action === 'compare' ? files[1] : undefined);
    if (!other || !files.includes(other)) return;
    if (action === 'open' || action === 'list') return vscode.commands.executeCommand('extension.openLsdynaLocation', other);
    if (!await ensureFile(other) || conflictAt(at) !== row) return;
    if (action === 'folder') {
        try { return await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(other)); }
        catch { return vscode.window.showWarningMessage(t('failedToRevealFolder', path.basename(other))); }
    }
    if (action !== 'compare' || other === row.filePath || !await ensureFile(row.filePath) || conflictAt(at) !== row) return;
    const hints = directoryHints([row.filePath, other]);
    const title = path.basename(row.filePath) + ' · ' + hints.get(row.filePath) + ' ↔ ' + hints.get(other);
    try { await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(row.filePath), vscode.Uri.file(other), title); }
    catch { return vscode.window.showWarningMessage(t('matchCompareFailed', path.basename(other))); }

    // A pair proves equality of the whole group only when it has exactly two members.
    if (files.length !== 2) return;
    const fileKeys = new Set(files.map(normalizePathKey));
    const current = () => conflictAt(at) === row && !vscode.workspace.textDocuments.some(doc =>
        doc.isDirty && fileKeys.has(normalizePathKey(doc.uri.fsPath)));
    if (!current()) return;
    const identical = await sameBytes(row.filePath, other, current).catch(() => false);
    if (current() && Boolean(row.identical) !== identical) {
        row.identical = identical;
        projects.get(normalizePathKey(at.root))?.refresh();
    }
}

function affected(first: number, last: number, changes: Changes) {
    return changes.some(({range, text}) => {
        if (!range) return true;
        if (range.start.line > last) return false;
        return range.end.line >= first || range.end.line !== range.start.line || /[\r\n]/.test(text);
    });
}

function scan(store, tree, {rootFile, graph, effectiveSearchPathsByFile, fileStates, fileIndexes}: any, base, token) {
    const root = normalizePathKey(rootFile);
    const rows = graph?.includeOccurrences || [];
    const paths = effectiveSearchPathsByFile;
    const declarations = new Map();
    const pathLines = new Map<string, { keywordLine?: number; lineIndex: number; endLineIndex?: number }[]>();
    const sources = new Map<string, { fromFile: string; keywordLine?: number; lineIndex: number; endLineIndex?: number }[]>();
    for (const row of rows) {
        const file = normalizePathKey(row.fromFile);
        if (!sources.has(file)) sources.set(file, []);
        sources.get(file).push(row);
    }
    for (const [file, state] of fileStates || fileIndexes || []) {
        const entries = state.pathDeclarations || state.pathEntries || [];
        if (entries.length) pathLines.set(normalizePathKey(file), entries);
        for (const at of entries) {
            if (at?.searchPath) declarations.set(normalizePathKey(at.searchPath), { ...at, file });
        }
    }
    let unavailable = new Set<string>();
    const matches = new Map<string, Conflict>();
    let revision = 0;
    const invalid = new Set<string>();
    const entry = { matches, refresh() {
        publish(store, rootFile, base, matches, unavailable, declarations);
        const treeRoot = tree()?.root?.filePath;
        if (treeRoot && normalizePathKey(treeRoot) === root) tree().refresh();
    }, edit(file: string, changes: Changes) {
        const upstream = pathLines.get(file)?.some(at => affected(at.keywordLine ?? at.lineIndex - 1,
            at.endLineIndex ?? at.lineIndex, changes)) ||
            (sources.has(file) || file === root) && changes.some(c => /^\s*\*INCLUDE_PATH/im.test(c.text));
        if (upstream) {
            // Inherited paths may also change in descendants. Wait for the new graph.
            projects.delete(root);
            matches.clear();
            unavailable.clear();
            entry.refresh();
            return;
        }
        let changed = false;
        for (const row of sources.get(file) || []) {
            if (!affected(row.keywordLine ?? row.lineIndex, row.endLineIndex ?? row.lineIndex, changes)) continue;
            const id = key(row.fromFile, row.lineIndex);
            invalid.add(id);
            if (matches.delete(id)) changed = true;
        }
        for (const row of matches.values()) {
            if (row.identical && [row.filePath, ...row.alternatives].some(p => normalizePathKey(p) === file)) {
                row.identical = false;
                changed = true;
            }
        }
        if (changed) entry.refresh();
    }, start() {
        const version = ++revision;
        const current = () => projects.get(root) === entry && revision === version && !token?.isCancellationRequested;
        if (matches.size || unavailable.size) { matches.clear(); unavailable.clear(); entry.refresh(); }
        if (!enabled() || !paths?.size || !rows.length) return;
        void checkIncludes(rows, paths, current).then(({ conflicts, unavailable: skipped }) => {
            if (!current()) return;
            unavailable = skipped;
            for (const row of conflicts) {
                const id = key(row.fromFile, row.lineIndex);
                if (!invalid.has(id)) matches.set(id, row);
            }
            if (matches.size || unavailable.size) entry.refresh();
        }).catch(console.error);
    }};
    projects.set(root, entry);
    store.publish(rootFile, base);
    entry.start();
}

export function registerIncludeChecks(context, store, tree, rootFor) {
    function locate(document, line) {
        const file = document.uri.fsPath;
        const root = rootFor(file).rootFile;
        if (root) return { root, file, line };
    }

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.includeMatch', act),
        vscode.languages.registerCodeActionsProvider({language: 'lsdyna'}, {
            provideCodeActions(doc, range, ctx) {
                const diag = ctx.diagnostics.find(d => d.code === 'include-path-conflict' && d.range.intersection(range));
                if (!diag) return [];
                const at = locate(doc, diag.range.start.line);
                const row = conflictAt(at);
                if (!row) return [];
                const pair = row.alternatives.length === 1;
                return [
                    { title: t(pair ? 'matchCompare' : 'matchPick'), action: 'compare' },
                    { title: pair ? t('matchOpen') : t('matchAll', row.alternatives.length + 1), action: pair ? 'open' : 'list' },
                ].map(({ title, action }) => {
                    const item = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
                    item.diagnostics = [diag];
                    item.command = { command, title: item.title, arguments: [{ ...at, resolved: row.filePath }, action, pair ? row.alternatives[0] : undefined] };
                    return item;
                });
            }
        }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
        vscode.workspace.onDidChangeConfiguration(e => {
            const langChanged = e.affectsConfiguration('lsdyna.language');
            if (langChanged) i18n.updateLanguage?.();
            if (e.affectsConfiguration(setting)) {
                for (const entry of projects.values()) entry.start();
            } else if (langChanged) {
                for (const entry of projects.values()) entry.refresh();
            }
        }),
        vscode.workspace.onDidChangeTextDocument(({document, contentChanges}) => {
            if (!contentChanges.length) return;
            const fileKey = normalizePathKey(document.uri.fsPath);
            for (const entry of projects.values()) entry.edit(fileKey, contentChanges);
        }),
        { dispose: () => projects.clear() });
    return (snapshot, token) => scan(store, tree, snapshot, collectProjectDiagnostics(snapshot), token);
}

export function clearIncludeChecks(root?: string) {
    if (root) projects.delete(normalizePathKey(root));
    else projects.clear();
}
