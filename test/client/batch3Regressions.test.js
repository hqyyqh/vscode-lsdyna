'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

const { readerChromeIdentity } = require('../../out/manual/readerChrome');
const { ManualSidebarProvider } = require('../../out/manual/ManualSidebarProvider');
const { searchLargeFileLiteral } = require('../../out/core/scanner/largeFileWindowReader');
const { EntityReferencesWebviewProvider } = require('../../out/client/EntityReferencesWebviewProvider');
const { LsdynaEntityReferenceProvider } = require('../../out/client/providers/entityReferenceProvider');

describe('Batch 3 regressions (B3-1 ~ B3-9)', () => {
    it('B3-2: searchLargeFileLiteral matches ASCII case-insensitively with toLowerCase', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-lf-'));
        const file = path.join(dir, 'sample.k');
        fs.writeFileSync(file, '*KEYWORD\n*MAT_ELASTIC\n        1  7.85E-09\n*END\n', 'utf8');
        try {
            const res = await searchLargeFileLiteral(file, 'mat_elastic');
            assert.equal(res.matches.length, 1);
            assert.equal(res.matches[0].lineNumber, 1);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('B3-6: readerChromeIdentity localizes chapterLabel in zh and shortens volumeTitle', () => {
        const docs = [{ manualId: 'vol-i', title: 'LS-DYNA Keyword Manual Vol I – Overview' }];
        const sections = [
            { sectionId: 'intro-home', titleEn: 'Introduction', titleZh: '引言', pathEn: 'documents/en/vol-i/chunks/01_introduction/01_00.md' },
        ];
        const zh = readerChromeIdentity(docs, sections, { manualId: 'vol-i', sectionId: 'intro-home' }, 'zh');
        assert.equal(zh.volumeTitle, 'Vol I · Overview');
        assert.equal(zh.chapterLabel, '引言');
        const en = readerChromeIdentity(docs, sections, { manualId: 'vol-i', sectionId: 'intro-home' }, 'en');
        assert.equal(en.chapterLabel, 'Introduction');
    });

    it('B3-7: ManualSidebarProvider loadError offers configure-pack and refresh posts recents before active location', () => {
        const posted = [];
        const provider = new ManualSidebarProvider(() => {}, undefined, () => {});
        const view = {
            visible: true,
            title: '',
            webview: {
                cspSource: 'vscode-webview:',
                html: '',
                asWebviewUri: u => u,
                onDidReceiveMessage: () => ({ dispose() {} }),
                postMessage: msg => { posted.push(msg); return Promise.resolve(true); },
            },
        };
        provider.resolveWebviewView(view);
        provider.refresh(undefined, undefined, true);
        assert.match(view.webview.html, /class="configure-pack"/);
        assert.match(view.webview.html, /class="retry-load"/);

        const repo = {
            listDocuments: () => [{ manualId: 'vol-i', title: 'Vol I – Overview', order: 1 }],
            listSections: () => [{ manualId: 'vol-i', sectionId: 's1', titleEn: '*NODE', titleZh: '*NODE', pathEn: 'documents/en/vol-i/chunks/01_node/01_00.md', anchors: ['node'] }],
            getSection: () => ({ manualId: 'vol-i', sectionId: 's1', titleEn: '*NODE', titleZh: '*NODE', pathEn: 'documents/en/vol-i/chunks/01_node/01_00.md', anchors: ['node'] }),
            getCapabilities: () => ({ features: { searchZh: true } }),
            getManifestIdentity: () => 'v1',
        };
        const loc = { manualId: 'vol-i', sectionId: 's1', anchorId: null };
        provider.refresh(repo, loc, false, [loc]);
        posted.length = 0;
        provider.refresh(repo, loc, false, [loc]);
        const types = posted.map(m => m.type);
        assert.ok(types.indexOf('setRecents') >= 0 && types.indexOf('setActiveLocation') > types.indexOf('setRecents'));
    });

    it('B3-9: EntityReferencesWebviewProvider maps actionable reasons and sets hasSession context', () => {
        const contexts = new Map();
        const origExec = vscode.commands.executeCommand;
        vscode.commands.executeCommand = (cmd, key, val) => {
            if (cmd === 'setContext') contexts.set(key, val);
            return Promise.resolve();
        };
        const model = new LsdynaEntityReferenceProvider();
        const provider = new EntityReferencesWebviewProvider(process.cwd(), model, () => ['part'], {
            query: async () => {}, infer: async () => {}, search: async () => {},
            setScope: async () => {}, toggleFollow: async () => {}, refresh: async () => {},
            loadMore: async () => {}, open: async () => true, openLargeFile: async () => true,
        });
        try {
            provider.publish();
            assert.equal(contexts.get('lsdynaEntityReferences.hasSession'), false);
            model.publish(
                { targetKind: 'part', id: 1, scope: { kind: 'single-file', filePath: path.resolve('main.k') } },
                { state: 'partial', locations: [], reasons: ['missing-include', 'entity-reference-results-evicted'] },
            );
            const state = provider.viewState();
            assert.equal(state.reasonDetails.length, 2);
            provider.publish();
            assert.equal(contexts.get('lsdynaEntityReferences.hasSession'), true);
        } finally {
            vscode.commands.executeCommand = origExec;
            provider.dispose();
            model.dispose();
        }
    });
});
