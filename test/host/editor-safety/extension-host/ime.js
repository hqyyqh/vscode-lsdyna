'use strict';

const assert = require('assert');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    workspaceSnapshot,
    openFixture,
    settleCardCellPostEdit,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
    setRendererComposition,
    commitRendererComposition,
} = require('./renderer');

async function assertCommittedImeTextIsEditorLocalAndUndoable() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();

    const plainUri = vscode.Uri.file(path.join(workspaceRoot, 'plain-notes.txt'));
    const plainDocument = await vscode.workspace.openTextDocument(plainUri);
    const plainEditor = await vscode.window.showTextDocument(plainDocument, {
        preview: false,
        preserveFocus: false,
    });
    assert.strictEqual(plainDocument.languageId, 'plaintext');
    const plainOriginal = plainDocument.getText();
    plainEditor.selection = new vscode.Selection(0, 16, 0, 16);
    await vscode.commands.executeCommand('type', { text: '中文输入' });
    assert.strictEqual(plainDocument.getText(), 'Engineer notes: 中文输入\r\n');
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(plainDocument.getText(), plainOriginal);
    assert.strictEqual(plainDocument.isDirty, false);

    const { document: fixedDocument, editor: fixedEditor } = await openFixture('fixed.key');
    const fixedOriginal = fixedDocument.getText();
    const fixedOriginalLine = fixedDocument.lineAt(2).text;
    fixedEditor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await vscode.commands.executeCommand('type', { text: '中文' });
    const fixedChangedLine = fixedDocument.lineAt(2).text;
    assert.strictEqual(fixedChangedLine.length, fixedOriginalLine.length);
    assert.strictEqual(fixedChangedLine.slice(8, 24).trim(), '中文');
    assert.strictEqual(fixedChangedLine.slice(24), fixedOriginalLine.slice(24));
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(fixedDocument.getText(), fixedOriginal);
    assert.strictEqual(fixedDocument.isDirty, false);
    fixedEditor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');

    await vscode.window.showTextDocument(plainDocument, {
        preview: false,
        preserveFocus: false,
    });
    plainEditor.selection = new vscode.Selection(0, 16, 0, 16);
    await vscode.commands.executeCommand('type', { text: '切换后输入' });
    assert.strictEqual(plainDocument.getText(), 'Engineer notes: 切换后输入\r\n');
    assert.strictEqual(fixedDocument.getText(), fixedOriginal);
    assert.strictEqual(fixedDocument.isDirty, false);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(plainDocument.getText(), plainOriginal);
    assert.strictEqual(plainDocument.isDirty, false);

    const { document, editor } = await openFixture('ime-comment.key');
    const original = document.getText();
    const commentLength = document.lineAt(1).text.length;
    editor.selection = new vscode.Selection(1, commentLength, 1, commentLength);
    await vscode.commands.executeCommand('type', { text: '中文注释' });
    assert.strictEqual(document.lineAt(1).text, '$ Engineer note: 中文注释');
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertRendererImeCompositionIsLocalAndUndoable() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();

    try {
        const {
            document: commentDocument,
            editor: commentEditor,
        } = await openFixture('ime-comment.key');
        const commentOriginal = commentDocument.getText();
        const commentLength = commentDocument.lineAt(1).text.length;
        commentEditor.selection = new vscode.Selection(
            1,
            commentLength,
            1,
            commentLength,
        );
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        await setRendererComposition(devTools, '中');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.lineAt(1).text, '$ Engineer note: 中');
        });
        await setRendererComposition(devTools, '中文');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.lineAt(1).text, '$ Engineer note: 中文');
        });
        await commitRendererComposition(devTools, '中文');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.lineAt(1).text, '$ Engineer note: 中文');
        });
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.getText(), commentOriginal);
            assert.strictEqual(commentDocument.isDirty, false);
        });

        commentEditor.selection = new vscode.Selection(
            1,
            commentLength,
            1,
            commentLength,
        );
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await setRendererComposition(devTools, '取消');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.lineAt(1).text, '$ Engineer note: 取消');
        });
        await setRendererComposition(devTools, '');
        await waitForAssertion(() => {
            assert.strictEqual(commentDocument.getText(), commentOriginal);
        });
        // VS Code 1.130.0 keeps a document dirty after CDP cancels a
        // composition even though the text is byte-for-byte original. Treat
        // this as the renderer baseline rather than extension-owned state.
        await vscode.commands.executeCommand('workbench.action.files.revert');
        assert.strictEqual(commentDocument.isDirty, false);

        const {
            document: fixedDocument,
            editor: fixedEditor,
        } = await openFixture('fixed.key');
        const fixedOriginal = fixedDocument.getText();
        const fixedLine = fixedDocument.lineAt(2).text;
        const selectFixedCell = async () => {
            fixedEditor.selection = new vscode.Selection(2, 8, 2, 8);
            await vscode.commands.executeCommand('extension.lsdynaTab');
            assert.strictEqual(fixedEditor.selection.start.character, 9);
            assert.strictEqual(fixedEditor.selection.end.character, 24);
            await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
            await waitForRendererEditorFocus(devTools);
        };
        const assertFixedValue = expected => {
            const line = fixedDocument.lineAt(2).text;
            assert.strictEqual(line.length, fixedLine.length);
            assert.strictEqual(line.slice(8, 24).trim(), expected);
            assert.strictEqual(line.slice(24), fixedLine.slice(24));
        };

        await selectFixedCell();
        await setRendererComposition(devTools, 'z');
        await waitForAssertion(() => {
            assert.ok(fixedDocument.lineAt(2).text.includes('z'));
        });
        await setRendererComposition(devTools, "zhong'wen");
        await new Promise(resolve => setTimeout(resolve, 100));
        await commitRendererComposition(devTools, '中文');
        await waitForAssertion(() => {
            assertFixedValue('中文');
        });
        await settleCardCellPostEdit(fixedDocument);
        await dispatchRendererKey(devTools, 'X', 'KeyX', 88);
        await waitForAssertion(() => {
            assertFixedValue('中文X');
        });
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => {
            assertFixedValue('中文');
        });
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => {
            assert.strictEqual(fixedDocument.getText(), fixedOriginal);
            assert.strictEqual(fixedDocument.isDirty, false);
        });

        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        devTools.close();
    }
}

