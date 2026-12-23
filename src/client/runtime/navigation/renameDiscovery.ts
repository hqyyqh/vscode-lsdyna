import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveIncludeWithCaseCheck } from '../../../core/fs/pathCaseFidelity';
import { workspaceState } from '../workspace';
import { getIncludeDirectiveData } from '../project/includeDirectives';
import { listDeckCandidates } from './renameRoots';
import { stamp, type Snapshot } from './renameDisk';
const { findAffectedProjectRoots } = require('../../../core/incremental/fileInvalidation');
const { collectIncludeDirectivesFromFile } = require('../../../core/parser/includeScanner');

type Directives = ReturnType<typeof getIncludeDirectiveData>;

// Keep structure only for the lifetime of a preview. Re-list candidates before applying
// so a newly created deck or a changed route cannot silently escape the preview.
export function createRenameDiscovery() {
    const cache = new Map<string, { key: string; data: Directives }>();
    return async (directories: string[], covered: Set<string>, touched: Set<string>, token: vscode.CancellationToken,
        snapshots: Map<string, Snapshot>) => {
        const skipped = new Set<string>(), candidates = new Set<string>();
        const check = () => { if (token.isCancellationRequested) throw new vscode.CancellationError(); };
        if (!directories.length) return { parents: () => [] as string[], skipped };
        for (const dir of directories) {
            for (const file of await listDeckCandidates(await fs.realpath(dir), true, token, skipped)) candidates.add(file);
        }
        const client = workspaceState.referenceQueryClient;
        const entries = client?.getManifestEntries ? await client.getManifestEntries() : [];
        for (const file of touched) {
            for (const root of findAffectedProjectRoots(file, entries)) {
                const real = await fs.realpath(root).catch(() => undefined);
                if (real) candidates.add(real);
            }
        }
        const live = new Map<string, vscode.TextDocument>();
        for (const doc of vscode.workspace.textDocuments) {
            if (doc.uri.scheme !== 'file' || doc.isClosed || !doc.isDirty) continue;
            const file = await fs.realpath(doc.uri.fsPath).catch(() => undefined);
            if (file) live.set(file, doc);
        }
        const loaded = new Map<string, Directives>();
        for (const [file, deck] of snapshots) if (deck.directives) loaded.set(file, deck.directives);
        async function read(file: string) {
            if (loaded.has(file)) return loaded.get(file);
            if (live.has(file)) return getIncludeDirectiveData(live.get(file));
            const { key } = await stamp(file);
            let entry = cache.get(file);
            if (entry?.key !== key) {
                const data = await collectIncludeDirectivesFromFile(file, { cancellationToken: token });
                cache.set(file, entry = { key, data });
            }
            loaded.set(file, entry.data);
            return entry.data;
        }

        const children = new Set<string>(), hits = new Map<string, Set<string>>();
        // Resolve in input order. A nested include may inherit different paths from each main deck.
        async function visit(root: string, file: string, inherited: string[], chain: Set<string>) {
            check();
            if (chain.has(file)) return;
            if (file !== root && touched.has(file)) {
                if (!hits.has(file)) hits.set(file, new Set());
                hits.get(file)!.add(root);
            }
            const data = await read(file).catch(() => { check(); skipped.add(file); });
            if (!data?.includeEntries.length) return;
            chain.add(file);
            for (const include of data.includeEntries) {
                check();
                const local = data.pathEntries.filter(entry => entry.lineIndex < include.lineIndex)
                    .map(entry => path.resolve(path.dirname(root), entry.searchPath));
                const paths = [...local, ...inherited];
                const route = await resolveIncludeWithCaseCheck(include.fileName, [path.dirname(file), ...paths]);
                if (route.status !== 'exact' && route.status !== 'case-mismatch') { skipped.add(file); continue; }
                const child = await fs.realpath(route.realPath).catch(() => undefined);
                if (!child) { skipped.add(file); continue; }
                if (!chain.has(child)) children.add(child);
                await visit(root, child, paths, chain);
            }
            chain.delete(file);
        }
        // Selected decks and their children were just resolved by inspectLinkedRename.
        // Still follow a new root into those same files with its own inherited paths.
        for (const root of candidates) {
            if (!covered.has(root) && !snapshots.has(root)) await visit(root, root, [], new Set());
        }
        check();
        const parents = (file: string) => {
            const matches = [...hits.get(file) || []];
            const top = matches.filter(root => !children.has(root));
            return top.length ? top : matches;
        };
        return { parents, skipped };
    };
}
