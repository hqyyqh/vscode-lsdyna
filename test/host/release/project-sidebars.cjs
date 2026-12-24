const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vscode = require('vscode');
const { fetchJson, openSocket, createCdp } = require('../../support/devtools.cjs');
const { createEvidenceDirectory, writeEvidence } = require('../../../scripts/host/temp-runs.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const execute = (cmd, ...args) => vscode.commands.executeCommand(cmd, ...args);
const set = (key, value) => vscode.workspace.getConfiguration().update(key, value, vscode.ConfigurationTarget.Global);
const side = "document.querySelector('.part.sidebar')";
const headers = ['list-tree', 'symbol-keyword'].map(icon =>
    "document.querySelector('.part.sidebar .pane-header > .icon.codicon-" + icon + "')?.closest('.pane-header')");
const buttons = headers.map(header => header + "?.querySelector('.codicon-stop-circle')");

exports.check = async (root, extension) => {
    const targets = await fetchJson('http://127.0.0.1:' + process.env.LSDYNA_RELEASE_CDP_PORT + '/json/list');
    const cdp = createCdp(await openSocket(targets.find(t => t.type === 'page' && t.url.includes('workbench')).webSocketDebuggerUrl));
    const evidence = createEvidenceDirectory('project-sidebar-ui'), observations = [];
    console.log('Project sidebar UI evidence: ' + evidence);
    const evaluate = async expression => {
        const result = await cdp.call('Runtime.evaluate', { expression, returnByValue: true });
        assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
        return result.result.value;
    };
    const until = async (check, name) => {
        const end = Date.now() + 20000;
        do { const value = await check(); if (value) return value; await delay(100); } while (Date.now() < end);
        throw Error('Timed out: ' + name);
    };
    const body = () => evaluate(side + '.innerText');
    const getPrototype = (file, name) => {
        const target = path.join(extension.extensionPath, 'out/client/providers', file + '.js').toLowerCase();
        const loaded = Object.keys(require.cache).find(key => key.toLowerCase() === target);
        assert.ok(loaded, 'Active provider: ' + name);
        return require.cache[loaded].exports[name].prototype;
    };
    const includes = getPrototype('includeTreeProvider', 'LsdynaIncludeTreeProvider');
    const keywords = getPrototype('keywordIndexProvider', 'LsdynaKeywordIndexProvider');
    const includeScan = includes.scan, keywordScan = keywords.scan;
    // Hold publication after real I/O so the button is available on fast machines.
    let slow = true, failPage = false, failedRead = false;
    includes.scan = async function(...args) {
        const load = this.loadProjectStructure;
        this.loadProjectStructure = async (...params) => {
            const result = await load(...params);
            while (slow && !params[3].isCancellationRequested) await delay(50);
            return result;
        };
        try { return await includeScan.apply(this, args); } finally { this.loadProjectStructure = load; }
    };
    keywords.scan = async function(...args) {
        const request = this.projectSession;
        this.projectSession = async (req, token) => {
            if (failPage && req.action === 'keywords') { failedRead = true; return { state: 'stale', reason: 'storage' }; }
            if (failedRead && req.action === 'status') return { state: 'stale', error: 'keyword-storage-read' };
            const page = await request(req, token);
            return (slow || failPage) && req.action === 'status' && page.state === 'complete' ? { ...page, state: 'scanning' } : page;
        };
        try { return await keywordScan.apply(this, args); } finally { this.projectSession = request; }
    };
    const widthOf = () => evaluate(side + '.getBoundingClientRect().width');
    const resize = async width => {
        for (let i = 0; i < 5; i++) {
            const current = await widthOf();
            if (Math.abs(current - width) <= 2) return;
            const sash = await evaluate("(()=>{const r=" + side + ".getBoundingClientRect();const s=[...document.querySelectorAll('.monaco-sash.vertical')].map(e=>e.getBoundingClientRect()).filter(s=>s.height>100).sort((a,b)=>Math.abs(a.x+a.width/2-r.right)-Math.abs(b.x+b.width/2-r.right))[0];return {x:s.x+s.width/2,y:s.y+s.height/2}})()");
            for (const [type, x] of [['mouseMoved', sash.x], ['mousePressed', sash.x],
                ['mouseMoved', sash.x + width - current], ['mouseReleased', sash.x + width - current]]) {
                await cdp.call('Input.dispatchMouseEvent', { type, x, y: sash.y, button: 'left',
                    buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
            }
            await delay(150);
        }
        assert.ok(Math.abs(await widthOf() - width) <= 2, 'Sidebar width ' + width + ', actual ' + await widthOf());
    };
    try {
        assert.equal(vscode.env.language, process.env.LSDYNA_RELEASE_LOCALE || 'en');
        for (const language of ['auto', 'zh-cn', 'en']) {
            await set('window.zoomLevel', 0);
            await set('lsdyna.language', language);
            const zh = language === 'zh-cn' || language === 'auto' && vscode.env.language === 'zh-cn';
            const deck = path.join(root, 'workspace', language + '-main.k');
            fs.writeFileSync(deck, '*KEYWORD\n*INCLUDE\ncore.k\n*END\n');
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(deck));
            await execute('lsdynaIncludeTree.focus'); await execute('lsdynaKeywordIndex.focus');
            slow = true;
            const scan = execute('extension.scanIncludeTree', deck);
            // The index starts in Current File. Later deck changes follow the selected project.
            const indexScan = language === 'auto' && execute('extension.scanKeywordIndex');
            await until(() => evaluate('!!' + buttons.join(' && !!')), 'both stop buttons');
            const text = await until(async () => {
                const value = await body();
                return value.includes(zh ? '已发现 2 个文件' : 'Files found: 2') &&
                    value.includes(path.basename(deck) + (zh ? ' · 扫描中' : ' · Scanning')) && value.includes('NODE') && value;
            }, 'file counts');
            const labels = await evaluate('[' + buttons.join(',') + "].map(button => button.getAttribute('aria-label'))");
            assert.ok(labels.every(label => label === (vscode.env.language === 'zh-cn' ?
                '停止项目扫描（引用文件树和关键字索引）' : 'Stop Project Scan (Include Tree and Keyword Index)')));
            observations.push({ language, stage: 'scanning', text, labels });
            if (language === 'auto') {
                await until(async () => (zh ? /已等待/ : /Waiting for/).test(await body()), 'slow scan message');
                observations.push({ language, stage: 'waiting', text: await body() });
                const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
                writeEvidence(path.join(evidence, 'waiting.png'), Buffer.from(shot.data, 'base64'));
            }
            const started = performance.now();
            await evaluate(buttons[language === 'zh-cn' ? 1 : 0] + '.click()');
            const stopped = zh ? '扫描已停止' : 'Scan stopped';
            await until(() => evaluate('[' + headers.join(',') + "].every(header => header.closest('.pane').innerText.includes(" +
                JSON.stringify(stopped) + '))'), 'both stopped');
            await Promise.all([scan, indexScan]);
            observations.push({ language, stage: 'stopped', milliseconds: performance.now() - started, text: await body() });
            for (const theme of ['Default Light Modern', 'Default Dark Modern', 'Default High Contrast', 'Default High Contrast Light']) {
                await set('workbench.colorTheme', theme);
                for (const zoom of [0, 1]) {
                    await set('window.zoomLevel', zoom); await delay(200);
                    for (const width of [240, 320]) {
                        await resize(width);
                        const text = await body();
                        assert.ok(text.includes(stopped));
                        observations.push({ language, theme, zoom, width: await widthOf(), text });
                        const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
                        writeEvidence(path.join(evidence, [language, theme, zoom, width].join('-') + '.png'), Buffer.from(shot.data, 'base64'));
                    }
                }
            }
            slow = false;
            await execute('extension.scanIncludeTree', deck);
            await execute('extension.scanKeywordIndex');
            await until(async () => !(await body()).includes(stopped), 'rescan');
            failPage = true;
            const failure = execute('extension.scanKeywordIndex').then(() => undefined, error => error.message);
            const message = zh ? '无法读取关键字索引' : 'Could not read the keyword index';
            await until(async () => (await body()).includes(message), 'storage error');
            assert.ok((await failure)?.includes(message));
            observations.push({ language, stage: 'storage-error', text: await body() });
            failPage = failedRead = false;
            await execute('extension.scanKeywordIndex');
            await until(async () => !(await body()).includes(message), 'retry after storage error');
        }
    } catch (error) {
        observations.push({ error: error.message, body: await body() }); throw error;
    } finally {
        slow = false; includes.scan = includeScan; keywords.scan = keywordScan; cdp.close();
        writeEvidence(path.join(evidence, 'observations.json'), JSON.stringify({ locale: vscode.env.language, version: vscode.version, observations }, null, 2));
    }
};
