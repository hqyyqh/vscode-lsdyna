'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    workspaceSnapshot,
    openFixture,
    selectionShape,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    waitForRendererSuggestionWidget,
    dispatchRendererKey,
} = require('./renderer');

async function assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly() {
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;

    // Comment: insert $ at column 0, preserve indentation, shift cursor +1.
    editor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(2).text, `$${originalLine}`);
    assert.strictEqual(editor.selection.active.line, 2);
    assert.strictEqual(editor.selection.active.character, 1); // cursor shifts with the inserted $
    assert.strictEqual(document.isDirty, true);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    // Uncomment: remove the column-0 $, shift cursor -1 (strict inverse).
    const commentLine = document.lineAt(3).text; // '$ existing'
    editor.selection = new vscode.Selection(3, 1, 3, 1);
    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(3).text, commentLine.slice(1)); // ' existing'
    assert.strictEqual(editor.selection.active.line, 3);
    assert.strictEqual(editor.selection.active.character, 0); // (3,1) -> (3,0)
    assert.strictEqual(document.isDirty, true);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertLineCommentEmptyLineIsNoop() {
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    assert.strictEqual(document.lineAt(5).text, '');
    editor.selection = new vscode.Selection(5, 0, 5, 0);

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(5).text, '');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo() {
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    const dataLine = document.lineAt(2).text;
    const fieldHeader = document.lineAt(6).text;
    const workspaceBefore = workspaceSnapshot();

    // Spans data(2), $col0(3), legacy indented $(4), empty(5), $# header(6), data(7).
    editor.selection = new vscode.Selection(
        new vscode.Position(2, 0),
        document.lineAt(7).range.end,
    );

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    // Mixed mode layers every ordinary line, including the authored comment, so a
    // second toggle can remove exactly one layer without losing that comment.
    assert.strictEqual(document.lineAt(2).text, `$${dataLine}`);
    assert.strictEqual(document.lineAt(3).text, '$$ existing');
    assert.strictEqual(document.lineAt(4).text, '$    $ legacy indented');
    assert.strictEqual(document.lineAt(5).text, '');
    assert.strictEqual(document.lineAt(6).text, `$${fieldHeader}`);
    assert.strictEqual(document.lineAt(7).text, `$${dataLine}`);
    assert.strictEqual(document.isDirty, true);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.getText(), original);

    // Each toggle is one transaction: undo once returns to the layered form, and
    // undo again restores the original clean buffer.
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.lineAt(3).text, '$$ existing');
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertLineCommentMultiCursorIsAtomicAndSingleUndo() {
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    const dataLine = document.lineAt(2).text;
    editor.selections = [
        new vscode.Selection(2, 0, 2, 0),
        new vscode.Selection(7, 0, 7, 0),
    ];

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(2).text, `$${dataLine}`);
    assert.strictEqual(document.lineAt(7).text, `$${dataLine}`);
    assert.strictEqual(editor.selections.length, 2);
    assert.deepStrictEqual(editor.selections.map(selectionShape), [
        { anchor: [2, 1], active: [2, 1] },
        { anchor: [7, 1], active: [7, 1] },
    ]);
    assert.strictEqual(document.isDirty, true);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode() {
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();

    // Only column-zero `$` is a solver line comment. The indented `$` line is
    // active code, so its presence selects comment mode for the mixed selection.
    editor.selection = new vscode.Selection(
        new vscode.Position(3, 0),
        document.lineAt(4).range.end,
    );

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(3).text, '$$ existing');
    assert.strictEqual(document.lineAt(4).text, '$    $ legacy indented');
    assert.strictEqual(document.isDirty, true);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody() {
    const { document, editor } = await openFixture('comment-curve.key');
    const original = document.getText();
    const originalLines = original.split(/\r?\n/);
    const workspaceBefore = workspaceSnapshot();
    editor.selection = new vscode.Selection(
        new vscode.Position(0, 0),
        document.lineAt(6).range.end,
    );

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(0).text, '*COMMENT *DEFINE_CURVE');
    for (let line = 1; line <= 6; line++) {
        assert.strictEqual(document.lineAt(line).text, originalLines[line]);
    }
    assert.strictEqual(
        document.lineAt(5).text,
        '$  add another point -- resolution IS lost when table of curves is used',
    );

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.getText(), original);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.lineAt(0).text, '*COMMENT *DEFINE_CURVE');
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertCommentOpaqueProvidersAndToggleAreScoped() {
    const { document, editor } = await openFixture('comment-opaque.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();

    const controlHovers = await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        document.uri,
        new vscode.Position(1, 2),
    );
    assert.ok((controlHovers || []).length > 0, '*COMMENT token lost keyword hover');
    const suffixHovers = await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        document.uri,
        new vscode.Position(1, 13),
    );
    const bodyHovers = await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        document.uri,
        new vscode.Position(5, 6),
    );
    assert.deepStrictEqual(suffixHovers || [], []);
    assert.deepStrictEqual(bodyHovers || [], []);

    const symbols = await vscode.commands.executeCommand(
        'vscode.executeDocumentSymbolProvider',
        document.uri,
    );
    assert.deepStrictEqual(
        (symbols || []).map(symbol => symbol.name),
        ['*KEYWORD', '*COMMENT', '*SET_SEGMENT', '*END'],
    );
    const links = await vscode.extensions
        .getExtension('hqyyqh.dynasense')
        ?.exports?._internals
        ?.collectIncludeDocumentLinks?.(document);
    assert.deepStrictEqual(links || [], []);
    const definitions = await vscode.commands.executeCommand(
        'vscode.executeDefinitionProvider',
        document.uri,
        new vscode.Position(6, 3),
    );
    const references = await vscode.commands.executeCommand(
        'vscode.executeReferenceProvider',
        document.uri,
        new vscode.Position(6, 3),
    );
    assert.deepStrictEqual(definitions || [], []);
    assert.deepStrictEqual(references || [], []);
    assert.ok(
        !vscode.languages.getDiagnostics(document.uri).some(diagnostic =>
            diagnostic.range.start.line >= 2 && diagnostic.range.start.line <= 6
        ),
        'opaque body produced diagnostics',
    );

    editor.selection = new vscode.Selection(
        new vscode.Position(1, 0),
        document.lineAt(9).range.end,
    );
    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(1).text, '*COMMENT *COMMENT   *INCLUDE');
    for (let line = 2; line <= 6; line++) {
        assert.strictEqual(document.lineAt(line).text, original.split(/\r?\n/)[line]);
    }
    assert.strictEqual(document.lineAt(7).text, '*COMMENT *SET_SEGMENT');
    assert.strictEqual(document.lineAt(8).text, '$#       sid');
    assert.strictEqual(document.lineAt(9).text, '       1');
    assert.strictEqual(document.isDirty, true);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertLineCommentFallsThroughForNonLsdynaDocument() {
    const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(workspaceRoot, 'plain-notes.txt')),
    );
    assert.notStrictEqual(document.languageId, 'lsdyna');
    const editor = await vscode.window.showTextDocument(document, {
        preview: false,
        preserveFocus: false,
    });
    const original = document.getText();

    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    // Non-lsdyna documents delegate to VS Code's built-in comment line; the
    // command must never insert a column-0 $ into a plain-text file.
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
}

