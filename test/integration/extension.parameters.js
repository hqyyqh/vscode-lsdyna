'use strict';
const { FIXTURE_DIR, makeEditableEditor } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    findParameterDefinitions,
    findParameterReferences,
    LsdynaDefinitionProvider,
    LsdynaReferenceProvider,
    LsdynaRenameProvider,
    getParameterAtCursor,
    LsdynaFieldHoverProvider,
    LsdynaParameterCodeLensProvider
} = extensionModule._internals;

async function searchCollapsedFolder(window, view, tree, handlers, folder) {
    let accept, input, hide;
    const picker = {
        onDidAccept(fn) { accept = fn; }, onDidChangeValue(fn) { input = fn; },
        onDidHide(fn) { hide = fn; }, show() {}, hide() { hide(); }, dispose() {},
    };
    window.createQuickPick = () => picker;
    view.reveal = async (item, options) => {
        assert.ok(item.id);
        assert.equal(tree.getParent(item), folder);
        assert.equal(tree.getChildren(folder)[0], item);
        assert.ok(options.select && options.expand);
    };
    handlers.get('extension.parameterTree.search')();
    input('&SPEED');
    assert.equal(picker.value, 'SPEED');
    assert.deepEqual(picker.items.map(item => item.label), ['speed']);
    assert.match(picker.items[0].description, /impact\.dyn:3/);
    picker.selectedItems = picker.items;
    await accept();
}

describe('parameter tree navigation', () => {
    it('keeps the tree and query across preview replacement, then reloads for a new deck', async () => {
        const { registerParameterView } = require('../../src/client/runtime/project/parameterView');
        const { activeProjectScopeCache } = require('../../src/client/runtime/project/projectEviction');
        const { normalizeSnapshotRootKey, activeMainDeckContextSelector } = require('../../src/client/runtime/workspace');
        const { window, TabInputText, Uri } = vscodeMock;
        const saved = { ...window, withProgress: window.withProgress }, commands = { ...vscodeMock.commands };
        const handlers = new Map(), contexts = new Map(), selection = [];
        let opened;
        vscodeMock.commands.registerCommand = (id, fn) => { handlers.set(id, fn); };
        vscodeMock.commands.executeCommand = (id, ...args) => {
            if (id === 'setContext') contexts.set(...args);
            if (id === 'vscode.open') opened = args;
        };
        const roots = ['city.key', 'impact.dyn'].map(name => path.resolve('tree-navigation', name));
        const shared = path.resolve('tree-navigation', 'nodes.k');
        const editor = file => ({ document: { uri: { scheme: 'file', fsPath: file }, languageId: 'lsdyna' } });
        const subscriptions = [], queries = [];
        let tree, activate, view, preview;
        const tick = () => new Promise(resolve => setTimeout(resolve, 0));
        try {
            for (const rootFile of roots) activeProjectScopeCache.set(normalizeSnapshotRootKey(rootFile),
                { rootFile, files: [rootFile, shared] });
            window.withProgress = (options, task) => {
                assert.equal(options.location.viewId, 'lsdynaParameters');
                return task();
            };
            window.activeTextEditor = editor(roots[0]);
            window.tabGroups = { ...window.tabGroups, all: [],
                activeTabGroup: { activeTab: { input: new TabInputText(Uri.file(shared)) } } };
            window.onDidChangeActiveTextEditor = fn => { activate = fn; };
            window.createTreeView = (_, options) => {
                tree = options.treeDataProvider;
                return view = { visible: true, selection };
            };
            registerParameterView({ subscriptions }, { async sourceAnalysis(request) {
                if (request.offset) {
                    if (request.rootFile === roots[0]) preview = { message: view.message, row: tree.getChildren()[0] };
                    return { status: 'ready', items: [], more: false };
                }
                queries.push(request.rootFile);
                const definition = { kind: 'definition', name: 'speed', type: 'R',
                    filePath: request.rootFile, line: 2, start: 1, values: ['0.049010000000000005'] };
                const use = { kind: 'use', name: 'speed', filePath: shared, line: 3, start: 2,
                    targets: [JSON.stringify([request.rootFile, 2, 1])], targetCounts: [1], occurrences: 1 };
                return { status: 'ready', items: [definition, use], more: true, revision: 'a' };
            } });
            await tick();
            const first = tree.getChildren()[0];
            assert.ok(first.id);
            assert.equal(preview.message, '');
            assert.equal(preview.row.description, 'R = 0.04901');
            assert.equal(preview.row.command.command, 'vscode.open');
            assert.equal(preview.row.id, first.id);
            assert.match(first.description, /1 (处|use)/);
            assert.ok(first.description.includes('0.04901'));
            assert.ok(!first.description.includes('00000000005') && !first.description.includes('city.key'));
            assert.ok(first.tooltip.includes('0.049010000000000005'));
            assert.doesNotMatch(view.message, /定义|definition/i);
            assert.equal(first.contextValue, 'parameterDefinition');
            assert.equal(contexts.get('lsdynaParameters.canCompare'), true);
            selection.push(first);
            const side = handlers.get('extension.parameterTree.openSide');
            await side({ source: { ...first.source, filePath: shared } });
            assert.equal(opened[0].fsPath, shared);
            assert.equal(opened[1].viewColumn, vscodeMock.ViewColumn.Beside);
            await side();
            assert.equal(opened[0].fsPath, roots[0]);
            for (const file of [null, shared, roots[0], shared, roots[1], shared]) {
                window.activeTextEditor = file && editor(file);
                activate(window.activeTextEditor);
                await tick();
                if (file === roots[1]) assert.notEqual(tree.getChildren()[0].id, first.id);
                else if (queries.length === 1) assert.strictEqual(tree.getChildren()[0], first);
            }
            handlers.get('extension.groupParameters')();
            const folder = tree.getChildren()[0];
            assert.equal(folder.label, 'impact.dyn');
            await searchCollapsedFolder(window, view, tree, handlers, folder);
            assert.equal(opened[0].fsPath, roots[1]);
            handlers.get('extension.ungroupParameters')();
            assert.equal(tree.getChildren()[0].label, 'speed');
            assert.deepEqual(queries, roots);
        } finally {
            subscriptions.forEach(item => item?.dispose?.());
            Object.assign(vscodeMock.commands, commands);
            if (!saved.createQuickPick) delete window.createQuickPick;
            Object.assign(window, saved);
            for (const root of roots) activeProjectScopeCache.delete(normalizeSnapshotRootKey(root));
            activeMainDeckContextSelector.clearDocument(shared);
        }
    });
});

