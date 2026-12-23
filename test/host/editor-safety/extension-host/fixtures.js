'use strict';

const assert = require('assert');
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('node:module');
const { performance } = require('perf_hooks');
const vscode = require('vscode');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    getRendererSuggestionWidget,
    waitForRendererSuggestionWidget,
    dispatchRendererKey,
} = require('./renderer');

const workspaceRoot = process.env.LSDYNA_EDITOR_SAFETY_WORKSPACE;

function withTimeout(promise, milliseconds, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), milliseconds);
        Promise.resolve(promise).then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function workspaceSnapshot() {
    const result = {};
    function visit(directory, relativeDirectory = '') {
        for (const name of fs.readdirSync(directory).sort()) {
            const filePath = path.join(directory, name);
            const relativePath = path.join(relativeDirectory, name).split(path.sep).join('/');
            const stat = fs.statSync(filePath);
            if (stat.isDirectory()) {
                visit(filePath, relativePath);
                continue;
            }
            if (!stat.isFile()) continue;
            const bytes = fs.readFileSync(filePath);
            result[relativePath] = {
                bytes: bytes.length,
                sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
            };
        }
    }
    visit(workspaceRoot);
    return result;
}

async function openFixture(name, showOptions = {}) {
    let document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(workspaceRoot, name)),
    );
    if (document.languageId !== 'lsdyna') {
        document = await vscode.languages.setTextDocumentLanguage(document, 'lsdyna');
    }
    const editor = await vscode.window.showTextDocument(document, {
        preview: false,
        preserveFocus: false,
        ...showOptions,
    });
    return { document, editor };
}

function hoverMarkdown(hover) {
    return (hover && hover.contents || []).map(content =>
        typeof content === 'string' ? content : String(content && content.value || '')
    ).join('\n');
}

function activatedExtensionModule(extension, api) {
    const filename = fs.realpathSync(path.join(extension.extensionPath, 'out/extension.js'));
    const expected = process.platform === 'win32' ? filename.toLowerCase() : filename;
    return Object.values(require.cache).find(entry => {
        if (entry.exports?._internals?.ensureCardCellEditGuard !== api.ensureCardCellEditGuard) return false;
        const actual = fs.realpathSync(entry.filename);
        return (process.platform === 'win32' ? actual.toLowerCase() : actual) === expected;
    });
}

async function executeDetailedHover(document, position, expectedFragment) {
    // These assertions cover expanded engineering help, available through More.
    // The compact registered hover and actual rendered UI are checked separately below.
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const api = (await extension.activate())._internals;
    const activated = activatedExtensionModule(extension, api);
    assert.ok(activated, 'Use the activated module for detailed hover');
    const { LsdynaFieldHoverProvider } = activated.exports._internals;
    const hovers = [await new LsdynaFieldHoverProvider().provideDetailedHover(document, position)];
    const hover = (hovers || []).find(candidate =>
        hoverMarkdown(candidate).replace(/\\-/g, '-').includes(expectedFragment)
    );
    assert.ok(
        hover,
        `No hover contained ${JSON.stringify(expectedFragment)} at ${position.line}:${position.character}: ${hovers.map(hoverMarkdown).join('\n')}`,
    );
    return hover;
}

function selectionShape(selection) {
    return {
        anchor: [selection.anchor.line, selection.anchor.character],
        active: [selection.active.line, selection.active.character],
    };
}

function latencySummary(samples) {
    assert.ok(Array.isArray(samples) && samples.length > 0);
    const sorted = samples.slice().sort((left, right) => left - right);
    const percentile = ratio =>
        sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)];
    return {
        count: sorted.length,
        minMs: Number(sorted[0].toFixed(1)),
        medianMs: Number(percentile(0.5).toFixed(1)),
        maxMs: Number(sorted[sorted.length - 1].toFixed(1)),
    };
}

function assertLatencyBudget(label, samples, sampleBudgetMs, maxBudgetMs) {
    const summary = latencySummary(samples);
    // These 4/12-sample checks use the observed maximum, not a population P95.
    console.log(`Editor safety latency samples: ${JSON.stringify({ label, samplesMs: samples, summary })}`);
    assert.ok(
        summary.maxMs <= sampleBudgetMs,
        `${label} sample maximum ${summary.maxMs} ms exceeded ${sampleBudgetMs} ms`,
    );
    assert.ok(
        summary.maxMs <= maxBudgetMs,
        `${label} max ${summary.maxMs} ms exceeded ${maxBudgetMs} ms`,
    );
    return summary;
}

