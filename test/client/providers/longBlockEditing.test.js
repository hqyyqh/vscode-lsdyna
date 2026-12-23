'use strict';

const assert = require('node:assert/strict');
const vscode = require('../../support/vscode-mock');
const { fakeDoc } = require('../../support/helpers');
const api = require('../../../out/extension')._internals;
const { prepareEditAtCursor } = require('../../../out/client/runtime/editing/editContext');
const { readyLocation, knownInputFormat } = require('../../../out/client/runtime/presentation/fieldEvidence');
const { getStatusDashboardCursorContext } = require('../../../out/client/runtime/presentation/statusDashboard');
const { createFormatSelectionCommand } = require('../../../out/client/services/formatSelectionCommand');
const row = '    141001    101401         0';
const loose = '141001    101401    0         ';
const keyword = '*CONSTRAINED_RIGID_BODIES';
const select = (line, a, b = a) => new vscode.Selection(new vscode.Position(line, a), new vscode.Position(line, b));

function open(lines, line, col = 4) {
    const document = fakeDoc(lines.join('\n'), '/test/longEdit.key');
    Object.assign(document, { version: 1, languageId: 'lsdyna' });
    const edits = [];
    const editor = { document, selection: select(line, col), edits,
        get selections() { return [this.selection]; },
        set selections(values) { this.selection = values[0]; },
        async edit(cb) {
            cb({ replace(range, value) { edits.push([range.start.line, value]); } });
            return true;
        },
    };
    vscode.window.activeTextEditor = editor;
    return editor;
}

function deck(last, value = row, head = 1) {
    return open([...Array(head - 1).fill('$ preamble'), keyword, ...Array(last - head).fill(value)], last - 1);
}

const format = createFormatSelectionCommand({
    getLsdynaConfigurationValue: (_, fallback) => fallback,
    getFileIndexForDocument: () => null,
    getFieldData: require('../../../out/client/runtime/workspace').getFieldData,
    planAutomaticAlignment: require('../../../out/core/edit/cardLineAlignment').planAutomaticAlignment,
    isDocumentReadonlyForAutomaticEdit: async () => false,
    notifyUnsafeFormatOnce() {},
    ...require('../../../out/client/runtime/presentation/fieldLocation'),
    ...require('../../../out/client/runtime/presentation/fieldEvidence'),
    ...require('../../../out/client/runtime/hover/fieldContext'),
});

let commands;
function editorFixture() {
    let saved, execute;
    beforeEach(() => {
        saved = vscode.window.activeTextEditor;
        execute = vscode.commands.executeCommand;
        commands = [];
        vscode.commands.executeCommand = async name => commands.push(name);
    });
    afterEach(() => {
        api.ensureCardCellEditGuard().clearNav();
        vscode.window.activeTextEditor = saved;
        vscode.commands.executeCommand = execute;
    });
}

describe('Long block editing without a prior hover or file index', function () {
    this.timeout(15000);
    editorFixture();
    for (const last of [255, 256, 257, 258, 520, 4097, 10000]) {
        it('selects, guards and highlights the same cell at line ' + last, async () => {
            const editor = deck(last);
            await api.handleTabAlignment(editor, 1);
            assert.deepEqual([editor.selection.start.character, editor.selection.end.character], [0, 10]);
            assert.equal(api.ensureCardCellEditGuard().shouldCellEditActive(editor), true);
            assert.equal(getStatusDashboardCursorContext(editor).fieldCount, 3);
            assert.deepEqual(editor.edits, []);
            assert.ok(!commands.includes('tab'));
        });
    }
    it('aligns without splitting a number and supports reverse navigation', async () => {
        const editor = deck(520, loose);
        await api.handleTabAlignment(editor);
        assert.deepEqual(editor.edits, [[519, row]]);
        await api.handleTabAlignment(deck(520), -1);
        assert.ok(!commands.includes('outdent'));
    });
    for (const action of ['left', 'right', 'type', 'blur']) {
        it('preserves neighbor columns on cold ' + action, async () => {
            const editor = deck(520, action === 'blur' ? loose : row);
            editor.selection = select(519, action === 'left' ? 9 : action === 'type' ? 10 : 4);
            if (action === 'type') await api.handleCardCellType({ text: '9' });
            else if (action === 'blur') await api.formatLineIfNeeded(editor.document, 519);
            else await api.handleCardCellDelete(action);
            assert.equal(editor.edits.length, 1);
            assert.equal(editor.edits[0][1].slice(10), row.slice(10));
        });
    }
    it('cancels stale work when the cursor or version changes', async () => {
        const editor = deck(10000);
        const first = prepareEditAtCursor(editor, 9999);
        editor.selection = select(8000, 3);
        assert.equal(await first, false);
        const second = prepareEditAtCursor(editor, 8000);
        editor.document.version++;
        assert.equal(await second, false);
        assert.equal(readyLocation(editor.document, 8000), undefined);
        assert.deepEqual(editor.edits, []);
    });
    it('does not indent a row when the single-line safety limit prevents inspection', async () => {
        const e = open([keyword, ...Array(520).fill(row), '1'.repeat(65537)], 521);
        await api.handleTabAlignment(e);
        assert.deepEqual(e.edits, []);
        assert.ok(!commands.includes('tab'));
    });
    it('retains the actual deck header after 219 leading comments', async () => {
        for (const [flag, mode] of [['LONG=Y','long'], ['I10=Y','i10'], ['LONG=S','standard']]) {
            const e = open([...Array(219).fill('$'), '*KEYWORD ' + flag, keyword, row], 221);
            await prepareEditAtCursor(e, 221);
            assert.equal(knownInputFormat(e.document), mode);
        }
    });
});

