'use strict';

const assert = require('assert');
const vscode = require('vscode');
const {
    workspaceSnapshot,
    openFixture,
    selectionShape,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
} = require('./renderer');

async function assertMultiCursorNavigationCommandsFailClosed() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    for (const command of [
        'extension.lsdynaTab',
        'extension.lsdynaShiftTab',
        'extension.lsdynaSelectCell',
    ]) {
        editor.selections = [
            new vscode.Selection(2, 0, 2, 0),
            new vscode.Selection(2, 24, 2, 24),
        ];
        const beforeSelections = editor.selections.map(selectionShape);

        await vscode.commands.executeCommand(command);

        assert.strictEqual(document.getText(), original, command);
        assert.strictEqual(editor.selections.length, 2, command);
        assert.deepStrictEqual(
            editor.selections.map(selectionShape),
            beforeSelections,
            command,
        );
        assert.strictEqual(document.isDirty, false, command);
    }
}

async function assertMultiCursorDeleteCommandsFailClosed() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();

    for (const command of [
        'extension.lsdynaCellDeleteRight',
        'extension.lsdynaCellDeleteLeft',
    ]) {
        editor.selections = [
            new vscode.Selection(2, 9, 2, 24),
            new vscode.Selection(2, 40, 2, 40),
        ];
        const beforeSelections = editor.selections.map(selectionShape);

        await vscode.commands.executeCommand(command);

        assert.strictEqual(document.getText(), original, command);
        assert.strictEqual(editor.selections.length, 2, command);
        assert.deepStrictEqual(
            editor.selections.map(selectionShape),
            beforeSelections,
            command,
        );
        assert.strictEqual(document.isDirty, false, command);
    }
}