async function settleCardCellPostEdit(document) {
    const pending = vscode.extensions
        .getExtension('hqyyqh.dynasense')
        ?.exports?._internals
        ?.waitForCardCellPostEdit?.(document);
    if (pending) await pending;
}

async function writeClipboardText(text) {
    for (let attempt = 0; attempt < 5; attempt++) {
        await vscode.env.clipboard.writeText(text);
        if (await vscode.env.clipboard.readText() === text) return;
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (process.platform === 'win32') {
        const command = [
            "$ErrorActionPreference='Stop'",
            "Add-Type -AssemblyName System.Windows.Forms",
            "$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))",
            "try { if ($text.Length) { [Windows.Forms.Clipboard]::SetDataObject($text,$true,10,100) } else { [Windows.Forms.Clipboard]::Clear() } } catch { $failure=$_.Exception.GetBaseException(); [Console]::Error.WriteLine($failure.GetType().FullName + ' HRESULT=' + $failure.HResult); exit 1 }",
        ].join('; ');
        const writer = childProcess.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', command],
            { input: Buffer.from(text, 'utf8').toString('base64'), windowsHide: true, timeout: 10000 });
        if (writer.status === 0 && await vscode.env.clipboard.readText() === text) return;
        console.error('Windows clipboard fixture writer:', writer.status, writer.error?.code,
            writer.stderr?.toString().match(/[\w.]+ HRESULT=-?\d+/)?.[0]);
    }
    const error = new Error('System clipboard did not retain the test text after write/read attempts');
    error.code = 'LSDYNA_CLIPBOARD_UNAVAILABLE';
    throw error;
}

async function waitForAssertion(assertion, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        try {
            await assertion();
            return;
        } catch (error) {
            lastError = error;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
    }
    throw lastError || new Error('Timed out waiting for editor state');
}

async function measureEditorAction(subscribe, action, assertion) {
    // Timestamp the state event; polling or a delayed key-up acknowledgement adds harness latency.
    let subscription, timer, started;
    const observed = new Promise((resolve, reject) => {
        subscription = subscribe(() => {
            if (started === undefined) return;
            try {
                assertion();
                resolve(performance.now() - started);
            } catch (_) { /* Wait for the matching editor state. */ }
        });
        timer = setTimeout(() => reject(new Error('Timed out waiting for editor state event')), 1500);
    });
    try {
        started = performance.now();
        const [observedMs, dispatchMs] = await Promise.all([
            observed,
            Promise.resolve().then(action).then(() => performance.now() - started),
        ]);
        assertion();
        return { observedMs, dispatchMs };
    } finally {
        clearTimeout(timer);
        subscription?.dispose();
    }
}

async function settleQuickPickCommand(commandPromise, commands) {
    await new Promise(resolve => setTimeout(resolve, 150));
    for (const command of commands) {
        await vscode.commands.executeCommand(command);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    const result = await Promise.race([
        commandPromise,
        new Promise((_, reject) => setTimeout(
            () => reject(new Error('Quick Pick command did not settle')),
            2000,
        )),
    ]);
    await new Promise(resolve => setTimeout(resolve, 100));
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await new Promise(resolve => setTimeout(resolve, 50));
    return result;
}

async function runInlineEditChoice(commandFactory, expectedRowFragment, commands) {
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await commandFactory();
        const widget = await waitForRendererSuggestionWidget(devTools);
        assert.ok(
            widget.rows.some(row => row.includes(expectedRowFragment)),
            `Inline edit choices did not show ${JSON.stringify(expectedRowFragment)}: ${JSON.stringify(widget.rows)}`,
        );
        for (const command of commands) {
            if (command === 'acceptSelectedSuggestion') {
                await waitForAssertion(async () => {
                    const selected = await getRendererSuggestionWidget(devTools);
                    assert.ok(selected?.selected.includes(expectedRowFragment),
                        `Wrong inline edit choice: ${JSON.stringify(selected)}`);
                });
            }
            await vscode.commands.executeCommand(command);
            await new Promise(resolve => setTimeout(resolve, 75));
        }
        await new Promise(resolve => setTimeout(resolve, 125));
    } finally {
        devTools.close();
    }
}

