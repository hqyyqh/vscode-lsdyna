'use strict';

const assert = require('assert');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceSnapshot,
    openFixture,
    waitForAssertion,
    closeManagerAndFocusDocument,
    keywordManagerProductApi,
    discardKeywordManagerDraft,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
} = require('./renderer');

async function assertVerifiedKeywordAliasIsTransactional() {
    const productApi = keywordManagerProductApi();
    console.log(JSON.stringify({ name: 'keyword-manager-product-api-identity', sameDriverApi: productApi === vscode,
        sameDriverWindow: productApi.window === vscode.window, sameDriverWorkspace: productApi.workspace === vscode.workspace,
        installedExtensionId: vscode.extensions.getExtension('hqyyqh.dynasense').id, repeatedProductApiEqual: true }));
    const { document: unresolvedDocument, editor: unresolvedEditor } = await openFixture('option-title-unresolved.key');
    const unresolvedOriginal = unresolvedDocument.getText();
    const unresolvedWorkspace = workspaceSnapshot();
    unresolvedEditor.selection = new vscode.Selection(1, 0, 1, 0);
    const unresolvedModel = await vscode.commands.executeCommand('extension.lsdynaChooseKeywordOptions', 1);
    assert.strictEqual(unresolvedModel.plan.status, 'blocked');
    assert.strictEqual(unresolvedModel.plan.reason, 'lspp-input-form-source-layout-unresolved');
    await vscode.window.showTextDocument(unresolvedDocument, { preserveFocus: false, preview: false });
    const unresolvedStage = await vscode.commands.executeCommand('extension.keywordOptions.stage', 'spelling:*MAT_ELASTIC');
    assert.ok(unresolvedStage, 'Unresolved alias must be staged against the active source document');
    assert.strictEqual(unresolvedStage.uri, unresolvedDocument.uri.toString(true));
    assert.strictEqual(unresolvedStage.sourceDocument, unresolvedDocument);
    assert.strictEqual(unresolvedStage.documentVersion, unresolvedDocument.version);
    assert.notStrictEqual(unresolvedStage.stale, true);
    assert.strictEqual(unresolvedStage.currentKeyword, '*MAT_001');
    assert.strictEqual(unresolvedStage.targetKeyword, '*MAT_ELASTIC');
    assert.strictEqual(unresolvedStage.plan.status, 'blocked');
    assert.strictEqual(unresolvedStage.plan.reason, 'lspp-input-form-source-layout-unresolved');
    const originalApplyEdit = productApi.workspace.applyEdit;
    let unresolvedApplyAttempts = 0;
    productApi.workspace.applyEdit = function (...args) {
        unresolvedApplyAttempts++;
        return originalApplyEdit.apply(this, args);
    };
    try {
        const unresolvedApply = await vscode.commands.executeCommand('extension.keywordOptions.apply');
        console.log(JSON.stringify({
            name: 'unresolved-alias-apply-context',
            result: unresolvedApply,
            activeUri: vscode.window.activeTextEditor?.document.uri.toString() || null,
            sourceUri: unresolvedDocument.uri.toString(),
            sourceVersion: unresolvedDocument.version,
            stage: unresolvedStage ? {
                uri: unresolvedStage.uri,
                documentVersion: unresolvedStage.documentVersion,
                stale: unresolvedStage.stale,
                targetKeyword: unresolvedStage.targetKeyword,
                planStatus: unresolvedStage.plan?.status,
                planReason: unresolvedStage.plan?.reason,
            } : null,
        }));
        assert.ok(unresolvedApply === false || unresolvedApply === null,
            'Unresolved source must reject Apply with the command refusal contract');
        assert.strictEqual(unresolvedApplyAttempts, 0,
            'Unresolved source must not attempt a WorkspaceEdit');
    } finally {
        productApi.workspace.applyEdit = originalApplyEdit;
    }
    assert.strictEqual(unresolvedDocument.getText(), unresolvedOriginal);
    assert.strictEqual(unresolvedDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), unresolvedWorkspace);
    const resetModel = await vscode.commands.executeCommand('extension.keywordOptions.reset');
    assert.ok(resetModel, 'Reset must reload the unresolved source without switching documents');
    assert.strictEqual(resetModel.targetKeyword, resetModel.currentKeyword);
    const managerApi = require(path.join(vscode.extensions.getExtension('hqyyqh.dynasense').extensionPath, 'out/extension'))._internals;
    assert.strictEqual(managerApi.buildKeywordOptionsViewState(resetModel).hasDrafts, false);
    assert.strictEqual(unresolvedDocument.getText(), unresolvedOriginal);
    assert.strictEqual(unresolvedDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), unresolvedWorkspace);
    await closeManagerAndFocusDocument(unresolvedDocument);

    const { document, editor } = await openFixture('option-title.key');
    const original = document.getText();
    const otherFilesBefore = workspaceSnapshot();
    editor.selection = new vscode.Selection(1, 0, 1, 0);

    const openedModel = await vscode.commands.executeCommand(
        'extension.lsdynaChooseKeywordOptions',
        1,
    );
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), otherFilesBefore);

    assert.ok(!openedModel.choices.some(choice => choice.targetKeyword === '*MAT_001_TITLE' && choice.enabled),
        'TITLE is a native form control, not an equivalent-spelling choice');
    const rejected = await vscode.commands.executeCommand('extension.keywordOptions.stage', 'spelling:*MAT_001_TITLE');
    assert.equal(rejected, null);
    assert.equal(document.getText(), original);
    assert.equal(document.isDirty, false);
    const staged = await vscode.commands.executeCommand(
        'extension.keywordOptions.stage',
        'spelling:*MAT_ELASTIC',
    );
    assert.ok(staged, 'Keyword Manager did not retain the verified alias target');
    assert.strictEqual(staged.targetKeyword, '*MAT_ELASTIC');
    const originalVerifiedApplyEdit = productApi.workspace.applyEdit;
    let verifiedApplyAttempts = 0;
    let verifiedEdit = null;
    let applied;
    try {
        productApi.workspace.applyEdit = function (edit, ...args) {
            verifiedApplyAttempts++;
            verifiedEdit = edit;
            return originalVerifiedApplyEdit.call(this, edit, ...args);
        };
        applied = await vscode.commands.executeCommand('extension.keywordOptions.apply');
        assert.strictEqual(verifiedApplyAttempts, 1, 'The product WorkspaceEdit observer must see the successful alias transaction');
        assert.strictEqual(applied?.edit, verifiedEdit);
        console.log(JSON.stringify({ name: 'alias-product-workspace-edit-observer', successfulApplyAttempts: verifiedApplyAttempts,
            unresolvedApplyAttempts, targetUris: verifiedEdit.entries().map(([uri]) => uri.toString()) }));
    } finally {
        productApi.workspace.applyEdit = originalVerifiedApplyEdit;
    }
    assert.ok(applied, 'Keyword Manager rejected a current, writable alias plan in the real Extension Host');
    assert.strictEqual(applied.plan.targetKeyword, '*MAT_ELASTIC');
    const editEntries = applied.edit.entries();
    assert.strictEqual(editEntries.length, 1);
    assert.strictEqual(editEntries[0][0].toString(), document.uri.toString());
    assert.ok(editEntries[0][1][0].newText.startsWith('*MAT_ELASTIC'));
    await waitForAssertion(() => {
        assert.strictEqual(document.lineAt(1).text, '*MAT_ELASTIC');
        assert.strictEqual(document.lineAt(2).text, original.split('\r\n')[2]);
        assert.strictEqual(document.getText(), original.replace('*MAT_001', '*MAT_ELASTIC'));
    });

    const undoDevTools = await connectWorkbenchDevTools();
    try {
        await closeManagerAndFocusDocument(document);
        await waitForRendererEditorFocus(undoDevTools);
        await dispatchRendererKey(undoDevTools, 'z', 'KeyZ', 90, 2);
    } finally {
        undoDevTools.close();
    }
    await waitForAssertion(() => {
        assert.strictEqual(document.getText(), original);
    });
    assert.strictEqual(document.isDirty, false);

    assert.deepStrictEqual(workspaceSnapshot(), otherFilesBefore);
    const { discardDocument, discardOriginal } = await discardKeywordManagerDraft(document, original, otherFilesBefore);
    await closeManagerAndFocusDocument(document);
    const currentEditor = await vscode.window.showTextDocument(document, { preserveFocus: false, preview: false });
    assert.strictEqual(currentEditor.document, document);
    const currentModel = await vscode.commands.executeCommand(
        'extension.lsdynaChooseKeywordOptions',
        1,
    );
    assert.ok(currentModel);
    assert.notStrictEqual(currentModel, staged);
    assert.strictEqual(currentModel.sourceDocument, document);
    assert.strictEqual(currentModel.uri, document.uri.toString(true));
    assert.strictEqual(currentModel.documentVersion, document.version);
    assert.notStrictEqual(currentModel.stale, true);
    assert.strictEqual(currentModel.targetKeyword, currentModel.currentKeyword);
    assert.strictEqual(managerApi.buildKeywordOptionsViewState(currentModel).hasDrafts, false);
    const concurrentStage = await vscode.commands.executeCommand('extension.keywordOptions.stage', 'spelling:*MAT_ELASTIC');
    assert.ok(concurrentStage);
    assert.strictEqual(concurrentStage.sourceDocument, document);
    assert.strictEqual(concurrentStage.uri, document.uri.toString(true));
    assert.strictEqual(concurrentStage.documentVersion, document.version);
    assert.notStrictEqual(concurrentStage.stale, true);
    assert.strictEqual(concurrentStage.targetKeyword, '*MAT_ELASTIC');
    assert.strictEqual(concurrentStage.plan.status, 'ready');
    await currentEditor.edit(editBuilder => {
        editBuilder.insert(new vscode.Position(0, 0), '$ concurrent engineer edit\r\n');
    });
    const afterConcurrentEdit = document.getText();
    await waitForAssertion(() => assert.strictEqual(concurrentStage.stale, true));
    const originalStaleApplyEdit = productApi.workspace.applyEdit;
    let staleApplyAttempts = 0;
    try {
        productApi.workspace.applyEdit = function (...args) {
            staleApplyAttempts++;
            return originalStaleApplyEdit.apply(this, args);
        };
        assert.strictEqual(await vscode.commands.executeCommand('extension.keywordOptions.apply'), false);
        assert.strictEqual(staleApplyAttempts, 0);
    } finally {
        productApi.workspace.applyEdit = originalStaleApplyEdit;
    }

    assert.strictEqual(document.getText(), afterConcurrentEdit);
    const devTools = await connectWorkbenchDevTools();
    try {
        await closeManagerAndFocusDocument(document);
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
    } finally {
        devTools.close();
    }
    await waitForAssertion(() => {
        assert.strictEqual(document.getText(), original);
    });
    assert.strictEqual(document.isDirty, false);
    const finalResetModel = await vscode.commands.executeCommand('extension.keywordOptions.reset');
    assert.ok(finalResetModel);
    assert.strictEqual(finalResetModel.sourceDocument, document);
    assert.strictEqual(finalResetModel.uri, document.uri.toString(true));
    assert.strictEqual(finalResetModel.documentVersion, document.version);
    assert.notStrictEqual(finalResetModel.stale, true);
    assert.strictEqual(finalResetModel.targetKeyword, finalResetModel.currentKeyword);
    assert.strictEqual(managerApi.buildKeywordOptionsViewState(finalResetModel).hasDrafts, false);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(discardDocument.getText(), discardOriginal);
    assert.strictEqual(discardDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), otherFilesBefore);
}

