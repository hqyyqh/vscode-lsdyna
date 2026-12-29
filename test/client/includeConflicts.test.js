'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require('vscode');
const i18n = require('../../out/core/i18n');
const { matchHover, registerIncludeChecks, clearIncludeChecks, conflictAt } = require('../../out/client/services/includeConflicts');
const { LsdynaIncludeTreeProvider } = require('../../out/client/providers/includeTreeProvider');

function createHarness(temporary) {
    const root = temporary(path.join(require('os').tmpdir(), 'dynasense-matches-'));
    const dir = path.join(root, 'backup');
    fs.mkdirSync(dir);
    const source = path.join(root, 'main.k');
    const target = path.join(root, 'wall.key');
    const other = path.join(dir, 'wall.key');
    for (const file of [target, other]) fs.writeFileSync(file, '*KEYWORD\n*END\n');
    const row = { fromFile: source, filePath: target, fileName: 'wall.key', lineIndex: 6, startChar: 1, endChar: 9 };
    const at = { root: source, file: source, line: 6 };
    const data = { rootFile: source, graph: { includeOccurrences: [row] }, effectiveSearchPathsByFile: new Map([[source, [root, dir]]]) };
    const saved = [api.commands, api.workspace, api.window, api.env];
    const state = {
        root, dir, source, target, other, at, data,
        enabled: true, language: 'zh-cn', output: [], sent: null, warnings: [], clipboardText: null,
        execute: null, config: null, change: null, context: { subscriptions: [] }, scan: null,
    };
    api.commands = { registerCommand: (_, fn) => { state.execute = fn; return {}; }, executeCommand: (...args) => { state.sent = args; } };
    api.window = {
        ...api.window,
        showWarningMessage: message => { state.warnings.push(message); },
        showErrorMessage: message => { state.warnings.push(message); },
    };
    api.env = { ...api.env, clipboard: { writeText: async text => { state.clipboardText = text; } } };
    api.workspace = {
        ...api.workspace,
        textDocuments: [],
        getConfiguration: section => ({
            get: (key, fallback) => {
                if (section === 'lsdyna' && key === 'language') return state.language;
                if (key === 'lsdyna.diagnostics.includePathConflicts') return state.enabled;
                return fallback;
            },
        }),
        onDidChangeConfiguration: fn => {
            state.config = (key = 'lsdyna.diagnostics.includePathConflicts') =>
                fn({ affectsConfiguration: targetKey => targetKey === key });
            return {};
        },
        onDidChangeTextDocument: fn => {
            state.change = (file, changes = [{}]) => fn({ document: { uri: { fsPath: file } }, contentChanges: changes });
            return {};
        },
    };
    i18n.updateLanguage();
    state.scan = registerIncludeChecks(state.context, { publish: (_, values) => { state.output = values.get(source) || []; } }, () => null, () => ({ rootFile: source }));
    state.ready = async () => {
        for (let i = 0; i < 100 && !conflictAt(at); i++) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(state.output.length, 1);
        assert.equal(state.output[0].code, 'include-path-conflict');
    };
    state.dispose = () => {
        for (const item of state.context.subscriptions) item.dispose?.();
        [api.commands, api.workspace, api.window, api.env] = saved;
        i18n.updateLanguage();
    };
    return state;
}