async function assertRendererCtrlSlashFiresColumnZeroComment() {
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
        const { document, editor } = await openFixture('comment-toggle.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const original = document.getText();
        const originalLine = document.lineAt(2).text;
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForAssertion(() => {
            assert.strictEqual(vscode.window.activeTextEditor, editor);
        });
        await waitForRendererEditorFocus(devTools);

        // Real Ctrl+/ via CDP must fire the lsdyna command (column-0 $), not VS
        // Code's default "first non-whitespace character" comment.
        await dispatchRendererKey(devTools, '/', 'Slash', 191, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, `$${originalLine}`);
            assert.strictEqual(document.isDirty, true);
        });

        // A single real Ctrl+Z fully restores the document.
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    } finally {
        devTools.close();
    }
}

async function assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck() {
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'readonlyInclude',
        { '**/comment-toggle.key': true },
        vscode.ConfigurationTarget.Global,
    );

    try {
        const { document, editor } = await openFixture('comment-toggle.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 0, 2, 0);

        await vscode.commands.executeCommand('extension.lsdynaLineComment');
        await new Promise(resolve => setTimeout(resolve, 50));

        // Read-only deck: files.readonlyInclude blocks the buffer write (and may
        // do so without flipping document.isReadonly or making editor.edit resolve
        // to false). Fail closed with no text change AND no cursor movement — the
        // handler never rewrites selections after the edit, so a rejected edit
        // leaves the caret exactly where it was.
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(editor.selection.active.line, 2);
        assert.strictEqual(editor.selection.active.character, 0);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await filesConfiguration.update(
            'readonlyInclude',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged() {
    // Layer-5 "关闭未保存" — Don't Save branch: dirty the buffer through an
    // extension write op (column-zero line comment), then discard it via
    // files.revert (the headless proxy for closing a dirty editor with "Don't
    // Save"). Disk must stay untouched and no other workspace file may move.
    const otherFilesBefore = workspaceSnapshot();
    const { document, editor } = await openFixture('comment-toggle.key');
    const original = document.getText();
    const originalBytes = fs.readFileSync(document.uri.fsPath);
    const targetLine = document.lineAt(2).text;

    editor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('extension.lsdynaLineComment');
    assert.strictEqual(document.lineAt(2).text, `$${targetLine}`);
    assert.strictEqual(document.isDirty, true);
    assert.notStrictEqual(document.getText(), original);
    // The dirty buffer must not have reached disk yet.
    assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), originalBytes);

    // "Don't Save": discard the dirty buffer back to the on-disk state.
    await vscode.commands.executeCommand('workbench.action.files.revert');
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(document.getText(), original);
    assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), originalBytes);

    const otherFilesAfter = workspaceSnapshot();
    for (const [name, fingerprint] of Object.entries(otherFilesBefore)) {
        if (name === 'comment-toggle.key') continue;
        assert.deepStrictEqual(otherFilesAfter[name], fingerprint);
    }
}