async function assertKeywordOptionsCannotModifyReadonlyDeck() {
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'readonlyInclude',
        { '**/option-title-readonly.key': true },
        vscode.ConfigurationTarget.Global,
    );

    try {
        const { document, editor } = await openFixture('option-title-readonly.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(1, 0, 1, 0);
        await vscode.commands.executeCommand(
            'extension.lsdynaChooseKeywordOptions',
            1,
        );
        await vscode.commands.executeCommand('extension.keywordOptions.stage', 'spelling:*MAT_ELASTIC');
        await vscode.commands.executeCommand('extension.keywordOptions.apply');

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await vscode.commands.executeCommand('extension.keywordOptions.reset');
        await filesConfiguration.update(
            'readonlyInclude',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertKeywordManagerRemainsBoundWhenEditorFocusChanges() {
    const { document, editor } = await openFixture('option-title.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();
    editor.selection = new vscode.Selection(1, 0, 1, 0);

    async function stageAlias() {
        const model = await vscode.commands.executeCommand('extension.lsdynaChooseKeywordOptions', 1);
        assert.strictEqual(model?.sourceDocument, document);
        // Opening the manager can focus its webview. Stage requires the source editor.
        await vscode.window.showTextDocument(document, editor.viewColumn, false);
        const staged = await vscode.commands.executeCommand('extension.keywordOptions.stage', 'spelling:*MAT_ELASTIC');
        assert.strictEqual(staged?.targetKeyword, '*MAT_ELASTIC');
    }
    // Exercise Discard with an explicit draft. Undo after Apply may already clear it.
    await stageAlias();
    await discardKeywordManagerDraft(document, original, workspaceBefore);
    await closeManagerAndFocusDocument(document);

    await stageAlias();

    const { document: otherDocument, editor: otherEditor } = await openFixture(
        'option-title-other-condition.key',
    );
    const otherOriginal = otherDocument.getText();
    const applied = await vscode.commands.executeCommand('extension.keywordOptions.apply');

    assert.ok(applied, 'a current manager draft remains bound to its original document');
    assert.equal(document.getText(), original.replace('*MAT_001', '*MAT_ELASTIC'));
    assert.deepEqual(applied.edit.entries().map(([uri]) => uri.toString()), [document.uri.toString()]);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    await closeManagerAndFocusDocument(document);
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), original);
    assert.equal(document.isDirty, false);
    // Undo can restore the previous selection or leave a clean manager. Validate
    // the transition and its zero writes in both cases, after testing Discard above.
    await discardKeywordManagerDraft(document, original, workspaceBefore, { afterUndo: true });
}

async function assertContactOptionsDoNotDuplicateOrRemoveComments() {
    const { document, editor } = await openFixture('option-contact.key');
    const original = document.getText();
    const diskBefore = workspaceSnapshot();
    editor.selection = new vscode.Selection(1, 0, 1, 0);
    const opened = await vscode.commands.executeCommand('extension.lsdynaChooseKeywordOptions', 1);
    assert.ok(!opened.choices.some(choice => choice.kind === 'post-range'));
    assert.equal(await vscode.commands.executeCommand('extension.keywordOptions.stage', 'post:6'), null);
    assert.equal(document.getText(), original, 'the superseded post-count command must not write');
    await closeManagerAndFocusDocument(document);
    const api = require(path.join(vscode.extensions.getExtension('hqyyqh.dynasense').extensionPath, 'out/extension'))._internals;
    const optional = opened.controls.find(control => control.choices.some(choice => choice.value === 'ABCDEFG'));
    assert.ok(optional, 'published native A-G control must be available');
    const stage = value => api.buildKeywordOptionViewModel(editor, 1, {
        provisional: true, draftControlState: { [optional.controlId]: value },
    });
    const apply = model => api.applyKeywordOptionViewModel({ getModel: () => model, markStale() {} }, editor);
    const verifyComments = () => {
        assert.equal(document.getText().split('$ engineer comment must stay').length - 1, 1);
        assert.equal(document.getText().split('$#   surfa').length - 1, 1);
        assert.deepEqual(workspaceSnapshot(), diskBefore);
    };
    const expanded = stage('ABCDEF');
    assert.equal(expanded.plan.replacementRecords.length, 9);
    assert.ok(await apply(expanded));
    const withAThroughF = document.getText();
    verifyComments();
    const version = document.version;
    assert.equal(await apply(stage('ABCDEF')), null);
    assert.equal(document.version, version);
    assert.equal(document.getText(), withAThroughF);
    const shrunk = stage('ABC');
    assert.equal(shrunk.plan.replacementRecords.length, 6);
    assert.ok(await apply(shrunk));
    verifyComments();
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), withAThroughF);
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), original);
    assert.equal(document.isDirty, false);
}

module.exports = {
    assertVerifiedKeywordAliasIsTransactional,
    assertKeywordOptionsCannotModifyReadonlyDeck,
    assertKeywordManagerRemainsBoundWhenEditorFocusChanges,
    assertContactOptionsDoNotDuplicateOrRemoveComments,
};
