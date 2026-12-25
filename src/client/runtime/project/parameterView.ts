import { parameterKey } from '../../../core/parser/parameterSyntax';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { parameterSiteKey as siteKey } from '../../../core/references/parameterInventory';
import { displayPathLabels } from '../../../shared/displayPathLabels';
import { activeProjectScopeCache } from './projectEviction';
import { mainDeckChanged, getMainDeckContextForDocumentPath } from './projectIndexes';
import { activeMainDeckContextSelector, logDebug, normalizeFileIndexKey, normalizeSnapshotRootKey } from '../workspace';
const i18n = require('../../../core/i18n');

type LoadedInventory = { rootFile: string; definitions: any[]; uses: any[]; issues: any[]; reasons: string[]; incomplete: boolean; loading?: boolean };
type BoundUse = { use: any; count: number };
type Node = vscode.TreeItem & { parent?: Node; fileGroup?: boolean; searchSource?: any; key?: string; children?: () => Node[]; source?: any };

const range = row => new vscode.Range(row.line, row.start, row.line, row.start + row.name.length);
const sameFile = (a: string, b: string) => normalizeFileIndexKey(a) === normalizeFileIndexKey(b);
const plural = (count: number, one: string, many: string) => i18n.get(count === 1 ? one : many, count.toLocaleString('en-US'));

function parameterOpenCommand(source): vscode.Command {
    return { command: 'vscode.open', title: source.name, arguments: [vscode.Uri.file(source.filePath),
        { selection: range(source), preserveFocus: true }] };
}

function node(label: string, description = '', source?: any, children?: () => Node[]): Node {
    const item: Node = new vscode.TreeItem(label, children ? vscode.TreeItemCollapsibleState.Collapsed : 0);
    item.description = description;
    item.children = children;
    if (source) {
        item.source = source;
        item.contextValue = source.inactive ? 'inactiveParameter' : source.kind === 'definition' ? 'parameterDefinition'
            : source.missing >= source.occurrences ? 'missingParameterUse' : 'parameterUse';
        item.tooltip = [label, source.kind === 'definition' ? formatValue(source) : description].filter(Boolean).join(' · ') + '\n' + source.filePath + ':' + (source.line + 1) + ':' + (source.start + 1);
        item.command = parameterOpenCommand(source);
    }
    return item;
}

function group<T>(rows: T[], key: (row: T) => string) {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
        const id = key(row);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(row);
    }
    return groups;
}

function collectScopeFiles(roots: string[], rows: any[] = []) {
    const files = new Set<string>();
    for (const root of roots) {
        files.add(normalizeFileIndexKey(root));
        const cached = activeProjectScopeCache.get(normalizeSnapshotRootKey(root));
        for (const file of cached?.files || []) files.add(normalizeFileIndexKey(file));
    }
    for (const file of new Set(rows.map(row => row.filePath))) files.add(normalizeFileIndexKey(file));
    return files;
}

async function load(client, rootFile: string, project: boolean, token: vscode.CancellationToken,
    firstPage?: (data: LoadedInventory) => void): Promise<LoadedInventory> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const definitions = [], uses = [], issues = [];
        let revision, incomplete = false;
        while (!token.isCancellationRequested) {
            const page = await client.sourceAnalysis({ mode: 'parameter-inventory', rootFile, filePath: rootFile,
                scope: project ? 'project' : 'single-file', line: 0, offset: definitions.length + uses.length + issues.length, revision }, token);
            if (token.isCancellationRequested) return { rootFile, definitions, uses, issues, reasons: [], incomplete: true };
            if (page.status === 'stale') break;
            if (page.status !== 'ready') throw Object.assign(new Error(page.status), { code: page.status });
            for (const row of page.items) (row.kind === 'definition' ? definitions : row.kind === 'include' ? issues : uses).push(row);
            if (attempt === 0 && page.more && revision === undefined)
                firstPage?.({ rootFile, definitions: definitions.slice(), uses: uses.slice(), issues: [], reasons: [], incomplete: true, loading: true });
            revision = page.revision;
            incomplete ||= page.incomplete;
            if (!page.more) {
                // Each include issue already has a navigable row. Keep only unlocated reasons for the banner.
                const located = new Set(issues.map(issue => issue.reason));
                if (located.size) located.add('missing-include');
                const reasons = (page.reasons || []).filter(reason => !located.has(reason));
                return { rootFile, definitions, uses, issues, reasons, incomplete };
            }
        }
        if (token.isCancellationRequested) return { rootFile, definitions, uses, issues, reasons: [], incomplete: true };
    }
    throw Object.assign(new Error('stale'), { code: 'stale' });
}

