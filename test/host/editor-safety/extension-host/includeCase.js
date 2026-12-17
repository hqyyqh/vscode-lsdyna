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
    waitForRendererEditorFocus,
    waitForRendererActionWidget,
    waitForRendererRefactorPreview,
    dispatchRendererKey,
    getRendererVisibleElementCenter,
    dispatchRendererMouseClick,
} = require('./renderer');

async function assertCaseSensitiveIncludeRemainsUnresolved() {
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const api = require(path.join(extension.extensionPath, 'out/extension'))._internals;
    const { resolveIncludeWithCaseCheck } = require(path.join(extension.extensionPath, 'out/core/fs/pathCaseFidelity'));
    assert.ok(fs.existsSync(path.join(workspaceRoot, 'Sub/Part.key')));
    assert.ok(!fs.existsSync(path.join(workspaceRoot, 'sub/part.key')));
    assert.strictEqual((await resolveIncludeWithCaseCheck('sub/part.key', [workspaceRoot])).status, 'missing');
    const before = workspaceSnapshot();
    for (const name of ['include-case.key', 'include-case-continued.key']) {
        const { document } = await openFixture(name);
        const original = document.getText();
        const diagnostics = await api.collectIncludePathCaseDiagnostics(document, { mode: 'strict' });
        assert.strictEqual(diagnostics.length, 0, 'An unresolved path must not become a case-correction diagnosis');
        const actions = new api.LsdynaIncludePathCaseCodeActionProvider().provideCodeActions(
            document, new vscode.Range(2, 0, 2, document.lineAt(2).text.length), { diagnostics });
        assert.strictEqual(actions.length, 0, 'No case correction may be offered for an unresolved path');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    }
    assert.deepStrictEqual(workspaceSnapshot(), before);
}

async function assertIncludeCaseQuickFixIsLocalAndUndoable() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    try {
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);

        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        await vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'first',
            preferred: true,
        });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, 'Sub/Part.key');
        });
        assert.strictEqual(document.lineAt(0).text, '*KEYWORD');
        assert.strictEqual(document.lineAt(1).text, '*INCLUDE');
        assert.strictEqual(document.lineAt(3).text, '*END');
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        const {
            document: continuedDocument,
            editor: continuedEditor,
        } = await openFixture('include-case-continued.key');
        const continuedOriginal = continuedDocument.getText();
        continuedEditor.selection = new vscode.Selection(2, 2, 2, 2);
        assert.strictEqual(continuedDocument.eol, vscode.EndOfLine.CRLF);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(continuedDocument.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        await vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'first',
            preferred: true,
        });
        await waitForAssertion(() => {
            assert.strictEqual(continuedDocument.lineAt(2).text, 'Sub/ +');
            assert.strictEqual(continuedDocument.lineAt(3).text, 'Part.key');
        });
        assert.strictEqual(continuedDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(continuedDocument.getText(), continuedOriginal);
        assert.strictEqual(continuedDocument.isDirty, false);
        assert.strictEqual(continuedDocument.eol, vscode.EndOfLine.CRLF);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseQuickFixMouseClickIsLocalAndUndoable() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const originalGlobalMode = configuration.inspect('include.pathCaseCheck')?.globalValue;
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    let devTools = null;
    try {
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        const actionMenu = vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'never',
            preferred: true,
        });
        const widget = await waitForRendererActionWidget(devTools);
        assert.strictEqual(widget.rows.length, 1);
        const actionPoint = await getRendererVisibleElementCenter(
            devTools,
            '.action-widget .monaco-list-row.action',
        );
        assert.strictEqual(actionPoint.text, widget.rows[0]);
        await dispatchRendererMouseClick(devTools, actionPoint);
        await withTimeout(actionMenu, 3000, 'Mouse-clicked Code Action did not settle');

        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, 'Sub/Part.key');
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.lineAt(0).text, '*KEYWORD');
        assert.strictEqual(document.lineAt(1).text, '*INCLUDE');
        assert.strictEqual(document.lineAt(3).text, '*END');
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        try {
            await vscode.commands.executeCommand('hideCodeActionWidget');
        } finally {
            if (devTools) devTools.close();
            await configuration.update(
                'include.pathCaseCheck',
                originalGlobalMode,
                vscode.ConfigurationTarget.Global,
            );
        }
    }
}