describe('Include conflict lifecycle', () => {
    const temporary = require('../support/tempDirectories').trackTempDirectories();
    let h;
    beforeEach(() => { h = createHarness(temporary); });
    afterEach(() => { h.dispose(); });

    it('uses the selected target on the left, downgrades equal bytes and resets on edit', async () => {
        h.scan(h.data); await h.ready();
        assert.equal(h.output[0].severity, api.DiagnosticSeverity.Warning);
        await h.execute(h.at);
        assert.equal(h.sent[0], 'vscode.diff');
        assert.equal(h.sent[1].fsPath, conflictAt(h.at).filePath);
        assert.equal(h.sent[2].fsPath, h.other);
        assert.equal(h.output[0].severity, api.DiagnosticSeverity.Information);
        assert.ok(matchHover(h.at, conflictAt(h.at)).value.includes('$(check)'));
        h.change(h.at.file, [{ range: { start: { line: 2 }, end: { line: 2 } }, text: 'x' }]);
        assert.equal(h.output.length, 1);
        h.change(process.platform === 'win32' ? h.other.toUpperCase() : h.other);
        assert.equal(h.output[0].severity, api.DiagnosticSeverity.Warning);
        h.change(h.at.file, [{ range: { start: { line: 6 }, end: { line: 6 } }, text: 'other.key' }]);
        assert.equal(h.output.length, 0);
    });

    it('withdraws diagnostics immediately, refreshes on language change, and rechecks when enabled', async () => {
        h.scan(h.data); await h.ready();
        h.language = 'en';
        h.config('lsdyna.language');
        assert.ok(h.output[0].message.includes('matching include files'));
        h.language = 'zh-cn';
        h.config('lsdyna.language');
        assert.ok(h.output[0].message.includes('个匹配文件'));
        h.enabled = false; h.config(); assert.equal(h.output.length, 0);
        h.enabled = true; h.config(); await h.ready();
        clearIncludeChecks(h.at.root);
        assert.equal(conflictAt(h.at), undefined);
    });

    it('drops canceled and superseded results', async () => {
        const token = { isCancellationRequested: false };
        h.scan(h.data, token); token.isCancellationRequested = true;
        await new Promise(resolve => setTimeout(resolve, 40));
        assert.equal(h.output.length, 0);
        h.scan(h.data); h.scan({ ...h.data, graph: { includeOccurrences: [] } });
        await new Promise(resolve => setTimeout(resolve, 40));
        assert.equal(h.output.length, 0);
    });

    it('does not certify a dirty editor (case-insensitive on Windows) and clears on rescan after removal', async () => {
        h.scan(h.data); await h.ready();
        const dirtyPath = process.platform === 'win32' ? h.other.toUpperCase() : h.other;
        api.workspace.textDocuments = [{ isDirty: true, uri: { fsPath: dirtyPath } }];
        await h.execute(h.at);
        assert.equal(h.output[0].severity, api.DiagnosticSeverity.Warning);
        fs.unlinkSync(h.other);
        h.scan(h.data);
        assert.equal(conflictAt(h.at), undefined);
    });
});

describe('Include conflict UI and actions', () => {
    const temporary = require('../support/tempDirectories').trackTempDirectories();
    let h;
    beforeEach(() => { h = createHarness(temporary); });
    afterEach(() => { h.dispose(); });

    it('shows short labels with full-path tooltips, no full-width spaces, and routes opens via openLsdynaLocation', async () => {
        h.scan(h.data); await h.ready();
        const row = conflictAt(h.at);
        const hover = matchHover(h.at, row);
        assert.ok(hover.value.includes('[backup/wall.key](command:extension.includeMatch?'));
        assert.ok(hover.value.includes(h.other.replace(/\\/g, '\\\\')));
        assert.ok(!hover.value.includes('\u3000'));
        assert.ok(!hover.value.includes('\n\n---\n\n'));
        assert.ok(hover.value.includes('$(diff)'));
        assert.equal(hover.value.match(/\$\(folder-opened\)/g).length, 2);
        for (const file of [row.filePath, h.other]) {
            await h.execute(h.at, 'folder', file);
            assert.equal(h.sent[0], 'revealFileInOS');
            assert.equal(h.sent[1].fsPath, file);
            await h.execute(h.at, 'open', file);
            assert.equal(h.sent[0], 'extension.openLsdynaLocation');
            assert.equal(h.sent[1], file);
        }
    });

    it('warns cleanly instead of executing when a target disappears after scan', async () => {
        h.scan(h.data); await h.ready();
        fs.unlinkSync(h.other);
        h.sent = null;
        await h.execute(h.at, 'folder', h.other);
        assert.equal(h.sent, null);
        assert.equal(h.warnings.length, 1);
        await h.execute(h.at, 'compare', h.other);
        assert.equal(h.sent, null);
        assert.equal(h.warnings.length, 2);
    });

    it('supports QuickPick placeholder, short labels, and inline copy/folder/compare buttons for 3+ matches', async () => {
        const extra1 = path.join(h.root, 'archive'), extra2 = path.join(h.root, 'variant');
        fs.mkdirSync(extra1); fs.mkdirSync(extra2);
        for (const file of [path.join(extra1, 'wall.key'), path.join(extra2, 'wall.key')]) fs.writeFileSync(file, '*KEYWORD\n*END\n');
        h.data.effectiveSearchPathsByFile = new Map([[h.source, [h.root, h.dir, extra1, extra2]]]);
        h.scan(h.data); await h.ready();
        assert.ok(matchHover(h.at, conflictAt(h.at)).value.includes('4'));

        let createdPick;
        api.window.createQuickPick = () => {
            const listeners = {};
            createdPick = {
                items: [], selectedItems: [],
                onDidChangeValue: fn => { listeners.value = fn; },
                onDidTriggerItemButton: fn => { listeners.button = fn; },
                onDidAccept: fn => { listeners.accept = fn; },
                onDidHide: fn => { listeners.hide = fn; },
                show: () => {
                    const altItem = createdPick.items[1];
                    void listeners.button({ item: altItem, button: altItem.buttons.find(b => b.kind === 'copy') });
                    void listeners.button({ item: altItem, button: altItem.buttons.find(b => b.kind === 'compare') });
                },
                hide: () => { listeners.hide?.(); },
                dispose: () => {},
            };
            return createdPick;
        };
        await h.execute(h.at, 'list');
        assert.ok(createdPick.placeholder);
        assert.equal(createdPick.items.length, 4);
        assert.equal(createdPick.items[0].label, path.basename(h.root) + '/wall.key');
        assert.equal(createdPick.items[1].label, 'backup/wall.key');
        assert.equal(createdPick.items[0].buttons.some(b => b.kind === 'compare'), false);
        assert.equal(createdPick.items[1].buttons.some(b => b.kind === 'compare'), true);
        assert.equal(h.clipboardText, h.other);
        assert.equal(h.sent[0], 'vscode.diff');
        assert.equal(h.sent[2].fsPath, h.other);
    });
});