describe('Long block formatting and context invalidation', function () {
    this.timeout(15000);
    editorFixture();
    it('formats a whole block past 256 and a single selected row past 5000', async () => {
        const block = deck(550, loose);
        block.selection = select(4, 4);
        await format();
        assert.equal(block.edits.length, 549);
        assert.ok(block.edits.every(([, text]) => text === row));
        const single = deck(10000, loose);
        single.selection = select(9999, 0, 30);
        await format();
        assert.deepEqual(single.edits, [[9999, row]]);
    });
    it('does not steal typing from text before the first keyword', async () => {
        const e = open([...Array(520).fill('plain text'), keyword], 519);
        await api.handleCardCellType({ text: 'x' });
        assert.ok(commands.includes('default:type'));
        assert.deepEqual(e.edits, []);
    });
    it('cancels batch formatting if the selection changes during the scan', async () => {
        const e = deck(10000, loose);
        e.selection = select(9999, 0, 30);
        const pending = format();
        await new Promise(resolve => setImmediate(resolve));
        e.selection = select(100, 2);
        await pending;
        assert.deepEqual(e.edits, []);
        assert.equal(e.selection.active.line, 100);
    });
    it('counts only the current block at the 5000-line transaction limit', async () => {
        for (const size of [5000, 5001]) {
            const e = open([keyword, loose, ...Array(size - 2).fill('$'), '*END'], 1);
            await format();
            assert.deepEqual(e.edits, size === 5000 ? [[1, row]] : []);
        }
    });
    it('preserves fixed-width NODE navigation after the same row changes', async () => {
        const node = '       1             0.0             1.0         -2.5E-3       0       0';
        const e = open(['*NODE', ...Array(520).fill(node)], 519);
        await api.handleTabAlignment(e);
        assert.equal(e.selection.end.character, 8);
        const document = e.document;
        const read = document.lineAt;
        document.version++;
        document.lineAt = i => i === 519 ? { text: node.replace('1', '2') } : read(i);
        require('../../../out/client/runtime/presentation/fieldLocation').updateFieldLocation({
            document, contentChanges: [{range: new vscode.Range(519, 7, 519, 8), text: '2'}],
        });
        assert.equal(readyLocation(document, 519)?.keywordLine, 0);
        assert.ok(getStatusDashboardCursorContext(e).fieldCount > 1);
    });
    it('aligns a field header across a long run of comments without crossing the next keyword', async () => {
        const header = '$# pidl pidc iflag';
        const align = async (size, end) => {
            const e = open([keyword, ...Array(size).fill(row), header, ...Array(size).fill('$'), end], size + 1);
            await api.formatLineIfNeeded(e.document, size + 1);
            return e.edits.map(([, text]) => text);
        };
        const short = await align(1, row);
        assert.equal(short.length, 1);
        assert.deepEqual(await align(519, row), short);
        assert.deepEqual(await align(519, '*END'), []);
    });
    it('rejects an entire batch that includes opaque data', async () => {
        const e = open([keyword, loose, '*COMMENT_NOECHO', ...Array(520).fill(loose)], 522);
        e.selections = [new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(522, 30))];
        await format();
        assert.deepEqual(e.edits, []);
    });
});
