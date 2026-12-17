'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    withTimeout,
    workspaceSnapshot,
    openFixture,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererInput,
    waitForRendererRefactorPreview,
    dispatchRendererKey,
    captureRendererDiagnostic,
} = require('./renderer');

async function assertParameterRenameIsDocumentLocalAndUndoable() {
    const { document, editor } = await openFixture('rename.key');
    const original = document.getText();
    const otherPath = path.join(workspaceRoot, 'rename-other-version.key');
    const otherBytes = fs.readFileSync(otherPath);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    editor.selection = new vscode.Selection(2, 3, 2, 3);

    const edit = await vscode.commands.executeCommand(
        'vscode.executeDocumentRenameProvider',
        document.uri,
        new vscode.Position(2, 3),
        'finish',
    );
    assert.ok(edit);
    const entries = edit.entries();
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0][0].toString(), document.uri.toString());
    assert.strictEqual(entries[0][1].length, 3);

    assert.strictEqual(await vscode.workspace.applyEdit(edit), true);
    assert.strictEqual(document.lineAt(2).text, 'R finish  1.0');
    assert.strictEqual(document.lineAt(4).text, 'R dtplot finish/100.0');
    assert.strictEqual(document.lineAt(6).text, '   &finish');
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.deepStrictEqual(fs.readFileSync(otherPath), otherBytes);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(fs.readFileSync(otherPath), otherBytes);

    for (const invalidName of ['2finish', 'pi', 'curve', 'Int', 'abort', 'xdr_int']) {
        await assert.rejects(
            vscode.commands.executeCommand(
                'vscode.executeDocumentRenameProvider',
                document.uri,
                new vscode.Position(2, 3),
                invalidName,
            ),
            /parameter name/i,
        );
    }
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(fs.readFileSync(otherPath), otherBytes);
}

async function assertParameterRenameKeepsFixedColumns() {
    const { document } = await openFixture('rename-alignment.key');
    await vscode.commands.executeCommand('workbench.action.joinAllGroups');
    await vscode.commands.executeCommand('workbench.action.closeSidebar');
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    const original = document.getText();
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const previousLanguage = configuration.inspect('language').globalValue;
    const devTools = await connectWorkbenchDevTools();
    try {
        for (const language of ['zh-cn', 'en']) {
            await configuration.update('language', language, vscode.ConfigurationTarget.Global);
            const edit = await vscode.commands.executeCommand('vscode.executeDocumentRenameProvider',
                document.uri, new vscode.Position(1, 3), 'lctmcrv1');
            assert.strictEqual(await vscode.workspace.applyEdit(edit), true);
            assert.strictEqual(document.lineAt(1).text, 'I lctmcrv1 mxcrvid+8');
            const row = document.lineAt(4).text;
            assert.strictEqual(row.length, 80);
            assert.strictEqual(row.slice(50, 60), ' &lctmcrv1');
            assert.strictEqual(row.slice(60), '         1         0');
            await captureRendererDiagnostic(devTools, `parameter-rename-alignment-${language}`);
            await vscode.commands.executeCommand('undo');
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        }
    } finally {
        devTools.close();
        await configuration.update('language', previousLanguage, vscode.ConfigurationTarget.Global);
    }
}

async function assertParameterRenameRendererCancelAndAcceptAreScoped() {
    const editorConfiguration = vscode.workspace.getConfiguration('editor');
    await editorConfiguration.update(
        'rename.enablePreview',
        true,
        vscode.ConfigurationTarget.Global,
    );
    const {
        document: otherDocument,
    } = await openFixture('rename-other-version.key', {
        viewColumn: vscode.ViewColumn.Two,
    });
    const otherOriginal = otherDocument.getText();
    const { document } = await openFixture('rename.key', {
        viewColumn: vscode.ViewColumn.One,
    });
    const original = document.getText();
    const originalEol = document.eol;
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();

    const prepareRenameWidget = async newName => {
        await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
        const currentEditor = await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        currentEditor.selection = new vscode.Selection(2, 3, 2, 3);
        await waitForAssertion(() => {
            assert.strictEqual(vscode.window.activeTextEditor, currentEditor);
            assert.strictEqual(currentEditor.selection.active.line, 2);
            assert.strictEqual(currentEditor.selection.active.character, 3);
        });

        const renameCommand = vscode.commands.executeCommand('editor.action.rename');
        const initialInput = await waitForRendererInput(devTools);
        assert.strictEqual(initialInput.value, 'endtime');
        await dispatchRendererKey(devTools, 'a', 'KeyA', 65, 2);
        await devTools.call('Input.insertText', { text: newName });
        await waitForRendererInput(devTools, newName);
        assert.strictEqual(document.getText(), original);
        // An async function assimilates a returned promise. Wrap the command so
        // callers can dismiss/accept the widget before awaiting its completion.
        return { renameCommand };
    };

    const waitForRenameCommand = (renameCommand, finalAction) => {
        return withTimeout(
            renameCommand,
            3000,
            `Rename widget did not settle after ${finalAction}`,
        );
    };

    const settleRenameWidget = async (newName, finalKey) => {
        const { renameCommand } = await prepareRenameWidget(newName);
        await dispatchRendererKey(
            devTools,
            finalKey,
            finalKey,
            finalKey === 'Escape' ? 27 : 13,
        );
        await waitForRenameCommand(renameCommand, finalKey);
        await new Promise(resolve => setTimeout(resolve, 100));
    };

    try {
        await settleRenameWidget('cancelled', 'Escape');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(document.eol, originalEol);
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        const { renameCommand: previewRenameCommand } =
            await prepareRenameWidget('previewed');
        await dispatchRendererKey(devTools, 'Enter', 'Enter', 13, 2);
        await waitForRendererRefactorPreview(devTools);
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        const discardCommand = vscode.commands.executeCommand('refactorPreview.discard');
        await withTimeout(
            Promise.all([discardCommand, previewRenameCommand]),
            5000,
            'Rename preview discard did not settle',
        );
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await settleRenameWidget('finish', 'Enter');
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, 'R finish  1.0');
            assert.strictEqual(document.lineAt(4).text, 'R dtplot finish/100.0');
            assert.strictEqual(document.lineAt(6).text, '   &finish');
        });
        assert.strictEqual(document.isDirty, true);
        assert.strictEqual(document.eol, originalEol);
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(document.eol, originalEol);
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        devTools.close();
        await editorConfiguration.update(
            'rename.enablePreview',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

module.exports = {
    assertParameterRenameIsDocumentLocalAndUndoable,
    assertParameterRenameKeepsFixedColumns,
    assertParameterRenameRendererCancelAndAcceptAreScoped,
};
