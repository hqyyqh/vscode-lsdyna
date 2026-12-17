'use strict';
const { makeTemp, createRuntimeManualPack } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");

describe('extension.openManual command', () => {
    const hostPath = value => path.resolve(value.replace(/\\/g, '/'));
    let originalPlatform;
    let originalExec;
    let originalSpawn;
    let originalExistsSync;
    let originalOpenExternal;
    let originalGetConfiguration;
    let originalRegisterCommand;
    let originalPathEnv;
    let originalLocalAppdataEnv;
    let originalAppdataEnv;
    let originalWorkspaceFolders;
    const restoreEnvironment = () => {
        for (const [key, value] of [['PATH', originalPathEnv], ['LOCALAPPDATA', originalLocalAppdataEnv], ['APPDATA', originalAppdataEnv]]) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };

    let execCalls = [];
    let spawnCalls = [];
    let openExternalCalls = [];
    let registeredCommands = new Map();
    let mockExistsMap = {};
    let mockRegistryData = {};
    let mockConfig = {};
    let mockSpawnError = false;

    before(() => {
        originalPlatform = process.platform;
        originalExec = require('child_process').exec;
        originalSpawn = require('child_process').spawn;
        originalExistsSync = require('fs').existsSync;
        originalOpenExternal = vscodeMock.env ? vscodeMock.env.openExternal : undefined;
        originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        originalRegisterCommand = vscodeMock.commands.registerCommand;
        originalPathEnv = process.env.PATH;
        originalLocalAppdataEnv = process.env.LOCALAPPDATA;
        originalAppdataEnv = process.env.APPDATA;
        originalWorkspaceFolders = vscodeMock.workspace.workspaceFolders;

        vscodeMock.commands.registerCommand = (id, callback) => {
            registeredCommands.set(id, callback);
            return { dispose() {} };
        };

        if (!vscodeMock.env) {
            vscodeMock.env = {};
        }
        vscodeMock.env.openExternal = (uri) => {
            openExternalCalls.push(uri);
            return Promise.resolve(true);
        };
    });

    after(() => {
        Object.defineProperty(process, 'platform', { value: originalPlatform });
        require('child_process').exec = originalExec;
        require('child_process').spawn = originalSpawn;
        require('fs').existsSync = originalExistsSync;
        if (originalOpenExternal) {
            vscodeMock.env.openExternal = originalOpenExternal;
        } else {
            delete vscodeMock.env.openExternal;
        }
        vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        vscodeMock.commands.registerCommand = originalRegisterCommand;
        vscodeMock.workspace.workspaceFolders = originalWorkspaceFolders;
        restoreEnvironment();
    });

    const subscriptions = [];
    afterEach(() => { for (const item of subscriptions.splice(0)) item?.dispose?.(); });
    beforeEach(async () => {
        execCalls = [];
        spawnCalls = [];
        openExternalCalls = [];
        registeredCommands.clear();
        mockExistsMap = {};
        mockRegistryData = {};
        mockConfig = {};
        mockSpawnError = false;
        restoreEnvironment();

        require('fs').existsSync = (p) => {
            if (p in mockExistsMap) {
                return mockExistsMap[p];
            }
            if (typeof p === 'string' && p.toLowerCase().includes('sumatrapdf.exe')) {
                return false;
            }
            if (Object.entries(mockExistsMap).some(([file, exists]) => exists
                && file.startsWith(String(p) + path.sep))) return true;
            return originalExistsSync(p);
        };

        require('child_process').exec = (cmd, options, cb) => {
            if (typeof options === 'function') {
                cb = options;
                options = undefined;
            }
            execCalls.push(cmd);
            if (cmd in mockRegistryData) {
                const res = mockRegistryData[cmd];
                if (res.error) {
                    cb(new Error(res.error));
                } else {
                    cb(null, res.stdout || '');
                }
            } else {
                cb(null, '');
            }
        };

        require('child_process').spawn = (exe, args, options) => {
            spawnCalls.push({ exe, args, options });
            const mockChild = {
                on: (event, cb) => {
                    if (event === 'error' && mockSpawnError) {
                        cb(new Error('Spawn error'));
                    }
                },
                unref: () => {}
            };
            return mockChild;
        };

        vscodeMock.workspace.getConfiguration = (section) => {
            return {
                get: (key) => {
                    if (section === 'lsdyna' && key === 'manualsDir') {
                        return mockConfig.manualsDir;
                    }
                    return undefined;
                }
            };
        };

        vscodeMock.workspace.workspaceFolders = undefined;

        // Sumatra path is session-cached; reset after config/workspace mocks are ready.
        if (extensionModule._internals && typeof extensionModule._internals.clearSumatraPathCache === 'function') {
            extensionModule._internals.clearSumatraPathCache();
        }

        await extensionModule.activate({
            subscriptions,
            asAbsolutePath: (relPath) => `C:\\mock-extension-path\\${relPath}`
        });
    });

    it('uses absolute manualsDir path to resolve SumatraPDF.exe when present', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = hostPath('C:\\custom\\manuals');
        mockExistsMap[hostPath('C:\\custom\\manuals\\SumatraPDF.exe')] = true;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.deepStrictEqual(spawnCalls, [{
            exe: hostPath('C:\\custom\\manuals\\SumatraPDF.exe'),
            args: ['-reuse-instance', '-page', '12', pdfPath],
            options: { shell: false, detached: true, stdio: 'ignore', windowsHide: false },
        }]);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 0);
    });

    it('uses SumatraPDF.exe from a packaged pdf subdirectory', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = hostPath('C:\\manual-pack');
        mockExistsMap[hostPath('C:\\manual-pack\\pdf\\SumatraPDF.exe')] = true;

        const openManual = registeredCommands.get('extension.openManual');
        await openManual(hostPath('C:\\manual-pack\\pdf\\Volume I.pdf'), 8);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(spawnCalls[0].exe, hostPath('C:\\manual-pack\\pdf\\SumatraPDF.exe'));
        assert.deepStrictEqual(spawnCalls[0].args, ['-reuse-instance', '-page', '8', hostPath('C:\\manual-pack\\pdf\\Volume I.pdf')]);
        assert.strictEqual(openExternalCalls.length, 0);
    });

    it('uses relative manualsDir next to Code.exe before workspaceFolders', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = 'relative/manuals';
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: hostPath('C:\\workspace') } }];
        // Only workspace has Sumatra — still works as fallback when install root misses it.
        mockExistsMap[hostPath('C:\\workspace\\relative\\manuals\\SumatraPDF.exe')] = true;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(spawnCalls[0].exe, hostPath('C:\\workspace\\relative\\manuals\\SumatraPDF.exe'));
        assert.deepStrictEqual(spawnCalls[0].args, ['-reuse-instance', '-page', '12', pdfPath]);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 0);
    });

    it('prefers Code.exe-relative manualsDir over workspace when both have Sumatra', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = 'relative/manuals';
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: hostPath('C:\\workspace') } }];
        const exeDir = path.dirname(process.execPath);
        const exeSumatra = path.join(exeDir, 'relative', 'manuals', 'SumatraPDF.exe');
        mockExistsMap[exeSumatra] = true;
        mockExistsMap[hostPath('C:\\workspace\\relative\\manuals\\SumatraPDF.exe')] = true;

        const openManual = registeredCommands.get('extension.openManual');
        await openManual(hostPath('C:\\path\\to\\manual.pdf'), 12);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(spawnCalls[0].exe, exeSumatra);
    });

    it('uses the viewer from the reader-selected workspace pack over an earlier empty candidate', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = 'relative/manuals';
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: hostPath('C:\\workspace') } }];
        const exeRoot = path.join(path.dirname(process.execPath), 'relative', 'manuals');
        const selected = path.join(hostPath('C:\\workspace'), 'relative', 'manuals');
        mockExistsMap[path.join(exeRoot, 'SumatraPDF.exe')] = true;
        mockExistsMap[path.join(selected, 'indexes')] = true;
        mockExistsMap[path.join(selected, 'pdf', 'SumatraPDF.exe')] = true;
        await registeredCommands.get('extension.openManual')(hostPath('C:\\model\\manual.pdf'), 1);
        assert.equal(spawnCalls[0].exe, path.join(selected, 'pdf', 'SumatraPDF.exe'));
    });
    it('uses the system viewer when the selected pack has no Sumatra even if another candidate does', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = 'relative/manuals';
        vscodeMock.workspace.workspaceFolders = [{ uri: { fsPath: hostPath('C:\\workspace') } }];
        mockExistsMap[path.join(path.dirname(process.execPath), 'relative', 'manuals', 'indexes')] = true;
        mockExistsMap[path.join(hostPath('C:\\workspace'), 'relative', 'manuals', 'SumatraPDF.exe')] = true;
        await registeredCommands.get('extension.openManual')(hostPath('C:\\model\\manual.pdf'), 1);
        assert.equal(spawnCalls.length, 0);
        assert.equal(openExternalCalls.length, 1);
    });

    it('uses relative manualsDir path resolved against process.cwd() when install root and workspace miss', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = 'relative/manuals';
        vscodeMock.workspace.workspaceFolders = undefined;
        const resolvedPath = path.resolve(process.cwd(), 'relative/manuals', 'SumatraPDF.exe');
        mockExistsMap[resolvedPath] = true;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(spawnCalls[0].exe, resolvedPath);
        assert.deepStrictEqual(spawnCalls[0].args, ['-reuse-instance', '-page', '12', pdfPath]);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 0);
    });

    it('returns null and falls back to fallback command when manualsDir is not configured', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = undefined;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 0);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 1);
    });

    it('returns null and falls back when SumatraPDF.exe does not exist in manualsDir', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = hostPath('C:\\custom\\manuals');
        mockExistsMap[hostPath('C:\\custom\\manuals\\SumatraPDF.exe')] = false;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 0);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 1);
    });

    it('falls back to the system PDF handler when Sumatra launch fails', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = hostPath('C:\\custom\\manuals');
        mockExistsMap[hostPath('C:\\custom\\manuals\\SumatraPDF.exe')] = true;

        mockSpawnError = true;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path\\to\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 1);
    });

    it('passes shell metacharacters in PDF paths as opaque arguments', async () => {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        mockConfig.manualsDir = hostPath('C:\\custom\\manuals');
        mockExistsMap[hostPath('C:\\custom\\manuals\\SumatraPDF.exe')] = true;

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = hostPath('C:\\path & 100%!\\manual.pdf');
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 1);
        assert.strictEqual(spawnCalls[0].args.at(-1), pdfPath);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 0);
    });

    it('directly uses vscode.env.openExternal on non-Windows platforms', async () => {
        Object.defineProperty(process, 'platform', { value: 'darwin' });

        const openManual = registeredCommands.get('extension.openManual');
        assert.ok(openManual);

        const pdfPath = '/path/to/manual.pdf';
        await openManual(pdfPath, 12);

        assert.strictEqual(spawnCalls.length, 0);
        assert.strictEqual(execCalls.length, 0);
        assert.strictEqual(openExternalCalls.length, 1);
        assert.strictEqual(openExternalCalls[0].fsPath, '/path/to/manual.pdf');
    });

    for (const failure of ['true', 'false', 'rejected', 'thrown']) {
        it(`observes a ${failure} system PDF open result without blocking the command`, async () => {
            Object.defineProperty(process, 'platform', { value: failure === 'rejected' || failure === 'thrown' ? 'win32' : 'darwin' });
            if (failure === 'thrown') {
                mockConfig.manualsDir = hostPath('C:\\custom\\manuals');
                mockExistsMap[hostPath('C:\\custom\\manuals\\SumatraPDF.exe')] = true;
                mockSpawnError = true;
            }
            extensionModule._internals.clearSumatraPathCache();
            const originalOpen = vscodeMock.env.openExternal;
            const originalWarning = vscodeMock.window.showWarningMessage;
            const messages = [];
            let settle;
            vscodeMock.window.showWarningMessage = async message => { messages.push(message); };
            vscodeMock.env.openExternal = uri => {
                openExternalCalls.push(uri);
                if (failure === 'thrown') throw new Error('System opener rejected the file');
                return new Promise((resolve, reject) => {
                    settle = () => ['true', 'false'].includes(failure) ? resolve(failure === 'true') : reject(new Error('System opener rejected the file'));
                });
            };
            try {
                assert.strictEqual(registeredCommands.get('extension.openManual')('/path/to/manual.pdf', 12), undefined);
                assert.equal(openExternalCalls.length, 1);
                assert.equal(spawnCalls.length, failure === 'thrown' ? 1 : 0);
                if (settle) {
                    assert.deepEqual(messages, []);
                    settle();
                }
                await new Promise(resolve => setImmediate(resolve));
                assert.deepEqual(messages, failure === 'true' ? [] : [i18n.get('manualPdfNotOpened')]);
            } finally {
                vscodeMock.env.openExternal = originalOpen;
                vscodeMock.window.showWarningMessage = originalWarning;
            }
        });
    }

    it('re-resolves a stable chapter identity against the currently configured pack', async () => {
        const manualId = 'keyword-vol-ii-material-models';
        const createPack = (pdfFile, page) => createRuntimeManualPack({
            documents: [{
                slug: manualId,
                title: 'LS-DYNA dev Keyword Manual Vol II - Material Models',
                order: 2,
                pdfFile,
            }],
            sections: [{
                manualId,
                sectionId: 'mat-024',
                level: 2,
                titleEn: 'MAT_024/MAT_PIECEWISE_LINEAR_PLASTICITY',
                titleZh: '材料 024',
                anchors: ['mat-024'],
                pathEn: 'documents/en/vol-ii/mat-024.md',
                pathZh: 'documents/zh/vol-ii/mat-024.md',
                pdfPage: page,
            }],
            keywords: {
                '*MAT_024': {
                    manualId,
                    sectionId: 'mat-024',
                    anchorId: 'mat-024',
                    pdfPage: page,
                },
            },
        });
        const firstRoot = createPack('pdf/old-version.pdf', 338);
        const currentRoot = createPack('pdf/current-version.pdf', 356);
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const executed = [];

        try {
            // The hover link may have been created for the first pack, but it
            // carries only chapter identity. The click must use current config.
            mockConfig.manualsDir = firstRoot;
            mockConfig.manualsDir = currentRoot;
            vscodeMock.commands.executeCommand = (...args) => {
                executed.push(args);
                return Promise.resolve();
            };

            const openPackChapter = registeredCommands.get('extension.manual.openPackChapter');
            await openPackChapter('*MAT_024', manualId, 'mat-024', 'pdf');

            assert.deepStrictEqual(executed, [[
                'extension.openManual',
                path.join(currentRoot, 'pdf', 'current-version.pdf'),
                356,
            ]]);
        } finally {
            vscodeMock.commands.executeCommand = originalExecuteCommand;
        }
    });

    it('does not guess a PDF or page when the structured chapter is incomplete', async () => {
        const manualId = 'keyword-vol-ii-material-models';
        const createIncompletePack = (pdfPage, createPdfs) => createRuntimeManualPack({
            sections: [{
                manualId,
                sectionId: 'mat-024',
                level: 2,
                titleEn: 'MAT_024/MAT_PIECEWISE_LINEAR_PLASTICITY',
                titleZh: '材料 024',
                anchors: ['mat-024'],
                pathEn: 'documents/en/vol-ii/mat-024.md',
                pathZh: 'documents/zh/vol-ii/mat-024.md',
                pdfPage,
            }],
            keywords: {
                '*MAT_024': {
                    manualId,
                    sectionId: 'mat-024',
                    anchorId: 'mat-024',
                    pdfPage,
                },
            },
            createPdfs,
        });
        const missingPageRoot = createIncompletePack(null, true);
        const missingPdfRoot = createIncompletePack(356, false);
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        const originalShowInformationMessage = vscodeMock.window.showInformationMessage;
        const originalGetManualLocations = require("../../src/core/manualIndexer").getManualLocations;
        const messages = [];
        let opened = false;

        try {
            vscodeMock.commands.executeCommand = () => {
                opened = true;
                return Promise.resolve();
            };
            vscodeMock.window.showInformationMessage = message => {
                messages.push(message);
            };
            require("../../src/core/manualIndexer").getManualLocations = () => {
                throw new Error('structured PDF open must not scan sibling PDFs');
            };
            const openPackChapter = registeredCommands.get('extension.manual.openPackChapter');

            mockConfig.manualsDir = missingPageRoot;
            await openPackChapter('*MAT_024', manualId, 'mat-024', 'pdf');
            mockConfig.manualsDir = missingPdfRoot;
            await openPackChapter('*MAT_024', manualId, 'mat-024', 'pdf');

            assert.strictEqual(opened, false);
            assert.deepStrictEqual(messages, [
                i18n.get('manualChapterPdfPageMissing', 'MAT_024/MAT_PIECEWISE_LINEAR_PLASTICITY'),
                i18n.get('manualReaderPdfNotFound'),
            ]);
        } finally {
            vscodeMock.commands.executeCommand = originalExecuteCommand;
            vscodeMock.window.showInformationMessage = originalShowInformationMessage;
            require("../../src/core/manualIndexer").getManualLocations = originalGetManualLocations;
        }
    });

    it('picks a real official chapter before opening the requested target', async () => {
        const manualId = 'keyword-vol-ii-material-models';
        const root = createRuntimeManualPack({
            sections: [
                {
                    manualId,
                    sectionId: 'mat-160',
                    level: 2,
                    titleEn: 'MAT_160/MAT_ALE_INCOMPRESSIBLE',
                    titleZh: '不可压缩 ALE 材料 160',
                    anchors: ['mat-160'],
                    pathEn: 'documents/en/vol-ii/mat-160.md',
                    pathZh: 'documents/zh/vol-ii/mat-160.md',
                    pdfPage: 1198,
                },
                {
                    manualId,
                    sectionId: 'mat-ale-05',
                    level: 2,
                    titleEn: 'MAT_ALE_05/MAT_ALE_INCOMPRESSIBLE',
                    titleZh: '不可压缩 ALE 材料 05',
                    anchors: ['mat-ale-05'],
                    pathEn: 'documents/en/vol-ii/mat-ale-05.md',
                    pathZh: 'documents/zh/vol-ii/mat-ale-05.md',
                    pdfPage: 2147,
                },
            ],
            keywords: {
                '*MAT_ALE_INCOMPRESSIBLE': {
                    manualId,
                    sectionId: 'mat-160',
                    anchorId: 'mat-160',
                    pdfPage: 1198,
                    alternateLocations: [{
                        manualId,
                        sectionId: 'mat-ale-05',
                        anchorId: 'mat-ale-05',
                        pdfPage: 2147,
                    }],
                },
            },
        });
        const originalShowQuickPick = vscodeMock.window.showQuickPick;
        const originalExecuteCommand = vscodeMock.commands.executeCommand;
        let picker;
        let executed;

        try {
            mockConfig.manualsDir = root;
            vscodeMock.window.showQuickPick = (items, options) => {
                picker = { items, options };
                return Promise.resolve(items[1]);
            };
            vscodeMock.commands.executeCommand = (...args) => {
                executed = args;
                return Promise.resolve();
            };

            const pickPackChapter = registeredCommands.get('extension.manual.pickPackChapter');
            await pickPackChapter('*MAT_ALE_INCOMPRESSIBLE', 'pdf');

            assert.strictEqual(picker.options.placeHolder, i18n.get('selectManualChapter'));
            assert.strictEqual(
                picker.items[1].label,
                '$(book) MAT_ALE_05/MAT_ALE_INCOMPRESSIBLE',
            );
            assert.deepStrictEqual(executed, [
                'extension.openManual',
                path.join(root, 'pdf', 'keyword-vol-ii.pdf'),
                2147,
            ]);
        } finally {
            vscodeMock.window.showQuickPick = originalShowQuickPick;
            vscodeMock.commands.executeCommand = originalExecuteCommand;
        }
    });

    it('shows the reader warning only for approximate keyword matches', async () => {
        const root = makeTemp(path.join(os.tmpdir(), 'lsdyna-reader-match-command-'));
        const indexes = path.join(root, 'indexes');
        fs.mkdirSync(indexes);
        fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify({
            schemaVersion: 1,
            generatedAt: '2026-07-27T00:00:00Z',
            documents: [{ slug: 'vol-i', title: 'Volume I', order: 1 }],
        }));
        fs.writeFileSync(path.join(indexes, 'keywords.json'), JSON.stringify({
            schemaVersion: 1,
            keywords: {},
        }));
        fs.writeFileSync(path.join(indexes, 'sections.json'), JSON.stringify({
            schemaVersion: 1,
            sections: [],
        }));
        fs.writeFileSync(path.join(indexes, 'anchors.json'), JSON.stringify({
            schemaVersion: 1,
            anchors: {},
        }));

        const { ManualIndexRepository } = require("../../src/manual/ManualIndexRepository");
        const { ManualReaderPanel } = require("../../src/manual/ManualReaderPanel");
        const originalResolveKeywordLocations = ManualIndexRepository.prototype.resolveKeywordLocations;
        const originalShowPanel = ManualReaderPanel.show;
        const originalSetStatusBarMessage = vscodeMock.window.setStatusBarMessage;
        const messages = [];
        let opened = 0;

        mockConfig.manualsDir = root;
        ManualIndexRepository.prototype.resolveKeywordLocations = function (keyword) {
            return [{
                manualId: 'vol-i',
                sectionId: 'material',
                anchorId: null,
                requestedKeyword: keyword,
                matchedKeyword: '*MAT_024',
                matchKind: keyword.includes('APPROXIMATE') ? 'approximate' : 'section',
            }];
        };
        ManualReaderPanel.show = () => { opened++; };
        vscodeMock.window.setStatusBarMessage = message => {
            messages.push(message);
        };

        try {
            const openCurrentKeyword = registeredCommands.get('extension.manual.openCurrentKeyword');
            assert.ok(openCurrentKeyword);
            await openCurrentKeyword('*MAT_APPROXIMATE_CASE');
            await openCurrentKeyword('*MAT_024_LOG_INTERPOLATION');

            assert.strictEqual(opened, 2);
            assert.deepStrictEqual(messages, []);
        } finally {
            ManualIndexRepository.prototype.resolveKeywordLocations = originalResolveKeywordLocations;
            ManualReaderPanel.show = originalShowPanel;
            vscodeMock.window.setStatusBarMessage = originalSetStatusBarMessage;
        }
    });
});