describe('Local rename candidates', () => {
    const { listDeckCandidates } = require('../../src/client/runtime/navigation/renameRoots');
    it('renames against unsaved rows through a directory alias and rejects duplicate editors', async () => {
        const { analyzeScope } = require('../../src/client/runtime/navigation/renameScope');
        const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dynasense-alias-'));
        const previous = vscodeMock.workspace.textDocuments;
        try {
            const real = path.join(dir, 'model'), alias = path.join(dir, 'alias');
            fs.mkdirSync(real);
            fs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
            const file = path.join(fs.realpathSync.native(real), 'main.k');
            fs.writeFileSync(file, '*KEYWORD\n*PARAMETER\nR endtime 1.0\n*END');
            const doc = fakeDoc('*KEYWORD\n*PARAMETER\nR endtime 1.0\n*NODE\n1,&endtime,0,0\n*END', path.join(alias, 'main.k'));
            doc.uri.scheme = 'file';
            doc.isDirty = true;
            vscodeMock.workspace.textDocuments = [doc];
            const session = await analyzeScope([file], { file, line: 2, character: 3 }, 'endtime', {}, []);
            assert.strictEqual(session.snapshots.get(file).document, doc);
            assert.ok(session.scope.occurrences.some(o => o.line === 4));
            await session.validate();
            vscodeMock.workspace.textDocuments.push({ ...doc, uri: { scheme: 'file', fsPath: file } });
            await assert.rejects(session.validate(), /renameAmbiguous/);
        } finally {
            vscodeMock.workspace.textDocuments = previous;
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
    it('discovers unindexed parents, inherits paths and rechecks new and dirty decks', async () => {
        const discover = require('../../src/client/runtime/navigation/renameDiscovery').createRenameDiscovery();
        const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dynasense-decks-'));
        const previous = vscodeMock.workspace.textDocuments;
        const write = (name, contents) => {
            const file = path.join(dir, name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, contents);
            return fs.realpathSync.native(file);
        };
        try {
            const body = write('Shared/Body.key', '*NODE\n1,&speed,0,0');
            const front = write('Front/main.key', '*INCLUDE\n../Shared/Body.key');
            const side = write('Side/main.key', '*INCLUDE_PATH\n../Shared\n*INCLUDE\nmid.deck');
            write('Side/mid.deck', '*INCLUDE\nBody.key');
            write('Other/Body.key', '*NODE\n1,&speed,0,0');
            const other = write('Other/main.k', '*INCLUDE\nBody.key');
            const parents = async () => (await discover([dir], new Set([front]), new Set([body]), {}, new Map())).parents(body).sort();
            vscodeMock.workspace.textDocuments = [];
            assert.deepEqual(await parents(), [side]);
            const rear = write('Rear/main.k', '*INCLUDE\n../Shared/Body.key');
            assert.deepEqual(await parents(), [rear, side].sort());
            const doc = fakeDoc('*INCLUDE\n../Shared/Body.key', other);
            vscodeMock.workspace.textDocuments = [{ ...doc, isDirty: true, uri: { scheme: 'file', fsPath: other } }];
            assert.deepEqual(await parents(), [other, rear, side].sort());
            write('Rear/main.k', '*END');
            assert.deepEqual(await parents(), [other, side].sort());
        } finally {
            vscodeMock.workspace.textDocuments = previous;
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
    it('lists siblings and nested decks without depending on VS Code search', async () => {
        const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dynasense-decks-'));
        try {
            fs.mkdirSync(path.join(dir, 'nested'));
            const siblings = ['main.KeY', 'other.DYNA', 'start.DYN', 'mesh.dynain', 'dynain', 'deck.asc'];
            const names = [...siblings, 'data.inc', path.join('nested', 'side.k')];
            for (const name of [...names, 'notes.txt']) fs.writeFileSync(path.join(dir, name), '');
            const paths = names.map(name => path.join(dir, name));
            assert.deepEqual(await listDeckCandidates(dir, false), paths.slice(0, siblings.length).sort());
            assert.deepEqual(await listDeckCandidates(dir, true), paths.sort());
            for (let i = 0; i < 65; i++) fs.writeFileSync(path.join(dir, i + '.k'), '');
            assert.equal((await listDeckCandidates(dir, false)).length, 64);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});

// ---------------------------------------------------------------------------
// findParameterDefinitions
// ---------------------------------------------------------------------------

describe('findParameterDefinitions', () => {
    it('handles indented mixed-case parameter keywords', () => {
        const doc = fakeDoc('  *parameter\nR  tEnd  5.0\n\t*parameter_expression\nR  dtPlot  tEnd/100.0\n');
        const defs = findParameterDefinitions(doc);

        assert.ok(defs.has('TEND'));
        assert.ok(defs.has('DTPLOT'));
        assert.equal(findParameterReferences(doc).filter(ref => ref.name === 'tEnd').length, 1);
    });

    it('finds basic *PARAMETER definitions', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\nI  count  10\n');
        const defs = findParameterDefinitions(doc);
        assert.equal(defs.size, 2);
        assert.ok(defs.has('TEND'));
        assert.equal(defs.get('TEND')[0].value, '5.0');
        assert.equal(defs.get('COUNT')[0].value, '10');
    });

    it('finds *PARAMETER_EXPRESSION definitions', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*PARAMETER_EXPRESSION\nR  dtPlot  tEnd/100.0\n');
        const defs = findParameterDefinitions(doc);
        assert.ok(defs.has('DTPLOT'));
        assert.equal(defs.get('DTPLOT')[0].value, 'tEnd/100.0');
    });

    it('preserves exact spelling on key lookup', () => {
        const doc = fakeDoc('*PARAMETER\nR  MyParam  42.0\n');
        const defs = findParameterDefinitions(doc);
        assert.ok(defs.has('MYPARAM'));
        assert.equal(defs.size, 1);
        assert.equal(defs.get('MYPARAM')[0].name, 'MyParam');
    });

    it('skips comment lines inside *PARAMETER block', () => {
        const doc = fakeDoc('*PARAMETER\n$ a comment\nR  tEnd  5.0\n');
        const defs = findParameterDefinitions(doc);
        assert.equal(defs.size, 1);
    });

    it('stops collecting at next keyword', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*CONTROL_TERMINATION\nR  notAParam  0\n');
        const defs = findParameterDefinitions(doc);
        assert.equal(defs.size, 1);
    });

    it('records correct line and column for definition', () => {
        const doc = fakeDoc('*PARAMETER\nR   tEnd   5.0\n');
        const defs = findParameterDefinitions(doc);
        const def = defs.get('TEND')[0];
        assert.equal(def.lineIndex, 1);
        assert.equal(doc.lineAt(def.lineIndex).text.slice(def.startChar, def.startChar + def.length), 'tEnd');
    });

    it('parses the real fixture file', () => {
        const fs = require('fs');
        const text = fs.readFileSync(path.join(FIXTURE_DIR, 'mainboltaexpl.k'), 'utf8');
        const doc = fakeDoc(text, path.join(FIXTURE_DIR, 'mainboltaexpl.k'));
        const defs = findParameterDefinitions(doc);
        assert.ok(defs.has('TEND'));
        assert.ok(defs.has('DTPLOT'));
        assert.ok(defs.has('BLTFORCE'));
    });
});

// ---------------------------------------------------------------------------
// findParameterReferences
// ---------------------------------------------------------------------------

describe('findParameterReferences', () => {
    it('finds &name references', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*CONTROL_TERMINATION\n     &tEnd\n');
        const refs = findParameterReferences(doc);
        const r = refs.filter(r => r.name === 'tEnd');
        assert.equal(r.length, 1);
        assert.equal(r[0].lineIndex, 3);
    });

    it('finds multiple references to same parameter', () => {
        const doc = fakeDoc('*PARAMETER\nR  t  5.0\n*KEYWORD\n&t  &t\n');
        const refs = findParameterReferences(doc).filter(r => r.name === 't');
        assert.equal(refs.length, 2);
    });

    it('finds bare name references in *PARAMETER_EXPRESSION values', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*PARAMETER_EXPRESSION\nR  dtPlot  tEnd/100.0\n');
        const refs = findParameterReferences(doc).filter(r => r.name === 'tEnd');
        assert.equal(refs.length, 1);
        assert.equal(refs[0].lineIndex, 3);
    });

    it('does not treat expression definition name as a reference', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n*PARAMETER_EXPRESSION\nR  dtPlot  tEnd/100.0\n');
        const refs = findParameterReferences(doc).filter(r => r.name === 'dtPlot');
        assert.equal(refs.length, 0);
    });

    it('skips comment lines', () => {
        const doc = fakeDoc('*PARAMETER\nR  tEnd  5.0\n$ &tEnd this is a comment\n');
        const refs = findParameterReferences(doc).filter(r => r.name === 'tEnd');
        assert.equal(refs.length, 0);
    });
});

function useScopedParameterDocument(document) {
    extensionModule._internals.setReferenceQueryClientForTesting(
        require('../support/parameter-project.cjs').parameterDocumentQueryClient(document));
}

describe('parameter completion edit boundaries', () => {
    it('offers only compatible common names and never guesses the active deck value', () => {
        const { intersectParameters } = require('../../src/client/runtime/navigation/parameterCompletion');
        const speed = { name: 'speed', value: 1, parameterType: 'R', filePath: 'a.key', line: 1 };
        const rows = intersectParameters([{ items: [speed, { ...speed, name: 'local' }, { ...speed, name: 'mixed' }] },
            { items: [{ ...speed, value: 2 }, { ...speed, name: 'mixed', parameterType: 'C' }] }]).items;
        assert.deepEqual(rows.map(row => [row.name, row.value, row.filePath, row.ambiguous]), [['speed', null, null, true]]);
    });
    const Provider = extensionModule._internals.LsdynaParameterCompletionProvider;
    let previousEditor, previousRelativePath;
    beforeEach(() => {
        previousEditor = vscodeMock.window.activeTextEditor;
        previousRelativePath = vscodeMock.workspace.asRelativePath;
        vscodeMock.workspace.asRelativePath = file => file;
    });
    afterEach(() => {
        extensionModule._internals.setReferenceQueryClientForTesting(null);
        vscodeMock.window.activeTextEditor = previousEditor;
        vscodeMock.workspace.asRelativePath = previousRelativePath;
    });
    it('fits a full-width name, rejects negated overflow and preserves neighbouring fields', async () => {
        for (const [width, negative] of [[10, false], [10, true], [20, true]]) {
            const record = 'Ruse'.padStart(width) + `${negative ? '-' : ''}&lo`.padStart(width) +
                'Rother'.padStart(width) + '3'.padStart(width);
            const doc = fakeDoc(['*PARAMETER', 'Rlong,2,RlongName9,4',
                width === 20 ? '*PARAMETER+' : '*PARAMETER', record].join('\n'));
            useScopedParameterDocument(doc);
            const result = await new Provider().provideCompletionItems(doc, new vscodeMock.Position(3, width * 2));
            assert.ok(result.items.some(item => item.label === 'long'));
            const item = result.items.find(item => item.label === 'longName9');
            if (width === 10 && negative) { assert.equal(item, undefined); continue; }
            assert.ok(item);
            assert.equal(item.range.start.character, width);
            assert.equal(item.range.end.character, width * 2);
            const edited = record.slice(0, item.range.start.character) + item.insertText + record.slice(item.range.end.character);
            assert.equal(edited, record.slice(0, width) + `${negative ? '-' : ''}&longName9`.padStart(width) + record.slice(width * 2));
            assert.equal(doc.lineAt(3).text, record);
        }
    });
    it('does not use conversion-template columns to edit an ordinary comma record', async () => {
        const doc = fakeDoc('*PARAMETER\nRbase,2\n*NODE\n1,0,0,0,' + '&ba'.padStart(16) + ',0');
        useScopedParameterDocument(doc);
        const result = await new Provider().provideCompletionItems(doc, new vscodeMock.Position(3, 24));
        const item = result.items.find(item => item.label === 'base');
        assert.equal(item.range.start.character, 22);
        assert.equal(item.range.end.character, 24);
        assert.equal(item.insertText, 'base');
    });
    it('keeps comma parameter expression completion token-based', async () => {
        const doc = fakeDoc('*PARAMETER\nRlongName9,4\n*PARAMETER_EXPRESSION\nRuse,lo+1');
        useScopedParameterDocument(doc);
        const result = await new Provider().provideCompletionItems(doc, new vscodeMock.Position(3, 7));
        const item = result.items.find(item => item.label === 'longName9');
        assert.ok(item);
        assert.equal(item.range.start.character, 5);
        assert.equal(item.range.end.character, 7);
        assert.equal(item.insertText, 'longName9');
    });
    it('rejects multiple cursors before and during a completion query', async () => {
        const doc = fakeDoc('*PARAMETER\nRbase,2\n*PARAMETER\nRuse,&ba');
        const editor = { document: doc, selections: [{}] };
        vscodeMock.window.activeTextEditor = editor;
        useScopedParameterDocument(doc);
        const provider = new Provider(), position = new vscodeMock.Position(3, 8);
        assert.ok((await provider.provideCompletionItems(doc, position)).items.some(item => item.label === 'base'));
        const client = require('../support/parameter-project.cjs').parameterDocumentQueryClient(doc);
        extensionModule._internals.setReferenceQueryClientForTesting({ sourceAnalysis: async request => {
            editor.selections = [{}, {}];
            return client.sourceAnalysis(request);
        } });
        assert.equal(await provider.provideCompletionItems(doc, position), null);
        extensionModule._internals.setReferenceQueryClientForTesting({ sourceAnalysis: () => assert.fail('Multiple cursors') });
        assert.equal(await provider.provideCompletionItems(doc, position), null);
    });
});

async function assertGroupedActions(doc, codeLensProvider) {
    const original = vscodeMock.workspace.getConfiguration;
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dynasense-lens-'));
    const file = path.join(dir, 'params.key');
    fs.writeFileSync(file, doc.getText());
    const target = fakeDoc(doc.getText(), file);
    target.uri.scheme = 'file';
    let lenses;
    try {
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, fallback) => key === 'codeLens.parameters' ? true : fallback,
        });
        lenses = await codeLensProvider.provideCodeLenses(target);
    } finally {
        vscodeMock.workspace.getConfiguration = original;
        fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(lenses.length, 2);
    assert.deepStrictEqual(lenses.map(lens => lens.command.arguments[1]), ['references', 'rename']);
    assert.deepStrictEqual(lenses[1].command.arguments[0].map(entry => entry.name), ['p1', 'p2', 'p3', 'p4']);
}

describe('parameter navigation and rename providers', () => {
    afterEach(() => extensionModule._internals.setReferenceQueryClientForTesting(null));
    it('discards parameter locations after the source version changes during a query', async () => {
        const doc = fakeDoc('*PARAMETER\nRbase,2\n*NODE\n1,&base,0,0');
        const before = doc.getText();
        extensionModule._internals.setReferenceQueryClientForTesting({ sourceAnalysis: async request => {
            assert.equal(request.mode, 'parameter-navigation'); assert.equal(request.name, 'base');
            doc.version++;
            return { status: 'ready', items: [{ filePath: doc.uri.fsPath, line: 1, startCharacter: 1, endCharacter: 5 }] };
        } });
        assert.equal(await new LsdynaDefinitionProvider().provideDefinition(doc, new vscodeMock.Position(3, 4)), null);
        assert.equal(doc.getText(), before);
    });
    it('keeps untitled parameter queries out of the disk worker and leaves text intact', async () => {
        const doc = fakeDoc('*PARAMETER\nRbase,2\n*NODE\n1,&base,0,0', 'Untitled-1');
        doc.uri.scheme = 'untitled';
        const original = doc.getText();
        extensionModule._internals.setReferenceQueryClientForTesting({ sourceAnalysis: () => assert.fail('No local source') });
        assert.equal(await new LsdynaDefinitionProvider().provideDefinition(doc, new vscodeMock.Position(3, 4)), null);
        assert.equal(doc.getText(), original);
    });
    it('navigates parameter records without changing source bytes or offering format conversion', async () => {
        const originalExecute = vscodeMock.commands.executeCommand;
        const calls = [];
        vscodeMock.commands.executeCommand = async (...args) => calls.push(args);
        try {
            for (const rows of [
                ['*PARAMETER', 'Rfoo,1'],
                ['*PARAMETER', 'Rfoo      1.0'],
                ['*PARAMETER_TYPE', 'Ipartid,1,PID'],
                ['*PARAMETER_EXPRESSION', 'Rfoo      min(1,2)'],
                ['*PARAMETER_EXPRESSION', 'Rfoo      1+', '          2'],
                ['*KEYWORD LONG=Y', '*PARAMETER_EXPRESSION', 'Rfoo'.padEnd(20) + 'min(1,2)'],
            ]) {
                const editor = makeEditableEditor(rows, rows.length - 1);
                const original = rows.join('\n');
                await extensionModule._internals.handleTabAlignment(editor, 1);
                assert.ok(editor.selection.active.character > 0);
                for (const direction of [1, 1, -1, -1]) {
                    await extensionModule._internals.handleTabAlignment(editor, direction);
                    assert.equal(editor.lines.join('\n'), original);
                    assert.deepEqual(editor.selection.anchor, editor.selection.active);
                }
            }
            assert.ok(!calls.some(args => ['tab', 'outdent', 'editor.action.triggerSuggest'].includes(args[0])));
        } finally { vscodeMock.commands.executeCommand = originalExecute; }
    });

    it('never converts inline parameter expressions into fixed columns', () => {
        const card = [{ n: 'A', p: 0, w: 10 }, { n: 'B', p: 10, w: 10 }];
        for (const source of ['<base+1>,2', '<min(1,2)>,3']) {
            const result = extensionModule._internals.planAlignedLine(source, card, false,
                { allowAmbiguousTrailing: true, forceValueOrder: true });
            assert.equal(result.status, 'unsafe');
            assert.equal(result.text, source);
        }
    });
    it('uses current manual parameter help in the actual field hover provider', async () => {
        const doc = fakeDoc('*PARAMETER\nRfoo      1.0');
        const hover = await new LsdynaFieldHoverProvider().provideHover(doc, { line: 1, character: 0 });
        const text = hover.contents.map(item => item.value || item).join('\n');
        assert.ok(text.includes('1-9'));
        assert.ok(text.includes('C (character)'));
        assert.ok(!text.includes('7 characters'));
    });
    it('renames numeric references without changing literal character expressions or continuations', () => {
        const doc = fakeDoc('*PARAMETER\nRbase,2\n*PARAMETER_EXPRESSION\nClabel,base\n          base\nRresult,base+1');
        const edit = new LsdynaRenameProvider().provideRenameEdits(doc, { line: 1, character: 2 }, 'other');
        assert.deepEqual(edit.edits.map(change => change.range.start.line), [1, 5]);
    });
    function applyWorkspaceEdits(document, workspaceEdit) {
        const lines = document.getText().split('\n');
        const edits = workspaceEdit.edits.slice().sort((a, b) => {
            if (a.range.start.line !== b.range.start.line) {
                return b.range.start.line - a.range.start.line;
            }
            return b.range.start.character - a.range.start.character;
        });
        for (const edit of edits) {
            assert.equal(edit.range.start.line, edit.range.end.line);
            const lineIndex = edit.range.start.line;
            const line = lines[lineIndex];
            lines[lineIndex] =
                line.slice(0, edit.range.start.character) +
                edit.text +
                line.slice(edit.range.end.character);
        }
        return lines.join('\n');
    }

    it('renames definitions, ampersand references, and bare expression references exactly', () => {
        const doc = fakeDoc(
            '*PARAMETER\n' +
            'R  tEnd  5.0\n' +
            '*PARAMETER_EXPRESSION\n' +
            'R  dtPlot  tEnd/100.0\n' +
            '*CONTROL_TERMINATION\n' +
            '     &tEnd\n'
        );
        const provider = new LsdynaRenameProvider();
        const edit = provider.provideRenameEdits(
            doc,
            new vscodeMock.Position(1, 4),
            'finish'
        );

        assert.equal(edit.edits.length, 3);
        for (const replacement of edit.edits.slice(0, 2)) {
            assert.equal(doc.getText(replacement.range), 'tEnd');
            assert.equal(replacement.text, 'finish');
        }
        assert.equal(
            applyWorkspaceEdits(doc, edit),
            '*PARAMETER\n' +
            'R  finish  5.0\n' +
            '*PARAMETER_EXPRESSION\n' +
            'R  dtPlot  finish/100.0\n' +
            '*CONTROL_TERMINATION\n' +
            '   &finish\n'
        );
    });

    it('keeps standard CONTROL_TIMESTEP and native long PART columns fixed when names change', () => {
        for (const width of [10, 20]) {
            const row = ['0.0', '&tssfac', '0', '0.0', '', '&lctmcrv', '1', '0']
                .map(value => value.padStart(width)).join('');
            const source = ['*KEYWORD' + (width === 20 ? ' LONG=Y' : ''), '*PARAMETER_EXPRESSION',
                'I lctmcrv'.padEnd(width) + 'mxcrvid+8', width === 20 ? '*PART\ntitle' : '*CONTROL_TIMESTEP',
                '$   DTINIT    TSSFAC      ISDO    TSLIMT     DT2MS      LCTM     ERODE     MS1ST', row, '*END'].join('\n');
            for (const name of ['lctmcrv1', 'lc']) {
                const doc = fakeDoc(source);
                const edit = new LsdynaRenameProvider().provideRenameEdits(doc, new vscodeMock.Position(2, 3), name);
                const result = applyWorkspaceEdits(doc, edit).split('\n');
                const data = result[width === 20 ? 6 : 5];
                assert.equal(result[2].slice(width), 'mxcrvid+8');
                assert.equal(result[2].slice(0, width).trim(), 'I ' + name);
                assert.equal(data.length, row.length);
                assert.equal(data.slice(0, width * 5), row.slice(0, width * 5));
                assert.equal(data.slice(width * 5, width * 6), ('&' + name).padStart(width));
                assert.equal(data.slice(width * 6), row.slice(width * 6));
            }
        }
    });

    it('keeps comma fields, formulas and text cards as token replacements', () => {
        for (const [keyword, row] of [
            ['*CONTROL_TIMESTEP', '0.0,&tssfac,0,0.0,,&lctmcrv,1,0'],
            ['*PARAMETER_EXPRESSION', 'R other   &lctmcrv+8'],
            ['*TITLE', 'Title &lctmcrv text'],
        ]) {
            const doc = fakeDoc('*PARAMETER\nI lctmcrv  1\n' + keyword + '\n' + row);
            const edit = new LsdynaRenameProvider().provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'lctmcrv1');
            assert.equal(applyWorkspaceEdits(doc, edit).split('\n')[3], row.replace('&lctmcrv', '&lctmcrv1'));
        }
    });

    it('uses native NODE field widths and keeps multiple references in one row independent', () => {
        const row = ['&nodeid'.padStart(8), '&nodeid'.padStart(16), '2'.padStart(16),
            '3'.padStart(16), '0'.padStart(8), '0'.padStart(8)].join('');
        const doc = fakeDoc('*PARAMETER\n' + 'I nodeid'.padEnd(10) + '1'.padStart(10) + '\n*NODE\n' + row);
        const provider = new LsdynaRenameProvider();
        const edit = provider.provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'nodeidx');
        const result = applyWorkspaceEdits(doc, edit).split('\n')[3];
        assert.equal(result.length, row.length);
        assert.equal(result.slice(0, 8), '&nodeidx');
        assert.equal(result.slice(8, 24), '&nodeidx'.padStart(16));
        assert.equal(result.slice(24), row.slice(24));
        assert.throws(() => provider.provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'nodeidx1'), /field width/);
    });

    it('keeps every fixed declaration slot and value when the name fills its descriptor', () => {
        const row = Array.from({ length: 4 }, (_, i) => 'I short'.padEnd(10) + String(i + 1).padStart(10)).join('');
        const doc = fakeDoc('*PARAMETER\n' + row);
        const edit = new LsdynaRenameProvider().provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'longname9');
        const result = applyWorkspaceEdits(doc, edit).split('\n')[1];
        assert.equal(result.length, 80);
        for (let i = 0; i < 4; i++) {
            assert.equal(result.slice(i * 20, i * 20 + 10), 'Ilongname9');
            assert.equal(result.slice(i * 20 + 10, i * 20 + 20), row.slice(i * 20 + 10, i * 20 + 20));
        }
        assert.equal(findParameterDefinitions(fakeDoc('*PARAMETER\n' + result)).get('LONGNAME9').length, 4);
    });

    it('preserves negative references and rejects overflow without returning partial edits', () => {
        const row = ['0.0', '0.9', '0', '0.0', '', '-&lctmcrv', '1', '0']
            .map(value => value.padStart(10)).join('');
        const doc = fakeDoc('*PARAMETER\nI lctmcrv  1\n*CONTROL_TIMESTEP\n' + row);
        const provider = new LsdynaRenameProvider();
        const edit = provider.provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'lctmcrv1');
        assert.equal(applyWorkspaceEdits(doc, edit).split('\n')[3].slice(50, 60), '-&lctmcrv1'.padStart(10));
        assert.throws(() => provider.provideRenameEdits(doc, new vscodeMock.Position(1, 3), 'lctmcrv12'), /field width/);
        assert.equal(doc.lineAt(3).text, row);
    });

    it('rejects parameter names forbidden by the official LS-DYNA syntax', () => {
        const doc = fakeDoc('*PARAMETER\nR endtime 1.0\n*END\n');
        const provider = new LsdynaRenameProvider();

        for (const invalidName of [
            '',
            '2finish',
            'bad-name',
            'bad name',
            'tenletters',
            'time',
            'TIME',
            'pi',
            'CURVE',
            'Int',
            'abort',
            'rename',
            'xdr_int',
            'Vector1',
            'Matrix1x1',
        ]) {
            assert.throws(
                () => provider.provideRenameEdits(
                    doc,
                    new vscodeMock.Position(1, 3),
                    invalidName,
                ),
                /parameter name/i,
                invalidName,
            );
        }
    });

    it('can start the same rename from a bare expression reference', () => {
        const doc = fakeDoc(
            '*PARAMETER\n' +
            'R  tEnd  5.0\n' +
            '*PARAMETER_EXPRESSION\n' +
            'R  dtPlot  tEnd/100.0\n'
        );
        const provider = new LsdynaRenameProvider();
        const edit = provider.provideRenameEdits(
            doc,
            new vscodeMock.Position(3, 12),
            'finish'
        );

        assert.ok(edit);
        assert.equal(edit.edits.length, 2);
        assert.equal(applyWorkspaceEdits(doc, edit).includes('finish/100.0'), true);
        assert.equal(applyWorkspaceEdits(doc, edit).includes('tfinish'), false);
    });

    it('navigates to every definition on a multi-parameter line', async () => {
        const dataLine = 'R p1 1.0 I p2 2 R p3 3.0 C p4 text';
        const doc = fakeDoc(
            '*PARAMETER\n' +
            dataLine + '\n' +
            '*KEYWORD\n' +
            '&p1 &p2 &p3 &p4\n'
        );
        useScopedParameterDocument(doc);
        const definitionProvider = new LsdynaDefinitionProvider();
        const codeLensProvider = new LsdynaParameterCodeLensProvider();
        const renameProvider = new LsdynaRenameProvider();

        for (const name of ['p1', 'p2', 'p3', 'p4']) {
            const referenceColumn = doc.lineAt(3).text.indexOf(`&${name}`) + 1;
            const location = await definitionProvider.provideDefinition(
                doc,
                new vscodeMock.Position(3, referenceColumn)
            );
            const expectedColumn = dataLine.indexOf(name);

            assert.ok(location);
            assert.equal(location.range.start.line, 1);
            assert.equal(location.range.start.character, expectedColumn);
            assert.equal(
                getParameterAtCursor(
                    doc,
                    new vscodeMock.Position(1, expectedColumn)
                ).name,
                name
            );
        }
        await assertGroupedActions(doc, codeLensProvider);

        const p3Column = dataLine.indexOf('p3');
        const renameEdit = renameProvider.provideRenameEdits(
            doc,
            new vscodeMock.Position(1, p3Column),
            'third'
        );
        assert.equal(renameEdit.edits.length, 2);
        assert.equal(
            applyWorkspaceEdits(doc, renameEdit).includes('R third 3.0'),
            true
        );
        assert.equal(
            applyWorkspaceEdits(doc, renameEdit).includes('&p2 &third &p4'),
            true
        );
    });

    it('supports prepare rename, references, and definition lookup for compact syntax', async () => {
        const doc = fakeDoc(
            '*PARAMETER\n' +
            'Rrho     7850.\n' +
            '*KEYWORD\n' +
            '&rho\n'
        );
        const renameProvider = new LsdynaRenameProvider();
        useScopedParameterDocument(doc);
        const definitionProvider = new LsdynaDefinitionProvider();
        const referenceProvider = new LsdynaReferenceProvider();
        const definitionPosition = new vscodeMock.Position(1, 2);

        const renameRange = renameProvider.prepareRename(doc, definitionPosition);
        assert.equal(doc.getText(renameRange), 'rho');

        const definition = await definitionProvider.provideDefinition(
            doc,
            new vscodeMock.Position(3, 2)
        );
        assert.equal(definition.range.start.line, 1);
        assert.equal(definition.range.start.character, 1);

        const references = await referenceProvider.provideReferences(
            doc,
            definitionPosition,
            { includeDeclaration: true }
        );
        assert.equal(references.length, 1);
        assert.equal(references[0].range.start.line, 3);
    });

    it('finds same-name references while preserving mutable definition and rename behavior', async () => {
        const doc = fakeDoc([
            '*PARAMETER_MUTABLE',
            'IPARAM,1',
            '*PARAMETER',
            'IPARAM,2',
            '*PARAMETER_EXPRESSION',
            'IRESULT,PARAM+1',
            '*CONTROL_TERMINATION',
            '&PARAM',
        ].join('\n'));
        useScopedParameterDocument(doc);
        const definitionProvider = new LsdynaDefinitionProvider();
        const referenceProvider = new LsdynaReferenceProvider();
        const renameProvider = new LsdynaRenameProvider();

        const definitions = await definitionProvider.provideDefinition(
            doc,
            new vscodeMock.Position(7, 2),
        );
        assert.equal(definitions.range.start.line, 3);

        const references = await referenceProvider.provideReferences(
            doc,
            new vscodeMock.Position(1, 2),
            { includeDeclaration: true },
        );
        assert.deepEqual(references.map(location => location.range.start.line), [5, 7]);

        const rename = renameProvider.provideRenameEdits(
            doc,
            new vscodeMock.Position(5, 10),
            'UPDATED',
        );
        assert.equal(rename.edits.length, 4);
        assert.equal(applyWorkspaceEdits(doc, rename).match(/UPDATED/g).length, 4);
    });
});