async function assertRendererImeCompositionCancelRestoresCell() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();

    try {
        const { document, editor } = await openFixture('fixed-stale-nav.key');
        const original = document.getText();
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        await setRendererComposition(devTools, 'q');
        await waitForAssertion(() => {
            assert.ok(document.lineAt(2).text.includes('q'));
        });
        await setRendererComposition(devTools, 'quxiao');
        await new Promise(resolve => setTimeout(resolve, 100));
        await setRendererComposition(devTools, '');
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
            assert.strictEqual(editor.selection.start.character, 9);
            assert.strictEqual(editor.selection.end.character, 24);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        devTools.close();
    }
}

async function assertRendererImeCompositionOverWidthIsRejected() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();

    try {
        const { document, editor } = await openFixture('fixed-empty-field.key');
        const original = document.getText();
        const tooWideComposition = '超'.repeat(17);
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        await setRendererComposition(devTools, tooWideComposition);
        await commitRendererComposition(devTools, tooWideComposition);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
            assert.strictEqual(editor.selection.start.character, 9);
            assert.strictEqual(editor.selection.end.character, 24);
        }, 5000);
        await settleCardCellPostEdit(document);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        devTools.close();
    }
}

module.exports = {
    assertCommittedImeTextIsEditorLocalAndUndoable,
    assertRendererImeCompositionIsLocalAndUndoable,
    assertRendererImeCompositionCancelRestoresCell,
    assertRendererImeCompositionOverWidthIsRejected,
};
