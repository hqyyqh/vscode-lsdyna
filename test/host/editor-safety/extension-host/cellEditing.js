'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    workspaceSnapshot,
    openFixture,
    waitForAssertion,
    runInlineEditChoice,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    getRendererSuggestionWidget,
    waitForRendererSuggestionWidget,
    dispatchRendererKey,
} = require('./renderer');

async function assertCellDeleteCannotModifyReadonlyDeck() {
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'readonlyInclude',
        { '**/fixed-readonly.key': true },
        vscode.ConfigurationTarget.Global,
    );

    try {
        const { document, editor } = await openFixture('fixed-readonly.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        for (const command of [
            'extension.lsdynaCellDeleteRight',
            'extension.lsdynaCellDeleteLeft',
        ]) {
            editor.selection = new vscode.Selection(2, 8, 2, 8);
            await vscode.commands.executeCommand('extension.lsdynaTab');
            await vscode.commands.executeCommand(command);
            await new Promise(resolve => setTimeout(resolve, 50));
            assert.strictEqual(document.getText(), original, command);
            assert.strictEqual(document.isDirty, false, command);
        }

        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('type', { text: '9' });
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.strictEqual(document.getText(), original, 'type');
        assert.strictEqual(document.isDirty, false, 'type');

        const lineEnd = document.lineAt(2).range.end;
        editor.selection = new vscode.Selection(lineEnd, lineEnd);
        await vscode.commands.executeCommand('type', { text: '\n' });
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.strictEqual(document.getText(), original, 'Enter');
        assert.strictEqual(document.isDirty, false, 'Enter');
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await filesConfiguration.update(
            'readonlyInclude',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertCellDeleteAndEnterUseCurrentExternalVersion() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const fixturePath = path.join(workspaceRoot, 'fixed-external-edit.key');
    const originalBytes = fs.readFileSync(fixturePath);
    const { document, editor } = await openFixture('fixed-external-edit.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;
    const externalLine = `${'2'.padStart(8, ' ')}${originalLine.slice(8)}`;
    const externalText = original.replace(originalLine, externalLine);

    try {
        fs.writeFileSync(fixturePath, externalText, 'utf8');
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), externalText);
            assert.strictEqual(document.isDirty, false);
        });
        const workspaceAfterExternal = workspaceSnapshot();

        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        await vscode.commands.executeCommand('extension.lsdynaCellDeleteRight');
        const deletedLine = document.lineAt(2).text;
        assert.strictEqual(deletedLine.slice(0, 8).trim(), '2');
        assert.strictEqual(deletedLine.slice(8, 24).trim(), '');
        assert.strictEqual(deletedLine.slice(24), externalLine.slice(24));
        assert.strictEqual(document.isDirty, true);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceAfterExternal);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), externalText);
        assert.strictEqual(document.isDirty, false);

        const lineEnd = document.lineAt(2).range.end;
        editor.selection = new vscode.Selection(lineEnd, lineEnd);
        await vscode.commands.executeCommand('type', { text: '\n' });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(3).text, '');
        });
        assert.strictEqual(document.isDirty, true);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceAfterExternal);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), externalText);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.writeFileSync(fixturePath, originalBytes);
    }
}

async function assertTypeAfterExternalReloadCannotCollapseColumns() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const fixturePath = path.join(workspaceRoot, 'fixed-stale-nav.key');
    const originalBytes = fs.readFileSync(fixturePath);
    const { document, editor } = await openFixture('fixed-stale-nav.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;
    const externalLine = `${'2'.padStart(8, ' ')}${originalLine.slice(8)}`;
    const externalText = original.replace(originalLine, externalLine);

    try {
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        fs.writeFileSync(fixturePath, externalText, 'utf8');
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), externalText);
            assert.strictEqual(document.isDirty, false);
        });
        const workspaceAfterExternal = workspaceSnapshot();
        const currentEditor = await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        const currentCaret = new vscode.Position(3, 0);
        currentEditor.selection = new vscode.Selection(currentCaret, currentCaret);
        await waitForAssertion(() => {
            assert.strictEqual(vscode.window.activeTextEditor, currentEditor);
            assert.strictEqual(currentEditor.selection.active.line, 3);
            assert.strictEqual(currentEditor.selection.active.character, 0);
        });

        await vscode.commands.executeCommand('type', { text: '9' });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(3).text, '9*END');
        });
        assert.strictEqual(document.lineAt(2).text, externalLine);
        assert.strictEqual(document.isDirty, true);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceAfterExternal);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), externalText);
        assert.strictEqual(document.isDirty, false);
    } finally {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.writeFileSync(fixturePath, originalBytes);
    }
}

