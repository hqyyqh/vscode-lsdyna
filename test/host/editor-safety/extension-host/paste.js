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
    settleCardCellPostEdit,
    writeClipboardText,
    waitForAssertion,
    runInlineEditChoice,
    keywordManagerProductApi,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
} = require('./renderer');

async function assertOfficialFormatCorpusFailsClosedInRealHost() {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const workspaceBefore = workspaceSnapshot();

    for (const name of [
        'long-keyword-lf.key',
        'long-per-keyword-lf.key',
        'i10-per-keyword-lf.key',
    ]) {
        const { document, editor } = await openFixture(
            path.join('official-corpus', name),
        );
        const original = document.getText();
        const originalDataLine = document.lineAt(2).text;
        editor.selection = new vscode.Selection(2, 0, 2, 0);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        assert.ok(
            document.lineAt(2).text.endsWith(originalDataLine),
            `${name} must not be token-reflowed or truncated`,
        );
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original, name);
        assert.strictEqual(document.isDirty, false, name);
    }

    const {
        document: mixedDocument,
        editor: mixedEditor,
    } = await openFixture(path.join('official-corpus', 'mixed-card-formats-lf.key'));
    const mixedOriginal = mixedDocument.getText();
    mixedEditor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    assert.strictEqual(mixedDocument.getText(), mixedOriginal);
    assert.strictEqual(mixedDocument.isDirty, false);
    mixedEditor.selection = new vscode.Selection(3, 0, 3, 0);
    const untouchedNextCommaLine = mixedDocument.lineAt(4).text;
    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaTab'),
        'Keep source unchanged',
        ['acceptSelectedSuggestion'],
    );
    assert.strictEqual(mixedDocument.getText(), mixedOriginal);
    assert.strictEqual(mixedDocument.isDirty, false);

    await runInlineEditChoice(
        () => vscode.commands.executeCommand('extension.lsdynaTab'),
        'Interpret by value order',
        ['selectNextSuggestion', 'acceptSelectedSuggestion'],
    );
    // Accepting a suggestion does not await its extension-side edit command.
    await waitForAssertion(() => assert.ok(!mixedDocument.lineAt(3).text.includes(',')));
    const convertedCommaLine = mixedDocument.lineAt(3).text;
    assert.ok(!convertedCommaLine.includes(','));
    assert.deepStrictEqual(
        convertedCommaLine.trim().split(/\s+/),
        ['0.0', '0.0'],
    );
    assert.strictEqual(mixedDocument.lineAt(4).text, untouchedNextCommaLine);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(mixedDocument.getText(), mixedOriginal);
    assert.strictEqual(mixedDocument.isDirty, false);

    const {
        document: tailDocument,
        editor: tailEditor,
    } = await openFixture(
        path.join('official-corpus', 'column-80-tail-no-final-newline.key'),
    );
    const tailOriginal = tailDocument.getText();
    tailEditor.selection = new vscode.Selection(2, 0, 2, 0);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    assert.ok(tailDocument.lineAt(2).text.includes('IGNORED_AFTER_COLUMN_80'));
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(tailDocument.getText(), tailOriginal);
    assert.strictEqual(tailDocument.getText().endsWith('\n'), false);
    assert.strictEqual(tailDocument.isDirty, false);

    for (const length of [236, 237]) {
        const relative = path.join(
            'official-corpus',
            'include-boundaries',
            `include-${length}-lf.key`,
        );
        const { document, editor } = await openFixture(relative);
        const original = document.getText();
        editor.selection = new vscode.Selection(
            new vscode.Position(0, 0),
            document.lineAt(document.lineCount - 1).range.end,
        );
        await vscode.commands.executeCommand('extension.lsdynaFormatSelection');
        assert.strictEqual(document.getText(), original, relative);
        assert.strictEqual(document.isDirty, false, relative);
    }

    const bomPath = path.join('official-corpus', 'utf8-bom-crlf.key');
    const bomAbsolutePath = path.join(workspaceRoot, bomPath);
    const bomBefore = fs.readFileSync(bomAbsolutePath);
    const { document: bomDocument } = await openFixture(bomPath);
    assert.strictEqual(bomDocument.eol, vscode.EndOfLine.CRLF);
    assert.strictEqual(await bomDocument.save(), true);
    assert.deepStrictEqual(fs.readFileSync(bomAbsolutePath), bomBefore);

    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
}

