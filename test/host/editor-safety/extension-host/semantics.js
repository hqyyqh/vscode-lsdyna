'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('node:module');
const vscode = require('vscode');
const {
    workspaceRoot,
    withTimeout,
    workspaceSnapshot,
    activatedExtensionModule,
    waitForAssertion,
} = require('./fixtures');
const {
    connectWorkbenchDevTools,
    waitForRendererVisibleTextElementCenter,
    dispatchRendererMouseClick,
} = require('./renderer');

async function assertSemanticEvidenceGatesInTheActualHost() {
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const currentModule = activatedExtensionModule(extension, extension.exports._internals);
    assert.ok(currentModule, 'use the activated extension module');
    const api = currentModule.exports._internals;
    const productRequire = createRequire(currentModule.filename);
    const i18n = productRequire('./core/i18n');
    const root = path.join(path.dirname(workspaceRoot), 'semantic-evidence-fixture');
    fs.mkdirSync(root);
    const bytes = Buffer.from('original synthetic locked PDF byte fixture');
    const pdfPath = path.join(root, 'original.pdf');
    const manifestBytes = Buffer.from(JSON.stringify({ documents: [
        { slug: 'synthetic-manual', pdfFile: 'original.pdf' },
    ] }));
    fs.writeFileSync(path.join(root, 'manifest.json'), manifestBytes);
    const sourceLock = { manualPackManifestSha256: crypto.createHash('sha256').update(manifestBytes).digest('hex'),
        documents: [{ manualId: 'synthetic-manual', pdfFile: 'original.pdf', pages: 1,
            size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }] };
    const request = { keyword: '*TEST', ruleId: 'rule:synthetic', evidenceId: 'evidence:synthetic' };
    const evidence = { evidenceId: request.evidenceId, manualId: 'synthetic-manual', page: 1 };
    let summary = { sourceLock };
    const catalog = { summary: () => summary,
        rulesForKeyword: () => [{ ruleId: request.ruleId, evidence: [evidence] }] };
    const resolver = new api.SemanticEvidenceResolver();
    const opened = [];
    const openEvidence = () => api.handleOpenSemanticEvidenceCommand({}, request, {
        resolver, catalog, manualPackRoot: root, openPdf: (_context, file) => opened.push(file),
    });
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const originalLanguage = configuration.get('language');
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();
    const results = [];
    const evidencePath = process.env.LSDYNA_SEMANTIC_GATE_EVIDENCE;
    const fixedTime = new Date('2020-01-02T03:04:05.000Z');
    const clearNotifications = async () => {
        await vscode.commands.executeCommand('notifications.clearAll');
        await waitForAssertion(async () => {
            const response = await devTools.call('Runtime.evaluate', {
                expression: `document.querySelectorAll('.notification-list-item').length`, returnByValue: true,
            });
            assert.equal(response.result.value, 0);
        });
    };
    try {
        for (const language of ['en', 'zh-cn']) {
            await configuration.update('language', language, vscode.ConfigurationTarget.Global);
            i18n.updateLanguage();
            await clearNotifications();
            summary = { sourceLock };
            fs.writeFileSync(pdfPath, bytes);
            fs.utimesSync(pdfPath, fixedTime, fixedTime);
            const original = fs.statSync(pdfPath);
            assert.equal((await openEvidence()).status, 'resolved');
            const opensBeforeFailure = opened.length;
            fs.writeFileSync(pdfPath, Buffer.alloc(bytes.length, 0x78));
            fs.utimesSync(pdfPath, fixedTime, fixedTime);
            const replacement = fs.statSync(pdfPath);
            assert.equal(replacement.size, original.size);
            assert.equal(replacement.mtimeMs, original.mtimeMs);
            assert.equal((await openEvidence()).status, 'pdf-integrity-mismatch');
            for (const [kind, key] of [['byte-mismatch', 'semanticEvidencePdfMismatch'],
                ['invalid-authority', 'semanticEvidenceUnavailable']]) {
                if (kind === 'invalid-authority') {
                    await clearNotifications();
                    fs.writeFileSync(pdfPath, bytes);
                    summary = { sourceLock, evidenceAuthority: { profiles: [] } };
                    assert.equal((await openEvidence()).status, 'source-lock-unavailable');
                    assert.deepEqual(api.semanticEvidencePageLinks('*TEST', catalog.rulesForKeyword(),
                        { catalogSummary: summary }), []);
                }
                const expected = i18n.get(key);
                // VS Code limits a burst of toasts; the native notification
                // center still exposes every warning for actual UI verification.
                await vscode.commands.executeCommand('notifications.showList');
                await waitForAssertion(async () => {
                    const expanded = await devTools.call('Runtime.evaluate', {
                        expression: `(() => {
                            const item = Array.from(document.querySelectorAll('.notification-list-item'))
                                .find(element => element.textContent.includes(${JSON.stringify(expected)}));
                            if (!item) return false;
                            item.querySelector('[aria-label="Expand Notification (${process.platform === 'darwin' ? '→' : 'RightArrow'})"]')?.click();
                            return true;
                        })()`, returnByValue: true,
                    });
                    assert.equal(expanded.result.value, true);
                });
                let notification;
                await waitForAssertion(async () => {
                    const response = await devTools.call('Runtime.evaluate', {
                        expression: `Array.from(document.querySelectorAll('.notification-list-item')).map(element => ({
                            text: element.textContent, visible: element.getClientRects().length > 0,
                            width: element.getBoundingClientRect().width, className: element.className,
                            message: (() => {
                                const message = element.querySelector('.notification-list-item-message');
                                return message ? { text: message.textContent, height: message.clientHeight,
                                    scrollHeight: message.scrollHeight, width: message.clientWidth, scrollWidth: message.scrollWidth } : null;
                            })(),
                            actions: Array.from(element.querySelectorAll('[aria-label]')).map(node => node.getAttribute('aria-label'))
                        }))`, returnByValue: true,
                    });
                    if (evidencePath) fs.writeFileSync(evidencePath, JSON.stringify({ phase: 'notification-observation',
                        language, kind, expected, configuredLanguage: vscode.workspace.getConfiguration('lsdyna').get('language'),
                        notifications: response.result.value, results }, null, 2));
                    notification = response.result.value.find(item => item.visible && item.text.includes(expected));
                    assert.ok(notification, expected);
                    assert.ok(notification.actions.includes(`Collapse Notification (${process.platform === 'darwin' ? '←' : 'LeftArrow'})`), JSON.stringify(notification.actions));
                    assert.ok(notification.message && notification.message.text.includes(expected));
                    assert.ok(notification.message.height > 0 && notification.message.scrollHeight <= notification.message.height + 1);
                    assert.ok(notification.message.scrollWidth <= notification.message.width + 1);
                });
                const name = `${language}-${kind}`;
                const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                if (evidencePath) fs.writeFileSync(`${evidencePath}.${name}.png`, Buffer.from(screenshot.data, 'base64'));
                results.push({ language, kind, expected, notification, openerUnchanged: opened.length === opensBeforeFailure,
                    size: replacement.size, mtimeMs: replacement.mtimeMs });
                assert.equal(opened.length, opensBeforeFailure);
            }
        }
        assert.deepEqual(workspaceSnapshot(), workspaceBefore);
        if (evidencePath) fs.writeFileSync(evidencePath, JSON.stringify({ host: vscode.version,
            vscodeLocale: vscode.env.language, platform: process.platform, activatedModule: currentModule.filename,
            results, boundary: 'Original synthetic locked bytes/catalog; PDF opener observed; native resolver and notification UI execute unchanged.',
            workspaceUnchanged: true }, null, 2));
    } finally {
        devTools.close();
        await configuration.update('language', originalLanguage, vscode.ConfigurationTarget.Global);
        i18n.updateLanguage();
        await vscode.commands.executeCommand('notifications.clearAll');
    }
}

