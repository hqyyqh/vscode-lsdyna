'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    workspaceSnapshot,
    openFixture,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    captureRendererDiagnostic,
} = require('./renderer');

const { renameInWorkbench } = require('../../../support/renamePreview.cjs');

async function assertParameterRenameIsDocumentLocalAndUndoable() {
    const { document, editor } = await openFixture('rename.key');
    const original = document.getText();
    const otherPath = path.join(workspaceRoot, 'rename-other-version.key');
    const otherBytes = fs.readFileSync(otherPath);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    editor.selection = new vscode.Selection(2, 3, 2, 3);

    const devTools = await connectWorkbenchDevTools();
    const rename = (name, action) => renameInWorkbench(devTools, document, new vscode.Position(2, 3), name, action);
    try {
        for (const name of ['2finish', 'pi', 'curve', 'Int', 'abort', 'xdr_int']) {
            await rename(name, 'invalid');
            assert.strictEqual(document.getText(), original);
        }
        await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
        try {
            await rename('finish');
            assert.strictEqual(document.getText(), original);
        } finally {
            await vscode.commands.executeCommand('workbench.action.files.resetActiveEditorReadonlyInSession');
        }
        // One definition and twenty references must still use the single-file input.
        const addNodes = count => editor.edit(edit => edit.insert(new vscode.Position(7, 0),
            ['*NODE', ...Array.from({ length: count }, (_, i) => (i + 1) + ',&endtime,0,0'), ''].join('\r\n')));
        assert.ok(await addNodes(18));
        assert.strictEqual(await rename('finish'), 'fast');
        assert.strictEqual(document.getText().split('&finish').length - 1, 19);
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText().split('&endtime').length - 1, 19);
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.ok(await addNodes(78));
        await rename('endtime', 'expand');
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        await rename('finish');
    } finally { devTools.close(); }
    assert.strictEqual(document.lineAt(2).text, 'R finish  1.0');
    assert.strictEqual(document.lineAt(4).text, 'R dtplot finish/100.0');
    assert.strictEqual(document.lineAt(6).text, '&finish');
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.deepStrictEqual(fs.readFileSync(otherPath), otherBytes);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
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
            await renameInWorkbench(devTools, document, new vscode.Position(1, 3), 'lctmcrv1');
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
    const { document: other } = await openFixture('rename-other-version.key', { viewColumn: vscode.ViewColumn.Two });
    const otherOriginal = other.getText();
    const { document } = await openFixture('rename.key', { viewColumn: vscode.ViewColumn.One });
    const original = document.getText();
    const snapshot = workspaceSnapshot();
    const cdp = await connectWorkbenchDevTools();
    const unchanged = () => {
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(other.getText(), otherOriginal);
        assert.strictEqual(other.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), snapshot);
    };
    try {
        for (const action of ['dismiss', 'cancel', 'apply']) {
            await renameInWorkbench(cdp, document, new vscode.Position(2, 3), 'finish', action, unchanged);
            if (action === 'apply') {
                assert.strictEqual(document.lineAt(2).text, 'R finish  1.0');
                assert.strictEqual(document.lineAt(4).text, 'R dtplot finish/100.0');
                assert.strictEqual(document.lineAt(6).text, '&finish');
                assert.strictEqual(document.isDirty, true);
                assert.strictEqual(other.getText(), otherOriginal);
                assert.deepStrictEqual(workspaceSnapshot(), snapshot);
                await vscode.commands.executeCommand('undo');
            }
            unchanged();
        }
        await renameInWorkbench(cdp, document, new vscode.Position(2, 3), 'finish', 'stale', async editor => {
            await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '$ changed\r\n'));
        });
        assert.strictEqual(document.getText(), '$ changed\r\n' + original);
        await vscode.commands.executeCommand('undo');
        unchanged();
    } finally { cdp.close(); }
}

module.exports = {
    assertParameterRenameIsDocumentLocalAndUndoable,
    assertParameterRenameKeepsFixedColumns,
    assertParameterRenameRendererCancelAndAcceptAreScoped,
};