async function prepareOwnEditorFocus(devTools, document, editor) {
    const productApi = keywordManagerProductApi();
    const version = document.version, text = document.getText(), dirty = document.isDirty;
    const beforeWindowFocused = productApi.window.state.focused;
    if (!beforeWindowFocused) await devTools.call('Page.bringToFront');
    await waitForAssertion(() => {
        assert.strictEqual(productApi.window.state.focused, true, 'Own test window must be focused');
        assert.strictEqual(vscode.window.state.focused, true, 'Driver window focus must agree');
    });
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await waitForRendererEditorFocus(devTools);
    const response = await devTools.call('Runtime.evaluate', {
        expression: `(() => {
            const active = document.activeElement;
            return {documentHasFocus:document.hasFocus(),textFocused:!!active&&((active.tagName==='TEXTAREA'&&String(active.className).includes('inputarea'))||String(active.className).includes('native-edit-context')),activeTagName:active?.tagName,activeClassName:String(active?.className||'')};
        })()`, returnByValue: true,
    });
    assert.ok(!response.exceptionDetails, 'Own renderer focus query must succeed');
    assert.strictEqual(response.result?.value?.documentHasFocus, true, 'Own renderer document must have focus');
    assert.strictEqual(response.result?.value?.textFocused, true, 'Own renderer text input must have focus');
    assert.strictEqual(productApi.window.state.focused, true);
    assert.strictEqual(vscode.window.state.focused, true);
    assert.strictEqual(productApi.window.activeTextEditor, editor);
    assert.strictEqual(vscode.window.activeTextEditor, editor);
    assert.strictEqual(editor.document, document);
    assert.strictEqual(document.isClosed, false);
    assert.strictEqual(document.version, version);
    assert.strictEqual(document.getText(), text);
    assert.strictEqual(document.isDirty, dirty);
}