async function assertRendererCtrlSlashFiresColumnZeroCommentWhileSuggestVisible() {
    const workspaceBefore = workspaceSnapshot();
    // Force VS Code's default line comment to insert a space after the token so
    // that a fall-through (the bug) produces '$ Sub/' and stays distinguishable
    // from our column-0 '$Sub/'.
    const commentsConfiguration = vscode.workspace.getConfiguration('editor.comments');
    const originalInsertSpace = commentsConfiguration.get('insertSpace');
    await commentsConfiguration.update(
        'insertSpace',
        true,
        vscode.ConfigurationTarget.Global,
    );

    const { document, editor } = await openFixture('completion.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text; // 'Sub/'
    const position = new vscode.Position(2, 4);
    editor.selection = new vscode.Selection(position, position);
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);

        // Open the real Suggest Widget (proven include-completion trigger) so
        // the suggestWidgetVisible context is genuinely true.
        await dispatchRendererKey(devTools, ' ', 'Space', 32, 2);
        const widget = await waitForRendererSuggestionWidget(devTools);
        assert.ok(
            widget && widget.rows.length > 0,
            'Suggest widget must be open for this scenario',
        );

        // Real Ctrl+/ while the Suggest Widget is visible must still fire the
        // lsdyna column-0 command (no inserted space, $ at index 0), not VS
        // Code's default "first non-whitespace char" comment.
        await dispatchRendererKey(devTools, '/', 'Slash', 191, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, `$${originalLine}`);
            assert.strictEqual(document.isDirty, true);
        });

        // A single real Ctrl+Z fully restores the document.
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    } finally {
        devTools.close();
        await commentsConfiguration.update(
            'insertSpace',
            originalInsertSpace,
            vscode.ConfigurationTarget.Global,
        );
    }
}

module.exports = {
    assertLineCommentInsertsAtColumnZeroAndUncommentsStrictly,
    assertLineCommentEmptyLineIsNoop,
    assertLineCommentMultiLineSelectionIsAtomicAndSingleUndo,
    assertLineCommentMultiCursorIsAtomicAndSingleUndo,
    assertLineCommentOrdinaryPlusIndentedDollarUsesCommentMode,
    assertKeywordCommentUsesManualInlineFormAndRoundTripsMixedBody,
    assertCommentOpaqueProvidersAndToggleAreScoped,
    assertLineCommentFallsThroughForNonLsdynaDocument,
    assertRendererCtrlSlashFiresColumnZeroComment,
    assertLineCommentFailsClosedWithoutMovingCursorOnReadonlyDeck,
    assertCloseUnsavedRevertKeepsDiskAndOtherFilesUnchanged,
    assertRendererCtrlSlashFiresColumnZeroCommentWhileSuggestVisible,
};