async function assertCellDeleteAndBackspaceAreLocalAndUndoable() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;

    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await vscode.commands.executeCommand('extension.lsdynaCellDeleteRight');

    let changedLine = document.lineAt(2).text;
    assert.strictEqual(changedLine.slice(0, 8), originalLine.slice(0, 8));
    assert.strictEqual(changedLine.slice(8, 24).trim(), '');
    assert.strictEqual(changedLine.slice(24), originalLine.slice(24));

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await vscode.commands.executeCommand('type', { text: '1234' });
    const beforeBackspace = document.getText();
    await vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft');

    changedLine = document.lineAt(2).text;
    assert.strictEqual(changedLine.slice(8, 24).trim(), '123');
    assert.strictEqual(changedLine.slice(24), originalLine.slice(24));

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), beforeBackspace);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertAdjacentFieldMergeIsChosenAndUndoable() {
    // An unverified field layout must use ordinary Backspace, never merge adjacent values.
    const unverified = await openFixture('merge-fields-unverified.key');
    const untouched = unverified.document.getText();
    unverified.editor.selection = new vscode.Selection(5, 77, 5, 77);
    await vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft');
    const offset = unverified.document.offsetAt(new vscode.Position(5, 76));
    assert.equal(unverified.document.getText(), untouched.slice(0, offset) + untouched.slice(offset + 1));
    await vscode.commands.executeCommand('undo');
    assert.equal(unverified.document.getText(), untouched);
    assert.equal(unverified.document.isDirty, false);
    for (const fixture of ['merge-fields.key', 'merge-fields-title.key']) {
        await assertKnownFieldMerge(fixture);
    }
}

async function assertKnownFieldMerge(fixture) {
    const { document, editor } = await openFixture(fixture);
    const original = document.getText();
    const sourceLine = document.lineAt(5).text;
    assert.strictEqual(sourceLine.slice(60, 70).trim(), '95200');
    assert.strictEqual(sourceLine.slice(70, 80).trim(), '501');

    editor.selection = new vscode.Selection(5, 77, 5, 77);
    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft'),
        '95200501',
        ['extension.lsdynaCancelInlineEditChoice'],
    );
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft'),
        '95200501',
        ['selectNextSuggestion', 'acceptSelectedSuggestion'],
    );
    assert.strictEqual(document.lineAt(5).text.slice(60, 70).trim(), '95200501');
    assert.strictEqual(document.lineAt(5).text.slice(70, 80).trim(), '');
    assert.strictEqual(document.lineAt(5).text.slice(0, 60), sourceLine.slice(0, 60));

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

}

async function assertRendererInlineChoiceCancelKeysPreserveSource() {
    const { document, editor } = await openFixture('merge-fields.key');
    const original = document.getText();
    const devTools = await connectWorkbenchDevTools();
    const keys = [
        ['Backspace', 'Backspace', 8],
        ['Delete', 'Delete', 46],
        ['Escape', 'Escape', 27],
    ];
    try {
        for (const [key, code, virtualKeyCode] of keys) {
            editor.selection = new vscode.Selection(5, 77, 5, 77);
            await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
            await waitForRendererEditorFocus(devTools);
            await new Promise(resolve => setTimeout(resolve, 100));
            await vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft');
            const widget = await waitForRendererSuggestionWidget(devTools);
            assert.ok(widget.rows.some(row => row.includes('95200501')));

            await dispatchRendererKey(devTools, key, code, virtualKeyCode);
            await waitForAssertion(async () => {
                const currentWidget = await getRendererSuggestionWidget(devTools);
                assert.ok(!currentWidget || currentWidget.rows.length === 0);
                assert.strictEqual(document.getText(), original, key);
                assert.strictEqual(document.isDirty, false, key);
            });
        }
    } finally {
        devTools.close();
    }
}