function formatValue(row, compact = false) {
    if (row.inactive) return i18n.get('parameterViewInactive');
    if (row.issue) return row.issue;
    if (row.type === 'C') return 'C = ' + (row.raw || i18n.get('parameterViewUnresolved'));
    const parts = Array.isArray(row.values) ? row.values.slice() : [];
    if (row.unresolved || !parts.length) {
        parts.push(i18n.get(row.reason === 'parameter-cycle' ? 'parameterViewCycle' : 'parameterViewUnresolved'));
    }
    if (compact && row.type === 'R') {
        const short = parts.map(value => {
            const rounded = Number(Number(value).toPrecision(10));
            return Number.isFinite(rounded) ? String(rounded) : value;
        });
        if (new Set(short).size === parts.length) return row.type + ' = ' + short.join(' / ');
    }
    return row.type + ' = ' + parts.join(' / ');
}

function equivalenceKey(row) {
    if (row.inactive) return ['inactive', !!row.local];
    if (row.issue) return ['issue', row.issue];
    if (row.type === 'C') return ['C', row.raw, !!row.local];
    return [row.type, row.values || [], !!row.unresolved, row.unresolved ? row.reason || '' : '', !!row.local];
}

function indexBoundUses(uses: any[]) {
    const byDefinition = new Map<string, BoundUse[]>();
    for (const use of uses) {
        use.targets.forEach((id, i) => {
            const count = use.targetCounts[i];
            if (!byDefinition.has(id)) byDefinition.set(id, []);
            byDefinition.get(id).push({ use, count });
        });
    }
    return byDefinition;
}

function missingGroups(data: LoadedInventory, names: Map<string, any[]>) {
    if (data.loading) return [];
    const scoped = data.issues.length && !data.reasons.length;
    const groups = new Map<string, { hits: any[]; reasonKey: string }>();
    for (const use of data.uses) {
        if (!use.missing) continue;
        const name = parameterKey(use.name);
        const reason = data.incomplete && (!scoped || use.uncertain) ? 'parameterViewUnverified'
            : use.missing < use.occurrences ? 'parameterViewPartialUndefined'
            : names.get(name)?.some(row => sameFile(row.filePath, use.filePath) && row.line > use.line)
                ? 'parameterViewUsedBeforeDef' : names.has(name) ? 'parameterViewUndefinedAtUse' : 'parameterViewUndefined';
        const key = name + ':' + reason;
        if (!groups.has(key)) groups.set(key, { hits: [], reasonKey: reason });
        groups.get(key).hits.push(use);
    }
    return [...groups.values()].sort((a, b) => a.hits[0].name.localeCompare(b.hits[0].name));
}

