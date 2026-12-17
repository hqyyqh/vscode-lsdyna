'use strict';
const assert = require('assert');
const {
    fakeDoc, vscodeMock
} = require("../support/helpers");
const extensionModule = require("../../src/extension");
const {
    buildTablePreviewReferenceKey,
    getTablePreviewViewForReference,
    setTablePreviewViewForReference,
    clearTablePreviewViewsForTesting,
    handleSetTablePreviewViewCommand
} = extensionModule._internals;

describe('3D table preview viewpoints', () => {
    afterEach(() => {
        clearTablePreviewViewsForTesting();
        vscodeMock.window.activeTextEditor = null;
        vscodeMock.window.visibleTextEditors = [];
    });

    it('stores a normalized session view independently for each source field', () => {
        const firstKey = buildTablePreviewReferenceKey('C:/model/main.k', 4, 'LCSS');
        const secondKey = buildTablePreviewReferenceKey('C:/model/main.k', 9, 'LCSS');

        assert.ok(firstKey);
        assert.notEqual(firstKey, secondKey);
        assert.equal(getTablePreviewViewForReference(firstKey), 'isometric');
        assert.equal(setTablePreviewViewForReference(firstKey, 'side'), true);
        assert.equal(getTablePreviewViewForReference(firstKey), 'side');
        assert.equal(getTablePreviewViewForReference(secondKey), 'isometric');
        assert.equal(setTablePreviewViewForReference(firstKey, 'top'), false);
        assert.equal(getTablePreviewViewForReference(firstKey), 'side');
    });

    it('refreshes the matching editor hover after a viewpoint change', async () => {
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const calls = [];
        const originalSelection = new vscodeMock.Selection(
            new vscodeMock.Position(4, 15),
            new vscodeMock.Position(4, 15),
        );
        const editor = {
            document: fakeDoc('\n'.repeat(10), 'C:/model/main.k'),
            selections: [originalSelection],
            get selection() { return this.selections[0]; },
            set selection(value) { this.selections = [value]; },
        };
        vscodeMock.window.activeTextEditor = editor;
        vscodeMock.commands.executeCommand = command => {
            calls.push(command);
            return Promise.resolve();
        };
        const key = buildTablePreviewReferenceKey('C:/model/main.k', 4, 'LCSS');

        try {
            const changed = await handleSetTablePreviewViewCommand({
                key,
                view: 'reverse-isometric',
                filePath: 'C:/model/main.k',
                lineIndex: 4,
                character: 12,
                endCharacter: 20,
            });

            assert.equal(changed, true);
            assert.equal(getTablePreviewViewForReference(key), 'reverse-isometric');
            assert.deepEqual(calls, ['editor.action.hideHover', 'editor.action.showHover']);
            assert.strictEqual(editor.selection, originalSelection);
        } finally {
            vscodeMock.commands.executeCommand = originalExecuteCommand;
        }
    });

    it('refreshes at the mouse source and restores all selections when the caret is elsewhere', async () => {
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const originalSetStatusBarMessage = vscodeMock.window.setStatusBarMessage;
        const calls = [];
        const hints = [];
        const originalSelection = new vscodeMock.Selection(
            new vscodeMock.Position(8, 3),
            new vscodeMock.Position(8, 3),
        );
        const editor = {
            document: fakeDoc('\n'.repeat(10), 'C:/model/main.k'),
            selections: [originalSelection, new vscodeMock.Selection(new vscodeMock.Position(9, 1), new vscodeMock.Position(9, 3))],
            get selection() { return this.selections[0]; },
            set selection(value) { this.selections = [value]; },
        };
        const originalSelections = editor.selections;
        vscodeMock.window.activeTextEditor = editor;
        vscodeMock.commands.executeCommand = (command, args) => {
            calls.push(command);
            assert.equal(editor.selection.active.line, 4);
            assert.equal(editor.selection.active.character, 12);
            if (command === 'editor.action.showHover') assert.deepEqual(args, { focus: 'autoFocusImmediately' });
            return Promise.resolve();
        };
        vscodeMock.window.setStatusBarMessage = message => {
            hints.push(message);
        };

        try {
            const changed = await handleSetTablePreviewViewCommand({
                key: buildTablePreviewReferenceKey('C:/model/main.k', 4, 'LCSS'),
                view: 'front',
                filePath: 'C:/model/main.k',
                lineIndex: 4,
                character: 12,
                endCharacter: 20,
            });

            assert.equal(changed, true);
            assert.deepEqual(calls, ['editor.action.hideHover', 'editor.action.showHover']);
            assert.deepEqual(hints, []);
            assert.strictEqual(editor.selection, originalSelection);
            assert.strictEqual(editor.selections, originalSelections);
        } finally {
            vscodeMock.commands.executeCommand = originalExecuteCommand;
            vscodeMock.window.setStatusBarMessage = originalSetStatusBarMessage;
        }
    });
    for (const outcome of ['failed-command', 'user-selection-changed', 'another-document']) {
        it(`preserves editing state on ${outcome}`, async () => {
            const execute = vscodeMock.commands.executeCommand;
            const original = [new vscodeMock.Selection(new vscodeMock.Position(8, 3), new vscodeMock.Position(8, 4))];
            const editor = {
                document: fakeDoc('\n'.repeat(10), outcome === 'another-document' ? 'C:/other.k' : 'C:/model/main.k'),
                selections: original,
                get selection() { return this.selections[0]; },
                set selection(value) { this.selections = [value]; },
            };
            vscodeMock.window.activeTextEditor = editor;
            let calls = 0, changedSelections;
            vscodeMock.commands.executeCommand = async command => {
                calls++;
                if (command !== 'editor.action.showHover') return;
                if (outcome === 'failed-command') throw Error('Hover unavailable');
                // A new secondary cursor must not be overwritten by restoration.
                changedSelections = [editor.selection, ...original];
                editor.selections = changedSelections;
            };
            try {
                const result = handleSetTablePreviewViewCommand({key: 'preview', view: 'side',
                    filePath: 'C:/model/main.k', lineIndex: 4, character: 12, endCharacter: 20});
                if (outcome === 'failed-command') await assert.rejects(result, /Hover unavailable/);
                else assert.equal(await result, true);
                assert.equal(calls, outcome === 'another-document' ? 0 : 2);
                assert.strictEqual(editor.selections, changedSelections || original);
            } finally { vscodeMock.commands.executeCommand = execute; }
        });
    }
});
