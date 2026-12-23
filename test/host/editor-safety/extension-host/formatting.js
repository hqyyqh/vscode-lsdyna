'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
    workspaceRoot,
    workspaceSnapshot,
    openFixture,
    selectionShape,
    writeClipboardText,
    waitForAssertion,
    runInlineEditChoice,
} = require('./fixtures');

async function assertCellTypeIsLocalAndUndoable() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;
    editor.selection = new vscode.Selection(2, 8, 2, 8);

    await vscode.commands.executeCommand('extension.lsdynaTab');
    assert.strictEqual(editor.selection.start.character, 9);
    assert.strictEqual(editor.selection.end.character, 24);

    await vscode.commands.executeCommand('type', { text: '9.5' });
    const changedLine = document.lineAt(2).text;
    assert.strictEqual(changedLine.slice(0, 8), originalLine.slice(0, 8));
    assert.strictEqual(changedLine.slice(8, 24).trim(), '9.5');
    assert.strictEqual(changedLine.slice(24), originalLine.slice(24));

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertCommaTabRequiresExplicitConversionAndUndo() {
    const { document, editor } = await openFixture('comma.key');
    const original = document.getText();
    editor.selection = new vscode.Selection(2, 0, 2, 0);

    // The neutral, preselected choice must be a true no-op.  A comma-delimited
    // LS-DYNA row is already a valid free-format representation, so merely
    // opening and accepting the Tab menu must not silently convert it.
    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaTab'),
        'Keep source unchanged',
        ['acceptSelectedSuggestion'],
    );
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    // Conversion is still available, but only after explicitly navigating to
    // the non-default value-order candidate and accepting it with Enter.
    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaTab'),
        'Interpret by value order',
        ['selectNextSuggestion', 'acceptSelectedSuggestion'],
    );
    const converted = document.lineAt(2).text;
    assert.ok(!converted.includes(','));
    assert.strictEqual(converted.slice(0, 8).trim(), '1');
    assert.strictEqual(converted.slice(8, 24).trim(), '2.0');
    assert.strictEqual(converted.slice(24, 40).trim(), '-3.0');
    assert.strictEqual(converted.slice(40, 56).trim(), '4.0');

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertOverWidthTypeIsRejectedAtomically() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    editor.selection = new vscode.Selection(2, 8, 2, 8);

    await vscode.commands.executeCommand('extension.lsdynaTab');
    await vscode.commands.executeCommand('type', { text: '12345678901234567' });

    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);
}

async function assertFormatOnSaveScopeAndUndo() {
    const configuration = vscode.workspace.getConfiguration('editor');
    const otherFilesBefore = workspaceSnapshot();
    await configuration.update(
        'formatOnSave',
        true,
        vscode.ConfigurationTarget.Global,
    );

    try {
        for (const mode of ['file', 'modifications', 'modificationsIfAvailable']) {
            await configuration.update(
                'formatOnSaveMode',
                mode,
                vscode.ConfigurationTarget.Global,
            );
            const { document, editor } = await openFixture('format-on-save.key');
            const cleanText = document.getText();
            const cleanBytes = fs.readFileSync(document.uri.fsPath);
            assert.strictEqual(await document.save(), true);
            assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), cleanBytes);

            await editor.edit(editBuilder => {
                editBuilder.insert(new vscode.Position(1, 0), `$ engineer edit ${mode}\n`);
            });
            const beforeSaveText = document.getText();
            assert.strictEqual(document.isDirty, true);

            assert.strictEqual(await document.save(), true);
            assert.strictEqual(document.isDirty, false);
            assert.strictEqual(document.getText(), beforeSaveText, mode);
            assert.strictEqual(fs.readFileSync(document.uri.fsPath, 'utf8'), beforeSaveText, mode);

            const otherFilesAfter = workspaceSnapshot();
            for (const [name, fingerprint] of Object.entries(otherFilesBefore)) {
                if (name === 'format-on-save.key') continue;
                assert.deepStrictEqual(otherFilesAfter[name], fingerprint);
            }

            await vscode.commands.executeCommand('undo');
            assert.strictEqual(document.getText(), cleanText);
            assert.strictEqual(document.isDirty, true);
            assert.strictEqual(await document.save(), true);
            assert.strictEqual(document.isDirty, false);
        }
    } finally {
        await configuration.update(
            'formatOnSaveMode',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await configuration.update(
            'formatOnSave',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertStandardFormattingEntrypointsAreUnclaimed() {
    const configuration = vscode.workspace.getConfiguration('editor');
    const { document, editor } = await openFixture('format-selection.key');
    const original = document.getText();
    const options = { tabSize: 4, insertSpaces: true };
    const range = new vscode.Range(
        new vscode.Position(2, 0),
        document.lineAt(2).range.end,
    );

    const documentEdits = await vscode.commands.executeCommand(
        'vscode.executeFormatDocumentProvider',
        document.uri,
        options,
    );
    const rangeEdits = await vscode.commands.executeCommand(
        'vscode.executeFormatRangeProvider',
        document.uri,
        range,
        options,
    );
    assert.ok(!documentEdits || documentEdits.length === 0);
    assert.ok(!rangeEdits || rangeEdits.length === 0);
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    const originalClipboardText = await vscode.env.clipboard.readText();
    await configuration.update(
        'formatOnPaste',
        true,
        vscode.ConfigurationTarget.Global,
    );
    try {
        const pasted = '1,2.0,-3.0,4.0';
        editor.selection = new vscode.Selection(range.start, range.end);
        await writeClipboardText(pasted);
        await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(2).text, pasted);
            assert.strictEqual(document.isDirty, true);
        });
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
    } finally {
        try {
            await configuration.update(
                'formatOnPaste',
                undefined,
                vscode.ConfigurationTarget.Global,
            );
        } finally { await writeClipboardText(originalClipboardText); }
    }
}

