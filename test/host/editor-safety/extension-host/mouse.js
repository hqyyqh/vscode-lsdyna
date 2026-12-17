'use strict';

const assert = require('assert');
const vscode = require('vscode');
const {
    workspaceSnapshot,
    openFixture,
    selectionShape,
    settleCardCellPostEdit,
    writeClipboardText,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    getRendererMenuItemState,
    waitForRendererMenuItem,
    dispatchRendererKey,
    getRendererEditorPositionPoint,
    dispatchRendererMouseClick,
    dispatchRendererMouseDrag,
    captureRendererDiagnostic,
} = require('./renderer');

async function assertRendererAltClickMultiCursorActionsAreAtomic() {
    const editorConfiguration = vscode.workspace.getConfiguration('editor');
    const originalGlobalModifier = editorConfiguration.inspect('multiCursorModifier')?.globalValue;
    await editorConfiguration.update(
        'multiCursorModifier',
        'alt',
        vscode.ConfigurationTarget.Global,
    );
    let devTools = null;

    try {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        const workspaceBefore = workspaceSnapshot();
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('renderer-multi.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const original = document.getText();
        const originalLines = original.split('\r\n');
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        // A real renderer mouse event with Alt establishes the second caret.
        const secondLinePoint = await getRendererEditorPositionPoint(devTools, 4);
        await dispatchRendererMouseClick(devTools, secondLinePoint, 1);
        const sortedSelectionShapes = selections => selections
            .map(selectionShape)
            .sort((left, right) =>
                left.anchor[0] - right.anchor[0] ||
                left.anchor[1] - right.anchor[1]
            );
        await waitForAssertion(() => {
            assert.deepStrictEqual(
                sortedSelectionShapes(editor.selections),
                sortedSelectionShapes([
                    new vscode.Selection(2, 0, 2, 0),
                    new vscode.Selection(3, 0, 3, 0),
                ]),
            );
        });
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);

        // Select Cell is extension-owned and must fail closed as one operation
        // when the mouse-created multi-cursor state is present.
        const beforeSelectCell = editor.selections.map(selectionShape);
        await dispatchRendererKey(devTools, 'ArrowRight', 'ArrowRight', 39, 9);
        await waitForAssertion(() => {
            assert.deepStrictEqual(
                editor.selections.map(selectionShape),
                beforeSelectCell,
            );
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });

        // Line comment intentionally supports multiple cursors atomically: both
        // lines change, and one renderer Ctrl+Z restores the exact CRLF buffer.
        await dispatchRendererKey(devTools, '/', 'Slash', 191, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, `$${originalLines[2]}`);
            assert.strictEqual(document.lineAt(3).text, `$${originalLines[3]}`);
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        if (devTools) devTools.close();
        await editorConfiguration.update(
            'multiCursorModifier',
            originalGlobalModifier,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertRendererMouseDragSelectionsAreScopedAndUndoable() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    let devTools = null;
    try {
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('fixed.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const original = document.getText();
        const originalLine = document.lineAt(2).text;
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        const dragColumns = async (startColumn, endColumn) => {
            let start, end;
            // Document Undo can finish before Monaco paints its restored text and layout.
            await waitForAssertion(async () => {
                start = await getRendererEditorPositionPoint(devTools, 3, startColumn);
                end = await getRendererEditorPositionPoint(devTools, 3, endColumn);
                assert.strictEqual(start.lineText.replace(/\u00a0/g, ' '), originalLine);
                assert.strictEqual(end.lineText.replace(/\u00a0/g, ' '), originalLine);
                assert.deepStrictEqual(await getRendererEditorPositionPoint(devTools, 3, startColumn), start);
            });
            await dispatchRendererMouseDrag(devTools, start, end);
            await waitForAssertion(() => {
                assert.deepStrictEqual(
                    selectionShape(editor.selection),
                    selectionShape(new vscode.Selection(
                        2,
                        startColumn,
                        2,
                        endColumn,
                    )),
                    JSON.stringify({ start, end, startColumn, endColumn }),
                );
            });
            await new Promise(resolve => setTimeout(resolve, 50));
        };

        // The visible 0.0 value lives wholly inside field 2. Delete must clear
        // those columns without collapsing any later fixed-width field.
        await dragColumns(21, 24);
        await dispatchRendererKey(devTools, 'Delete', 'Delete', 46);
        const afterCellDelete =
            originalLine.slice(0, 21) + '   ' + originalLine.slice(24);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, afterCellDelete);
            assert.strictEqual(document.lineAt(2).text.length, originalLine.length);
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });

        // A cross-field drag is ambiguous for fixed-column protection. Typing
        // stays native and replaces the whole selection, never only one field.
        await dragColumns(20, 26);
        await dispatchRendererKey(devTools, 'X', 'KeyX', 88);
        const afterCrossFieldType =
            originalLine.slice(0, 20) + 'X' + originalLine.slice(26);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, afterCrossFieldType);
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        if (devTools) devTools.close();
    }
}