async function assertRendererCompletionBackspaceKeepsFixedColumns() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await vscode.commands.executeCommand('editor.action.triggerSuggest');
        await waitForRendererSuggestionWidget(devTools);

        await dispatchRendererKey(devTools, 'Backspace', 'Backspace', 8);
        await waitForAssertion(() => {
            const changed = document.lineAt(2).text;
            assert.strictEqual(changed.slice(0, 8), originalLine.slice(0, 8));
            assert.strictEqual(changed.slice(8, 24).trim(), '');
            assert.strictEqual(changed.slice(24), originalLine.slice(24));
        });

        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    } finally {
        devTools.close();
    }
}

async function assertEmptyFieldTypingAlignsWithoutTab() {
    const { document, editor } = await openFixture('empty-field-input.key');
    const original = document.getText();
    const sourceLine = document.lineAt(4).text;
    assert.strictEqual(sourceLine.length, 70);
    editor.selection = new vscode.Selection(4, 70, 4, 70);
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const guard = extension.exports._internals.ensureCardCellEditGuard();
    const boundaryTarget = guard.getEmptyCellTypeTarget(document, editor.selection, '9');
    assert.ok(boundaryTarget, 'shared-boundary target should resolve');
    assert.strictEqual(boundaryTarget.fieldIndex, 6);
    const type = text => vscode.commands.executeCommand('type', { text });
    await type('9');
    assert.strictEqual(document.lineAt(4).text.slice(60, 70).trim(), '952005019');
    await type('6');
    const full = document.getText();
    assert.strictEqual(document.lineAt(4).text.slice(60, 70), '9520050196');
    await assertNumericFieldFeedback(editor);
    assert.strictEqual(document.getText(), full, 'overflow must never spill into the next cell');
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    editor.selection = new vscode.Selection(4, 70, 4, 70);
    const keyboard = await connectWorkbenchDevTools();
    try {
        await waitForRendererEditorFocus(keyboard);
        await dispatchRendererKey(keyboard, ' ', 'Space', 32);
        await waitForAssertion(() => assert.strictEqual(guard.getNav(document)?.fieldIndex, 7));
    } finally {
        keyboard.close();
    }
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(guard.getNav(document).fieldIndex, 7);
    let typed = '9';
    await type(typed);
    assert.strictEqual(document.lineAt(4).text.slice(70, 80).trim(), typed);

    for (const character of '6200301') {
        typed += character;
        await vscode.commands.executeCommand('type', { text: character });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(4).text.slice(70, 80).trim(), typed);
            assert.strictEqual(document.lineAt(4).text.slice(0, 70), sourceLine);
        });
    }

    assert.strictEqual(document.lineAt(4).text.slice(70, 80), '  96200301');
    assert.strictEqual(editor.selection.active.character, 80);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    editor.selection = new vscode.Selection(4, 60, 4, 60);
    await type(' ');
    assert.strictEqual(editor.selection.active.character, 61);
    await type(' ');
    assert.strictEqual(editor.selection.active.character, 62);
    await type('9');
    await type('8');
    assert.strictEqual(document.lineAt(4).text.slice(60, 70), '9895200501');
    assert.strictEqual(editor.selection.active.character, 62);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await assertRapidFieldEntry(editor, document, original);
    editor.selection = new vscode.Selection(4, 61, 4, 61);
    await vscode.commands.executeCommand('extension.lsdynaSelectCell');
    assert.ok(!editor.selection.isEmpty);
    const aligned = document.getText();
    assert.strictEqual(document.lineAt(4).text.trimEnd(), sourceLine);
    await type(' ');
    assert.strictEqual(document.getText(), aligned);
    await type('7');
    assert.strictEqual(document.lineAt(4).text.slice(60, 70).trim(), '7');
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), aligned);
    if (aligned !== original) await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
}