async function assertSaveAllDoesNotFormatInactiveDocuments() {
    const configuration = vscode.workspace.getConfiguration('editor');
    await configuration.update('formatOnSave', true, vscode.ConfigurationTarget.Global);
    try {
        const first = await openFixture('format-on-save.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const firstClean = first.document.getText();
        await first.editor.edit(builder => {
            builder.insert(new vscode.Position(1, 0), '$ inactive save-all edit\n');
        });
        const firstBeforeSave = first.document.getText();

        const second = await openFixture('autosave.key', {
            viewColumn: vscode.ViewColumn.Two,
        });
        const secondClean = second.document.getText();
        await second.editor.edit(builder => {
            builder.insert(new vscode.Position(1, 0), '$ active save-all edit\n');
        });
        const secondBeforeSave = second.document.getText();

        await vscode.commands.executeCommand('workbench.action.files.saveAll');
        assert.strictEqual(first.document.getText(), firstBeforeSave);
        assert.strictEqual(second.document.getText(), secondBeforeSave);
        assert.strictEqual(first.document.isDirty, false);
        assert.strictEqual(second.document.isDirty, false);

        await vscode.window.showTextDocument(first.document, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(first.document.getText(), firstClean);
        assert.strictEqual(await first.document.save(), true);

        await vscode.window.showTextDocument(second.document, {
            viewColumn: vscode.ViewColumn.Two,
            preview: false,
            preserveFocus: false,
        });
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(second.document.getText(), secondClean);
        assert.strictEqual(await second.document.save(), true);
    } finally {
        await configuration.update(
            'formatOnSave',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertExplicitFormattingIsScopedAndUndoable() {
    const {
        document: otherDocument,
    } = await openFixture('format-selection-other-condition.key');
    const otherOriginal = otherDocument.getText();
    const { document, editor } = await openFixture('format-selection.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);

    editor.selection = new vscode.Selection(
        new vscode.Position(2, 0),
        new vscode.Position(4, 0),
    );
    await vscode.commands.executeCommand('extension.lsdynaFormatSelection');

    assert.strictEqual(document.lineAt(2).text.slice(0, 8).trim(), '1');
    assert.strictEqual(document.lineAt(2).text.slice(8, 24).trim(), '2.0');
    assert.strictEqual(document.lineAt(4).text, 'p'.repeat(100));
    assert.strictEqual(document.lineAt(5).text, '*END');
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    editor.selection = new vscode.Selection(
        new vscode.Position(0, 0),
        document.lineAt(document.lineCount - 1).range.end,
    );
    await vscode.commands.executeCommand('extension.lsdynaFormatSelection');

    const nodeLine = document.lineAt(2).text;
    assert.strictEqual(nodeLine.slice(0, 8).trim(), '1');
    assert.strictEqual(nodeLine.slice(8, 24).trim(), '2.0');
    assert.strictEqual(nodeLine.slice(24, 40).trim(), '-3.0');
    assert.strictEqual(nodeLine.slice(40, 56).trim(), '4.0');
    assert.strictEqual(nodeLine.length, 56);
    assert.strictEqual(document.lineAt(4).text, `${'p'.repeat(78)} +`);
    assert.strictEqual(document.lineAt(5).text, 'p'.repeat(22));
    assert.strictEqual(document.lineAt(6).text, '*END');
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(document.isDirty, true);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertOverlappingFormatSelectionsAreAtomicAndUndoable() {
    // Keep VS Code from merging the fixture's selections while the command checks the file.
    const config = vscode.workspace.getConfiguration('editor');
    const key = 'multiCursorMergeOverlapping';
    const previous = config.inspect(key).globalValue;
    await config.update(key, false, vscode.ConfigurationTarget.Global);
    try {
        await checkOverlappingSelections();
    } finally {
        await config.update(key, previous, vscode.ConfigurationTarget.Global);
    }
}

async function checkOverlappingSelections() {
    const {
        document: otherDocument,
    } = await openFixture('format-selection-other-condition.key');
    const otherOriginal = otherDocument.getText();
    const { document, editor } = await openFixture('format-selection-overlap.key');
    const original = document.getText();
    const workspaceBefore = workspaceSnapshot();
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);

    const firstSelection = new vscode.Selection(
        new vscode.Position(0, 0),
        document.lineAt(4).range.end,
    );
    const overlappingSelection = new vscode.Selection(
        new vscode.Position(2, 0),
        document.lineAt(5).range.end,
    );
    editor.selections = [
        firstSelection,
        overlappingSelection,
        overlappingSelection,
    ];
    assert.strictEqual(editor.selections.length, 3);

    await vscode.commands.executeCommand('extension.lsdynaFormatSelection');

    const nodeLine = document.lineAt(2).text;
    assert.strictEqual(nodeLine.slice(0, 8).trim(), '1');
    assert.strictEqual(nodeLine.slice(8, 24).trim(), '2.0');
    assert.strictEqual(nodeLine.slice(24, 40).trim(), '-3.0');
    assert.strictEqual(nodeLine.slice(40, 56).trim(), '4.0');
    assert.strictEqual(nodeLine.length, 56);
    assert.strictEqual(document.lineAt(4).text, `${'p'.repeat(78)} +`);
    assert.strictEqual(document.lineAt(5).text, 'p'.repeat(22));
    assert.strictEqual(document.lineAt(6).text, '*END');
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(document.isDirty, true);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.strictEqual(otherDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(document.isDirty, false);
    assert.strictEqual(otherDocument.getText(), otherOriginal);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertOnBlurFormattingTracksOnlyTheActiveCondition() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const workspaceBefore = workspaceSnapshot();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');

    const {
        document: inactiveDocument,
        editor: inactiveEditor,
    } = await openFixture('on-blur-inactive-condition.key', {
        viewColumn: vscode.ViewColumn.Two,
    });
    const inactiveOriginal = inactiveDocument.getText();

    const {
        document: activeDocument,
        editor: activeEditor,
    } = await openFixture('on-blur-active-condition.key', {
        viewColumn: vscode.ViewColumn.One,
    });
    const activeOriginal = activeDocument.getText();
    activeEditor.selection = new vscode.Selection(2, 0, 2, 0);

    await configuration.update(
        'autoFormat',
        'onBlur',
        vscode.ConfigurationTarget.Global,
    );

    try {
        // A visible but inactive editor can emit its own selection event.
        // That event must not replace the active condition tracked for onBlur.
        inactiveEditor.selection = new vscode.Selection(2, 0, 2, 0);
        await new Promise(resolve => setTimeout(resolve, 50));

        const {
            document: nextDocument,
            editor: nextEditor,
        } = await openFixture('on-blur-next-condition.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const nextOriginal = nextDocument.getText();

        await waitForAssertion(() => {
            assert.notStrictEqual(activeDocument.getText(), activeOriginal);
            assert.strictEqual(activeDocument.isDirty, true);
        }, 3000);
        assert.strictEqual(activeDocument.lineAt(2).text.slice(0, 8).trim(), '1');
        assert.strictEqual(activeDocument.lineAt(2).text.slice(8, 24).trim(), '2');
        assert.strictEqual(activeDocument.lineAt(2).text.slice(24, 40).trim(), '3');
        assert.strictEqual(activeDocument.isDirty, true);
        assert.strictEqual(inactiveDocument.getText(), inactiveOriginal);
        assert.strictEqual(inactiveDocument.isDirty, false);
        assert.strictEqual(nextDocument.getText(), nextOriginal);
        assert.strictEqual(nextDocument.isDirty, false);
        assert.strictEqual(vscode.window.activeTextEditor, nextEditor);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        await vscode.window.showTextDocument(activeDocument, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(activeDocument.getText(), activeOriginal);
        assert.strictEqual(activeDocument.eol, vscode.EndOfLine.CRLF);
        assert.strictEqual(activeDocument.isDirty, false);
    } finally {
        await configuration.update(
            'autoFormat',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const {
        document: disabledDocument,
        editor: disabledEditor,
    } = await openFixture('on-blur-disabled.key');
    const disabledOriginal = disabledDocument.getText();
    disabledEditor.selection = new vscode.Selection(2, 0, 2, 0);
    await openFixture('on-blur-next-condition.key');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.strictEqual(disabledDocument.getText(), disabledOriginal);
    assert.strictEqual(disabledDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertOnBlurFormattingCannotModifyReadonlyDeck() {
    const lsdynaConfiguration = vscode.workspace.getConfiguration('lsdyna');
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'readonlyInclude',
        { '**/on-blur-readonly.key': true },
        vscode.ConfigurationTarget.Global,
    );
    await lsdynaConfiguration.update(
        'autoFormat',
        'onBlur',
        vscode.ConfigurationTarget.Global,
    );

    try {
        const { document, editor } = await openFixture('on-blur-readonly.key');
        const original = document.getText();
        const workspaceBefore = workspaceSnapshot();
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await openFixture('on-blur-next-condition.key');
        await new Promise(resolve => setTimeout(resolve, 150));

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    } finally {
        await lsdynaConfiguration.update(
            'autoFormat',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await filesConfiguration.update(
            'readonlyInclude',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertOnBlurFormattingCannotModifyOsReadonlyDeck(readonlyFromPermissions = false) {
    if (process.platform !== 'win32') return;

    const lsdynaConfiguration = vscode.workspace.getConfiguration('lsdyna');
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    const fixturePath = path.join(workspaceRoot, 'on-blur-os-readonly.key');
    const originalBytes = fs.readFileSync(fixturePath);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    childProcess.execFileSync('attrib.exe', ['+R', fixturePath]);
    let failure;
    try {
        await filesConfiguration.update(
            'readonlyFromPermissions',
            readonlyFromPermissions,
            vscode.ConfigurationTarget.Global,
        );
        await lsdynaConfiguration.update(
            'autoFormat',
            'onBlur',
            vscode.ConfigurationTarget.Global,
        );

        assert.throws(
            () => {
                const descriptor = fs.openSync(fixturePath, 'r+');
                fs.closeSync(descriptor);
            },
            error => error && (error.code === 'EPERM' || error.code === 'EACCES'),
            'The Windows read-only attribute must reject a real writable file handle',
        );
        const { document, editor } = await openFixture('on-blur-os-readonly.key');
        const original = document.getText();
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await openFixture('on-blur-next-condition.key');
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(fs.readFileSync(fixturePath), originalBytes);
    } catch (error) {
        failure = error;
        throw error;
    } finally {
        const cleanup = await Promise.allSettled([
            Promise.resolve().then(() => lsdynaConfiguration.update('autoFormat', undefined, vscode.ConfigurationTarget.Global)),
            Promise.resolve().then(() => filesConfiguration.update('readonlyFromPermissions', undefined, vscode.ConfigurationTarget.Global)),
            Promise.resolve().then(() => childProcess.execFileSync('attrib.exe', ['-R', fixturePath])),
        ]);
        const errors = cleanup.filter(item => item.status === 'rejected').map(item => item.reason);
        if (errors.length) {
            if (!failure) throw new AggregateError(errors, 'Could not restore read-only test state');
            console.error('Read-only test cleanup failed:', ...errors);
        }
    }
}

async function assertOnBlurFormattingUsesCurrentExternalVersion() {
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();
    const fixturePath = path.join(workspaceRoot, 'on-blur-external-change.key');
    const originalBytes = fs.readFileSync(fixturePath);
    const externalText = '*KEYWORD\r\n*NODE\r\n21 22 23\r\n*END\r\n';
    const externalBytes = Buffer.from(externalText, 'utf8');
    let restored = false;

    await configuration.update(
        'autoFormat',
        'onBlur',
        vscode.ConfigurationTarget.Global,
    );
    try {
        const { document, editor } = await openFixture('on-blur-external-change.key');
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        const observedEvents = [];
        const selectionSubscription = vscode.window.onDidChangeTextEditorSelection(event => {
            if (event.textEditor.document !== document) return;
            observedEvents.push({
                type: 'selection',
                kind: event.kind,
                version: document.version,
                selections: event.selections.map(selection => selectionShape(selection)),
            });
        });
        const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
            if (event.document !== document) return;
            observedEvents.push({
                type: 'content',
                version: document.version,
                changes: event.contentChanges.map(change => ({
                    range: [
                        change.range.start.line,
                        change.range.start.character,
                        change.range.end.line,
                        change.range.end.character,
                    ],
                    text: change.text,
                })),
            });
        });

        try {
            fs.writeFileSync(fixturePath, externalBytes);
            await waitForAssertion(() => {
                assert.strictEqual(
                    document.getText(),
                    externalText,
                    `external reload events: ${JSON.stringify(observedEvents)}`,
                );
                assert.strictEqual(
                    document.isDirty,
                    false,
                    `external reload events: ${JSON.stringify(observedEvents)}`,
                );
            }, 3000);
        } finally {
            selectionSubscription.dispose();
            changeSubscription.dispose();
        }

        // A subsequent explicit engineer selection re-arms onBlur against the
        // externally reloaded document version.
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await new Promise(resolve => setTimeout(resolve, 50));
        const afterExternalWrite = workspaceSnapshot();

        await openFixture('on-blur-next-condition.key');
        await waitForAssertion(() => {
            assert.notStrictEqual(document.getText(), externalText);
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.lineAt(2).text.slice(0, 8).trim(), '21');
        assert.strictEqual(document.lineAt(2).text.slice(8, 24).trim(), '22');
        assert.strictEqual(document.lineAt(2).text.slice(24, 40).trim(), '23');
        assert.strictEqual(document.isDirty, true);
        assert.deepStrictEqual(workspaceSnapshot(), afterExternalWrite);

        await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), externalText);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(fs.readFileSync(fixturePath), externalBytes);
    } finally {
        await configuration.update(
            'autoFormat',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        fs.writeFileSync(fixturePath, originalBytes);
        restored = true;
    }

    assert.strictEqual(restored, true);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function assertRapidCloseDuringOnBlurCheckIsNonMutating() {
    const lsdynaConfiguration = vscode.workspace.getConfiguration('lsdyna');
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    const fixturePath = path.join(workspaceRoot, 'on-blur-rapid-close.key');
    const originalBytes = fs.readFileSync(fixturePath);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'readonlyFromPermissions',
        true,
        vscode.ConfigurationTarget.Global,
    );
    await lsdynaConfiguration.update(
        'autoFormat',
        'onBlur',
        vscode.ConfigurationTarget.Global,
    );
    try {
        for (let iteration = 0; iteration < 12; iteration++) {
            const { document, editor } = await openFixture('on-blur-rapid-close.key');
            const original = document.getText();
            editor.selection = new vscode.Selection(2, 0, 2, 0);
            await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
            await waitForAssertion(() => {
                assert.ok(
                    !vscode.window.visibleTextEditors.some(
                        visible => visible.document === document,
                    ),
                );
            }, 3000);
            assert.strictEqual(document.isDirty, false);
            if (!document.isClosed) {
                assert.strictEqual(document.getText(), original);
            }
            assert.deepStrictEqual(fs.readFileSync(fixturePath), originalBytes);
        }
    } finally {
        await lsdynaConfiguration.update(
            'autoFormat',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await filesConfiguration.update(
            'readonlyFromPermissions',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

async function assertAutoSaveFormatIsLocalAndUndoable() {
    const filesConfiguration = vscode.workspace.getConfiguration('files');
    const editorConfiguration = vscode.workspace.getConfiguration('editor');
    const workspaceBefore = workspaceSnapshot();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await filesConfiguration.update(
        'autoSave',
        'afterDelay',
        vscode.ConfigurationTarget.Global,
    );
    await filesConfiguration.update(
        'autoSaveDelay',
        100,
        vscode.ConfigurationTarget.Global,
    );
    await editorConfiguration.update(
        'formatOnSave',
        true,
        vscode.ConfigurationTarget.Global,
    );

    try {
        const {
            document: otherDocument,
        } = await openFixture('autosave-other-condition.key', {
            viewColumn: vscode.ViewColumn.Two,
        });
        const otherOriginal = otherDocument.getText();
        const {
            document,
            editor,
        } = await openFixture('autosave.key', {
            viewColumn: vscode.ViewColumn.One,
        });
        const originalText = document.getText();
        const originalEol = document.eol;
        await editor.edit(editBuilder => {
            editBuilder.insert(new vscode.Position(1, 0), '$ engineer autosave\r\n');
        });
        const beforeFormatText = document.getText();
        assert.strictEqual(document.isDirty, true);

        await vscode.window.showTextDocument(otherDocument, {
            viewColumn: vscode.ViewColumn.Two,
            preview: false,
            preserveFocus: false,
        });
        await waitForAssertion(() => {
            assert.strictEqual(document.isDirty, false);
            assert.strictEqual(document.getText(), beforeFormatText);
        }, 5000);

        assert.strictEqual(document.eol, originalEol);
        assert.strictEqual(fs.readFileSync(document.uri.fsPath, 'utf8'), beforeFormatText);
        assert.strictEqual(otherDocument.getText(), otherOriginal);
        assert.strictEqual(otherDocument.isDirty, false);
        const workspaceAfter = workspaceSnapshot();
        for (const [name, fingerprint] of Object.entries(workspaceBefore)) {
            if (name === 'autosave.key') continue;
            assert.deepStrictEqual(workspaceAfter[name], fingerprint, name);
        }

        // Undo must not schedule a delayed save that outlives this scenario.
        await filesConfiguration.update('autoSave', 'off', vscode.ConfigurationTarget.Global);
        await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preview: false,
            preserveFocus: false,
        });
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), originalText);
        assert.strictEqual(document.isDirty, true);
        assert.strictEqual(document.eol, originalEol);
        await vscode.commands.executeCommand('workbench.action.files.revert');
        assert.strictEqual(document.isDirty, false);
        assert.strictEqual(document.getText(), beforeFormatText);
        assert.strictEqual(fs.readFileSync(document.uri.fsPath, 'utf8'), beforeFormatText);
    } finally {
        await editorConfiguration.update(
            'formatOnSave',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await filesConfiguration.update(
            'autoSaveDelay',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
        await filesConfiguration.update(
            'autoSave',
            undefined,
            vscode.ConfigurationTarget.Global,
        );
    }
}

module.exports = {
    assertCellTypeIsLocalAndUndoable,
    assertCommaTabRequiresExplicitConversionAndUndo,
    assertOverWidthTypeIsRejectedAtomically,
    assertFormatOnSaveScopeAndUndo,
    assertStandardFormattingEntrypointsAreUnclaimed,
    assertSaveAllDoesNotFormatInactiveDocuments,
    assertExplicitFormattingIsScopedAndUndoable,
    assertOverlappingFormatSelectionsAreAtomicAndUndoable,
    assertOnBlurFormattingTracksOnlyTheActiveCondition,
    assertOnBlurFormattingCannotModifyReadonlyDeck,
    assertOnBlurFormattingCannotModifyOsReadonlyDeck,
    assertOnBlurFormattingUsesCurrentExternalVersion,
    assertRapidCloseDuringOnBlurCheckIsNonMutating,
    assertAutoSaveFormatIsLocalAndUndoable,
};
