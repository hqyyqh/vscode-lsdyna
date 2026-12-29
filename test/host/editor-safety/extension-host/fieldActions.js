'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const vscode = require('vscode');
const { hashFile } = require('../../../support/editor-safety/fileOracle.js');
const {
    workspaceSnapshot,
    openFixture,
    hoverMarkdown,
    executeDetailedHover,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    getRendererActiveElement,
    waitForRendererInput,
    waitForRendererEditorFocus,
    getRendererSuggestionWidget,
    dispatchRendererKey,
    getRendererVisibleElementCenter,
    waitForRendererVisibleTextElementCenter,
    dispatchRendererMouseClick,
    captureRendererDiagnostic,
} = require('./renderer');

async function assertOfficialFieldChoiceMouseFlowIsDiscoverableAndUndoable() {
    const workspaceBefore = workspaceSnapshot();
    const { document, editor } = await openFixture('official-field-choice.key');
    const original = document.getText();
    const originalLine = document.lineAt(3).text;
    const position = new vscode.Position(3, 75);
    editor.selection = new vscode.Selection(position, position);
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        // A freshly opened isolated workbench can leave DOM focus on the
        // unified agents bar even though the TextEditor is active. Use one real
        // renderer click to establish the same editor focus as a user click.
        const editorPoint = await getRendererVisibleElementCenter(
            devTools,
            '.monaco-editor .view-lines',
        );
        await dispatchRendererMouseClick(devTools, editorPoint);
        await waitForRendererEditorFocus(devTools);
        editor.selection = new vscode.Selection(position, position);

        // Selection alone must never open Suggest or QuickPick. The engineer can
        // keep typing, use an IME, or continue Tab navigation without focus theft.
        await new Promise(resolve => setTimeout(resolve, 250));
        assert.strictEqual(await getRendererSuggestionWidget(devTools), null);
        const activeBeforeClick = await getRendererActiveElement(devTools);
        assert.ok(
            activeBeforeClick.className.includes('inputarea') ||
            activeBeforeClick.className.includes('native-edit-context'),
        );

        // Exercise the intended no-shortcut path: open the status menu, select
        // the current field, then a native-verified value 1 QuickPick row. The manual's
        // 10/11 entries are outside this native descriptor's accepted enum.
        const statusPoint = await waitForRendererVisibleTextElementCenter(
            devTools,
            '.statusbar-item',
            'LS-DYNA',
        );
        await dispatchRendererMouseClick(devTools, statusPoint);
        const fieldPoint = await waitForRendererVisibleTextElementCenter(
            devTools,
            '.quick-input-widget .monaco-list-row',
            'FLAG',
        );
        await dispatchRendererMouseClick(devTools, fieldPoint);
        await waitForRendererInput(devTools, '');
        const valuePoint = await waitForRendererVisibleTextElementCenter(
            devTools,
            '.quick-input-widget .monaco-list-row',
            '1',
            true,
        );
        await dispatchRendererMouseClick(devTools, valuePoint);

        await waitForAssertion(() => {
            assert.strictEqual(document.lineAt(3).text.slice(70, 80), '         1');
            assert.strictEqual(document.isDirty, true);
        });
        assert.strictEqual(document.lineAt(3).text.slice(0, 70), originalLine.slice(0, 70));
        assert.strictEqual(document.lineAt(3).text.slice(80), originalLine.slice(80));

        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        const undoEditorPoint = await getRendererVisibleElementCenter(
            devTools,
            '.monaco-editor .view-lines',
        );
        await dispatchRendererMouseClick(devTools, undoEditorPoint);
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });

        // Exercise the actual field-hover command link after the edit/Undo
        // cycle. Provider-only tests can prove the URI text but cannot prove
        // that the workbench dispatches it after a real mouse click. The link
        // must use the document's current post-Undo version and cancellation
        // must leave the restored source untouched.
        editor.selection = new vscode.Selection(position, position);
        await vscode.commands.executeCommand('editor.action.showHover');
        const hoverChoicePoint = await waitForRendererVisibleTextElementCenter(
            devTools,
            '.monaco-hover a:has(.codicon-list-selection)',
            '',
            false,
            3000,
        );
        await dispatchRendererMouseClick(devTools, hoverChoicePoint);
        await waitForRendererInput(devTools, '');
        await dispatchRendererKey(devTools, 'Escape', 'Escape', 27);
        await waitForAssertion(async () => {
            assert.strictEqual(await getRendererSuggestionWidget(devTools), null);
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    } finally {
        devTools.close();
    }
}