async function assertNumericFieldFeedback(editor) {
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, '2', 'Digit2', 50);
        const language = process.env.LSDYNA_TEST_PLUGIN_LANGUAGE;
        const chinese = (language && language !== 'auto' ? language : vscode.env.language) === 'zh-cn';
        const check = async message => {
            await waitForAssertion(async () => {
                const bar = await devTools.call('Runtime.evaluate', {
                    expression: "document.querySelector('.part.statusbar')?.innerText",
                    returnByValue: true,
                });
                assert.ok(bar.result.value?.includes(message), bar.result.value);
            });
        };
        await check(chinese ? '当前字段已满。按空格或 Tab 进入下一字段。'
            : 'This field is full. Press Space or Tab to move to the next field.');
        editor.selection = new vscode.Selection(4, 65, 4, 65);
        await vscode.commands.executeCommand('type', { text: ' ' });
        await check(chinese ? '数值中不能插入空格。请用方向键移动光标。'
            : 'Spaces are not allowed inside a number. Use the arrow keys to move the cursor.');
        const widget = await getRendererSuggestionWidget(devTools);
        assert.ok(!widget || !widget.rows.length);
        if (process.env.LSDYNA_CELL_UI_EVIDENCE === '1') {
            const image = await devTools.call('Page.captureScreenshot', { format: 'png', fromSurface: true });
            fs.writeFileSync(path.join(path.dirname(workspaceRoot), 'cell-feedback.png'), Buffer.from(image.data, 'base64'));
        }
    } finally {
        devTools.close();
    }
}

async function assertRapidFieldEntry(editor, document, original) {
    // Actual renderer input without waiting for individual document changes.
    editor.selection = new vscode.Selection(4, 70, 4, 70);
    const rapid = await connectWorkbenchDevTools();
    try {
        await waitForRendererEditorFocus(rapid);
        for (const key of '9 62003') {
            await dispatchRendererKey(rapid, key, key === ' ' ? 'Space' : 'Digit' + key, key.charCodeAt(0));
        }
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(4).text.slice(60), ' 952005019     62003');
        }, 4000);
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.lineAt(4).text.slice(60).trim(), '952005019');
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        rapid.close();
    }
}

async function assertLargeNodeBlockKeepsSchemaAfterEdit() {
    const { document, editor } = await openFixture('large-node-edit.key');
    const original = document.getText();
    assert.ok(document.lineCount > 100_000);
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const internals = extension.exports._internals;
    const endLine = document.lineCount - 2;
    internals.setFileIndexForTesting(document.uri.fsPath, {
        keywordBlocks: [
            { keyword: '*KEYWORD', startLine: 0, endLine: 0 },
            { keyword: '*NODE', startLine: 1, endLine: endLine - 1 },
            { keyword: '*END', startLine: endLine, endLine },
        ],
    });

    try {
        const editLine = 6002;
        const oldEditLine = document.lineAt(editLine).text;
        await editor.edit(builder => builder.replace(
            new vscode.Range(editLine, 7, editLine, 8),
            oldEditLine.slice(7, 8) === '1' ? '2' : '1',
        ));
        await new Promise(resolve => setTimeout(resolve, 100));

        const targetLine = 90_000;
        const targetText = document.lineAt(targetLine).text;
        editor.selection = new vscode.Selection(targetLine, 8, targetLine, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');

        assert.strictEqual(document.lineAt(targetLine).text, targetText);
        assert.ok(!document.lineAt(targetLine).text.includes('\t'));
        assert.strictEqual(editor.selection.start.line, targetLine);
        assert.strictEqual(editor.selection.start.character, 9);
        assert.strictEqual(editor.selection.end.character, 24);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    } finally {
        internals.setFileIndexForTesting(document.uri.fsPath, null);
    }
}

async function assertOverlappingSchemaTabAndFormatAreByteStable() {
    const { document, editor } = await openFixture('overlapping-schema.key');
    const original = document.getText();
    const originalLine = document.lineAt(3).text;

    editor.selection = new vscode.Selection(3, 0, 3, 0);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    assert.strictEqual(document.lineAt(3).text, originalLine);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await vscode.commands.executeCommand('extension.lsdynaShiftTab');
    assert.strictEqual(document.lineAt(3).text, originalLine);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    editor.selection = new vscode.Selection(3, 0, 3, originalLine.length);
    await vscode.commands.executeCommand('extension.lsdynaFormatSelection');
    assert.strictEqual(document.lineAt(3).text, originalLine);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertRendererTabKeepsSnippetPlaceholderNavigation() {
    const { document, editor } = await openFixture('snippet-tab.key');
    const original = document.getText();
    const position = new vscode.Position(2, 0);
    editor.selection = new vscode.Selection(position, position);
    const inserted = await editor.insertSnippet(
        new vscode.SnippetString('${1:11111111}${2:22222222}'),
        editor.selection,
    );
    assert.strictEqual(inserted, true);
    assert.strictEqual(document.lineAt(2).text, '1111111122222222');
    assert.strictEqual(editor.selection.start.character, 0);
    assert.strictEqual(editor.selection.end.character, 8);

    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9);
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, '1111111122222222');
            assert.strictEqual(editor.selection.start.character, 8);
            assert.strictEqual(editor.selection.end.character, 16);
        });

        await dispatchRendererKey(devTools, 'Escape', 'Escape', 27);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    } finally {
        devTools.close();
    }
}