function scanIssues(data: LoadedInventory): Node[] {
    if (!data.incomplete || data.loading) return [];
    const result = [];
    const issues = group(data.issues, row => {
        if (row.reason === 'parameterized-include-unresolved' || row.reason === 'occurrence-search-path-unavailable') return 'path';
        return row.reason;
    });
    for (const [reason, entries] of issues) {
        const title = reason === 'missing-include' ? plural(entries.length, 'parameterMissingOne', 'parameterMissingMany')
            : i18n.get(reason === 'include-cycle' ? 'parameterIncludeCycle'
                : reason === 'project-scan-unavailable' ? 'parameterReadFailed' : 'parameterPathUnknown');
        const item = node(title, reason === 'missing-include' ? '' : String(entries.length), null, () => entries.map(entry => {
            const label = entry.name || path.basename(entry.filePath);
            const child = node(label, path.basename(entry.filePath) + ':' + (entry.line + 1));
            child.key = JSON.stringify([entry.filePath, entry.line]);
            child.tooltip = entry.filePath + ':' + (entry.line + 1);
            child.command = { command: 'vscode.open', title: label, arguments: [vscode.Uri.file(entry.filePath),
                { selection: new vscode.Range(entry.line, 0, entry.line, 0), preserveFocus: true }] };
            return child;
        }));
        item.key = reason;
        result.push(item);
    }
    const labels = new Set(data.reasons.map(reason => {
        if (reason === 'parameter-reference-limit') return 'parameterScanLimit';
        if (reason === 'occurrence-search-path-unavailable' || reason === 'parameterized-include-unresolved') return 'parameterPathUnknown';
        if (reason === 'parameter-reference-read-incomplete') return 'parameterReadFailed';
        return 'parameterScanIncomplete';
    }));
    if (!result.length && !labels.size) labels.add('parameterScanIncomplete');
    for (const key of labels) result.push(node(i18n.get(key)));
    for (const item of result) item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    return result;
}

function buildTree(data: LoadedInventory, byFile: boolean) {
    const { definitions, uses, incomplete } = data;
    const files = displayPathLabels([...new Set([...definitions, ...uses].map(row => row.filePath))]);
    const byDefinition = indexBoundUses(uses);
    const fileGroups = <T>(rows: T[], fileOf: (row: T) => string, make: (entry: T) => Node) =>
        [...group(rows, fileOf)].map(([file, entries]) =>
            Object.assign(node(files.get(file), data.loading ? '' : String(entries.length), null, () => entries.map(make)),
                { iconPath: vscode.ThemeIcon.File, tooltip: file }));
    const locationLabel = use => 'L' + (use.line + 1) + ' · ' + use.keyword + (use.field ? ' · ' + use.field : '');
    const boundLocations = (refs: BoundUse[]) => fileGroups(refs, ref => ref.use.filePath, ({ use, count }) => {
        const occ = use.occurrences > 1 ? ' · ' + (count < use.occurrences
            ? i18n.get('parameterViewIncludeRatio', count, use.occurrences)
            : i18n.get('parameterViewIncludeCount', count)) : '';
        return node(locationLabel(use), i18n.get('parameterViewColumn', use.start + 1) + occ, use);
    });
    const missingLocations = (hits: any[]) => fileGroups(hits, use => use.filePath, use => {
        const occ = use.occurrences > 1 && !use.uncertain ? ' · ' + (use.missing < use.occurrences
            ? i18n.get('parameterViewMissingRatio', use.missing, use.occurrences)
            : i18n.get('parameterViewIncludeCount', use.occurrences)) : '';
        return node(locationLabel(use), i18n.get('parameterViewColumn', use.start + 1) + occ, use);
    });
    const sorted = definitions.slice().sort((a, b) => a.name.localeCompare(b.name));
    const names = group(sorted.filter(row => !row.inactive), row => parameterKey(row.name));
    const definition = row => {
        const refs = byDefinition.get(siteKey(row)) || [];
        const count = data.loading ? '' : refs.length ? plural(refs.length, 'parameterViewUseOne', 'parameterViewUseMany')
            : incomplete || row.inactive || !byDefinition.size ? '' : i18n.get('parameterViewUnused');
        const source = !byFile && !sameFile(row.filePath, data.rootFile) && files.get(row.filePath);
        const item = node(row.name, [formatValue(row, true), count, row.local && 'LOCAL', source]
            .filter(Boolean).join(' · '), row, refs.length ? () => boundLocations(refs) : undefined);
        if (row.inactive) item.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('descriptionForeground'));
        else if (row.reason === 'parameter-cycle') item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
        else if (row.unresolved || row.issue) item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
        return item;
    };
    const rows = byFile ? fileGroups(sorted, row => row.filePath, definition) : sorted.map(definition);
    // reveal() can request a child before VS Code expands its parent.
    if (byFile) for (const folder of rows) {
        const create = folder.children;
        let children: Node[];
        folder.fileGroup = true;
        folder.children = () => children ??= identify(create(), folder);
    }
    const warnings = missingGroups(data, names).map(({ hits, reasonKey }) => {
        const item = node(hits[0].name, i18n.get(reasonKey) + ' · ' + hits.length.toLocaleString('en-US'), null, () => missingLocations(hits));
        item.searchSource = hits[0];
        item.key = hits[0].name + ':' + reasonKey;
        item.iconPath = reasonKey === 'parameterViewUnverified' ? new vscode.ThemeIcon('question', new vscode.ThemeColor('descriptionForeground'))
            : new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
        if (reasonKey === 'parameterViewUnverified') item.tooltip = i18n.get('parameterViewUnverifiedHelp');
        return item;
    });
    const counts = [plural(names.size, 'parameterViewParamOne', 'parameterViewParamMany'),
        names.size !== definitions.length && plural(definitions.length, 'parameterViewDefOne', 'parameterViewDefMany'),
        plural(uses.length, 'parameterUsageOne', 'parameterUsageMany')].filter(Boolean).join(' · ');
    const empty = !definitions.length && !uses.length;
    const summary = data.loading ? (empty ? i18n.get('parameterViewLoading') : '')
        : empty ? (incomplete ? '' : i18n.get('parameterViewEmpty'))
        : incomplete ? i18n.get('parameterViewFound', counts) : counts;
    return { rows: scanIssues(data).concat(warnings, rows), summary };
}