describe('Include conflict revisions', () => {
    const temporary = require('../support/tempDirectories').trackTempDirectories();
    let h;
    beforeEach(() => { h = createHarness(temporary); });
    afterEach(() => h.dispose());
    const edit = (line, text) => [{range:{start:{line},end:{line}},text}];

    it('retires inherited matches when the parent search directory changes without a newline', async () => {
        const parent = path.join(h.root, 'parent.key');
        h.data.fileStates = new Map([[parent, {pathDeclarations:[
            {searchPath:h.dir, keywordLine:0, lineIndex:2, endLineIndex:3}
        ]}]]);
        h.scan(h.data); await h.ready();
        h.change(parent, edit(3, 'Archive'));
        assert.equal(h.output.length, 0);
        h.config();
        assert.equal(conflictAt(h.at), undefined);
    });

    it('does not let late results resurrect a changed reference or lose the unchanged one', async () => {
        h.data.graph.includeOccurrences.push({...h.data.graph.includeOccurrences[0], lineIndex:9});
        const later = {...h.at, line:9};
        h.scan(h.data);
        h.change(h.source, edit(6,'barrier.key'));
        for (let i=0;i<100 && !conflictAt(later);i++) await new Promise(r=>setTimeout(r,5));
        assert.ok(conflictAt(later));
        assert.equal(conflictAt(h.at),undefined);
        assert.equal(h.output.length,1);
    });

    it('drops a pending scan on a change to a search path declaration', async () => {
        h.data.fileStates = new Map([[h.source,{pathDeclarations:[{searchPath:h.dir,lineIndex:2}]}]]);
        h.scan(h.data);
        h.change(h.source, edit(2,'Archive'));
        await new Promise(r=>setTimeout(r,30));
        assert.equal(h.output.length,0);
    });

    it('keeps hover targets across reordering and ignores removed or replaced targets', async () => {
        const dir = path.join(h.root,'archive');
        fs.mkdirSync(dir);
        const archive = path.join(dir,'wall.key');
        fs.copyFileSync(h.other,archive);
        const check = async paths => {
            h.data.effectiveSearchPathsByFile.set(h.source,paths);
            h.scan(h.data); await h.ready();
        };
        await check([h.root,h.dir,dir]);
        const md = matchHover(h.at, conflictAt(h.at)).value;
        const links = Array.from(md.matchAll(/command:extension.includeMatch\?([^ )]+)/g),m=>JSON.parse(decodeURIComponent(m[1])));
        const actions = links.filter(args=>args[2]===h.other);
        assert.deepEqual(actions.map(a=>a[1]),['folder','open','compare']);
        await check([h.root,dir,h.dir]);
        const open = fs.promises.open;
        let reads=0;
        try {
            fs.promises.open = (...args)=>{reads++;return open(...args);};
            await h.execute(...actions[2]);
            assert.equal(h.sent[2].fsPath,h.other);
            assert.equal(reads,0);
        } finally { fs.promises.open=open; }
        assert.ok(!conflictAt(h.at).identical);
        h.sent=null;
        await check([h.root,dir]);
        for (const args of actions) await h.execute(...args);
        assert.equal(h.sent,null);
        h.data.graph.includeOccurrences[0].filePath = archive;
        await check([dir,h.dir]);
        await h.execute(...actions[2]);
        assert.equal(h.sent,null);
    });
});

