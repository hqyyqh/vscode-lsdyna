'use strict';

const assert = require('assert');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceSnapshot,
    openFixture,
    waitForAssertion,
    settleSuggestionCommand,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    getRendererSuggestionWidget,
    waitForRendererSuggestionWidget,
    dispatchRendererKey,
} = require('./renderer');

async function assertCompletionAcceptCancelIsLocalAndUndoable() {
    const {
        document: otherDocument,
    } = await openFixture('completion-other-condition.key');
    const otherOriginal = otherDocument.getText();
    const { document, editor } = await openFixture('completion.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();
    const position = new vscode.Position(2, 4);
    editor.selection = new vscode.Selection(position, position);

    const completionList = await vscode.commands.executeCommand(
        'vscode.executeCompletionItemProvider',
        document.uri,
        position,
    );
    assert.ok(
        completionList.items.some(item => {
            const label = typeof item.label === 'string' ? item.label : item.label.label;
            return label === 'Sub/Part.key';
        }),
        'include completion provider did not return the fixture path',
    );

    await settleSuggestionCommand('hideSuggestWidget');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    editor.selection = new vscode.Selection(position, position);
    await settleSuggestionCommand('acceptSelectedSuggestion');
    await waitForAssertion(() => {
        assert.strictEqual(document.lineAt(2).text, 'Sub/Part.key');
    });
    assert.strictEqual(document.isDirty, true);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    const devTools = await connectWorkbenchDevTools();
    try {
        editor.options = {
            ...editor.options,
            insertSpaces: true,
            tabSize: 4,
        };
        editor.selection = new vscode.Selection(position, position);
        await vscode.commands.executeCommand(
            'workbench.action.focusActiveEditorGroup',
        );
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, ' ', 'Space', 32, 2);
        const widget = await waitForRendererSuggestionWidget(devTools);
        assert.ok(widget.rows.some(row => row.includes('Sub/Part.key')));
        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, 'Sub/Part.key');
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    } finally {
        devTools.close();
    }
}

async function assertCompletionMixedCursorsFailClosed() {
    const { document, editor } = await openFixture('completion-mixed-cursors.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();
    editor.selections = [
        new vscode.Selection(2, 4, 2, 4),
        new vscode.Selection(3, 19, 3, 19),
    ];

    await settleSuggestionCommand('acceptSelectedSuggestion', false);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(editor.selections.length, 2);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    const {
        document: sameKindDocument,
        editor: sameKindEditor,
    } = await openFixture('completion-multi-include.key');
    const sameKindOriginal = sameKindDocument.getText();
    sameKindEditor.options = {
        ...sameKindEditor.options,
        insertSpaces: true,
        tabSize: 4,
    };
    sameKindEditor.selection = new vscode.Selection(2, 4, 2, 4);
    await vscode.commands.executeCommand('editor.action.insertCursorBelow');
    assert.strictEqual(sameKindEditor.selections.length, 2);

    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand(
            'workbench.action.focusActiveEditorGroup',
        );
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, ' ', 'Space', 32, 2);
        await new Promise(resolve => setTimeout(resolve, 250));
        const suggestionWidget = await getRendererSuggestionWidget(devTools);
        assert.ok(
            suggestionWidget === null || suggestionWidget.rows.length === 0,
            'multi-cursor completion must not expose an acceptable item',
        );

        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9);
        await waitForAssertion(() => {
            assert.strictEqual(sameKindDocument.lineAt(2).text, 'Sub/    ');
            assert.strictEqual(sameKindDocument.lineAt(3).text, 'Sub/    ');
            assert.strictEqual(sameKindEditor.selections.length, 2);
            assert.strictEqual(sameKindDocument.isDirty, true);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(sameKindDocument.getText(), sameKindOriginal);
            assert.strictEqual(sameKindDocument.isDirty, false);
        });
    } finally {
        devTools.close();
    }
}

module.exports = {
    assertCompletionAcceptCancelIsLocalAndUndoable,
    assertCompletionMixedCursorsFailClosed,
};