function renderParameterState(view: vscode.TreeView<Node>, state: {
    loaded: { data: LoadedInventory; project: boolean } | null;
    ambiguousFile: string | null; lastError: string | null; byFile: boolean;
}): Node[] {
    view.title = i18n.get('parameterViewTitle');
    if (state.ambiguousFile) {
        view.description = '';
        view.message = undefined;
        const choose = node(i18n.get('parameterViewChooseMainDeck'));
        choose.command = { command: 'extension.selectMainDeckContext', title: String(choose.label), arguments: [state.ambiguousFile] };
        choose.iconPath = new vscode.ThemeIcon('root-folder');
        return [choose];
    }
    if (state.loaded) {
        const result = buildTree(state.loaded.data, state.byFile);
        view.description = state.loaded.project ? path.basename(state.loaded.data.rootFile) : i18n.get('parameterViewCurrentFile');
        view.message = result.summary;
        return result.rows;
    }
    view.description = '';
    view.message = state.lastError ? i18n.get(state.lastError === 'limited' ? 'parameterViewLimited' : 'parameterViewLoadFailed')
        : i18n.get('parameterViewOpenFile');
    return [];
}

async function handleTreeAction(item: Node, action: string, refresh: () => void) {
    const row = item?.source;
    if (row && action === 'openSide') return vscode.commands.executeCommand('vscode.open', vscode.Uri.file(row.filePath),
        { selection: range(row), viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
    if (!row || row.inactive || (action === 'rename' && row.kind === 'use' && row.missing >= row.occurrences)) return;
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(row.filePath), { selection: range(row) });
    const doc = editor.document;
    if (doc.getText(range(row)) !== row.name) return refresh();
    return vscode.commands.executeCommand('extension.parameterAction', [{ uri: doc.uri.toString(),
        version: doc.version, line: row.line, character: row.start, name: row.name }], action);
}

// A comparison takes focus without closing the source. VS Code can retain a document after its last tab closes.
function hasOpenTab(file: string | null) {
    return file && vscode.window.tabGroups.all.some(group => group.tabs.some(tab =>
        tab.input instanceof vscode.TabInputText && sameFile(tab.input.uri.fsPath, file)));
}

function identify(children: Node[], parent?: Node) {
    // One physical use can appear under several definitions in repeated includes.
    for (const item of children) {
        const key = item.source ? siteKey(item.source) : item.key ?? item.label;
        item.id = JSON.stringify([parent?.id, key, item.source?.kind]);
        item.parent = parent;
    }
    return children;
}

function createParameterTree(onDidChangeTreeData: vscode.Event<void>, roots: () => Node[]) {
    return vscode.window.createTreeView<Node>('lsdynaParameters', { showCollapseAll: true, treeDataProvider: {
        onDidChangeTreeData, getTreeItem: item => item, getParent: item => item.parent,
        getChildren(parent) {
            if (!parent) return roots();
            const children = parent.children?.() || [];
            return parent.fileGroup ? children : identify(children, parent);
        },
    } });
}

function searchParameters(view: vscode.TreeView<Node>, roots: () => Node[], changed: vscode.Event<void>) {
    type Choice = vscode.QuickPickItem & { item: Node; target: any };
    const picker = vscode.window.createQuickPick<Choice>();
    picker.placeholder = i18n.get('parameterSearch');
    const refresh = () => {
        const items: Choice[] = [];
        for (const root of roots()) {
            for (const item of root.fileGroup ? root.children() : [root]) {
                const target = item.searchSource || item.source;
                if (target?.kind === 'definition' || item.searchSource)
                    items.push({ label: target.name, item, target });
            }
        }
        const files = displayPathLabels([...new Set<string>(items.map(choice => choice.target.filePath))]);
        for (const choice of items) {
            const { item, target } = choice;
            choice.description = [item.searchSource ? item.description : formatValue(target, true),
                files.get(target.filePath) + ':' + (target.line + 1)].filter(Boolean).join(' · ');
        }
        picker.items = items;
    };
    const subscription = changed(refresh);
    picker.onDidChangeValue(value => {
        if (value.startsWith('&')) picker.value = value.slice(1);
    });
    picker.onDidAccept(async () => {
        const choice = picker.selectedItems[0];
        if (!choice) return;
        picker.hide();
        const { item, target } = choice;
        await view.reveal(item, { select: true, focus: true, expand: true });
        const command = item.command || parameterOpenCommand(target);
        await vscode.commands.executeCommand(command.command, ...command.arguments);
    });
    picker.onDidHide(() => { subscription.dispose(); picker.dispose(); });
    refresh();
    picker.show();
}

function parameterCommands(view: vscode.TreeView<Node>, search: () => void, refresh: () => void, groupByFile: (enabled: boolean) => void) {
    const run = (action: string) => (item?: Node) => handleTreeAction(item ?? view.selection[0], action, refresh);
    return [
        vscode.commands.registerCommand('extension.parameterTree.search', search),
        vscode.commands.registerCommand('extension.parameterTree.rename', run('rename')),
        vscode.commands.registerCommand('extension.parameterTree.findReferences', run('references')),
        vscode.commands.registerCommand('extension.parameterTree.openSide', run('openSide')),
        vscode.commands.registerCommand('extension.groupParameters', () => groupByFile(true)),
        vscode.commands.registerCommand('extension.ungroupParameters', () => groupByFile(false)),
    ];
}

function updateParameterContext(file: string | null) {
    const main = file && getMainDeckContextForDocumentPath(file);
    void vscode.commands.executeCommand('setContext', 'lsdynaParameters.mainDeck', main?.state);
    void vscode.commands.executeCommand('setContext', 'lsdynaParameters.canCompare', activeProjectScopeCache.size >= 2);
    return main;
}

export function registerParameterView(context: vscode.ExtensionContext, client) {
    const changed = new vscode.EventEmitter<void>();
    let rows: Node[] = [], byFile = false, pending: vscode.CancellationTokenSource, timer: NodeJS.Timeout;
    let loaded: { data: LoadedInventory; project: boolean } | null = null;
    let activeFile: string | null = null, ambiguousFile: string | null = null, lastError: string | null = null;
    let trackedFiles = new Set<string>();
    const view = createParameterTree(changed.event, () => rows);
    function render() {
        rows = identify(renderParameterState(view, { loaded, ambiguousFile, lastError, byFile }));
        changed.fire();
    }
    let scope: { root: string; project: boolean; snapshot: unknown } | undefined;
    function cancel() {
        clearTimeout(timer);
        pending?.cancel();
        pending?.dispose();
        pending = undefined;
    }
    async function refresh(root: string, project: boolean) {
        const token = (pending = new vscode.CancellationTokenSource()).token;
        const firstPage = loaded ? undefined : (data: LoadedInventory) => {
            loaded = { data, project };
            render();
        };
        try {
            const data = await vscode.window.withProgress({ location: { viewId: 'lsdynaParameters' } },
                () => load(client, root, project, token, firstPage));
            if (token.isCancellationRequested) return;
            trackedFiles = collectScopeFiles([root], [...data.definitions, ...data.uses]);
            lastError = null;
            loaded = { data, project };
        } catch (error) {
            if (token.isCancellationRequested) return;
            logDebug('Parameter view: ' + error);
            loaded = null;
            lastError = error?.code || 'failed';
            scope = undefined;
        }
        render();
    }
    function schedule(force = false, delay = 0) {
        if (!view.visible) { cancel(); return; }
        const doc = vscode.window.activeTextEditor?.document;
        // Replacing a preview tab briefly reports no editor while the next text tab is already active.
        if (!doc && vscode.window.tabGroups.activeTabGroup?.activeTab?.input instanceof vscode.TabInputText) return;
        const file = !doc && hasOpenTab(activeFile) ? activeFile :
            doc?.languageId === 'lsdyna' && doc.uri.scheme === 'file' ? doc.uri.fsPath : null;
        if (file !== activeFile) activeMainDeckContextSelector.inherit(file, scope?.project ? scope.root : null);
        activeFile = file;
        const main = updateParameterContext(file);
        if (!file || main.state === 'ambiguous') {
            cancel();
            scope = undefined;
            loaded = lastError = null;
            ambiguousFile = file;
            trackedFiles.clear();
            render();
            return;
        }
        const root = main.rootFile || file;
        const project = !!main.project;
        const snapshot = activeProjectScopeCache.get(normalizeSnapshotRootKey(root));
        const same = scope && sameFile(scope.root, root) && scope.project === project;
        if (same && !force && snapshot === scope.snapshot) return;
        cancel();
        scope = { root, project, snapshot };
        ambiguousFile = lastError = null;
        if (!same) {
            loaded = null;
            trackedFiles = collectScopeFiles([file, root]);
            rows = [];
            view.title = i18n.get('parameterViewTitle');
            view.description = project ? path.basename(root) : i18n.get('parameterViewCurrentFile');
            view.message = i18n.get('parameterViewLoading');
            changed.fire();
        }
        timer = setTimeout(() => refresh(root, project), delay);
    }
    context.subscriptions.push(view, changed, { dispose: cancel },
        view.onDidChangeVisibility?.(() => schedule(true)) || { dispose() {} },
        mainDeckChanged.event(() => schedule()),
        vscode.window.onDidChangeActiveTextEditor(() => schedule()),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e?.affectsConfiguration?.('lsdyna.language')) { i18n.updateLanguage(); render(); }
        }),
        vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
            if (closed.length && activeFile && !vscode.window.activeTextEditor && !hasOpenTab(activeFile)) schedule();
        }),
        vscode.workspace.onDidChangeTextDocument(e => {
            if (!view.visible || !e.contentChanges.length || e.document.languageId !== 'lsdyna' || e.document.uri.scheme !== 'file') return;
            if (!trackedFiles.size || trackedFiles.has(normalizeFileIndexKey(e.document.uri.fsPath))) schedule(true, 400);
        }),
        ...parameterCommands(view, () => searchParameters(view, () => rows, changed.event), () => schedule(true), enabled => {
            byFile = enabled;
            void vscode.commands.executeCommand('setContext', 'lsdynaParameters.byFile', byFile);
            if (loaded) render();
        }),
        vscode.commands.registerCommand('extension.compareParameters', () => compare(client).catch(reportComparisonError)));
    schedule();
}

