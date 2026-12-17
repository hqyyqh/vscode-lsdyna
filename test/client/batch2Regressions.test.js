'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createHealthService } = require('../../src/client/services/healthService');
const { LsdynaStatusBarDashboard } = require('../../src/client/statusBar/dashboard');
const { getIncludeFilePreview } = require('../../src/client/services/includeFilePreview');
const { LsdynaIncludeTreeProvider } = require('../../src/client/providers/includeTreeProvider');

describe('Batch 2 regressions', () => {
    it('B2-1 & B2-2: removes global alwaysShowHeaderActions, categorizes all palette commands, and prevents duplicate titles', () => {
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
        assert.equal(pkg.contributes.configurationDefaults['workbench.view.alwaysShowHeaderActions'], undefined);

        const hidden = new Set(pkg.contributes.menus.commandPalette.filter(m => m.when === 'false').map(m => m.command));
        const visible = pkg.contributes.commands.filter(c => !hidden.has(c.command));
        const uncategorized = visible.filter(c => !c.category).map(c => c.command);
        assert.deepStrictEqual(uncategorized, [], `visible palette commands missing category: ${uncategorized.join(', ')}`);

        const titles = visible.map(c => c.title);
        assert.equal(new Set(titles).size, titles.length, 'visible palette commands must have unique titles');
        assert.ok(pkg.contributes.menus['view/title'].some(m => m.command === 'extension.manual.sidebar.revealCurrent' && m.when.includes('lsdynaManuals.ready')));
        assert.ok(pkg.contributes.menus['view/title'].some(m => m.command === 'extension.includeTree.toggleSize' && m.when.includes('flat-size')));
    });

    it('B2-6: recognizes built-in .asc in Include Tree, menus, and Large File Viewer', async () => {
        const vscode = require('vscode');
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
        assert.ok(pkg.contributes.customEditors[0].selector.some(s => s.filenamePattern === '*.asc'));
        const origWithProgress = vscode.window.withProgress;
        vscode.window.withProgress = (_opts, task) => task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) });
        try {
            let scannedRoot = null;
            const provider = new LsdynaIncludeTreeProvider({
                resolveActiveUri: () => ({ fsPath: '/project/model.asc' }),
                loadProjectStructure: async root => { scannedRoot = root; return { rootFile: root, childrenOf: () => [], graph: { toTree: () => ({ filePath: root, exists: true, children: [] }) }, files: new Map(), missing: [] }; },
            });
            await provider.scan();
            assert.equal(scannedRoot, '/project/model.asc');
        } finally {
            vscode.window.withProgress = origWithProgress;
        }
    });

    it('B2-7: caches manual directory inspection across active-file switches', () => {
        let readdirCalls = 0;
        const fakeFs = {
            existsSync: p => p === '/ws/manuals' || p === '/ws/manuals/indexes',
            statSync: () => ({ isDirectory: () => true }),
            readdirSync: () => { readdirCalls++; return ['vol1.pdf']; },
        };
        const service = createHealthService({
            fs: fakeFs, pathModule: path.posix, platform: 'linux', cwd: '/ws', execPath: '/code/Code',
            getManualsDir: () => 'manuals', getManualFilesCount: () => 1,
        });
        service.getReport({ isLsdyna: true, document: { languageId: 'lsdyna', uri: { fsPath: '/ws/a.k' } }, workspaceFolders: [{ uri: { fsPath: '/ws' } }] });
        const afterFirst = readdirCalls;
        service.getReport({ isLsdyna: true, document: { languageId: 'lsdyna', uri: { fsPath: '/ws/b.k' } }, workspaceFolders: [{ uri: { fsPath: '/ws' } }] });
        assert.equal(readdirCalls, afterFirst, 'switching files should reuse cached manual directory inspection');
    });

    it('B2-8 & B2-9: opens dashboard quick menu even when statusBar.level is off and skips disk read on previewMaxLines <= 0', async () => {
        let opened = false;
        const dashboard = new LsdynaStatusBarDashboard({
            statusBarItem: { show() {}, hide() {}, dispose() {} },
            getContext: () => ({ isLsdyna: true, level: 'off' }),
            showQuickPick: async () => { opened = true; return undefined; },
        });
        await dashboard.showMenu();
        assert.equal(opened, true);
        assert.equal(await getIncludeFilePreview(__filename, 0), null);
    });
});
