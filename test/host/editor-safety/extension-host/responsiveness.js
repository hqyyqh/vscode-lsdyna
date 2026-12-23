'use strict';

const assert = require('assert');
const { performance } = require('perf_hooks');
const vscode = require('vscode');
const {
    workspaceSnapshot,
    openFixture,
    hoverMarkdown,
    executeDetailedHover,
    assertLatencyBudget,
    waitForAssertion,
    measureEditorAction,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererEditorFocus,
    dispatchRendererKey,
} = require('./renderer');

async function assertInteractiveLatencyBaseline() {
    const workspaceBefore = workspaceSnapshot();
    const measurements = {};
    const {
        document: fixedDocument,
        editor: fixedEditor,
    } = await openFixture('fixed.key');
    const fixedOriginal = fixedDocument.getText();
    const devTools = await connectWorkbenchDevTools();
    const tabSamples = [];
    const typeSamples = [];
    const rendererTimings = [];

    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        for (let iteration = 0; iteration < 12; iteration++) {
            if (iteration > 0) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            fixedEditor.selection = new vscode.Selection(2, 8, 2, 8);
            await new Promise(resolve => setTimeout(resolve, 30));
            assert.strictEqual(fixedEditor.selection.active.character, 8);
            await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
            await waitForRendererEditorFocus(devTools);

            const tabTiming = await measureEditorAction(
                listener => vscode.window.onDidChangeTextEditorSelection(listener),
                () => dispatchRendererKey(devTools, 'Tab', 'Tab', 9), () => {
                assert.strictEqual(fixedEditor.selection.start.character, 9);
                assert.strictEqual(fixedEditor.selection.end.character, 24);
            });
            tabSamples.push(tabTiming.observedMs);

            const typeTiming = await measureEditorAction(
                listener => vscode.workspace.onDidChangeTextDocument(listener),
                () => dispatchRendererKey(devTools, '9', 'Digit9', 57), () => {
                assert.strictEqual(fixedDocument.lineAt(2).text.slice(8, 24).trim(), '9');
            });
            typeSamples.push(typeTiming.observedMs);
            rendererTimings.push({ iteration, tab: tabTiming, type: typeTiming });

            await vscode.commands.executeCommand('undo');
            await waitForAssertion(() => {
                assert.strictEqual(fixedDocument.getText(), fixedOriginal);
                assert.strictEqual(fixedDocument.isDirty, false);
            });
        }
    } finally {
        console.log(`Editor safety renderer timing: ${JSON.stringify(rendererTimings)}`);
        devTools.close();
    }

    measurements.rendererTab = assertLatencyBudget(
        'renderer Tab',
        tabSamples,
        150,
        500,
    );
    measurements.rendererType = assertLatencyBudget(
        'renderer field type',
        typeSamples,
        150,
        500,
    );

    const hoverPosition = new vscode.Position(1, 2);
    await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        fixedDocument.uri,
        hoverPosition,
    );
    const hoverSamples = [];
    for (let iteration = 0; iteration < 12; iteration++) {
        const started = performance.now();
        await vscode.commands.executeCommand(
            'vscode.executeHoverProvider',
            fixedDocument.uri,
            hoverPosition,
        );
        hoverSamples.push(performance.now() - started);
    }
    measurements.hoverProvider = assertLatencyBudget(
        'hover provider',
        hoverSamples,
        500,
        1500,
    );

    const {
        document: completionDocument,
    } = await openFixture('completion.key');
    const completionPosition = new vscode.Position(2, 4);
    await vscode.commands.executeCommand(
        'vscode.executeCompletionItemProvider',
        completionDocument.uri,
        completionPosition,
    );
    const completionSamples = [];
    for (let iteration = 0; iteration < 12; iteration++) {
        const started = performance.now();
        const completionList = await vscode.commands.executeCommand(
            'vscode.executeCompletionItemProvider',
            completionDocument.uri,
            completionPosition,
        );
        completionSamples.push(performance.now() - started);
        assert.ok(completionList.items.length > 0);
    }
    measurements.completionProvider = assertLatencyBudget(
        'completion provider',
        completionSamples,
        500,
        1500,
    );

    const switchSamples = [];
    for (let iteration = 0; iteration < 12; iteration++) {
        const targetDocument = iteration % 2 === 0
            ? fixedDocument
            : completionDocument;
        const started = performance.now();
        await vscode.window.showTextDocument(targetDocument, {
            preview: false,
            preserveFocus: false,
        });
        await waitForAssertion(() => {
            assert.strictEqual(vscode.window.activeTextEditor.document, targetDocument);
        });
        switchSamples.push(performance.now() - started);
    }
    measurements.smallFileSwitch = assertLatencyBudget(
        'small file switch',
        switchSamples,
        500,
        1500,
    );

    await openFixture('passive.key');
    let started = performance.now();
    await vscode.commands.executeCommand('extension.scanIncludeTree');
    measurements.includeScanColdMs = Number((performance.now() - started).toFixed(1));
    assert.ok(
        measurements.includeScanColdMs <= 5000,
        `cold include scan took ${measurements.includeScanColdMs} ms`,
    );
    const includeScanSamples = [];
    for (let iteration = 0; iteration < 4; iteration++) {
        started = performance.now();
        await vscode.commands.executeCommand('extension.scanIncludeTree');
        includeScanSamples.push(performance.now() - started);
    }
    measurements.includeScanWarm = assertLatencyBudget(
        'warm include scan',
        includeScanSamples,
        3000,
        5000,
    );

    assert.strictEqual(fixedDocument.getText(), fixedOriginal);
    assert.strictEqual(fixedDocument.isDirty, false);
    assert.strictEqual(completionDocument.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    console.log(`Editor safety interactive latency: ${JSON.stringify(measurements)}`);
}