async function assertRendererMultiLineSelectionUsesNativeTab() {
    const { document, editor } = await openFixture('renderer-multi.key');
    const original = document.getText();
    const firstLine = document.lineAt(2).text;
    const secondLine = document.lineAt(3).text;
    editor.options = { ...editor.options, insertSpaces: true, tabSize: 4 };
    editor.selection = new vscode.Selection(2, 0, 3, 12);

    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await new Promise(resolve => setTimeout(resolve, 100));
        await dispatchRendererKey(devTools, 'Tab', 'Tab', 9);
        await waitForAssertion(() => {
            // Both source rows begin at visual column 7, so native indentation
            // advances them by one space to the next configured tab stop.
            assert.strictEqual(document.lineAt(2).text, ` ${firstLine}`);
            assert.strictEqual(document.lineAt(3).text, ` ${secondLine}`);
            assert.strictEqual(document.isDirty, true);
        });

        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    } finally {
        devTools.close();
    }
}

async function assertEmptyCellBackspaceMovesWithoutWriting() {
    const { document, editor } = await openFixture('fixed-empty-field.key');
    const original = document.getText();

    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    assert.strictEqual(editor.selection.start.character, 9);
    assert.strictEqual(editor.selection.end.character, 24);

    await vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft');

    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(editor.selection.start.character, 0);
    assert.strictEqual(editor.selection.end.character, 8);
}

async function assertSecondDeleteRemovesNowEmptyCardRow() {
    for (const command of [
        'extension.lsdynaCellDeleteRight',
        'extension.lsdynaCellDeleteLeft',
    ]) {
        const { document, editor } = await openFixture('empty-row.key');
        const original = document.getText();
        editor.selection = new vscode.Selection(2, 0, 2, 8);

        await vscode.commands.executeCommand(command);
        const emptyRowText = document.getText();
        assert.strictEqual(document.lineCount, 5, command);
        assert.strictEqual(document.lineAt(2).text, '', command);

        await vscode.commands.executeCommand(command);
        assert.strictEqual(document.lineCount, 4, command);
        assert.notStrictEqual(document.getText(), emptyRowText, command);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), emptyRowText, command);
        assert.strictEqual(document.lineAt(2).text, '', command);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original, command);
        assert.strictEqual(document.isDirty, false, command);
    }
}

