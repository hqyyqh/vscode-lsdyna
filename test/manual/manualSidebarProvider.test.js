'use strict';

const assert = require('assert');
const vscode = require('vscode');
const { ManualSidebarProvider } = require('../../src/manual/ManualSidebarProvider');
const i18n = require('../../src/core/i18n');

function createView() {
    const webview = {
        html: '',
        cspSource: 'vscode-resource:',
        asWebviewUri: uri => uri,
        options: {},
        onDidReceiveMessage(callback) {
            this.receive = callback;
            return { dispose() {} };
        },
    };
    return { webview };
}

function receive(view, message) {
    view.webview.receive({ revision: Number(view.webview.html.match(/const revision = (\d+);/)[1]), ...message });
}

function section(partial) {
    return {
        level: 2,
        titleZh: '中文标题',
        anchors: [partial.sectionId],
        pathZh: partial.pathEn.replace('/en/', '/zh/'),
        pdfPage: 7,
        ...partial,
    };
}

describe('ManualSidebarProvider pack states', () => {
    it('distinguishes pack load failures from absent packs and relocalizes both states', () => {
        const originalGetConfiguration = vscode.workspace.getConfiguration;
        let language = 'en';
        vscode.workspace.getConfiguration = () => ({ get: key => key === 'language' ? language : undefined });
        try {
            i18n.updateLanguage();
            let retries = 0;
            const provider = new ManualSidebarProvider(() => {}, undefined, () => { retries++; });
            const view = createView();
            provider.resolveWebviewView(view);
            assert.ok(view.webview.html.includes('No usable manual pack was found'));
            assert.ok(view.webview.html.includes('>Set Manuals Directory</button>'));
            provider.refresh({ listDocuments() { throw new Error('broken manifest'); } });
            assert.ok(view.webview.html.includes('Cannot load manual contents'));
            assert.ok(!view.webview.html.includes('No usable manual pack was found'));
            assert.ok(view.webview.html.includes('>Try again</button>'));
            receive(view, { type: 'retryLoad' });
            assert.equal(retries, 1);
            provider.refresh(undefined, undefined, true);
            assert.ok(view.webview.html.includes('Cannot load manual contents'));
            language = 'zh-cn'; i18n.updateLanguage(); provider.refreshUiLanguage();
            assert.ok(view.webview.html.includes('无法加载手册内容'));
            assert.ok(view.webview.html.includes('>重试</button>'));
            assert.ok(!view.webview.html.includes('未找到可用的手册包'));
            provider.refresh(undefined);
            assert.ok(view.webview.html.includes('未找到可用的手册包'));
        } finally {
            vscode.workspace.getConfiguration = originalGetConfiguration; i18n.updateLanguage();
        }
    });

});