async function assertRendererMultiCursorKeysStayNativeAndUndoable() {
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();

    const focusEditor = async (name, selection) => {
        await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
        const opened = await openFixture(name, {
            viewColumn: vscode.ViewColumn.One,
        });
        opened.editor.options = {
            ...opened.editor.options,
            insertSpaces: true,
            tabSize: 4,
        };
        opened.editor.selection = selection;
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForAssertion(() => {
            assert.strictEqual(vscode.window.activeTextEditor, opened.editor);
            assert.deepStrictEqual(
                selectionShape(opened.editor.selection),
                selectionShape(selection),
            );
        });
        await waitForRendererEditorFocus(devTools);
        return opened;
    };

    const addCursorBelow = async editor => {
        const source = editor.selection;
        const expectedSelections = [
            source,
            new vscode.Selection(
                source.anchor.translate(1, 0),
                source.active.translate(1, 0),
            ),
        ];
        const sortedShapes = selections => selections
            .map(selectionShape)
            .sort((left, right) =>
                left.anchor[0] - right.anchor[0] ||
                left.anchor[1] - right.anchor[1]
            );
        await vscode.commands.executeCommand('editor.action.insertCursorBelow');
        await waitForAssertion(() => {
            assert.deepStrictEqual(
                sortedShapes(editor.selections),
                sortedShapes(expectedSelections),
            );
        }, 3000);
        await waitForRendererEditorFocus(devTools);
    };

    const undoWithRenderer = async (document, original) => {
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    };

    try {
        const tabSelection = new vscode.Selection(2, 0, 2, 0);
        const {
            document: tabDocument,
            editor: tabEditor,
        } = await focusEditor('renderer-multi.key', tabSelection);
        const tabOriginal = tabDocument.getText();
        const tabOriginalLines = tabOriginal.split('\r\n');
        assert.strictEqual(tabDocument.eol, vscode.EndOfLine.CRLF);

        await addCursorBelow(tabEditor);
        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9);
        await waitForAssertion(() => {
            assert.strictEqual(
                tabDocument.lineAt(2).text,
                `    ${tabOriginalLines[2]}`,
            );
            assert.strictEqual(
                tabDocument.lineAt(3).text,
                `    ${tabOriginalLines[3]}`,
            );
            assert.strictEqual(tabEditor.selections.length, 2);
            assert.strictEqual(tabDocument.isDirty, true);
        });
        assert.strictEqual(tabDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await undoWithRenderer(tabDocument, tabOriginal);

        const shiftTabSelection = new vscode.Selection(2, 4, 2, 4);
        const {
            document: shiftTabDocument,
            editor: shiftTabEditor,
        } = await focusEditor(
            'renderer-multi-indented.key',
            shiftTabSelection,
        );
        const shiftTabOriginal = shiftTabDocument.getText();
        const shiftTabOriginalLines = shiftTabOriginal.split('\r\n');
        const nativeOutdent = line => {
            const leadingSpaces = line.length - line.trimStart().length;
            const targetIndent = Math.max(
                0,
                Math.floor((leadingSpaces - 1) / 4) * 4,
            );
            return ' '.repeat(targetIndent) + line.slice(leadingSpaces);
        };
        await addCursorBelow(shiftTabEditor);
        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9, 8);
        await waitForAssertion(() => {
            assert.strictEqual(
                shiftTabDocument.lineAt(2).text,
                nativeOutdent(shiftTabOriginalLines[2]),
            );
            assert.strictEqual(
                shiftTabDocument.lineAt(3).text,
                nativeOutdent(shiftTabOriginalLines[3]),
            );
            assert.strictEqual(shiftTabEditor.selections.length, 2);
            assert.strictEqual(shiftTabDocument.isDirty, true);
        });
        assert.strictEqual(shiftTabDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await undoWithRenderer(shiftTabDocument, shiftTabOriginal);

        const {
            editor: deleteEditor,
        } = await focusEditor(
            'renderer-multi.key',
            new vscode.Selection(2, 0, 2, 0),
        );
        deleteEditor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await addCursorBelow(deleteEditor);
        await dispatchRendererKey(devTools, 'Delete', 'Delete', 46);
        await waitForAssertion(() => {
            for (const line of [2, 3]) {
                assert.strictEqual(
                    tabDocument.lineAt(line).text,
                    tabOriginalLines[line].slice(0, 9) +
                        tabOriginalLines[line].slice(24),
                );
            }
            assert.strictEqual(deleteEditor.selections.length, 2);
            assert.strictEqual(tabDocument.isDirty, true);
        });
        assert.strictEqual(tabDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await undoWithRenderer(tabDocument, tabOriginal);

        deleteEditor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        deleteEditor.selection = new vscode.Selection(2, 24, 2, 24);
        await addCursorBelow(deleteEditor);
        await dispatchRendererKey(devTools, 'Backspace', 'Backspace', 8);
        await waitForAssertion(() => {
            for (const line of [2, 3]) {
                assert.strictEqual(
                    tabDocument.lineAt(line).text,
                    tabOriginalLines[line].slice(0, 23) +
                        tabOriginalLines[line].slice(24),
                );
            }
            assert.strictEqual(deleteEditor.selections.length, 2);
            assert.strictEqual(tabDocument.isDirty, true);
        });
        assert.strictEqual(tabDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await undoWithRenderer(tabDocument, tabOriginal);

        deleteEditor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        const primaryTypeSelection = deleteEditor.selection;
        const secondaryTypeSelection = new vscode.Selection(
            primaryTypeSelection.anchor.translate(1, 0),
            primaryTypeSelection.active.translate(1, 0),
        );
        deleteEditor.selections = [
            primaryTypeSelection,
            secondaryTypeSelection,
        ];
        await vscode.commands.executeCommand('type', { text: 'X' });
        await waitForAssertion(() => {
            for (const line of [2, 3]) {
                assert.strictEqual(
                    tabDocument.lineAt(line).text,
                    tabOriginalLines[line].slice(0, 9) +
                        'X' +
                        tabOriginalLines[line].slice(24),
                );
            }
            assert.strictEqual(deleteEditor.selections.length, 2);
            assert.strictEqual(tabDocument.isDirty, true);
        });
        assert.strictEqual(tabDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await undoWithRenderer(tabDocument, tabOriginal);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        const {
            document: selectCellDocument,
            editor: selectCellEditor,
        } = await focusEditor(
            'renderer-multi.key',
            new vscode.Selection(2, 0, 2, 0),
        );
        const selectCellOriginal = selectCellDocument.getText();
        await dispatchRendererKey(
            devTools,
            'ArrowRight',
            'ArrowRight',
            39,
            9,
        );
        await waitForAssertion(() => {
            assert.deepStrictEqual(
                selectionShape(selectCellEditor.selection),
                selectionShape(new vscode.Selection(2, 8, 2, 0)),
            );
        });
        assert.strictEqual(selectCellDocument.getText(), selectCellOriginal);
        assert.strictEqual(selectCellDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        selectCellEditor.selection = new vscode.Selection(2, 0, 2, 0);
        await addCursorBelow(selectCellEditor);
        const beforeSelectCellMulti = selectCellEditor.selections.map(selectionShape);
        await dispatchRendererKey(
            devTools,
            'ArrowRight',
            'ArrowRight',
            39,
            9,
        );
        await waitForAssertion(() => {
            assert.strictEqual(selectCellEditor.selections.length, 2);
            assert.deepStrictEqual(
                selectCellEditor.selections.map(selectionShape),
                beforeSelectCellMulti,
            );
            assert.strictEqual(selectCellDocument.getText(), selectCellOriginal);
            assert.strictEqual(selectCellDocument.isDirty, false);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        selectCellEditor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await new Promise(resolve => setTimeout(resolve, 50));
    } finally {
        devTools.close();
    }
}

module.exports = {
    assertMultiCursorNavigationCommandsFailClosed,
    assertMultiCursorDeleteCommandsFailClosed,
    assertRendererMultiCursorKeysStayNativeAndUndoable,
};