function renderComparisonHtml(decks: any[], labels: Map<string, string>, links: any[]) {
    const { escapeHtml: escape } = require('../../../manual/manualSidebarPage');
    const nonce = require('node:crypto').randomBytes(16).toString('hex');
    const lang = i18n.getLanguage() === 'zh-cn' ? 'zh-CN' : 'en';
    const names = [...new Set<string>(decks.flatMap(deck => [...deck.definitions.keys()]))].sort();
    const sources = displayPathLabels(decks.flatMap(deck => [...deck.definitions.values()].flat().map(row => row.filePath)));
    const header = decks.map(deck => '<th scope="col" title="' + escape(deck.file) + '">' + escape(labels.get(deck.file)) +
        (deck.partial ? i18n.get('parameterComparePartialTag') : '') + '</th>').join('');
    const unverifiedLabel = escape(i18n.get('parameterCompareUnverifiedCell'));
    const absentLabel = escape(i18n.get('parameterCompareAbsentCell'));
    const body = names.map(name => {
        const cells = decks.map(deck => deck.definitions.get(name) || []);
        const same = new Set(cells.map(cell => JSON.stringify(cell.map(equivalenceKey)))).size === 1;
        return '<tr class="' + (same ? 'same' : '') + '"><th scope="row">' + escape(cells.find(cell => cell.length)[0].name) + '</th>' +
            cells.map((cell, i) => '<td>' + (cell.map(row => '<button type="button" title="' + escape(row.filePath) + '" data-id="' +
                (links.push(row) - 1) + '">' + escape(formatValue(row) + (row.local ? ' LOCAL' : '')) + '<small>' +
                escape(sources.get(row.filePath)) + ':' + (row.line + 1) + '</small></button>').join('') ||
                (decks[i].partial ? '<span title="' + unverifiedLabel + '" aria-label="' + unverifiedLabel + '">?</span>'
                    : '<span title="' + absentLabel + '" aria-label="' + absentLabel + '">—</span>')) + '</td>').join('') + '</tr>';
    }).join('');
    return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body{padding:18px;font-family:var(--vscode-font-family);color:var(--vscode-foreground)}
.stale{margin:8px 0 0;padding:8px 10px;border-left:3px solid var(--vscode-editorWarning-foreground);background:var(--vscode-editorWidget-background)}
.stale[hidden]{display:none}.wrap{overflow-x:auto;margin-top:12px}
table{border-collapse:collapse;width:100%;text-align:left}
th,td{padding:10px;border-bottom:1px solid var(--vscode-panel-border);vertical-align:top}
thead{position:sticky;top:0;background:var(--vscode-editor-background)}
button{display:block;background:none;border:0;text-align:left;color:var(--vscode-textLink-foreground);cursor:pointer;font:inherit;padding:2px 0}
button:hover{text-decoration:underline}button:focus-visible,input:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
small{display:block;color:var(--vscode-descriptionForeground)}
body.diff-only .same{display:none}
</style></head><body>
<label><input type="checkbox" id="diff"> ${escape(i18n.get('parameterCompareDiffOnly'))}</label>
<p class="stale" id="stale" role="status" aria-live="polite" hidden>${escape(i18n.get('parameterCompareStaleNotice'))}</p>
<div class="wrap"><table aria-label="${escape(i18n.get('parameterCompareTitle'))}"><thead><tr><th scope="col">${escape(i18n.get('parameterCompareColumnParam'))}</th>${header}</tr></thead><tbody>${body}</tbody></table></div>
<script nonce="${nonce}">const api=acquireVsCodeApi();document.getElementById('diff').onchange=e=>document.body.classList.toggle('diff-only',e.target.checked);document.onclick=e=>{const b=e.target.closest('button[data-id]');if(b)api.postMessage(Number(b.dataset.id))};window.addEventListener('message',e=>{if(e.data&&e.data.stale)document.getElementById('stale').hidden=false})</script>
</body></html>`;
}

function reportComparisonError(error: unknown) {
    if (error instanceof vscode.CancellationError) return;
    logDebug('Parameter comparison: ' + error);
    void vscode.window.showWarningMessage(i18n.get('parameterCompareLoadFailed'));
}

async function compare(client) {
    const roots = [...activeProjectScopeCache.values()].map(project => project.rootFile);
    if (roots.length < 2) {
        void vscode.window.showInformationMessage(i18n.get('parameterCompareNeedTwo'));
        return;
    }
    const labels = displayPathLabels(roots);
    const title = i18n.get('parameterCompareTitle');
    if (roots.length > 2) {
        const picked = await vscode.window.showQuickPick(roots.map(file => ({ file, label: labels.get(file), detail: file, picked: true })),
            { canPickMany: true, title });
        if (!picked || picked.length < 2) return;
        roots.splice(0, roots.length, ...picked.map(item => item.file));
    }
    const decks = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, cancellable: true, title },
        async (_, token) => {
            const results = [];
            for (const file of roots) {
                const data = await load(client, file, true, token);
                if (token.isCancellationRequested) return;
                const definitions = group(data.definitions, row => parameterKey(row.name));
                const missing = missingGroups(data, definitions)
                    .map(({ hits, reasonKey }) => ({ ...hits[0], issue: i18n.get(reasonKey) }));
                for (const row of missing) {
                    if (!definitions.has(parameterKey(row.name))) definitions.set(parameterKey(row.name), []);
                    definitions.get(parameterKey(row.name)).push(row);
                }
                results.push({ file, partial: data.incomplete, definitions });
            }
            return results;
        });
    if (!decks) return;
    const links = [];
    const panel = vscode.window.createWebviewPanel('lsdynaParameterComparison', title, vscode.ViewColumn.Active,
        { enableScripts: true, localResourceRoots: [] });
    panel.webview.html = renderComparisonHtml(decks, labels, links);
    const comparedFiles = collectScopeFiles(roots, links);
    let staleNotified = false;
    const notifyStale = () => {
        if (staleNotified) return;
        staleNotified = true;
        void panel.webview.postMessage({ stale: true });
    };
    const changeListener = vscode.workspace.onDidChangeTextDocument(e => {
        if (e.contentChanges.length && e.document.uri.scheme === 'file' && comparedFiles.has(normalizeFileIndexKey(e.document.uri.fsPath)))
            notifyStale();
    });
    panel.onDidChangeViewState(() => {
        if (panel.visible && staleNotified) void panel.webview.postMessage({ stale: true });
    });
    panel.onDidDispose(() => changeListener.dispose());
    panel.webview.onDidReceiveMessage(async id => {
        const target = Number.isInteger(id) ? links[id] : null;
        if (!target) return;
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target.filePath));
        const valid = target.line < doc.lineCount && doc.getText(range(target)) === target.name;
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, ...(valid ? { selection: range(target) } : {}) });
        if (!valid) {
            vscode.window.setStatusBarMessage(i18n.get('parameterCompareLocationMoved'), 6000);
            notifyStale();
        }
    });
}