describe('ManualSidebarProvider', () => {
    const sections = [
        section({
            manualId: 'vol-i',
            sectionId: 'contact-home',
            titleEn: '*CONTACT',
            pathEn: 'documents/en/vol-i/chunks/12_contact/12_00_contact.md',
            anchors: ['contact'],
        }),
        section({
            manualId: 'vol-i',
            sectionId: 'card-2',
            titleEn: 'Mandatory Card 2',
            pathEn: 'documents/en/vol-i/chunks/12_contact/12_08_mandatory-card-2.md',
            anchors: ['mandatory-card-2'],
        }),
        section({
            manualId: 'vol-i',
            sectionId: 'control-home',
            titleEn: '*CONTROL',
            pathEn: 'documents/en/vol-i/chunks/13_control/13_00_control.md',
            anchors: ['control'],
        }),
        section({
            manualId: 'vol-i',
            sectionId: 'node',
            titleEn: 'Node <Definition>',
            pathEn: 'documents/en/vol-i/chunks/06_boundary/06_01_node.md',
            anchors: ['node'],
        }),
    ];

    const repository = {
        getCapabilities: () => ({ features: { searchZh: true } }),
        listDocuments: () => [
            { manualId: 'vol-i', title: 'Volume I', order: 1 },
            { manualId: 'vol-ii', title: 'Volume II', order: 2 },
        ],
        listSections: (manualId) => {
            if (manualId === 'vol-ii') {
                return [section({
                    manualId: 'vol-ii',
                    sectionId: 'mat-home',
                    titleEn: '*MAT',
                    pathEn: 'documents/en/vol-ii/chunks/03_mat/03_00.md',
                })];
            }
            return sections.filter(s => s.manualId === (manualId || 'vol-i'));
        },
        getSection: (manualId, sectionId) => {
            const all = repository.listSections(manualId);
            return all.find(s => s.sectionId === sectionId) || null;
        },
        search: (query) => query.trim()
            ? [{
                location: { manualId: 'vol-i', sectionId: 'node', anchorId: null, pdfPage: 7 },
                titleEn: 'Node <Definition>', titleZh: '节点定义', preview: 'node definition', matchedLanguages: ['en'], score: 3000,
            }]
            : [],
    };

    it('renders a collapsed volume/chapter tree, flat single-section leaves, and expands the reading path', () => {
        const opened = [];
        const provider = new ManualSidebarProvider(location => opened.push(location));
        const view = createView();
        const posts = [];
        view.webview.postMessage = message => { posts.push(message); return Promise.resolve(true); };
        provider.resolveWebviewView(view);

        // No location: volumes present but not forced open; single-section chapter (*CONTROL) is a flat leaf.
        provider.refresh(repository);
        const closedHtml = view.webview.html;
        assert.ok(closedHtml.includes('class="volume"') && closedHtml.includes('data-chapter-key="12_contact"'));
        assert.ok(!closedHtml.includes('data-chapter-key="13_control"') && closedHtml.includes('data-section-id="control-home"'));
        assert.ok(closedHtml.includes('*CONTACT') && !closedHtml.includes('class="volume" open'));
        assert.ok(closedHtml.includes('data-lazy="1"') && closedHtml.includes('Mandatory Card 2'));
        assert.ok(closedHtml.includes('id="sidebar-search"') && closedHtml.includes('id="sidebar-search-mode"'));
        assert.ok(closedHtml.includes('mode = searchMode') && closedHtml.includes('setActiveLocation') && closedHtml.includes('revealIfNeeded'));
        const scriptMatch = closedHtml.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch);
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
        assert.ok(closedHtml.includes('dataset.manualId') && !scriptMatch[1].includes('cssAttrEscape'));

        // Same pack + live TOC: location changes postMessage only (preserve webview scroll).
        const htmlStable = view.webview.html;
        const postsBefore = posts.length;
        provider.refresh(repository, { manualId: 'vol-i', sectionId: 'node', anchorId: 'node' });
        assert.strictEqual(view.webview.html, htmlStable, 'same-pack location updates must not rebuild webview HTML');
        assert.ok(posts.length > postsBefore);
        const activeMsg = posts.find(p => p.type === 'setActiveLocation');
        assert.equal(activeMsg.type, 'setActiveLocation');
        assert.equal(activeMsg.manualId, 'vol-i');
        assert.equal(activeMsg.sectionId, 'node');
        assert.equal(activeMsg.chapterKey, '06_boundary');
        assert.equal(activeMsg.revision, provider.pageRevision);

        // Cold paint with location expands reading path in SSR HTML and marks overview section.
        provider.refresh(undefined);
        provider.refresh(repository, { manualId: 'vol-i', sectionId: 'card-2', anchorId: 'mandatory-card-2' });
        const openHtml = view.webview.html;
        assert.ok(/data-manual-id="vol-i"[^>]*\sopen/.test(openHtml) || openHtml.includes('data-manual-id="vol-i" open'));
        assert.ok(/data-chapter-key="12_contact"[^>]*\sopen/.test(openHtml));
        assert.ok(openHtml.includes('data-section-id="card-2"') && openHtml.includes(' active'));
        assert.ok(openHtml.includes('Node &lt;Definition&gt;'));

        receive(view, { type: 'openLocation', manualId: 'vol-i', sectionId: 'card-2', anchorId: 'mandatory-card-2' });
        receive(view, { type: 'openLocation', manualId: 'vol-i', sectionId: 'missing' });
        assert.deepStrictEqual(opened, [{
            manualId: 'vol-i',
            sectionId: 'card-2',
            anchorId: 'mandatory-card-2',
            title: 'Mandatory Card 2',
            pdfPage: 7,
        }]);

        receive(view, { type: 'search', query: 'node', requestId: 3 });
        const searchPost = posts.filter(p => p.type === 'searchResults').pop();
        assert.ok(searchPost);
        assert.equal(searchPost.requestId, 3);
        assert.equal(searchPost.results[0].title, 'Node <Definition>');
        assert.equal(searchPost.results[0].sectionId, 'node');
    });

    it('uses flex fill layout for search results instead of 40vh cap', () => {
        const provider = new ManualSidebarProvider(() => {});
        const view = createView();
        view.webview.postMessage = () => Promise.resolve(true);
        provider.resolveWebviewView(view);
        provider.refresh(repository);
        const html = view.webview.html;

        assert.ok(!/max-height\s*:\s*40vh/.test(html), 'must not cap search results at 40vh');
        assert.ok(!/\.search-results\s*\{[^}]*max-height\s*:/.test(html), 'search-results must not use max-height');

        assert.ok(/html\s*,\s*body\s*\{[^}]*height\s*:\s*100%/.test(html)
            || (/html[^}]*height\s*:\s*100%/.test(html) && /body[^}]*height\s*:\s*100%/.test(html)),
            'html/body should fill webview height');
        assert.ok(/body\s*\{[^}]*display\s*:\s*flex/.test(html), 'body should be a flex column container');
        assert.ok(/body\s*\{[^}]*flex-direction\s*:\s*column/.test(html), 'body should stack search + main vertically');
        assert.ok(/body\s*\{[^}]*overflow\s*:\s*hidden/.test(html), 'body should not scroll; children scroll');

        assert.ok(/\.search-results\s*\{[^}]*min-height\s*:\s*0/.test(html), 'search-results needs min-height:0 for flex scroll');
        assert.ok(/\.search-results\s*\{[^}]*overflow\s*:\s*auto/.test(html), 'search-results should scroll internally');
        assert.ok(/\.search-panel\s*\{[^}]*min-height\s*:\s*0/.test(html), 'search-panel needs min-height:0');
        assert.ok(/\.search-panel\[hidden\]\s*\{[^}]*display\s*:\s*none/.test(html), 'hidden search-panel must force display:none over flex');

        assert.ok(/#toc\s*\{[^}]*min-height\s*:\s*0/.test(html), 'toc needs min-height:0 for flex scroll');
        assert.ok(/#toc\s*\{[^}]*overflow\s*:\s*auto/.test(html), 'toc should scroll when long');
        assert.ok(/#toc\.hidden\s*\{[^}]*display\s*:\s*none/.test(html), 'hidden toc must not leave a flex gap');
    });

    it('uses localized compact search labels with descriptive tooltips', () => {
        const originalGetConfiguration = vscode.workspace.getConfiguration;
        let language = 'en';
        vscode.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? language : defaultValue,
        });

        try {
            i18n.updateLanguage();
            const provider = new ManualSidebarProvider(() => {});
            const view = createView();
            view.webview.postMessage = () => Promise.resolve(true);
            provider.resolveWebviewView(view);
            provider.refresh(repository);

            assert.ok(view.webview.html.includes('<html lang="en">'));
            assert.ok(view.webview.html.includes('Searching keywords and titles only. Click to include indexed excerpts.'));
            assert.ok(view.webview.html.includes('Searching excerpts too (not full PDF text)'));
            assert.ok(view.webview.html.includes('>Excerpts</button>'));
            assert.ok(view.webview.html.includes('Search keywords…'));
            assert.ok(view.webview.html.includes('aria-label="Searching keywords and titles only. Click to include indexed excerpts."'));
            assert.equal(view.description, undefined);
            assert.ok(view.webview.html.includes('title="↑↓ Navigate · Enter Open manual · Esc Clear search"'));
            assert.ok(!view.webview.html.includes('search-footer'), 'shortcuts should not consume a separate webview row');
            assert.ok(!view.webview.html.includes('>KW</button>'));
            assert.ok(!view.webview.html.includes('<select'));

            language = 'zh-cn';
            i18n.updateLanguage();
            provider.refreshUiLanguage();
            assert.ok(view.webview.html.includes('<html lang="zh-CN">'));
            assert.ok(view.webview.html.includes('当前仅搜索关键字与章节标题；点击后同时搜索已索引摘要'));
            assert.ok(view.webview.html.includes('>含摘要</button>'));
            assert.ok(view.webview.html.includes('已索引摘要'));
            assert.ok(view.webview.html.includes('中文标题 / Mandatory Card 2'));
            assert.ok(!view.webview.html.includes('*CONTACT / *CONTACT'), 'pure keyword must not duplicate');
            assert.equal(view.description, undefined);
            assert.ok(view.webview.html.includes('title="↑↓ 导航 · Enter 打开手册 · Esc 清空搜索"'));
            for (const unavailable of [undefined, { listDocuments: () => [] }, { listDocuments() { throw Error('broken index'); } }]) {
                provider.refresh(unavailable);
                assert.equal(view.description, undefined, 'hide search shortcuts when the sidebar cannot search');
            }
            provider.refresh(repository);
            assert.equal(view.description, undefined);
            assert.ok(view.webview.html.includes('title="↑↓ 导航 · Enter 打开手册 · Esc 清空搜索"'));
        } finally {
            vscode.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('bounds results, reports failures and rejects messages from a replaced page', () => {
        const posts = [], opened = [];
        let limit;
        const provider = new ManualSidebarProvider(location => opened.push(location));
        const view = createView();
        view.webview.postMessage = message => { posts.push(message); return Promise.resolve(true); };
        provider.resolveWebviewView(view);
        provider.refresh({ ...repository, search(query, scope, maximum) {
            limit = maximum;
            return Array.from({ length: 101 }, () => repository.search('node')[0]);
        } });
        const oldRevision = provider.pageRevision;
        receive(view, { type: 'search', query: 'node', requestId: 4 });
        assert.equal(limit, 101);
        assert.equal(posts.at(-1).results.length, 100);
        assert.equal(posts.at(-1).truncated, true);
        assert.equal(posts.at(-1).results[0].volumeTitle, 'Volume I');
        receive(view, { type: 'search', query: 'node', requestId: 5, mode: 'fulltext' });
        assert.equal(posts.at(-1).results[0].chapterTitle, '06 Boundary');
        provider.refresh({ ...repository, search() { throw Error('unreadable index'); } });
        view.webview.receive({ revision: oldRevision, type: 'openLocation', manualId: 'vol-i', sectionId: 'node' });
        assert.equal(opened.length, 0);
        receive(view, { type: 'search', query: 'node', requestId: 5 });
        assert.equal(posts.at(-1).failed, true);
        assert.deepEqual(posts.at(-1).results, []);
    });

    it('copies only the current chapter keyword and reports clipboard failures', async () => {
        const originalWrite = vscode.env.clipboard.writeText, copied = [], posts = [];
        vscode.env.clipboard.writeText = text => { copied.push(text); return Promise.resolve(); };
        try {
            const provider = new ManualSidebarProvider(() => {}), view = createView();
            view.webview.postMessage = message => { posts.push(message); return Promise.resolve(true); };
            provider.resolveWebviewView(view); provider.refresh(repository);
            receive(view, { type: 'copyKeyword', manualId: 'vol-i', sectionId: 'contact-home', keyword: '*FORGED' });
            receive(view, { type: 'copyKeyword', manualId: 'vol-i', sectionId: 'node' });
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(copied, ['*CONTACT']);
            assert.equal(posts.at(-1).copied, true);
            vscode.env.clipboard.writeText = () => Promise.reject(Error('denied'));
            receive(view, { type: 'copyKeyword', manualId: 'vol-i', sectionId: 'contact-home' });
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(posts.at(-1).copied, false);
            vscode.env.clipboard.writeText = () => { throw Error('clipboard unavailable'); };
            receive(view, { type: 'copyKeyword', manualId: 'vol-i', sectionId: 'contact-home' });
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(posts.at(-1).copied, false);
        } finally { vscode.env.clipboard.writeText = originalWrite; }
    });

    it('runs grouped/excerpt search, safe highlights, combobox nav, and stale-reply handling', async function () {
        this.timeout(10_000);
        const { JSDOM } = require('jsdom');
        const opened = [], outgoing = [];
        const provider = new ManualSidebarProvider(location => opened.push(location)), view = createView();
        view.webview.postMessage = () => Promise.resolve(true);
        provider.resolveWebviewView(view); provider.refresh(repository);
        const dom = new JSDOM(view.webview.html, { runScripts: 'dangerously', pretendToBeVisual: true,
            beforeParse(window) {
                window.acquireVsCodeApi = () => ({ postMessage: message => outgoing.push(message) });
                window.HTMLElement.prototype.getClientRects = () => [{}]; // Chromium can retain layout boxes inside closed details.
            } });
        try {
            const { document, Event, MessageEvent, KeyboardEvent } = dom.window;
            const input = document.getElementById('sidebar-search');
            const search = (query, mode = 'keyword') => {
                input.value = query;
                const button = document.getElementById('sidebar-search-mode');
                if (button.dataset.mode !== mode) button.click(); else { button.click(); button.click(); }
                assert.equal(button.dataset.mode, mode);
                assert.equal(button.getAttribute('aria-pressed'), String(mode === 'fulltext'));
                return outgoing.at(-1);
            };
            const reply = (request, extra = {}) => dom.window.dispatchEvent(new MessageEvent('message', { data: {
                ...request, type: 'searchResults', results: [
                    { manualId: 'vol-ii', sectionId: 'mat-home', title: '*MAT', keyword: '*MAT', volumeTitle: 'Vol II', exact: true, matchKind: 'exact' },
                    { manualId: 'vol-i', sectionId: 'node', title: 'Node <img src=x onerror=alert(1)>', volumeTitle: 'Vol I', chapterTitle: 'Elements', matchKind: 'excerpt', preview: 'node definition' },
                ], ...extra,
            } }));
            const fixture = (id, titleEn, matchKind, matchedKeyword) => provider.serializeResult({
                location: { manualId: 'vol-i', sectionId: id }, titleEn, matchKind, matchedKeyword, preview: 'initial stress section',
            }, 'initial stress section', 'fulltext');
            const key = '*INITIAL_STRESS_SECTION';
            const results = [fixture('summary', 'Cases', 'excerpt'), fixture('r10', 'R10', 'exact', key),
                fixture('definition', key, 'exact', key), fixture('other', '*INITIAL', 'exact', key),
                fixture('unknown', 'Unknown'), fixture('binding', key, 'section', key)];
            reply(search('initial stress section', 'fulltext'), { results });
            assert.deepStrictEqual([...document.querySelectorAll('.search-result')].map(b => b.dataset.sectionId),
                ['definition', 'unknown', 'binding', 'other', 'r10', 'summary']);
            assert.equal(document.querySelectorAll('.result-exact').length, 1);
            assert.equal(document.querySelector('.result-exact').closest('button').dataset.sectionId, 'definition');
            assert.equal(document.querySelectorAll('small.result-keyword').length, 2);
            assert.equal(document.querySelectorAll('.result-preview').length, 1);
            assert.equal(document.querySelectorAll('.result-section-label').length, 3);
            assert.equal(document.querySelector('.result-group__count').textContent, '6');
            const first = search('node'); reply(first);
            assert.equal(document.querySelectorAll('.result-section-label').length, 0);
            assert.equal(document.querySelectorAll('.result-group').length, 2);
            assert.equal(document.querySelectorAll('.search-result strong mark').length, 1);
            assert.equal(document.querySelectorAll('img').length, 0);
            input.focus();
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            assert.equal(document.activeElement, input);
            assert.ok(input.getAttribute('aria-activedescendant'));
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(outgoing.at(-1).type, 'openLocation');
            const emptyReq = search('nomatch', 'keyword'); reply(emptyReq, { results: [] });
            assert.equal(document.querySelector('.search-expand-excerpts').hidden, false);
            document.querySelector('.search-expand-excerpts').click();
            assert.equal(outgoing.at(-1).mode, 'fulltext');
            const newer = search('mat', 'fulltext'); reply(first);
            assert.equal(document.querySelectorAll('.search-result').length, 0);
            reply({ ...newer, mode: 'keyword' });
            assert.equal(document.querySelectorAll('.search-result').length, 0);
            reply(newer);
            assert.equal(document.querySelectorAll('.result-group').length, 2);
            assert.equal(document.querySelectorAll('.result-source').length, 1);
            assert.equal(document.querySelector('.result-source').textContent, 'Elements');
            assert.equal(document.querySelector('.result-preview').textContent, 'node definition');
            document.querySelector('.result-group').open = false;
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            assert.equal(document.getElementById(input.getAttribute('aria-activedescendant')).dataset.sectionId, 'node');
            document.querySelector('.result-group').open = true;
            document.querySelector('.result-copy').click();
            assert.equal(outgoing.at(-1).type, 'copyKeyword');
            input.value = 'next'; input.dispatchEvent(new Event('input', { bubbles: true }));
            assert.equal(document.querySelectorAll('.search-result').length, 2);
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            assert.equal(outgoing.at(-1).query, 'next');
            document.querySelector('#search-clear').click(); reply(newer);
            assert.equal(document.querySelector('#search-panel').hidden, true);
            assert.equal(document.querySelector('#toc').classList.contains('hidden'), false);
            const retry = search('node'); reply(retry, { failed: true });
            assert.equal(document.querySelector('.search-retry').hidden, false);
            document.querySelector('.search-retry').click();
            const pending = outgoing.at(-1);
            input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
            reply(pending);
            assert.equal(document.querySelectorAll('.search-result').length, 0);
            input.dispatchEvent(new Event('compositionend', { bubbles: true }));
        } finally { dom.window.close(); }
    });
});

describe('ManualSidebarProvider enhanced workflows', () => {
    it('supports lazy chapter hydration, recents, current keyword, PDF jump, state persistence, and collapseAll', async function () {
        this.timeout(10_000);
        const { JSDOM } = require('jsdom');
        const pdfOpened = [], outgoing = [];
        let persistedState = null;
        const provider = new ManualSidebarProvider(() => {}, undefined, undefined, {
            openPdf: (manualId, page) => pdfOpened.push([manualId, page]),
        });
        const view = createView();
        view.webview.postMessage = () => Promise.resolve(true);
        const repo = {
            getCapabilities: () => ({ features: { searchZh: true } }),
            listDocuments: () => [{ manualId: 'vol-i', title: 'LS-DYNA Keyword Manual Vol I – Overview', order: 1 }],
            listSections: () => [
                section({ manualId: 'vol-i', sectionId: 'contact-home', titleEn: '*CONTACT', pathEn: 'documents/en/vol-i/chunks/12_contact/12_00_contact.md' }),
                section({ manualId: 'vol-i', sectionId: 'card-2', titleEn: 'Mandatory Card 2', pathEn: 'documents/en/vol-i/chunks/12_contact/12_08_card2.md', level: 3 }),
            ],
            getSection: (_m, id) => repo.listSections().find(s => s.sectionId === id) || null,
            resolveDocumentPdfPath: () => '/pack/vol-i.pdf',
            search: () => [],
        };
        provider.resolveWebviewView(view);
        provider.setCurrentKeywordContext({ keyword: '*CONTACT', locations: [{ manualId: 'vol-i', sectionId: 'contact-home', anchorId: null }] });
        provider.refresh(repo, undefined, false, [{ manualId: 'vol-i', sectionId: 'contact-home', anchorId: null, title: '*CONTACT', pdfPage: 7 }]);
        const dom = new JSDOM(view.webview.html, { runScripts: 'dangerously', pretendToBeVisual: true,
            beforeParse(window) {
                window.acquireVsCodeApi = () => ({
                    postMessage: m => outgoing.push(m),
                    getState: () => persistedState,
                    setState: s => { persistedState = s; },
                });
                window.HTMLElement.prototype.getClientRects = function () { return this.closest('details:not([open])') ? [] : [{}]; };
            } });
        try {
            const { document, Event, MessageEvent, KeyboardEvent } = dom.window;
            assert.ok(document.querySelector('details.recent'));
            assert.equal(document.getElementById('current-keyword').hidden, false);
            const chapter = document.querySelector('details.chapter[data-chapter-key="12_contact"]');
            assert.equal(chapter.querySelectorAll('button.section').length, 0);
            chapter.open = true; chapter.dispatchEvent(new Event('toggle'));
            assert.equal(chapter.querySelectorAll('button.section').length, 2);
            assert.ok(chapter.querySelector('.section__badge'));
            assert.ok(persistedState && persistedState.openChapters.length === 1);
            const tocBtn = chapter.querySelector('button.section');
            tocBtn.focus();
            tocBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            assert.notEqual(document.activeElement, document.getElementById('sidebar-search'));
            chapter.querySelector('.row-pdf').click();
            assert.equal(outgoing.at(-1).type, 'openPdf');
            const rev = Number(view.webview.html.match(/const revision = (\d+);/)[1]);
            dom.window.dispatchEvent(new MessageEvent('message', { data: { type: 'collapseAll', revision: rev } }));
            assert.equal(document.querySelectorAll('#toc details.volume[open], #toc details.chapter[open]').length, 0);
            receive(view, { type: 'openPdf', manualId: 'vol-i', sectionId: 'contact-home' });
            assert.deepStrictEqual(pdfOpened, [['vol-i', 7]]);
        } finally { dom.window.close(); }
    });
});