async function assertRendererContextMenuPasteAndCutAreScopedAndUndoable() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    const originalClipboardText = await vscode.env.clipboard.readText();
    let devTools = null, scenarioError;

    try {
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('fixed.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const original = document.getText();
        const originalLine = document.lineAt(2).text;
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await writeClipboardText('9.5');
        const selectionRangeShape = selection => ({
            start: [selection.start.line, selection.start.character],
            end: [selection.end.line, selection.end.character],
        });

        // Right-click inside the selected field and click the visible Paste row.
        const pasteSelectionBeforeMenu = selectionRangeShape(editor.selection);
        const pasteClickPoint = await getRendererEditorPositionPoint(devTools, 3, 12);
        if (process.platform === 'darwin') await require('../../../support/editor-safety/native-menu.cjs')('Focus', true);
        await dispatchRendererMouseClick(devTools, pasteClickPoint, 0, 'right');
        const pasteMenuPoint = await waitForRendererMenuItem(devTools, 'Ctrl+V');
        assert.deepStrictEqual(
            selectionRangeShape(editor.selection),
            pasteSelectionBeforeMenu,
        );
        await new Promise(resolve => setTimeout(resolve, 150));
        if (pasteMenuPoint.nativeItem) await require('../../../support/editor-safety/native-menu.cjs')(pasteMenuPoint.nativeItem, true);
        else await dispatchRendererMouseClick(devTools, pasteMenuPoint);
        try {
            // Renderer text and the Extension Host TextDocument are updated on
            // separate IPC turns. Busy startup notifications can make the old
            // fixed 100 ms sample observe stale model text even after the real
            // menu action has visibly applied.
            await waitForAssertion(() => {
                assert.notStrictEqual(document.getText(), original);
            }, 1500);
        } catch (_error) {
            const menuAfterClick = await getRendererMenuItemState(devTools, 'Ctrl+V');
            await captureRendererDiagnostic(devTools, 'context-menu-paste-noop');
            throw new Error(
                'Mouse-clicked Paste remained a no-op: ' + JSON.stringify({
                    pasteMenuPoint,
                    menuAfterClick,
                    selection: selectionShape(editor.selection),
                    clipboard: await vscode.env.clipboard.readText(),
                }),
            );
        }
        await settleCardCellPostEdit(document);
        await waitForAssertion(() => {
            const changedLine = document.lineAt(2).text;
            assert.strictEqual(changedLine.length, originalLine.length);
            assert.strictEqual(changedLine.slice(0, 8), originalLine.slice(0, 8));
            assert.strictEqual(changedLine.slice(8, 24).trim(), '9.5');
            assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });

        // Cut through the visible context menu must preserve the later fields,
        // and one renderer undo must restore the exact pre-Cut buffer.
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('type', { text: '1234' });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text.slice(8, 24).trim(), '1234');
        });
        const beforeCut = document.getText();
        const cutStart = await getRendererEditorPositionPoint(devTools, 3, 21);
        const cutEnd = await getRendererEditorPositionPoint(devTools, 3, 23);
        await dispatchRendererMouseDrag(devTools, cutStart, cutEnd);
        await waitForAssertion(() => {
            assert.deepStrictEqual(
                selectionShape(editor.selection),
                selectionShape(new vscode.Selection(2, 21, 2, 23)),
            );
        });
        const cutSelectionBeforeMenu = selectionRangeShape(editor.selection);
        const cutClickPoint = await getRendererEditorPositionPoint(devTools, 3, 22);
        if (process.platform === 'darwin') await require('../../../support/editor-safety/native-menu.cjs')('Focus', true);
        await dispatchRendererMouseClick(devTools, cutClickPoint, 0, 'right');
        const cutMenuPoint = await waitForRendererMenuItem(devTools, 'Ctrl+X');
        assert.deepStrictEqual(
            selectionRangeShape(editor.selection),
            cutSelectionBeforeMenu,
        );
        await new Promise(resolve => setTimeout(resolve, 150));
        if (cutMenuPoint.nativeItem) await require('../../../support/editor-safety/native-menu.cjs')(cutMenuPoint.nativeItem, true);
        else await dispatchRendererMouseClick(devTools, cutMenuPoint);
        await settleCardCellPostEdit(document);
        await waitForAssertion(() => {
            const changedLine = document.lineAt(2).text;
            assert.strictEqual(changedLine.length, originalLine.length);
            assert.strictEqual(changedLine.slice(8, 24).trim(), '14');
            assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
            assert.strictEqual(document.isDirty, true);
        });
        // The native clipboard can settle one IPC turn after the TextDocument
        // cut edit. Keep this bounded and still require the exact selected text.
        await waitForAssertion(async () => {
            assert.strictEqual(await vscode.env.clipboard.readText(), '23');
        }, 1500);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), beforeCut);
            assert.strictEqual(document.isDirty, true);
        });
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } catch (error) {
        scenarioError = error; throw error;
    } finally {
        try {
            if (devTools) {
                try {
                    // A native macOS menu does not receive renderer CDP key events.
                    if (process.platform === 'darwin') await require('../../../support/editor-safety/native-menu.cjs')('Escape', true);
                    else await dispatchRendererKey(devTools, 'Escape', 'Escape', 27);
                } catch (error) {
                    if (!scenarioError) throw error;
                    scenarioError.cleanupError = error;
                    console.error('Native menu cleanup failed after scenario failure:', error);
                } finally {
                    devTools.close();
                }
            }
        } finally {
            await writeClipboardText(originalClipboardText);
        }
    }
}

module.exports = {
    assertRendererAltClickMultiCursorActionsAreAtomic,
    assertRendererMouseDragSelectionsAreScopedAndUndoable,
    assertRendererContextMenuPasteAndCutAreScopedAndUndoable,
};