async function assertStaleIncludeCaseQuickFixFailsClosed() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    const targetPath = path.join(workspaceRoot, 'Sub', 'Part.key');
    const movedPath = path.join(workspaceRoot, 'Sub', 'Part-moved.key');
    let moved = false;
    try {
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        editor.selection = new vscode.Selection(2, 2, 2, 2);

        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        fs.renameSync(targetPath, movedPath);
        moved = true;
        assert.ok(
            vscode.languages.getDiagnostics(document.uri)
                .some(item => item.code === 'include-path-case-mismatch'),
            'the test requires the previously published diagnostic to remain observable',
        );

        // Other valid quick fixes (for example field comments) may remain.
        // Ask the actual host for actions without applying an unrelated first item.
        const actions = await vscode.commands.executeCommand('vscode.executeCodeActionProvider',
            document.uri, new vscode.Range(2, 2, 2, 2), vscode.CodeActionKind.QuickFix.value);
        assert.ok(Array.isArray(actions));
        assert.ok(!actions.some(action => action.diagnostics?.some(
            diagnostic => diagnostic.code === 'include-path-case-mismatch')),
            'A stale Include path diagnostic must not offer a repair');

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        const active = vscode.window.activeTextEditor;
        if (active?.document?.isDirty) {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
        if (moved && fs.existsSync(movedPath)) {
            fs.renameSync(movedPath, targetPath);
        }
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseQuickFixCancelIsNoOp() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    try {
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        const actionMenu = vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'never',
            preferred: true,
        });
        await new Promise(resolve => setTimeout(resolve, 100));
        await vscode.commands.executeCommand('hideCodeActionWidget');
        await actionMenu;

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await vscode.commands.executeCommand('hideCodeActionWidget');
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseQuickFixPreviewIsNonMutating() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    const devTools = await connectWorkbenchDevTools();
    try {
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        const actionMenu = vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'never',
            preferred: true,
        });
        await waitForRendererActionWidget(devTools);
        const preview = vscode.commands.executeCommand('previewSelectedCodeAction');
        await waitForRendererRefactorPreview(devTools);

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await withTimeout(Promise.all([preview, actionMenu,
            vscode.commands.executeCommand('refactorPreview.discard')]), 5000,
            'Include repair preview discard did not settle');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('hideCodeActionWidget');
        await vscode.commands.executeCommand('refactorPreview.discard');
        devTools.close();
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function prepareIncludeCaseQuickFix(devTools, editor) {
    const document = editor.document;
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await waitForRendererEditorFocus(devTools);
    const position = new vscode.Position(2, 2);
    editor.selection = new vscode.Selection(position, position);
    await waitForAssertion(async () => {
        assert.strictEqual(vscode.window.activeTextEditor, editor);
        assert.ok(editor.selection.active.isEqual(position));
        const actions = await vscode.commands.executeCommand(
            'vscode.executeCodeActionProvider', document.uri, editor.selection,
            vscode.CodeActionKind.QuickFix.value,
        );
        assert.ok(actions.some(action => action.isPreferred &&
            ['Fix include path casing to match disk', '将引用路径大小写改为与磁盘一致'].includes(action.title)),
        JSON.stringify({
            expected: 'preferred INCLUDE case fix at the active cursor',
            diagnostics: vscode.languages.getDiagnostics(document.uri).map(item => ({
                code: item.code, range: item.range, metadata: item.includePathCase,
            })),
            actions: actions.map(action => ({ title: action.title, preferred: action.isPreferred })),
        }));
    }, 5000);
}

async function openIncludeCaseQuickFix(devTools, editor) {
    const version = editor.document.version;
    for (let attempt = 0; attempt < 2; attempt++) {
        await prepareIncludeCaseQuickFix(devTools, editor);
        const actionMenu = vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value, apply: 'never', preferred: true,
        });
        try {
            const widget = await waitForRendererActionWidget(devTools);
            assert.ok(widget.rows.some(title => title.includes('Fix include path casing to match disk') ||
                title.includes('将引用路径大小写改为与磁盘一致')), 'expected the INCLUDE fix in the visible menu');
            return { actionMenu };
        } catch (error) {
            await vscode.commands.executeCommand('hideCodeActionWidget');
            await actionMenu;
            assert.strictEqual(editor.document.version, version, 'opening the menu must not edit the document');
            if (attempt) throw error;
        }
    }
}