describe('Include conflict paths and tree integration', () => {
    const temporary = require('../support/tempDirectories').trackTempDirectories();
    let h;
    beforeEach(() => { h = createHarness(temporary); });
    afterEach(() => { h.dispose(); });

    it('matches unavailable search directories even when declared with forward slashes on Windows', async () => {
        const blocked = path.join(h.root, 'restricted');
        const declaredPath = blocked.replace(/\\/g, '/');
        const origStat = fs.promises.stat;
        fs.promises.stat = async (targetPath, ...rest) => {
            if (path.normalize(String(targetPath)).toLowerCase().startsWith(path.normalize(blocked).toLowerCase())) {
                throw Object.assign(new Error('denied'), { code: 'EACCES' });
            }
            return origStat.call(fs.promises, targetPath, ...rest);
        };
        try {
            h.scan({
                ...h.data,
                effectiveSearchPathsByFile: new Map([[h.source, [h.root, blocked]]]),
                fileStates: new Map([[h.source, { pathDeclarations: [{ searchPath: declaredPath, lineIndex: 2, startChar: 0, endChar: declaredPath.length }] }]]),
            });
            for (let i = 0; i < 100 && !h.output.some(d => d.code === 'include-path-unavailable'); i++) {
                await new Promise(resolve => setTimeout(resolve, 5));
            }
            const diag = h.output.find(d => d.code === 'include-path-unavailable');
            assert.ok(diag, 'expected include-path-unavailable diagnostic');
            assert.equal(diag.range.start.line, 2);
            assert.ok(diag.message.includes('无法访问搜索目录'));
        } finally {
            fs.promises.stat = origStat;
        }
    });

    it('renders a single conflict hover in getTreeItem and preserves flat-mode hints', async () => {
        h.scan(h.data); await h.ready();
        const provider = new LsdynaIncludeTreeProvider();
        const dupDir = path.join(h.root, 'sub');
        fs.mkdirSync(dupDir);
        const dupWall = path.join(dupDir, 'wall.key');
        fs.writeFileSync(dupWall, '*KEYWORD\n*END\n');
        const conflictChild = { filePath: h.target, contextValue: 'file', fileSizeVal: 16, fileSizeStr: '16 B', matchLocation: h.at, children: [] };
        provider.root = {
            filePath: h.source, contextValue: 'file', fileSizeVal: 100, fileSizeStr: '100 B',
            children: [
                { ...conflictChild, matchLocation: undefined },
                conflictChild,
                { filePath: dupWall, contextValue: 'file', fileSizeVal: 16, fileSizeStr: '16 B', children: [] },
            ],
        };
        provider.sortMode = 'flat-name';
        const wallFlat = provider.getChildren().find(item => item.filePath === h.target);
        assert.ok(wallFlat.matchLocation, 'flat dedup should retain conflicting matchLocation');
        const treeItem = provider.getTreeItem(wallFlat);
        assert.equal(treeItem.contextValue, 'fileConflict');
        assert.ok(treeItem.description.includes(path.basename(h.root)), 'flat conflict description should keep directoryHint');

        const shown = treeItem.tooltip;
        assert.ok(shown.value.includes('$(diff)'));
        const resolved = await provider.resolveTreeItem(treeItem, wallFlat, {});
        assert.equal(resolved.tooltip, shown);
        assert.equal(resolved.tooltip.supportThemeIcons, true);
        assert.ok(resolved.tooltip.value.includes('command:extension.includeMatch?'), 'resolveTreeItem must keep conflict hover');
        assert.ok(!shown.value.includes('command:extension.openToSide?'));
    });
});