describe('LsdynaParameterCodeLensProvider', () => {
    it('skips symbol scanning by default even in a dense file', async () => {
        const doc = fakeDoc('*PARAMETER\n' + 'Rfoo,1\n'.repeat(1000));
        doc.lineAt = () => assert.fail('No CodeLens scan while disabled');
        assert.deepEqual(await new LsdynaParameterCodeLensProvider().provideCodeLenses(doc), []);
    });

    it('localizes the on-demand parameter reference action in Chinese', async () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, fallback) => key === 'language' ? 'zh-cn' : key === 'codeLens.parameters' ? true : fallback
        });
        i18n.updateLanguage();

        try {
            const provider = new LsdynaParameterCodeLensProvider();
            const lenses = await provider.provideCodeLenses(fakeDoc('*PARAMETER\nR  t  1.0\n*KEYWORD\n&t  &t\n'));

            assert.equal(lenses.length, 1);
            assert.equal(lenses[0].command.title, '查找引用');
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });
});

it('finds a parameter after a long expression prefix without expanding the menu scan budget', async () => {
    const { getScopedParameterAtCursor } = require('../../src/client/runtime/navigation/parameterNavigation');
    const rows = ['*PARAMETER_EXPRESSION', 'Rbase,1', ...Array(2700).fill('$'.repeat(100)), 'Rother,&base'];
    const doc = fakeDoc(rows.join('\n'));
    const at = new vscodeMock.Position(rows.length - 1, rows.at(-1).length);
    assert.equal((await getScopedParameterAtCursor(doc, at, () => true)).name, 'base');
    assert.equal(await getScopedParameterAtCursor(doc, at, () => true, true), null);
});

it('queries the name when Go to Definition starts just after its last character', async () => {
    const doc = fakeDoc('*PARAMETER\nRbase,2\n*NODE\n1,&base,0,0');
    const seen = [];
    extensionModule._internals.setReferenceQueryClientForTesting({ sourceAnalysis: async request => {
        seen.push([request.name, request.declaration, request.character]);
        return { status: 'ready', items: [] };
    } });
    try {
        const provider = new LsdynaDefinitionProvider();
        await provider.provideDefinition(doc, new vscodeMock.Position(1, 5));
        await provider.provideDefinition(doc, new vscodeMock.Position(3, 7));
        assert.deepEqual(seen, [['base', true, 1], ['base', false, 2]]);
    } finally { extensionModule._internals.setReferenceQueryClientForTesting(null); }
});