async function assertHoneycombCurvePreview() {
    const { document, editor } = await openFixture('honeycomb-curve-preview.key');
    const original = document.getText();
    const devTools = await connectWorkbenchDevTools();
    const evidence = process.env.LSDYNA_CURVE_PREVIEW_EVIDENCE;
    const results = [];
    try {
        // Keep both hover layouts clear of the window edges on small CI desktops.
        await devTools.call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
        await vscode.commands.executeCommand('workbench.action.closeSidebar');
        for (const character of [5, 15, 25]) {
            const position = new vscode.Position(3, character);
            await vscode.commands.executeCommand('editor.action.hideHover');
            editor.selection = new vscode.Selection(position, position);
            await vscode.commands.executeCommand('editor.action.showHover');
            let markdown;
            await waitForAssertion(async () => {
                const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, position);
                markdown = hovers.map(hoverMarkdown).join('\n');
                assert.ok(markdown.includes('data:image/svg+xml;base64,'), 'curve preview missing: ' + markdown.slice(0, 3000));
            }, 10000);
            await waitForAssertion(async () => {
                const result = await devTools.call('Runtime.evaluate', { returnByValue: true, expression:
                    `Array.from(document.querySelectorAll('.monaco-hover img')).some(img => img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().width > 0)` });
                assert.equal(result.result.value, true, 'curve image did not load in the actual Hover');
            }, 5000);
            const svg = Buffer.from(markdown.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/)[1], 'base64').toString();
            assert.ok(svg.includes('<polyline'), 'preview has no plotted curve');
            results.push({ character, imageLoaded: true, plotted: true });
            if (evidence) {
                const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png' });
                fs.writeFileSync(path.join(evidence, `curve-${character}.png`), Buffer.from(screenshot.data, 'base64'));
            }
        }
        const toggleState = async () => (await devTools.call('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression: `(async () => {
            await document.fonts.ready;
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const link = Array.from(document.querySelectorAll('.monaco-hover a')).find(a =>
                (a.getAttribute('data-href') || a.getAttribute('href') || '').includes('command:extension.toggleCurveHover'));
            if (!link) return null;
            const r = link.getBoundingClientRect(), hover = link.closest('.monaco-hover');
            return { x:r.x+r.width/2, y:r.y+r.height/2, title:link.title,
                image:!!hover.querySelector('img'), text:hover.textContent, focused:hover.contains(document.activeElement) };
        })()` })).result.value;
        const initial = await toggleState();
        assert.ok(initial?.image);
        assert.ok(!/Candidate|候选/.test(initial.text), 'preview title exposes internal candidate terminology');
        await devTools.call('Runtime.evaluate', { expression: `window.curveToggleFrames=[]; window.curveToggleUntil=performance.now()+1000;
            requestAnimationFrame(function frame(){const h=document.querySelector('.monaco-hover');
                window.curveToggleFrames.push({visible:!!h && h.getBoundingClientRect().height>0});
                if(performance.now()<window.curveToggleUntil)requestAnimationFrame(frame);});` });
        await dispatchRendererMouseClick(devTools, initial);
        let help;
        await waitForAssertion(async () => {
            help = await toggleState();
            assert.ok(help && !help.image && help.text.includes('Load curve ID'));
            assert.ok(help.focused, 'switch lost Hover focus');
            assert.ok(Math.abs(help.x-initial.x)<2 && Math.abs(help.y-initial.y)<2,
                `toggle button moved from (${initial.x}, ${initial.y}) to (${help.x}, ${help.y})`);
        }, 5000);
        const firstSwitchFrames = (await devTools.call('Runtime.evaluate', {returnByValue:true,
            expression:'window.curveToggleUntil=0; window.curveToggleFrames'})).result.value;
        await dispatchRendererMouseClick(devTools, initial);
        await waitForAssertion(async () => assert.ok((await toggleState())?.image), 5000);
        await dispatchRendererMouseClick(devTools, await toggleState());
        await waitForAssertion(async () => assert.equal((await toggleState())?.image, false), 5000);
        await vscode.commands.executeCommand('editor.action.hideHover');
        await vscode.commands.executeCommand('editor.action.showHover');
        await waitForAssertion(async () => assert.ok((await toggleState())?.image), 5000);
        if (evidence) fs.writeFileSync(path.join(evidence, 'toggle.json'), JSON.stringify({initial, help,
            frames:firstSwitchFrames},null,2));
        const detailed = await executeDetailedHover(document, new vscode.Position(3, 5), 'data:image/svg+xml;base64,');
        const markdown = hoverMarkdown(detailed);
        const command = markdown.match(/command:extension\.openLsdynaReferenceDefinition\?([^ )"]+)/);
        assert.ok(command);
        await vscode.commands.executeCommand('extension.openLsdynaReferenceDefinition', ...JSON.parse(decodeURIComponent(command[1])));
        assert.equal(vscode.window.activeTextEditor.document.uri.toString(), document.uri.toString());
        assert.equal(vscode.window.activeTextEditor.selection.active.line, 7);
        assert.equal(document.getText(), original);
        if (evidence) fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ passed: true,
            host: vscode.version, results, detailedPreview: true, navigationLine: 7, unchanged: true }, null, 2));
    } finally {
        await devTools.call('Emulation.clearDeviceMetricsOverride');
        devTools.close();
    }
}

async function assertFieldCommentsAreDiscoverableAndUndoable() {
    const { document, editor } = await openFixture('field-comment-title.key');
    const original = document.getText(), disk = fs.readFileSync(document.uri.fsPath);
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const i18n = require(path.join(extension.extensionPath, 'out/core/i18n'));
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const devTools = await connectWorkbenchDevTools();
    const evidence = process.env.LSDYNA_FIELD_COMMENT_EVIDENCE;
    const results = [];
    const position = new vscode.Position(1, 5);
    const show = async detailed => {
        await vscode.commands.executeCommand('editor.action.hideHover');
        editor.selection = new vscode.Selection(position, position);
        await vscode.commands.executeCommand('editor.action.showHover');
        const hovers = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, position);
        const markdown = hovers.map(hoverMarkdown).join('\n');
        const command = markdown.match(/command:extension\.updateKeywordCards\?([^ )"]+)/);
        assert.ok(command, 'field comment action missing from registered Hover');
        const toggle = markdown.match(new RegExp('command:extension\\.hover' + (detailed ? 'More' : 'Less') + '\\?([^ )"]+)'));
        if (toggle) await vscode.commands.executeCommand('extension.toggleHoverDetails', JSON.parse(decodeURIComponent(toggle[1]))[0]);
        let link;
        await waitForAssertion(async () => {
            const response = await devTools.call('Runtime.evaluate', { returnByValue: true, expression: `(() => {
                const link = Array.from(document.querySelectorAll('.monaco-hover a')).find(a =>
                    (a.getAttribute('data-href') || a.getAttribute('href') || '').includes('command:extension.updateKeywordCards'));
                if (!link) return null;
                link.scrollIntoView({block:'nearest',inline:'nearest'});
                const r = link.getBoundingClientRect();
                let opacity = 1;
                for (let node = link; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
                return {text:link.textContent,title:link.getAttribute('title'),html:link.outerHTML,
                    x:r.x+r.width/2,y:r.y+r.height/2,width:r.width,height:r.height,
                    left:r.left,right:r.right,viewportWidth:window.innerWidth,opacity,font:getComputedStyle(link).fontSize};
            })()` });
            link = response.result.value;
            assert.ok(link?.width > 0 && link?.height > 0, 'rendered comment action unavailable');
            assert.ok(link.opacity >= 0.99, 'Hover is still fading in');
            assert.ok(link.left >= 0 && link.right <= link.viewportWidth, 'comment action is clipped outside the viewport');
            if (detailed) assert.equal(link.text, i18n.get('keywordCardsUpdateComments'));
        }, 5000);
        return { link, request: JSON.parse(decodeURIComponent(command[1]))[0] };
    };
    try {
        assert.equal(vscode.env.language, process.env.VSCODE_TEST_LOCALE || 'en');
        await vscode.commands.executeCommand('workbench.action.closeSidebar');
        const compact = await show(false);
        const fixes = await vscode.commands.executeCommand('vscode.executeCodeActionProvider', document.uri, new vscode.Range(position, position));
        assert.equal(fixes.filter(action => action.command?.command === 'extension.updateKeywordCards').length, 1);
        await dispatchRendererMouseClick(devTools, compact.link);
        await waitForAssertion(() => assert.equal(document.getText().split('\n').filter(line => line.startsWith('$#')).length, 4), 5000);
        assert.deepEqual(document.getText().split('\r\n').filter(line => !line.startsWith('$#')), original.split('\r\n'));
        await vscode.commands.executeCommand('editor.action.hideHover');
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => assert.equal(document.getText(), original));
        assert.equal(await vscode.commands.executeCommand('extension.updateKeywordCards', compact.request), false, 'old command must stay stale after undo');

        await editor.edit(edit => edit.insert(new vscode.Position(2, 0), '$#\r\n'));
        editor.selection = new vscode.Selection(2, 2, 2, 2);
        await vscode.commands.executeCommand('editor.action.triggerSuggest');
        await waitForAssertion(async () => assert.ok(await getRendererSuggestionWidget(devTools)), 5000);
        await vscode.commands.executeCommand('acceptSelectedSuggestion');
        await waitForAssertion(() => assert.equal(document.lineAt(2).text.trimEnd(), '$# title'));
        await vscode.commands.executeCommand('undo');
        await vscode.commands.executeCommand('undo');
        await waitForAssertion(() => assert.equal(document.getText(), original));

        const files = vscode.workspace.getConfiguration('files');
        await files.update('readonlyInclude', { '**/field-comment-title.key': true }, vscode.ConfigurationTarget.Global);
        try {
            const { request } = await show(false);
            assert.equal(await vscode.commands.executeCommand('extension.updateKeywordCards', request), false);
            assert.equal(document.getText(), original);
        } finally { await files.update('readonlyInclude', undefined, vscode.ConfigurationTarget.Global); }

        for (const language of ['auto', 'zh-cn', 'en']) {
            await configuration.update('language', language, vscode.ConfigurationTarget.Global);
            i18n.updateLanguage();
            for (const [theme, width, fontSize] of [['Default Dark Modern', 360, 14], ['Default Light Modern', 480, 20],
                ['Default High Contrast', 360, 20], ['Default High Contrast Light', 480, 14]]) {
                await vscode.workspace.getConfiguration('workbench').update('colorTheme', theme, vscode.ConfigurationTarget.Global);
                await vscode.workspace.getConfiguration('editor').update('fontSize', fontSize, vscode.ConfigurationTarget.Global);
                await devTools.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
                const { link } = await show(true);
                const name = `${language}-${width}-${fontSize}-${results.length}`;
                results.push({ language, theme, width, fontSize, label: i18n.get('keywordCardsUpdateComments'), link });
                if (evidence) {
                    const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                    fs.writeFileSync(path.join(evidence, name + '.png'), Buffer.from(screenshot.data, 'base64'));
                }
            }
        }
        assert.equal(document.getText(), original);
        assert.deepEqual(fs.readFileSync(document.uri.fsPath), disk);
        if (evidence) fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify({ passed: true,
            host: vscode.version, hostLanguage: vscode.env.language, extensionPath: extension.extensionPath,
            extensionSha256: await hashFile(path.join(extension.extensionPath, 'out/extension.js')),
            scenarios: ['compact Hover click', 'Quick Fix', 'title completion', 'undo', 'stale request', 'read-only'], results }, null, 2));
    } catch (error) {
        await captureRendererDiagnostic(devTools, 'field-comments-failed');
        throw error;
    } finally {
        await configuration.update('language', undefined, vscode.ConfigurationTarget.Global);
        await devTools.call('Emulation.clearDeviceMetricsOverride');
        devTools.close();
    }
}

async function assertKeywordStructureRepairMouseFlowIsRevalidatedAndUndoable() {
    const workspaceBefore = workspaceSnapshot();
    const { document, editor } = await openFixture('keyword-structure-winfrith-missing.key');
    const original = document.getText();
    const originalDisk = fs.readFileSync(document.uri.fsPath);
    // The complete-block diagnostic and suffix repair are on the keyword Hover.
    const position = new vscode.Position(1, 5);
    editor.selection = new vscode.Selection(position, position);

    const hover = await executeDetailedHover(document, position, 'Add these blank cards');
    const markdown = hoverMarkdown(hover);
    assert.ok(markdown.includes('Missing Card 5, Card 6, Card 7'));
    assert.ok(markdown.includes('command:extension.checkKeywordStructure'));
    assert.ok(markdown.includes('command:extension.addVerifiedConditionalCards'));
    const commandMatch = markdown.match(
        /command:extension\.addVerifiedConditionalCards\?([^ )"]+)/,
    );
    assert.ok(commandMatch, 'verified structure repair command URI was not published');
    const [staleRequest] = JSON.parse(decodeURIComponent(commandMatch[1]));

    // A command URI is only an identity hint. Any intervening document edit must
    // invalidate it, even when the resulting deck would still look repairable.
    await editor.edit(edit => edit.insert(document.lineAt(3).range.end, ' '));
    const staleText = document.getText();
    await vscode.commands.executeCommand(
        'extension.addVerifiedConditionalCards',
        staleRequest,
    );
    assert.strictEqual(document.getText(), staleText);
    assert.strictEqual(document.isDirty, true);
    assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), originalDisk);
    assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
    await vscode.commands.executeCommand('undo');
    assert.strictEqual(document.getText(), original);
    assert.strictEqual(document.isDirty, false);

    // Exercise the real rendered Hover link. The click must append exactly three
    // verified headers and 80-column blanks in one WorkspaceEdit and touch no disk file.
    const devTools = await connectWorkbenchDevTools();
    try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        const editorPoint = await getRendererVisibleElementCenter(
            devTools,
            '.monaco-editor .view-lines',
        );
        await dispatchRendererMouseClick(devTools, editorPoint);
        await waitForRendererEditorFocus(devTools);
        editor.selection = new vscode.Selection(position, position);
        await vscode.commands.executeCommand('editor.action.hideHover');
        await vscode.commands.executeCommand('editor.action.showHover');
        const compact = await vscode.commands.executeCommand('vscode.executeHoverProvider', document.uri, position);
        const more = compact.map(hoverMarkdown).join('\n').match(/command:extension\.hoverMore\?([^ )"]+)/);
        assert.ok(more, 'Compact hover must expose its detail action');
        const [requestId] = JSON.parse(decodeURIComponent(more[1]));
        assert.equal(await vscode.commands.executeCommand('extension.toggleHoverDetails', requestId), true);
        // Hover content arrives asynchronously. Scroll only after the link exists;
        // a nonzero DOM rectangle can still be clipped outside the scroll viewport.
        await waitForRendererVisibleTextElementCenter(
            devTools, '.monaco-hover a', 'Add these blank cards', false, 3000,
        );
        await devTools.call('Runtime.evaluate', {
            expression: "Array.from(document.querySelectorAll('.monaco-hover a')).find(a => a.textContent.includes('Add these blank cards'))?.scrollIntoView({block:'nearest', inline:'nearest'})",
        });
        const repairPoint = await waitForRendererVisibleTextElementCenter(
            devTools,
            '.monaco-hover a',
            'Add these blank cards',
            false,
            3000,
        );
        await dispatchRendererMouseClick(devTools, repairPoint);

        const originalLines = original.split(/\r?\n/);
        await waitForAssertion(() => {
            const lines = document.getText().split(/\r?\n/);
            assert.strictEqual(lines.length, originalLines.length + 6);
            assert.deepStrictEqual(lines.slice(0, 6), originalLines.slice(0, 6));
            assert.deepStrictEqual(lines.slice(12), originalLines.slice(6));
            for (let index = 6; index < 12; index += 2) {
                assert.ok(lines[index].startsWith('$#'));
                assert.strictEqual(lines[index + 1], ' '.repeat(80));
            }
            assert.strictEqual(document.isDirty, true);
        });
        assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), originalDisk);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);

        const structure = vscode.extensions
            .getExtension('hqyyqh.dynasense')
            ?.exports?._internals
            ?.analyzeKeywordStructureForDocument?.(
                document,
                1,
                { bypassCache: true },
            );
        assert.strictEqual(structure?.status, 'valid');
        assert.strictEqual(structure?.observedDataRecords, 7);

        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        const undoPoint = await getRendererVisibleElementCenter(
            devTools,
            '.monaco-editor .view-lines',
        );
        await dispatchRendererMouseClick(devTools, undoPoint);
        await waitForRendererEditorFocus(devTools);
        await dispatchRendererKey(devTools, 'z', 'KeyZ', 90, 2);
        await waitForAssertion(() => {
            assert.strictEqual(document.getText(), original);
            assert.strictEqual(document.isDirty, false);
        });
        assert.deepStrictEqual(fs.readFileSync(document.uri.fsPath), originalDisk);
        assert.deepStrictEqual(workspaceSnapshot(), workspaceBefore);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    } finally {
        devTools.close();
    }
}

module.exports = {
    assertOfficialFieldChoiceMouseFlowIsDiscoverableAndUndoable,
    assertHoneycombCurvePreview,
    assertFieldCommentsAreDiscoverableAndUndoable,
    assertKeywordStructureRepairMouseFlowIsRevalidatedAndUndoable,
};