async function assertPassiveOperationsDoNotWrite() {
    const before = workspaceSnapshot();
    const { document, editor } = await openFixture('passive.key');
    assert.strictEqual(document.isDirty, false);

    await vscode.commands.executeCommand(
        'vscode.executeHoverProvider',
        document.uri,
        new vscode.Position(1, 2),
    );
    await vscode.commands.executeCommand(
        'vscode.executeCompletionItemProvider',
        document.uri,
        new vscode.Position(2, 0),
    );
    editor.selection = new vscode.Selection(2, 0, 2, 0);
    assert.strictEqual(await document.save(), true);
    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), before);
}

async function assertFunctionalHoverMatrix() {
    const before = workspaceSnapshot();
    const { document, editor } = await openFixture('hover-functional.key');
    const parameterCases = [
        { position: new vscode.Position(2, 3), rangeText: 'AB_CD_EF' },
        { position: new vscode.Position(4, 10), rangeText: 'AB_CD_EF' },
        { position: new vscode.Position(6, 5), rangeText: '-&AB_CD_EF' },
    ];
    for (const item of parameterCases) {
        const compact = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, item.position);
        assert.ok(compact.some(hover => hoverMarkdown(hover).includes('command:extension.hoverMore')));
        const hover = await executeDetailedHover(document, item.position, '`7`');
        const markdown = hoverMarkdown(hover);
        assert.strictEqual(document.getText(hover.range), item.rangeText);
        assert.ok(!markdown.includes('complete project scan is unavailable'));
    }

    const unresolved = await executeDetailedHover(
        document,
        new vscode.Position(7, 5),
        '$(warning)',
    );
    assert.strictEqual(document.getText(unresolved.range), '&UNKNOWN');
    assert.ok(!hoverMarkdown(unresolved).includes('$(symbol-value)'));

    const parameterKeyword = await executeDetailedHover(
        document,
        new vscode.Position(1, 4),
        'PARAMETER_MUTABLE_NOECHO_LOCAL',
    );
    const parameterKeywordMarkdown = hoverMarkdown(parameterKeyword);
    assert.ok(parameterKeywordMarkdown.includes('PRMR1'));
    const configured = vscode.workspace.getConfiguration('lsdyna').get('language', 'auto');
    const language = configured === 'auto' ? vscode.env.language : configured;
    assert.ok(parameterKeywordMarkdown.includes(language === 'zh-cn' ? '关键字选项' : 'Keyword options'));
    assert.ok(parameterKeywordMarkdown.includes('command:extension.selectKeyword'));

    const includeHover = await executeDetailedHover(
        document,
        new vscode.Position(9, 4),
        'command:extension.openIncludeNewTab',
    );
    const includeMarkdown = hoverMarkdown(includeHover);
    assert.strictEqual(document.getText(includeHover.range), 'Sub/Part.key');
    assert.ok(includeMarkdown.includes('command:extension.openIncludeSplit'));
    assert.ok(includeMarkdown.includes('command:extension.openIncludeFolder'));

    const missingInclude = await executeDetailedHover(document, new vscode.Position(11, 4), 'missing-hover.key');
    const missingIncludeMarkdown = hoverMarkdown(missingInclude);
    assert.strictEqual(document.getText(missingInclude.range), 'missing-hover.key');
    assert.ok(missingIncludeMarkdown.includes(language === 'zh-cn' ? '未找到' : 'File&nbsp;not&nbsp;found'));
    assert.ok(!missingIncludeMarkdown.includes('command:extension.openIncludeNewTab'));

    const nodeKeyword = await executeDetailedHover(
        document,
        new vscode.Position(12, 2),
        '$(symbol-keyword)',
    );
    const nodeKeywordMarkdown = hoverMarkdown(nodeKeyword);
    assert.ok(nodeKeywordMarkdown.includes('**\\*NODE**'));
    assert.ok(nodeKeywordMarkdown.includes('command:extension.lsdynaFormatSelection'));

    const nodeField = await executeDetailedHover(
        document,
        new vscode.Position(13, 2),
        '$(symbol-field)',
    );
    assert.strictEqual(document.getText(nodeField.range).length, 8);
    assert.ok(hoverMarkdown(nodeField).includes('NID'));

    const unknownKeyword = await executeDetailedHover(
        document,
        new vscode.Position(14, 4),
        'command:extension.addCustomValidKeyword',
    );
    assert.ok(hoverMarkdown(unknownKeyword).includes('NOT_A_REAL_KEYWORD'));

    const devTools = await connectWorkbenchDevTools();
    try {
        const position = new vscode.Position(6, 5);
        editor.selection = new vscode.Selection(position, position);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitForRendererEditorFocus(devTools);
        await vscode.commands.executeCommand('editor.action.showHover');

        let renderedText = '';
        await waitForAssertion(async () => {
            const response = await devTools.call('Runtime.evaluate', {
                expression: `(() => {
                    const visible = element =>
                        element instanceof HTMLElement && element.offsetParent !== null;
                    const hover = Array.from(document.querySelectorAll('.monaco-hover'))
                        .find(visible);
                    return hover ? String(hover.textContent || '') : '';
                })()`,
                returnByValue: true,
            });
            renderedText = response.result ? String(response.result.value || '') : '';
            assert.ok(renderedText.includes('AB_CD_EF'));
            assert.ok(!renderedText.includes('complete project scan is unavailable'));
        }, 3000);
        await dispatchRendererKey(devTools, 'Escape', 'Escape', 27);
    } finally {
        devTools.close();
    }

    assert.strictEqual(document.isDirty, false);
    assert.deepStrictEqual(workspaceSnapshot(), before);
}

module.exports = {
    assertInteractiveLatencyBaseline,
    assertPassiveOperationsDoNotWrite,
    assertFunctionalHoverMatrix,
};