async function assertIncludeCaseActionRevalidatesAfterMenuWait() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    const targetPath = path.join(workspaceRoot, 'Sub', 'Part.key');
    const movedPath = path.join(workspaceRoot, 'Sub', 'Part-menu-moved.key');
    let moved = false;
    let devTools = null;
    try {
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const { actionMenu } = await openIncludeCaseQuickFix(devTools, editor);
        fs.renameSync(targetPath, movedPath);
        moved = true;
        await dispatchRendererKey(devTools, 'Enter', 'Enter', 13);
        await actionMenu;
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('hideCodeActionWidget');
        const active = vscode.window.activeTextEditor;
        if (active?.document?.isDirty) {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
        if (moved && fs.existsSync(movedPath)) {
            fs.renameSync(movedPath, targetPath);
        }
        if (devTools) devTools.close();
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseActionRevalidatesAfterCaseOnlyRename() {
    if (process.platform !== 'win32') return;

    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    const targetPath = path.join(workspaceRoot, 'CaseOnly', 'Part.key');
    const casePath = path.join(workspaceRoot, 'CaseOnly', 'PART.key');
    const temporaryPath = path.join(
        workspaceRoot,
        'CaseOnly',
        'Part-case-rename-temporary.key',
    );
    let caseRenamed = false;
    let devTools = null;
    try {
        devTools = await connectWorkbenchDevTools();
        const { document, editor } = await openFixture('include-case-only.key');
        const original = document.getText();
        const { actionMenu } = await openIncludeCaseQuickFix(devTools, editor);

        fs.renameSync(targetPath, temporaryPath);
        fs.renameSync(temporaryPath, casePath);
        caseRenamed = true;
        assert.strictEqual(
            path.basename(fs.realpathSync.native(casePath)),
            'PART.key',
            'the test requires the on-disk filename casing to change',
        );
        await dispatchRendererKey(devTools, 'Enter', 'Enter', 13);
        await actionMenu;
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('hideCodeActionWidget');
        const active = vscode.window.activeTextEditor;
        if (active?.document?.isDirty) {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
        if (caseRenamed && fs.existsSync(casePath)) {
            fs.renameSync(casePath, temporaryPath);
            fs.renameSync(temporaryPath, targetPath);
        } else if (fs.existsSync(temporaryPath)) {
            fs.renameSync(temporaryPath, targetPath);
        }
        if (devTools) devTools.close();
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseQuickFixCannotModifyReadonlyDeck() {
    const lsdynaConfiguration = vscode.workspace.getConfiguration('lsdyna');
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    await lsdynaConfiguration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    await filesConfiguration.update(
        'readonlyInclude',
        { '**/include-case-readonly.key': true },
        vscode.ConfigurationTarget.Global,
    );
    try {
        const { document, editor } = await openFixture('include-case-readonly.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        await vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'first',
            preferred: true,
        });
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        const active = vscode.window.activeTextEditor;
        if (active?.document?.isDirty) {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
        await filesConfiguration.update(
            'readonlyInclude',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await lsdynaConfiguration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertIncludeCaseActionDoesNotOverwriteMenuTimeEdit() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await configuration.update(
        'include.pathCaseCheck',
        'strict',
        vscode.ConfigurationTarget.Global,
    );
    try {
        const { document, editor } = await openFixture('include-case.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await waitForAssertion(() => {
            const diagnostics = vscode.languages.getDiagnostics(document.uri);
            assert.ok(diagnostics.some(item => item.code === 'include-path-case-mismatch'));
        }, 3000);

        const actionMenu = vscode.commands.executeCommand('editor.action.codeAction', {
            kind: vscode.CodeActionKind.QuickFix.value,
            apply: 'never',
            preferred: true,
        });
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.strictEqual(await editor.edit(editBuilder => {
            editBuilder.replace(document.lineAt(2).range, 'other/part.key');
        }), true);
        await vscode.commands.executeCommand('acceptSelectedCodeAction');
        await actionMenu;
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.strictEqual(document.lineAt(2).text, 'other/part.key');
        assert.strictEqual(document.isDirty, true);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('hideCodeActionWidget');
        const active = vscode.window.activeTextEditor;
        if (active?.document?.isDirty) {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
        await configuration.update(
            'include.pathCaseCheck',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

module.exports = {
    assertCaseSensitiveIncludeRemainsUnresolved,
    assertIncludeCaseQuickFixIsLocalAndUndoable,
    assertIncludeCaseQuickFixMouseClickIsLocalAndUndoable,
    assertStaleIncludeCaseQuickFixFailsClosed,
    assertIncludeCaseQuickFixCancelIsNoOp,
    assertIncludeCaseQuickFixPreviewIsNonMutating,
    assertIncludeCaseActionRevalidatesAfterMenuWait,
    assertIncludeCaseActionRevalidatesAfterCaseOnlyRename,
    assertIncludeCaseQuickFixCannotModifyReadonlyDeck,
    assertIncludeCaseActionDoesNotOverwriteMenuTimeEdit,
};