async function assertCommaDeleteUsesNativeUndoableEditing() {
    const { document, editor } = await openFixture('comma.key');
    const original = document.getText();

    for (const [command, caret] of [
        ['extension.lsdynaCellDeleteLeft', 3],
        ['extension.lsdynaCellDeleteRight', 2],
    ]) {
        editor.selection = new vscode.Selection(2, caret, 2, caret);
        await vscode.commands.executeCommand(command);
        assert.notStrictEqual(document.getText(), original, command);
        assert.ok(document.lineAt(2).text.includes(','), command);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original, command);
        assert.strictEqual(document.isDirty, false, command);
    }
}

async function assertEnterIsAtomicAndUndoable() {
    for (const [name, expectedEol] of [
        ['enter-lf.key', vscode.EndOfLine.LF],
        ['enter-crlf.key', vscode.EndOfLine.CRLF],
    ]) {
        const { document, editor } = await openFixture(name);
        const original = document.getText();
        const observedChanges = [];
        const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
            if (event.document === document) {
                observedChanges.push(event.contentChanges.map(change => change.text));
            }
        });
        assert.strictEqual(document.eol, expectedEol, name);
        editor.selection = new vscode.Selection(2, 8, 2, 8);

        try {
            await vscode.commands.executeCommand('type', { text: '\n' });
            await waitForAssertion(() => {
                assert.strictEqual(document.lineAt(3).text, '', name);
            });
        } finally {
            changeSubscription.dispose();
        }
        assert.ok(
            observedChanges.some(changes =>
                changes.some(text => /^\r?\n[ \t]+$/.test(text))),
            `${name}: VS Code did not emit an auto-indented line break`,
        );
        assert.strictEqual(document.eol, expectedEol, name);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original, name);
        assert.strictEqual(document.isDirty, false, name);

        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('type', { text: '\n' });
        await vscode.commands.executeCommand('type', { text: 'X' });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(3).text, 'X', name);
        });

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.lineAt(3).text, '', `${name}: first rapid undo`);
        assert.notStrictEqual(document.getText(), original, `${name}: first rapid undo`);

        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original, `${name}: second rapid undo`);
        assert.strictEqual(document.isDirty, false, name);
    }

    const { document, editor } = await openFixture('enter-multi.key');
    const original = document.getText();
    const observedChanges = [];
    const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
        if (event.document === document) {
            observedChanges.push(event.contentChanges.map(change => change.text));
        }
    });
    editor.selections = [
        new vscode.Selection(2, 8, 2, 8),
        new vscode.Selection(3, 8, 3, 8),
    ];

    try {
        await vscode.commands.executeCommand('type', { text: '\n' });
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(3).text, '');
            assert.strictEqual(document.lineAt(5).text, '');
        });
    } finally {
        changeSubscription.dispose();
    }
    assert.ok(
        observedChanges.some(changes =>
            changes.length === 2 &&
            changes.every(text => /^\r?\n[ \t]+$/.test(text))),
        'multi-cursor Enter did not emit one complete auto-indented change batch',
    );
    assert.strictEqual(editor.selections.length, 2);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

module.exports = {
    assertCellDeleteCannotModifyReadonlyDeck,
    assertCellDeleteAndEnterUseCurrentExternalVersion,
    assertTypeAfterExternalReloadCannotCollapseColumns,
    assertCellDeleteAndBackspaceAreLocalAndUndoable,
    assertAdjacentFieldMergeIsChosenAndUndoable,
    assertRendererInlineChoiceCancelKeysPreserveSource,
    assertRendererCompletionBackspaceKeepsFixedColumns,
    assertEmptyFieldTypingAlignsWithoutTab,
    assertLargeNodeBlockKeepsSchemaAfterEdit,
    assertOverlappingSchemaTabAndFormatAreByteStable,
    assertRendererTabKeepsSnippetPlaceholderNavigation,
    assertRendererMultiLineSelectionUsesNativeTab,
    assertEmptyCellBackspaceMovesWithoutWriting,
    assertSecondDeleteRemovesNowEmptyCardRow,
    assertCommaDeleteUsesNativeUndoableEditing,
    assertEnterIsAtomicAndUndoable,
};
