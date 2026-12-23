'use strict';
const assert = require('node:assert/strict');
const vscode = require('vscode');
const { dispatchRendererKey, dispatchRendererMouseClick, waitForRendererVisibleTextElementCenter,
    waitForRendererEditorFocus, waitForRendererInput } = require('../host/editor-safety/extension-host/renderer');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const evaluate = (cdp, expression) => cdp.call('Runtime.evaluate', { expression, returnByValue: true }).then(r => r.result.value);

async function waitForWorkbench(condition) {
    const { fetchJson, openSocket, createCdp } = require('./devtools.cjs');
    const port = process.env.LSDYNA_EDITOR_SAFETY_CDP_PORT || process.env.LSDYNA_RELEASE_CDP_PORT;
    const browser = await fetchJson('http://127.0.0.1:' + port + '/json/version');
    const socket = await openSocket(browser.webSocketDebuggerUrl);
    const views = createCdp(socket, 3000), contexts = [], attached = new Set();
    socket.addEventListener('message', event => {
        const message = JSON.parse(String(event.data));
        if (message.method === 'Runtime.executionContextCreated')
            contexts.push({ contextId: message.params.context.id, session: message.sessionId });
    });
    try {
        const timeout = Date.now() + 10000;
        while (Date.now() < timeout) {
            for (const target of (await views.call('Target.getTargets')).targetInfos) {
                if (!['page', 'iframe'].includes(target.type) || attached.has(target.targetId)) continue;
                const { sessionId } = await views.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
                attached.add(target.targetId);
                await views.call('Runtime.enable', {}, sessionId);
            }
            for (const { contextId, session } of contexts) {
                const expression = "(() => { const input=document.querySelector('#nameInput'), apply=document.querySelector('#apply'); return !!(input && apply && (" + condition + ")); })()";
                const result = await views.call('Runtime.evaluate', { contextId, expression, returnByValue: true }, session)
                    .catch(() => null); // Initial Webview context was replaced.
                if (result?.result?.value) return;
            }
            await delay(65);
        }
        throw Error('Rename workbench did not reach ' + condition);
    } finally { views.close(); }
}

async function renameInWorkbench(cdp, document, at, name, action = 'apply', inspect) {
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    editor.selection = new vscode.Selection(at, at);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await waitForRendererEditorFocus(cdp);
    const original = document.getText();
    const command = vscode.commands.executeCommand('extension.renameParameter');
    const key = (cancel, ctrl = false) => cancel ? dispatchRendererKey(cdp, 'Escape', 'Escape', 27)
        : dispatchRendererKey(cdp, 'Enter', 'Enter', 13, ctrl ? 2 : 0);

    // Wait for QuickPick (multi-deck), fast InputBox (single-file), or direct workbench tab.
    let mode = '';
    const start = Date.now();
    while (!mode && Date.now() - start < 10000) {
        if (vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType?.includes('lsdyna.renamePreview')) { mode = 'workbench'; break; }
        const row = '.quick-input-widget .monaco-list-row';
        if (await evaluate(cdp, "!!document.querySelector('" + row + "')?.offsetHeight")) {
            const local = await evaluate(cdp, "document.querySelector('.quick-input-widget').innerText.match(/Current file only|仅处理当前文件/i)?.[0]");
            if (local) await dispatchRendererMouseClick(cdp, await waitForRendererVisibleTextElementCenter(cdp, row, local));
            else await key(false);
            await delay(150);
            continue;
        }
        if (await evaluate(cdp, "!!document.querySelector('.quick-input-widget input.input')?.value && !!document.querySelector('.quick-input-widget input.input')?.offsetHeight")) { mode = 'fast'; break; }
        await delay(75);
    }
    assert.ok(mode, 'Expected rename InputBox or workbench');

    if (mode === 'fast') {
        await waitForRendererInput(cdp);
        await dispatchRendererKey(cdp, 'a', 'KeyA', 65, 2);
        await cdp.call('Input.insertText', { text: name });
        await waitForRendererInput(cdp, name);
        if (action === 'invalid') {
            await delay(300);
            assert.ok(await evaluate(cdp, "!!document.querySelector('.quick-input-widget .monaco-inputbox.error')"), name + ' ' + await evaluate(cdp, "document.querySelector('.quick-input-widget')?.innerText"));
            await key(true);
        } else if (action === 'dismiss') {
            await key(true);
        } else if (action === 'cancel' || action === 'expand' || inspect) {
            const clicked = await evaluate(cdp, `(() => {
                const btn = document.querySelector('.quick-input-widget .codicon-preview');
                if (!btn) return false;
                btn.click();
                return true;
            })()`);
            assert.ok(clicked, 'Expected preview escalation button in fast InputBox');
            if (action === 'expand') {
                await waitForWorkbench("apply.disabled && document.querySelectorAll('.row').length === 80 && (document.querySelector('[data-more]').click(), true)");
                await waitForWorkbench("apply.disabled && document.querySelectorAll('.row').length > 80");
                action = 'cancel';
            } else await waitForWorkbench("!apply.disabled && input.value === " + JSON.stringify(name));
            assert.equal(document.getText(), original);
            if (inspect) await inspect(editor);
            if (action === 'stale') await waitForWorkbench("apply.disabled && document.querySelector('#recheckBtn')");
            if (action === 'cancel' || action === 'stale') await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
            else await key(false, true);
        } else {
            await key(false);
        }
    } else {
        await waitForWorkbench("document.querySelector('.card') && input.selectionStart === 0 && input.selectionEnd === input.value.length");
        assert.equal(document.getText(), original);
        if (inspect) await inspect(editor);
        if (action === 'dismiss' || action === 'cancel') await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        else {
            await cdp.call('Input.insertText', { text: name });
            await waitForWorkbench("!apply.disabled && input.value === " + JSON.stringify(name));
            await key(false, true);
        }
    }
    await Promise.race([command, delay(5000).then(() => { throw Error('Rename did not settle after ' + action + ' on ' + document.fileName); })]);
    await vscode.window.showTextDocument(document, { preview: false });
    return mode;
}

module.exports = { renameInWorkbench };