async function assertCustomKeywordOwnershipInTheActualHost() {
    const extension = vscode.extensions.getExtension('hqyyqh.dynasense');
    const currentModule = activatedExtensionModule(extension, extension.exports._internals);
    assert.ok(currentModule, 'use the activated extension module');
    const productRequire = createRequire(currentModule.filename);
    const service = productRequire('./client/services/customValidKeywords');
    const ui = productRequire('./client/services/customValidKeywordsUi');
    const i18n = productRequire('./core/i18n');
    const configuration = vscode.workspace.getConfiguration('lsdyna');
    const priorLanguage = configuration.get('language');
    const priorKeywords = configuration.inspect('customValidKeywords').globalValue;
    const workspaceBefore = workspaceSnapshot();
    const devTools = await connectWorkbenchDevTools();
    const evidencePath = process.env.LSDYNA_CUSTOM_KEYWORD_EVIDENCE;
    const results = [];
    let observation;
    const save = phase => {
        if (evidencePath) fs.writeFileSync(evidencePath, JSON.stringify({ phase, host: vscode.version,
            vscodeLocale: vscode.env.language, platform: process.platform, activatedModule: currentModule.filename,
            results, observation, boundary: 'Native settings known-layer control; get-only adapter models unavailable ownership. Actual native QuickPick and warning UI. CDP-emulated viewport; no source snapshot or independent language approval.' }, null, 2));
    };
    try {
        await configuration.update('customValidKeywords', ['*HOST_USER'], vscode.ConfigurationTarget.Global);
        assert.equal(service.resolveEntrySource('*HOST_USER'), 'global');
        const knownLayer = service.inspectCustomValidKeywords();
        await configuration.update('customValidKeywords', priorKeywords, vscode.ConfigurationTarget.Global);
        for (const language of ['en', 'zh-cn']) {
            await configuration.update('language', language, vscode.ConfigurationTarget.Global);
            i18n.updateLanguage();
            for (const width of [360, 480]) {
                await vscode.commands.executeCommand('notifications.clearAll');
                await devTools.call('Emulation.setDeviceMetricsOverride', { width, height: 900,
                    deviceScaleFactor: 1, mobile: false });
                const entry = '*UNKNOWN_OWNER';
                let picks = 0, updates = 0;
                const commands = [];
                const config = { get: () => [entry], update() { updates++; throw Error('unknown owner must not be written'); } };
                const flow = ui.showManageCustomValidKeywordsPick({ config, executeCommand: (command, ...args) => {
                    commands.push({ command, args });
                    return vscode.commands.executeCommand(command, ...args);
                }, showQuickPick: (items, options) => {
                    assert.equal(items[0].action, 'add', 'must not offer edit/delete for unknown ownership');
                    return ++picks === 1 ? vscode.window.showQuickPick(items, options) : Promise.resolve(undefined);
                } });
                const observed = flow.then(() => ({ passed: true }), error => ({ error: error.stack }));
                const label = i18n.get('customValidKeywordSourceUnknown');
                let picker;
                await waitForAssertion(async () => {
                    const response = await devTools.call('Runtime.evaluate', { expression: `(() => {
                        const row = Array.from(document.querySelectorAll('.quick-input-widget .monaco-list-row'))
                            .find(item => item.textContent.includes(${JSON.stringify(entry)}));
                        const widget = row?.closest('.quick-input-widget');
                        return row ? { text: row.textContent, accessible: row.getAttribute('aria-label'),
                            opacity: Number(getComputedStyle(widget).opacity),
                            animations: widget.getAnimations({subtree:true}).filter(animation =>
                                animation.playState === 'running' && Number.isFinite(animation.effect.getTiming().iterations)).length,
                            title: row.getAttribute('title'), left: row.getBoundingClientRect().left,
                            right: row.getBoundingClientRect().right, viewport: innerWidth,
                            labels: Array.from(row.querySelectorAll('.label-name, .label-description')).map(item => {
                                const range = document.createRange(); range.selectNodeContents(item);
                                const glyphs = range.getBoundingClientRect();
                                const parent = item.parentElement.getBoundingClientRect();
                                return { text: item.textContent, title: item.getAttribute('title'), left: glyphs.left,
                                    right: glyphs.right, parentLeft: parent.left, parentRight: parent.right };
                            }) } : null;
                    })()`, returnByValue: true });
                    picker = response.result.value;
                    observation = { language, width, picker };
                    save('picker-observation');
                    assert.ok(picker?.text.includes(label));
                    assert.ok(picker.accessible?.includes(entry) && picker.accessible.includes(label));
                    assert.equal(picker.viewport, width);
                    assert.equal(picker.opacity, 1);
                    assert.equal(picker.animations, 0);
                    assert.ok(picker.left >= 0 && picker.right <= width + 1);
                    assert.ok(picker.labels.every(item => item.left >= item.parentLeft - 1 && item.right <= item.parentRight + 1));
                    assert.ok(picker.labels.every(item => item.left >= picker.left - 1 && item.right <= picker.right + 1));
                });
                const name = `${language}-${width}`;
                if (evidencePath) {
                    const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                    fs.writeFileSync(`${evidencePath}.${name}-picker.png`, Buffer.from(screenshot.data, 'base64'));
                }
                const point = await waitForRendererVisibleTextElementCenter(devTools,
                    '.quick-input-widget .monaco-list-row', entry, false, 3000);
                await dispatchRendererMouseClick(devTools, point);
                const expected = i18n.get('customValidKeywordSourceUnknownReadOnly', entry);
                const settingsAction = i18n.get('customValidKeywordManageOpenSettings');
                await vscode.commands.executeCommand('notifications.showList');
                let warning;
                await waitForAssertion(async () => {
                    const response = await devTools.call('Runtime.evaluate', { expression: `(() => {
                        const item = Array.from(document.querySelectorAll('.notification-list-item'))
                            .find(item => item.textContent.includes(${JSON.stringify(expected)}));
                        if (!item) return null;
                        item.querySelector('[aria-label^="Expand Notification"]')?.click();
                        const message = item.querySelector('.notification-list-item-message');
                        const bounds = message.getBoundingClientRect();
                        const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
                        const ancestors = [];
                        for (let parent = message.parentElement; parent; parent = parent.parentElement) {
                            const style = getComputedStyle(parent), rect = parent.getBoundingClientRect();
                            if (style.overflowX !== 'visible') {
                                clip.left = Math.max(clip.left, rect.left); clip.right = Math.min(clip.right, rect.right);
                            }
                            if (style.overflowY !== 'visible') {
                                clip.top = Math.max(clip.top, rect.top); clip.bottom = Math.min(clip.bottom, rect.bottom);
                            }
                            ancestors.push({ className: parent.className, top: rect.top, bottom: rect.bottom,
                                overflowX: style.overflowX, overflowY: style.overflowY });
                        }
                        return { text: message?.textContent, width: message?.clientWidth, scrollWidth: message?.scrollWidth,
                            height: message?.clientHeight, scrollHeight: message?.scrollHeight,
                            bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom }, clip, ancestors,
                            left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right,
                            viewport: innerWidth, accessible: item.getAttribute('aria-label'),
                            buttons: Array.from(item.querySelectorAll('.monaco-button')).map(button => {
                                const rect = button.getBoundingClientRect();
                                const range = document.createRange(); range.selectNodeContents(button);
                                const glyphs = range.getBoundingClientRect();
                                return { text: button.textContent, accessible: button.getAttribute('aria-label'),
                                    left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                                    glyphs: { left: glyphs.left, right: glyphs.right, top: glyphs.top, bottom: glyphs.bottom } };
                            }) };
                    })()`, returnByValue: true });
                    warning = response.result.value;
                    observation = { language, width, picker, warning };
                    save('warning-observation');
                    assert.ok(warning?.text.includes(expected));
                    assert.ok(warning.height > 0 && warning.scrollHeight <= warning.height + 1);
                    assert.ok(warning.scrollWidth <= warning.width + 1);
                    assert.ok(warning.left >= 0 && warning.right <= width + 1);
                    assert.ok(warning.bounds.top >= warning.clip.top - 1 && warning.bounds.bottom <= warning.clip.bottom + 1);
                    assert.ok(warning.bounds.left >= warning.clip.left - 1 && warning.bounds.right <= warning.clip.right + 1);
                    const button = warning.buttons.find(button => button.text === settingsAction);
                    assert.ok(button && (!button.accessible || button.accessible === settingsAction));
                    assert.ok(button.left >= warning.clip.left - 1 && button.right <= warning.clip.right + 1);
                    assert.ok(button.top >= warning.clip.top - 1 && button.bottom <= warning.clip.bottom + 1);
                    assert.ok(button.glyphs.top >= warning.clip.top - 1 && button.glyphs.bottom <= warning.clip.bottom + 1);
                });
                const dom = await devTools.call('DOM.getDocument', { depth: 0 });
                const actionNode = await devTools.call('DOM.querySelector', {
                    nodeId: dom.root.nodeId, selector: '.notification-list-item .monaco-button',
                });
                const accessibility = await devTools.call('Accessibility.getPartialAXTree', {
                    nodeId: actionNode.nodeId, fetchRelatives: false,
                });
                const actionName = accessibility.nodes.find(node => !node.ignored && node.role?.value === 'button');
                assert.equal(actionName?.name?.value, settingsAction);
                warning.settingsActionAccessibleName = actionName.name.value;
                if (evidencePath) {
                    const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
                    fs.writeFileSync(`${evidencePath}.${name}-warning.png`, Buffer.from(screenshot.data, 'base64'));
                }
                const actionPoint = await waitForRendererVisibleTextElementCenter(devTools,
                    '.notification-list-item .monaco-button', settingsAction, false, 3000);
                await dispatchRendererMouseClick(devTools, actionPoint);
                const completed = await withTimeout(observed, 3000, 'manage UI did not close after the warning');
                assert.equal(completed.error, undefined);
                assert.equal(picks, 1);
                assert.deepEqual(commands, [{ command: 'workbench.action.openSettings', args: ['lsdyna.customValidKeywords'] }]);
                assert.equal(updates, 0);
                assert.deepEqual(workspaceSnapshot(), workspaceBefore);
                results.push({ language, width, label, expected, settingsAction, commands, picker, warning, writes: updates, knownLayer });
                save('case-passed');
            }
        }
        save('passed');
    } catch (error) {
        observation = { ...observation, error: error.stack };
        save('failed');
        if (evidencePath) {
            const screenshot = await devTools.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
            fs.writeFileSync(`${evidencePath}.failed.png`, Buffer.from(screenshot.data, 'base64'));
        }
        throw error;
    } finally {
        await devTools.call('Emulation.clearDeviceMetricsOverride');
        await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
        await vscode.commands.executeCommand('notifications.clearAll');
        await configuration.update('customValidKeywords', priorKeywords, vscode.ConfigurationTarget.Global);
        await configuration.update('language', priorLanguage, vscode.ConfigurationTarget.Global);
        i18n.updateLanguage();
        devTools.close();
    }
}

module.exports = {
    assertSemanticEvidenceGatesInTheActualHost,
    assertCustomKeywordOwnershipInTheActualHost,
};
