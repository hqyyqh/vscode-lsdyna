'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const vscode = require('vscode');
const { fetchJson, openSocket, createCdp } = require('../../support/devtools.cjs');
const { createEvidenceDirectory } = require('../../../scripts/host/temp-runs.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, timeout = 20000) {
    const deadline = performance.now() + timeout;
    do { const value = await read(); if (value) return value; await delay(20); } while (performance.now() < deadline);
    throw Error('Timed out waiting for ' + read.toString().slice(0, 160));
}

exports.check = async (root, extension) => {
    const evidence = createEvidenceDirectory('scan-acceleration-ui'), rows = [];
    console.log('Scan acceptance: ' + evidence);
    const pages = await fetchJson('http://127.0.0.1:' + process.env.LSDYNA_RELEASE_CDP_PORT + '/json/list');
    const cdp = createCdp(await openSocket(pages.find(p => p.type === 'page' && p.url.includes('workbench')).webSocketDebuggerUrl));
    const evaluate = async expression => {
        const reply = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        assert.ok(!reply.exceptionDetails, JSON.stringify(reply.exceptionDetails)); return reply.result.value;
    };
    const execute = (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args);
    const config = vscode.workspace.getConfiguration();
    const key = 'lsdyna.scan.acceleration';
    const strings = require(path.join(extension.extensionPath, vscode.env.language === 'zh-cn' ? 'package.nls.zh-cn.json' : 'package.nls.json'));
    const copy = strings['config.scan.acceleration.description'].split('\n').map(line=>line.trim()).filter(Boolean);
    const target = path.join(extension.extensionPath, 'out/client/providers/keywordIndexProvider.js').toLowerCase();
    const loaded = Object.keys(require.cache).find(key => key.toLowerCase() === target);
    assert.ok(loaded, 'Active keyword provider');
    const prototype = require.cache[loaded].exports.LsdynaKeywordIndexProvider.prototype;
    const children = prototype.getChildren; let metrics, projectRequest, lastMetrics, typingDoc;
    prototype.getChildren = function(...args) {
        projectRequest = request => this.projectSession(request);
        metrics = () => projectRequest({ action: 'metrics' });
        return children.apply(this, args);
    };
    try {
        assert.equal(vscode.env.language, process.env.LSDYNA_RELEASE_LOCALE || 'en');
        await execute('workbench.action.closeSidebar');
        await execute('workbench.action.closeAuxiliaryBar');
        await config.update('workbench.settings.settingsSearchTocBehavior', 'hide', vscode.ConfigurationTarget.Global);
        for (const theme of ['Default Light Modern', 'Default Dark Modern', 'Default High Contrast', 'Default High Contrast Light']) {
            await config.update('workbench.colorTheme', theme, vscode.ConfigurationTarget.Global);
            for (const zoom of [0, 1]) {
                await config.update('window.zoomLevel', zoom, vscode.ConfigurationTarget.Global);
                await execute('workbench.action.openSettings', '@id:' + key);
                for (const width of [360, 480, 720, 1100]) {
                    await cdp.call('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
                    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
                    const dom = await until(async () => {
                        const result = await evaluate(`Array.from(document.querySelectorAll('.setting-item')).map(e=>({text:e.innerText,labels:Array.from(e.querySelectorAll('[aria-label]'),x=>x.getAttribute('aria-label')),options:Array.from(e.querySelectorAll('option'),x=>x.textContent)})).find(r=>${JSON.stringify(copy)}.every(line=>r.text.includes(line)))`);
                        return result?.text && result;
                    });
                    assert.ok(dom.labels.includes(key));
                    assert.deepEqual(dom.options, ['basic', 'adaptiveFiles', 'adaptiveParsing'].map(m => strings['config.scan.' + m]));
                    rows.push({ theme, zoom, width, ...dom });
                    const image = await cdp.call('Page.captureScreenshot', { format: 'png' });
                    fs.writeFileSync(path.join(evidence, [theme, zoom, width].join('-') + '.png'), Buffer.from(image.data, 'base64'));
                }
            }
        }
        await cdp.call('Emulation.clearDeviceMetricsOverride');
        await config.update('window.zoomLevel', 0, vscode.ConfigurationTarget.Global);
        for (const language of ['en', 'zh-cn', 'auto']) {
            await config.update('lsdyna.language', language, vscode.ConfigurationTarget.Global);
            const labels = await evaluate("Array.from(document.querySelectorAll('.setting-item select option'),o=>o.textContent)");
            assert.deepEqual(labels, ['basic', 'adaptiveFiles', 'adaptiveParsing'].map(m => strings['config.scan.' + m]));
            rows.push({ language, labels });
        }
        const background = process.env.LSDYNA_SCAN_BACKGROUND === '1';
        for (const mode of background ? ['adaptiveParsing'] : ['basic', 'adaptiveFiles', 'adaptiveParsing']) {
            await config.update(key, mode, vscode.ConfigurationTarget.Global);
            const main = path.join(root, 'workspace', mode, 'main.k');
            await execute('lsdynaIncludeTree.focus'); await execute('lsdynaKeywordIndex.focus');
            const effectiveMode = mode === 'adaptiveParsing' && process.env.LSDYNA_INSTALLED_EXTENSION_PATH ? 'adaptiveFiles' : mode;
            await until(async () => metrics && (lastMetrics = (await metrics()).scanAcceleration)?.mode === effectiveMode);
            if (background) {
                const scan = execute('extension.scanIncludeTree', main);
                await until(async () => (await metrics()).scanAcceleration.active > 0);
                console.log('Background project scan started');
                await until(async () => {
                    const state = await metrics();
                    rows.push({ sampledAt: Date.now(), coordinatorRss: state.memory.rss, pre: state.scanAcceleration });
                    if (state.projects.every(project => project.state !== 'scanning')) return true;
                    await delay(250);
                }, 120000);
                await scan;
                return;
            }
            const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: '' });
            typingDoc = doc;
            await vscode.window.showTextDocument(doc, { preview: false });
            const underway = execute('extension.scanIncludeTree', main);
            const stop = ".view-lsdynaIncludeTree";
            const btn = "document.querySelector('" + stop + "')?.closest('.pane-header')?.querySelector('.codicon-debug-stop')";
            await until(() => evaluate('!!' + btn));
            await until(async () => (lastMetrics = (await metrics()).scanAcceleration)?.active > 0);
            if (mode === 'adaptiveFiles') {
                const matching = projects => projects.filter(p => p.rootFile.toLowerCase() === main.toLowerCase() && p.state === 'scanning');
                const previous = await until(async () => {
                    const active = matching((await metrics()).projects);
                    return active.length === 2 && active.map(p => p.generation);
                });
                await projectRequest({ action: 'invalidate', rootFile: main });
                await until(async () => matching((await metrics()).projects).filter(p => !previous.includes(p.generation)).length === 2);
                rows.push({ invalidated: mode, previous });
            }
            await delay(5200);
            const beforeTyping = (await metrics()).scanAcceleration;
            assert.ok(beforeTyping.active, 'Scan still active when typing starts');
            await cdp.call('Page.bringToFront');
            await vscode.window.showTextDocument(doc, { preview: false });
            await execute('workbench.action.focusActiveEditorGroup');
            await until(() => evaluate("(()=>{const input=[...document.querySelectorAll('.editor-instance .monaco-editor .inputarea, .editor-instance .monaco-editor .native-edit-context')].find(e=>e.getBoundingClientRect().height>0);if(input)input.focus();return !!input})()"));
            const times = [];
            for (let i = 0; i < 20; i++) {
                const start = performance.now();
                await cdp.call('Input.insertText', { text: 'x' });
                await until(() => doc.getText() === 'x'.repeat(i + 1));
                await evaluate('new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))');
                times.push(performance.now() - start);
            }
            const pre = await metrics();
            const sampledAt = Date.now();
            assert.ok(pre.scanAcceleration.active, 'Scan still active at cancellation');
            rows.push({ beforeStop: mode, projects: pre.projects,
                sidebar: await evaluate("document.querySelector('.part.sidebar')?.innerText") });
            const start = performance.now();
            assert.equal(await evaluate("(()=>{const b=" + btn + ";if(!b)return false;b.click();return true})()"), true);
            const stopped = JSON.stringify(vscode.env.language === 'zh-cn' ? '扫描已停止' : 'Scan stopped');
            const [visible, drained] = await Promise.all([
                until(() => evaluate("['lsdynaIncludeTree','lsdynaKeywordIndex'].every(id=>document.querySelector('.view-'+id)?.closest('.pane')?.innerText.includes(" + stopped + "))")).then(() => performance.now() - start),
                until(async () => {
                    const state = (await metrics()).scanAcceleration;
                    return !state.active && !state.terminating;
                }).then(() => performance.now() - start),
            ]);
            await underway;
            const p95 = [...times].sort((a, b) => a - b)[18];
            const baseline = rows.find(row => row.mode === 'basic');
            rows.push({ mode, times, p95, visible, drained, beforeTyping, pre: pre.scanAcceleration,
                sampledAt, coordinatorRss: pre.memory.rss });
            assert.ok(visible <= 500 && drained <= 1000, 'Cancellation latency: ' + JSON.stringify({ visible, drained }));
            if (baseline) assert.ok(p95 - baseline.p95 <= 50, 'Typing p95 increase: ' + (p95 - baseline.p95));
        }
        await config.update(key,'adaptiveFiles',vscode.ConfigurationTarget.Global);
        const main = path.join(root,'workspace','adaptiveFiles','main.k');
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(main));
        const searchingProject = execute('extension.scanIncludeTree',main);
        await until(async()=> (await metrics()).scanAcceleration.active > 0);
        await execute('lsdynaIncludeTree.focus');
        const tree = "document.querySelector('.view-lsdynaIncludeTree')?.closest('.pane')";
        await execute('list.focusFirst');
        await execute('list.collapse');
        await execute('list.expand');
        const group = await until(() => evaluate(tree + "?.querySelector('[aria-expanded=true].monaco-list-row')?.innerText"));
        await execute('lsdynaKeywordIndex.focus');
        await until(() => evaluate("document.querySelector('.view-lsdynaKeywordIndex')?.closest('.pane')?.innerText.includes('INCLUDE')"));
        const atQuery = (await metrics()).scanAcceleration;
        const search = execute('extension.searchKeywordIndex');
        await until(() => evaluate("(()=>{const input=[...document.querySelectorAll('.quick-input-widget input')].find(e=>e.getBoundingClientRect().width>0);if(input)input.focus();return !!input})()"));
        await cdp.call('Input.insertText', { text: 'INCLUDE' });
        const matches = await until(() => evaluate("Array.from(document.querySelectorAll('.quick-input-widget .monaco-list-row'),r=>r.innerText).find(t=>t.includes('INCLUDE') && t.includes('main.k'))"));
        await execute('workbench.action.closeQuickOpen');
        await search;
        rows.push({ interaction: 'expand-and-search', group, matches, atQuery });
        await searchingProject;
    } catch (error) {
        rows.push({
            error: error.message, providerObserved: !!metrics, lastMetrics, configured: vscode.workspace.getConfiguration().get(key),
            editor: vscode.window.activeTextEditor?.document.uri.toString(), typed: typingDoc?.getText(),
            sidebar: await evaluate("document.querySelector('.part.sidebar')?.innerText"),
            search: await evaluate("document.querySelector('.quick-input-widget')?.innerText?.slice(0,300)")
        });
        throw error;
    } finally {
        prototype.getChildren = children;
        fs.writeFileSync(path.join(evidence, 'observations.json'), JSON.stringify({ locale: vscode.env.language, rows }, null, 2));
        cdp.close();
    }
};