async function runPasteIntoSelectedCellAssertions() {
    const { document, editor } = await openFixture('fixed.key');
    const original = document.getText();
    const originalLine = document.lineAt(2).text;
    const nativeInputDevTools = await connectWorkbenchDevTools();
    try {
    for (const command of [
        'editor.action.clipboardPasteAction',
        'editor.action.pasteAsText',
    ]) {
        for (let iteration = 0; iteration < 12; iteration++) {
            await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
            const tabSettleMs = [0, 1, 5, 10, 19, 20, 21, 50, 100][iteration % 9];
            const guard = vscode.extensions
                .getExtension('hqyyqh.dynasense')
                ?.exports?._internals
                ?.ensureCardCellEditGuard?.();
            const observedChanges = [];
            const observedSelections = [];
            let navAtDocumentChange = null;
            const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
                if (event.document !== document) return;
                navAtDocumentChange = guard?.getNav?.() || null;
                observedChanges.push({
                    version: document.version,
                    changes: event.contentChanges.map(change => ({
                        range: `${change.range.start.line}:${change.range.start.character}` +
                            `-${change.range.end.line}:${change.range.end.character}`,
                        rangeLength: change.rangeLength,
                        text: change.text,
                    })),
                });
            });
            const selectionSubscription = vscode.window.onDidChangeTextEditorSelection(event => {
                if (event.textEditor !== editor) return;
                observedSelections.push({
                    kind: event.kind,
                    eventSelections: event.selections.map(selectionShape),
                    editorSelection: selectionShape(editor.selection),
                    nav: guard?.getNav?.() || null,
                });
            });
            editor.selection = new vscode.Selection(2, 8, 2, 8);
            await vscode.commands.executeCommand('extension.lsdynaTab');
            const versionAfterTab = document.version;
            const navAfterTab = guard?.getNav?.() || null;
            const selectionAfterTab = selectionShape(editor.selection);
            if (tabSettleMs > 0) {
                await new Promise(resolve => setTimeout(resolve, tabSettleMs));
            }
            const versionAfterTabSettle = document.version;
            const navAfterTabSettle = guard?.getNav?.() || null;
            const selectionAfterTabSettle = selectionShape(editor.selection);
            await writeClipboardText('9.5');
            const navBeforePaste = guard?.getNav?.() || null;
            try {
                await vscode.commands.executeCommand(command);
                await settleCardCellPostEdit(document);
                await waitForAssertion(() => {
                    const changedLine = document.lineAt(2).text;
                    assert.strictEqual(changedLine.slice(0, 8), originalLine.slice(0, 8), command);
                    assert.strictEqual(changedLine.slice(8, 24).trim(), '9.5', command);
                    assert.strictEqual(changedLine.slice(24), originalLine.slice(24), command);
                });
            } catch (error) {
                throw new Error(
                    `Paste stress ${command} iteration ${iteration + 1}/12 failed` +
                    `\ntabSettleMs=${tabSettleMs}` +
                    `\ndocument.version=${document.version}` +
                    `\nselection=${editor.selection.start.line}:${editor.selection.start.character}` +
                    `-${editor.selection.end.line}:${editor.selection.end.character}` +
                    `\nclipboard=${JSON.stringify(await vscode.env.clipboard.readText())}` +
                    `\nversionAfterTab=${versionAfterTab}` +
                    `\nversionAfterTabSettle=${versionAfterTabSettle}` +
                    `\nnavAfterTab=${JSON.stringify(navAfterTab)}` +
                    `\nnavAfterTabSettle=${JSON.stringify(navAfterTabSettle)}` +
                    `\nselectionAfterTab=${JSON.stringify(selectionAfterTab)}` +
                    `\nselectionAfterTabSettle=${JSON.stringify(selectionAfterTabSettle)}` +
                    `\nnavBeforePaste=${JSON.stringify(navBeforePaste)}` +
                    `\nnavAtDocumentChange=${JSON.stringify(navAtDocumentChange)}` +
                    `\nnavAfterFailure=${JSON.stringify(guard?.getNav?.() || null)}` +
                    `\nline=${JSON.stringify(document.lineAt(2).text)}` +
                    `\ncontentChanges=${JSON.stringify(observedChanges)}` +
                    `\nselectionChanges=${JSON.stringify(observedSelections)}`,
                    { cause: error },
                );
            } finally {
                changeSubscription.dispose();
                selectionSubscription.dispose();
            }

            await vscode.commands.executeCommand('undo');
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        }
    }

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await writeClipboardText('9.5');
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await vscode.commands.executeCommand('type', { text: 'X' });
    await waitForAssertion(() => {
        const changedLine = document.lineAt(2).text;
        assert.strictEqual(changedLine.slice(0, 8), originalLine.slice(0, 8));
        assert.strictEqual(changedLine.slice(8, 24).trim(), '9.5X');
        assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
    });
    await vscode.commands.executeCommand('undo');
    await waitForAssertion(() => {
        const pastedLine = document.lineAt(2).text;
        assert.strictEqual(pastedLine.slice(8, 24).trim(), '9.5');
        assert.strictEqual(pastedLine.slice(24), originalLine.slice(24));
    });
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await writeClipboardText('9.5');
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await waitForAssertion(() => {
        const changedLine = document.lineAt(2).text;
        assert.strictEqual(changedLine.slice(8, 24).trim(), '9.5');
        assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
        assert.ok(editor.selection.start.character >= 24);
    });
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await writeClipboardText('9.5');
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await vscode.commands.executeCommand('extension.lsdynaCellDeleteLeft');
    await waitForAssertion(() => {
        const changedLine = document.lineAt(2).text;
        assert.strictEqual(changedLine.slice(8, 24).trim(), '9.');
        assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
    });
    await vscode.commands.executeCommand('undo');
    await waitForAssertion(() => {
        const pastedLine = document.lineAt(2).text;
        assert.strictEqual(pastedLine.slice(8, 24).trim(), '9.5');
        assert.strictEqual(pastedLine.slice(24), originalLine.slice(24));
    });
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await writeClipboardText('12345678901234567');
    const beforeOverflowPasteVersion = document.version;
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    // Unchanged text only proves rollback after the native edit has reached this host.
    await waitForAssertion(() => assert.ok(document.version > beforeOverflowPasteVersion));
    await settleCardCellPostEdit(document);
    await waitForAssertion(() => {
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    });

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await vscode.commands.executeCommand('type', { text: '9' });
    const beforeApPaste = document.getText();
    await writeClipboardText('5');
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await settleCardCellPostEdit(document);
    await waitForAssertion(() => {
        const changedLine = document.lineAt(2).text;
        assert.strictEqual(changedLine.slice(8, 24).trim(), '95');
        assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
    });
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), beforeApPaste);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
    editor.selection = new vscode.Selection(2, 8, 2, 8);
    await vscode.commands.executeCommand('extension.lsdynaTab');
    await writeClipboardText('9\n5');
    const beforeMultilinePasteVersion = document.version;
    await vscode.commands.executeCommand('editor.action.clipboardPasteAction');
    await waitForAssertion(() => assert.ok(document.version > beforeMultilinePasteVersion));
    await settleCardCellPostEdit(document);
    await waitForAssertion(() => {
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    });

    for (let iteration = 0; iteration < 40; iteration++) {
        await prepareOwnEditorFocus(nativeInputDevTools, document, editor);
        const selectionSettleMs = [0, 1, 5, 10, 19, 20, 21, 50, 100][iteration % 9];
        editor.selection = new vscode.Selection(2, 8, 2, 8);
        await vscode.commands.executeCommand('extension.lsdynaTab');
        const guard = vscode.extensions
            .getExtension('hqyyqh.dynasense')
            ?.exports?._internals
            ?.ensureCardCellEditGuard?.();
        const navAfterTab = guard?.getNav?.() || null;
        await vscode.commands.executeCommand('type', { text: '1234' });
        const navAfterType = guard?.getNav?.() || null;
        const lineAfterType = document.lineAt(2).text;
        const selectionAfterType = selectionShape(editor.selection);
        const beforeCut = document.getText();
        const observedChanges = [];
        let navAtDocumentChange = null;
        const changeSubscription = vscode.workspace.onDidChangeTextDocument(event => {
            if (event.document !== document) return;
            navAtDocumentChange = guard?.getNav?.() || null;
            observedChanges.push({
                version: document.version,
                changes: event.contentChanges.map(change => ({
                    range: `${change.range.start.line}:${change.range.start.character}` +
                        `-${change.range.end.line}:${change.range.end.character}`,
                    rangeLength: change.rangeLength,
                    text: change.text,
                })),
            });
        });
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        const cutSelection = new vscode.Selection(2, 21, 2, 23);
        const cutSelectionVersion = document.version;
        let rendererSelectionAcknowledgement = null;
        const cutSelectionSubscription = vscode.window.onDidChangeTextEditorSelection(event => {
            if (event.textEditor !== editor || event.textEditor.document !== document) return;
            rendererSelectionAcknowledgement = {
                selections: event.selections.map(selectionShape),
                documentVersionObserved: document.version,
            };
        });
        try {
            editor.selection = cutSelection;
            await waitForAssertion(() => {
                assert.ok(rendererSelectionAcknowledgement, 'Renderer must acknowledge the Cut selection');
                assert.deepStrictEqual(rendererSelectionAcknowledgement.selections, [selectionShape(cutSelection)]);
                assert.strictEqual(rendererSelectionAcknowledgement.documentVersionObserved, cutSelectionVersion);
                assert.strictEqual(vscode.window.activeTextEditor, editor);
                assert.strictEqual(editor.document, document);
                assert.strictEqual(document.isClosed, false);
                assert.strictEqual(document.version, cutSelectionVersion);
                assert.strictEqual(document.getText(), beforeCut);
            });
        } catch (error) {
            changeSubscription.dispose();
            throw error;
        } finally {
            cutSelectionSubscription.dispose();
        }
        const navBeforeCut = guard?.getNav?.() || null;
        if (selectionSettleMs > 0) {
            await new Promise(resolve => setTimeout(resolve, selectionSettleMs));
        }
        try {
            await dispatchRendererKey(
                nativeInputDevTools, 'x', 'KeyX', 88, process.platform === 'darwin' ? 4 : 2,
            );
            await settleCardCellPostEdit(document);
            await waitForAssertion(() => {
                const changedLine = document.lineAt(2).text;
                assert.strictEqual(changedLine.slice(8, 24).trim(), '14');
                assert.strictEqual(changedLine.slice(24), originalLine.slice(24));
            });
        } catch (error) {
            const diagnostic = new Error(
                `Cut stress iteration ${iteration + 1}/40 failed` +
                `\nselectionSettleMs=${selectionSettleMs}` +
                `\ndocument.version=${document.version}` +
                `\nselection=${editor.selection.start.line}:${editor.selection.start.character}` +
                `-${editor.selection.end.line}:${editor.selection.end.character}` +
                `\nnavBeforeCut=${JSON.stringify(navBeforeCut)}` +
                `\nnavAfterTab=${JSON.stringify(navAfterTab)}` +
                `\nnavAfterType=${JSON.stringify(navAfterType)}` +
                `\nnavAtDocumentChange=${JSON.stringify(navAtDocumentChange)}` +
                `\nnavAfterFailure=${JSON.stringify(guard?.getNav?.() || null)}` +
                `\nselectionAfterType=${JSON.stringify(selectionAfterType)}` +
                `\nlineAfterType=${JSON.stringify(lineAfterType)}` +
                `\ncontentChanges=${JSON.stringify(observedChanges)}`,
                { cause: error },
            );
            throw diagnostic;
        } finally {
            changeSubscription.dispose();
        }
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), beforeCut);
        await vscode.commands.executeCommand('undo');
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
    }
    } finally {
        nativeInputDevTools.close();
    }
}

async function assertPasteIntoSelectedCellKeepsColumns() {
    const originalClipboardText = await vscode.env.clipboard.readText();
    try {
        await runPasteIntoSelectedCellAssertions();
    } finally {
        await writeClipboardText(originalClipboardText);
    }
}

module.exports = {
    assertOfficialFormatCorpusFailsClosedInRealHost,
    assertPasteIntoSelectedCellKeepsColumns,
};
