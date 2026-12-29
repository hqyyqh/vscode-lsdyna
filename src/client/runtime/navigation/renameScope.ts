import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { RenameProblem, type ParameterRenameScope } from '../../../core/parser/parameterRename';
import { inspectLinkedRename } from '../../../core/parser/linkedRename';
import { resolveIncludeWithCaseCheck } from '../../../core/fs/pathCaseFidelity';
import { diskReadonly, readSnapshot, stamp, type Snapshot } from './renameDisk';
import { otherRoots } from './renameRoots';
import { isDocumentReadonlyForAutomaticEdit } from '../workspace';
import { createRenameDiscovery } from './renameDiscovery';

export type ScopeSession = {
    roots: string[];
    scope: ParameterRenameScope;
    snapshots: Map<string, Snapshot>;
    directories: string[];
    skipped: Set<string>;
    discover: ReturnType<typeof createRenameDiscovery>;
    shared: { file: string; roots: string[] }[];
    readonlyFiles: string[];
    direct: boolean;
    touched: Set<string>;
    definitions: number;
    validate: () => Promise<void>;
    checkVersions: () => void;
};

async function resolveDeck(name: string, paths: string[]) {
    if (!paths.length) return fs.realpath(name);
    const result = await resolveIncludeWithCaseCheck(name, paths);
    if (result.status === 'case-mismatch') throw new RenameProblem('renameCaseMismatch', name, -1, `${result.deckRelative} -> ${result.diskRelative}`);
    if (result.status !== 'exact') throw new RenameProblem('renameUnreadable', name);
    return fs.realpath(result.realPath);
}

async function openDecks(token: vscode.CancellationToken) {
    const paths = new Map<vscode.TextDocument, string>();
    for (const doc of vscode.workspace.textDocuments) {
        if (token.isCancellationRequested) throw new vscode.CancellationError();
        if (doc.uri.scheme !== 'file' || doc.isClosed) continue;
        const real = await fs.realpath(doc.uri.fsPath).catch(() => undefined);
        if (real) paths.set(doc, real);
    }
    return paths;
}

export async function analyzeScope(
    roots: string[],
    cursor: { file: string; line: number; character: number },
    from: string,
    token: vscode.CancellationToken,
    directories: string[], discover = createRenameDiscovery(),
): Promise<ScopeSession> {
    const snapshots = new Map<string, Snapshot>();
    // Use the same physical paths as the include resolver, keeping the editor's original URI for edits.
    const open = new Map([...await openDecks(token)].map(([doc, file]) => [file, doc]));
    const routes: Array<{ name: string; paths: string[]; file: string }> = [];
    const read = async (name: string, paths: string[]) => {
        const file = await resolveDeck(name, paths).catch(err => {
            if (err instanceof RenameProblem) throw err;
            throw new RenameProblem('renameUnreadable', name);
        });
        routes.push({ name, paths, file });
        const previous = snapshots.get(file);
        if (previous) return previous;
        const snapshot = await readSnapshot(file, token, open.get(file));
        snapshots.set(file, snapshot);
        return snapshot;
    };
    const scope = await inspectLinkedRename(roots, cursor, from, read, () => token.isCancellationRequested);
    const covered = new Set((scope.linked || [scope]).map(s => s.root));
    const touched = new Set<string>();
    let definitions = 0;
    for (const occ of scope.occurrences) {
        touched.add(occ.file);
        if (occ.definition) definitions++;
    }
    const discovery = await discover(directories, covered, touched, token, snapshots);
    const readonlyFiles: string[] = [];
    const shared: ScopeSession['shared'] = [];
    for (const file of touched) {
        const outside = [...new Set([...await otherRoots(file, scope.root), ...discovery.parents(file)])].filter(r => !covered.has(r));
        if (outside.length) shared.push({ file, roots: outside });
        const snap = snapshots.get(file);
        if (!snap.document && !snap.large) {
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
            if (doc.isDirty || snap.retained.some(line => doc.lineAt(line).text !== snap.lines[line]))
                throw new RenameProblem('renameChanged', file);
            snap.document = doc;
            snap.version = doc.version;
        }
        if (await (snap.document ? isDocumentReadonlyForAutomaticEdit(snap.document) : diskReadonly(file))) readonlyFiles.push(file);
    }
    const checkVersions = () => {
        for (const { file, document, version } of snapshots.values()) {
            if (!document) {
                if (vscode.workspace.textDocuments.some(doc => doc.uri.scheme === 'file' && !doc.isClosed && !path.relative(doc.uri.fsPath, file)))
                    throw new RenameProblem('renameChanged', file);
                continue;
            }
            if (document.isClosed || document.version !== version) throw new RenameProblem('renameChanged', file);
        }
    };
    const validate = async () => {
        const current = await openDecks(token);
        for (const [doc, real] of current) {
            if (snapshots.has(real) && snapshots.get(real)!.document !== doc) throw new RenameProblem('renameAmbiguous', real);
        }
        for (const route of routes) {
            if (await resolveDeck(route.name, route.paths) !== route.file) throw new RenameProblem('renameChanged', route.name);
        }
        const latest = await discover(directories, covered, touched, token, snapshots);
        for (const { file, document, stamp: before } of snapshots.values()) {
            if (document && current.get(document) !== file) throw new RenameProblem('renameChanged', file);
            if (touched.has(file)) {
                if (direct && document?.isDirty) throw new RenameProblem('renameDirty', file);
                if (latest.parents(file).length || (await otherRoots(file, scope.root)).some(r => !covered.has(r))) throw new RenameProblem('renameChanged', file);
                if (await (document ? isDocumentReadonlyForAutomaticEdit(document) : diskReadonly(file))) throw new RenameProblem('renameReadOnly', file);
            }
            if (before !== (await stamp(file)).key) throw new RenameProblem('renameChanged', file);
        }
        checkVersions();
    };
    checkVersions();
    const direct = [...touched].some(file => snapshots.get(file)!.large);
    return { directories, discover, skipped: discovery.skipped, direct, touched, definitions, roots, scope, snapshots, shared, readonlyFiles, validate, checkVersions };
}