async function settleSuggestionCommand(command, expectSuggestions = true) {
    const devTools = expectSuggestions ? await connectWorkbenchDevTools() : null;
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        if (devTools) {
            await waitForRendererEditorFocus(devTools);
        } else {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (devTools) {
            await dispatchRendererKey(devTools, ' ', 'Space', 32, 2);
            await waitForRendererSuggestionWidget(devTools);
        } else {
            await vscode.commands.executeCommand('editor.action.triggerSuggest');
            await new Promise(resolve => setTimeout(resolve, 250));
        }
        await vscode.commands.executeCommand(command);
        await new Promise(resolve => setTimeout(resolve, 200));
    } finally {
        if (devTools) devTools.close();
    }
}

async function closeManagerAndFocusDocument(document) {
    for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
            if (tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes("lsdynaKeywordManager")) {
                assert.equal(await vscode.window.tabGroups.close(tab, true), true);
            }
        }
    }
    await vscode.window.showTextDocument(document, vscode.ViewColumn.One, false);
    await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
}

function keywordManagerProductApi() {
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    assert.ok(extension?.isActive);
    const productApi = createRequire(path.join(extension.extensionPath, 'out/extension.js'))('vscode');
    assert.strictEqual(productApi, createRequire(path.join(extension.extensionPath, 'out/core/i18n.js'))('vscode'));
    return productApi;
}

async function discardKeywordManagerDraft(document, original, workspaceBefore, { afterUndo = false } = {}) {
    const productApi = keywordManagerProductApi();
    const api = require(path.join(vscode.extensions.getExtension('hqyyqh.dynasense').extensionPath, 'out/extension'))._internals;
    const { document: discardDocument } = await openFixture('option-title-other-condition.key');
    const discardOriginal = discardDocument.getText();
    const managerI18n = require(path.join(vscode.extensions.getExtension('hqyyqh.dynasense').extensionPath, 'out/core/i18n'));
    const originalShowWarningMessage = productApi.window.showWarningMessage;
    const originalDiscardApplyEdit = productApi.workspace.applyEdit;
    let discardPrompts = 0;
    let discardApplyAttempts = 0;
    try {
        // Simulate one explicit Discard choice; retain the actual guarded transition.
        productApi.window.showWarningMessage = async (message, options, ...choices) => {
            assert.strictEqual(++discardPrompts, 1);
            assert.strictEqual(message, managerI18n.get('keywordManagerDiscardDraftWarning', 1));
            assert.deepStrictEqual(options, { modal: true });
            assert.deepStrictEqual(choices, [managerI18n.get('keywordOptionsApply'), managerI18n.get('keywordManagerDiscardDraftConfirm')]);
            return choices[1];
        };
        productApi.workspace.applyEdit = function (...args) {
            discardApplyAttempts++;
            return originalDiscardApplyEdit.apply(this, args);
        };
        const discarded = await vscode.commands.executeCommand('extension.lsdynaChooseKeywordOptions', 1);
        assert.ok(discarded);
        if (!afterUndo) assert.strictEqual(discardPrompts, 1);
        assert.strictEqual(discardApplyAttempts, 0);
        assert.strictEqual(discarded.sourceDocument, discardDocument);
        assert.strictEqual(discarded.uri, discardDocument.uri.toString(true));
        assert.strictEqual(discarded.documentVersion, discardDocument.version);
        assert.notStrictEqual(discarded.stale, true);
        assert.strictEqual(discarded.targetKeyword, discarded.currentKeyword);
        assert.strictEqual(api.buildKeywordOptionsViewState(discarded).hasDrafts, false);
        assert.strictEqual(discardDocument.getText(), discardOriginal);
        assert.strictEqual(discardDocument.isDirty, false);
        assert.strictEqual(document.getText(), original);
        assert.strictEqual(document.isDirty, false);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        console.log(JSON.stringify({ name: 'alias-explicit-discard-transition', afterUndo, simulatedChoice: discardPrompts === 1, prompts: discardPrompts, workspaceApplyEditAttempts: discardApplyAttempts }));
    } finally {
        productApi.window.showWarningMessage = originalShowWarningMessage;
        productApi.workspace.applyEdit = originalDiscardApplyEdit;
    }
    return { discardDocument, discardOriginal };
}

module.exports = {
    workspaceRoot,
    withTimeout,
    workspaceSnapshot,
    openFixture,
    hoverMarkdown,
    activatedExtensionModule,
    executeDetailedHover,
    selectionShape,
    assertLatencyBudget,
    settleCardCellPostEdit,
    writeClipboardText,
    waitForAssertion,
    measureEditorAction,
    runInlineEditChoice,
    settleSuggestionCommand,
    closeManagerAndFocusDocument,
    keywordManagerProductApi,
    discardKeywordManagerDraft,
};
