'use strict';
const { makeEditableEditor } = require('./extensionFixtures');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
    fakeDoc,
    vscodeMock
} = require("../support/helpers");
const i18n = require("../../src/core/i18n");
const extensionModule = require("../../src/extension");
const {
    collectLineLengthDiagnostics,
    LsdynaKeywordOptionsCodeLensProvider,
    chooseKeywordOptionsQuickPickLegacy: chooseKeywordOptionsForEditor
} = extensionModule._internals;

// ---------------------------------------------------------------------------
// Keyword option interactions
// ---------------------------------------------------------------------------

describe('LS-DYNA keyword option interactions', () => {
    let originalShowQuickPick;
    let originalShowInformationMessage;
    let originalShowWarningMessage;

    beforeEach(() => {
        originalShowQuickPick = vscodeMock.window.showQuickPick;
        originalShowInformationMessage = vscodeMock.window.showInformationMessage;
        originalShowWarningMessage = vscodeMock.window.showWarningMessage;
    });

    afterEach(() => {
        vscodeMock.window.showQuickPick = originalShowQuickPick;
        vscodeMock.window.showInformationMessage = originalShowInformationMessage;
        vscodeMock.window.showWarningMessage = originalShowWarningMessage;
        i18n.updateLanguage();
    });

    it('hides keyword action CodeLens by default', () => {
        const provider = new LsdynaKeywordOptionsCodeLensProvider();
        const doc = fakeDoc('*NODE\n*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE\n');

        const lenses = provider.provideCodeLenses(doc);

        assert.deepEqual(lenses, []);
    });

    it('shows keyword action CodeLens for all keywords only when configured', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'codeLens.showOnAllKeywords' ? true : defaultValue,
        });

        try {
            const provider = new LsdynaKeywordOptionsCodeLensProvider();
            const doc = fakeDoc('*NODE\n*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE\n*NOT_A_VERIFIED_KEYWORD\n*INTERFACE_DE_HBOND_TITLE\n');
            const lenses = provider.provideCodeLenses(doc);
            const nodeLenses = lenses.filter(lens => lens.range.start.line === 0);
            const optionLenses = lenses.filter(lens => lens.range.start.line === 1);

            assert.deepEqual(lenses.filter(lens => lens.range.start.line === 3).map(lens => lens.command.command),
                ['extension.selectKeyword']);
            assert.equal(nodeLenses.length, 3);
            const nodeManagerLens = nodeLenses.find(lens => lens.command.command === 'extension.lsdynaChooseKeywordOptions');
            assert.ok(nodeManagerLens);
            assert.deepEqual(nodeManagerLens.command.arguments, [0]);
            assert.equal(lenses.some(lens => lens.range.start.line === 2), false);
            assert.ok(nodeLenses.some(lens => lens.command.command === 'extension.selectKeyword'));
            assert.ok(nodeLenses.some(lens => lens.command.command === 'extension.lsdynaFormatSelection'));
            assert.equal(optionLenses.length, 3);
            const optionsLens = optionLenses.find(lens => lens.command.command === 'extension.lsdynaChooseKeywordOptions');
            assert.ok(optionsLens);
            assert.ok(optionsLens.command.title.includes('Keyword Manager'));
            assert.ok(optionsLens.command.title.includes('ID, MPP, A-G'));
            assert.ok(optionLenses.some(lens => lens.command.command === 'extension.selectKeyword'));
            assert.ok(optionLenses.some(lens => lens.command.command === 'extension.lsdynaFormatSelection'));
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
        }
    });

    it('shows an information message when the current keyword has no options', async () => {
        const editor = makeEditableEditor(['*NODE'], 0);
        let message = '';
        vscodeMock.window.showInformationMessage = (value) => {
            message = value;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.ok(message.includes('No LS-DYNA keyword options'));
    });

    it('adds TITLE to MAT_001 and inserts a managed title comment with skeleton line', async () => {
        const editor = makeEditableEditor(['*MAT_001', '        1'], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) {
                return items.filter(item => item.label === 'TITLE');
            }
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, [
            '*MAT_001_TITLE',
            '$# title                                                                        ',
            '',
            '        1'
        ]);
    });

    it('does not apply keyword options after the document changes while the picker is open', async () => {
        const editor = makeEditableEditor(['*MAT_001', '        1'], 0);
        editor.document.version = 1;
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) {
                editor.lines.unshift('$ concurrent engineer edit');
                editor.document.version = 2;
                return items.filter(item => item.label === 'TITLE');
            }
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, [
            '$ concurrent engineer edit',
            '*MAT_001',
            '        1',
        ]);
    });

    it('removes a strict managed TITLE comment with its empty skeleton line', async () => {
        const editor = makeEditableEditor([
            '*MAT_001_TITLE',
            '$# title                                                                        ',
            '',
            '        1'
        ], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, ['*MAT_001', '        1']);
    });

    it('preserves orphan option comments without assigning them to data', async () => {
        const editor = makeEditableEditor([
            '*MAT_024',
            '$# title                                                                        ',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '                                                                 1e+21          '
        ], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, [
            '*MAT_024',
            '$# title                                                                        ',
            '$#     mid        ro         e        pr      sigy      etan      fail      tdel',
            '                                                                 1e+21          '
        ]);
    });

    it('preserves blank data records following orphan option comments', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
            '$#  ignore      bckt    lcbckt    ns2trk   inititr    parmax    unused    cparm8',
            '$#     cidheading                                                               ',
            '',
            '$#    ssid      msid     sstyp     mstyp    sboxid    mboxid       spr       mpr',
            ''
        ], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'None');
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, [
            '*CONTACT_AUTOMATIC_SINGLE_SURFACE',
            '$#  ignore      bckt    lcbckt    ns2trk   inititr    parmax    unused    cparm8',
            '$#     cidheading                                                               ',
            '',
            '$#    ssid      msid     sstyp     mstyp    sboxid    mboxid       spr       mpr',
            ''
        ]);
    });

    it('does not remove a non-empty TITLE line without confirmation', async () => {
        const editor = makeEditableEditor(['*MAT_001_TITLE', 'Steel', '        1'], 0);
        let warning = '';
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return undefined;
        };
        vscodeMock.window.showWarningMessage = async (value) => {
            warning = value;
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.match(warning, /non-?empty/i);
        assert.deepEqual(editor.lines, ['*MAT_001_TITLE', 'Steel', '        1']);
    });

    it('adds CONTACT optional cards A-F from the range picker', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
        ], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'A-F');
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.equal(editor.lines.length, 16);
        assert.equal(editor.lines[0], '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE');
        assert.equal(editor.lines[4], '$#    soft    sofscl    lcidab    maxpar     sbopt     depth     bsort    frcfrq');
        assert.equal(editor.lines[14], '$#  pstiff   ignroff               fstol    2dbinr    ssftyp     swtpr    tetfac');
        assert.equal(editor.lines[15].trim(), '');
    });

    it('removes strict CONTACT optional card comments when shrinking options', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            '$#    soft    sofscl    lcidab    maxpar     sbopt     depth     bsort    frcfrq',
            '',
            '$#  penmax    thkopt    shlthk     snlog      isym     i2d3d    sldthk    sldstf',
            '',
            '$#    igap    ignore    dprfac    dtstif     edgek              flangl   cid_rcf',
            '',
            '$#   q2tri    dtpchk     sfnbr    fnlscl    dnlscl      tcso    tiedid    shledg',
            '',
            '$#  sharec    cparm8    ipback     srnde    fricsf      icor     ftorq    region',
            '',
            '$#  pstiff   ignroff               fstol    2dbinr    ssftyp     swtpr    tetfac',
            ''
        ], 0);
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'A-C');
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.deepEqual(editor.lines, [
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            '$#    soft    sofscl    lcidab    maxpar     sbopt     depth     bsort    frcfrq',
            '',
            '$#  penmax    thkopt    shlthk     snlog      isym     i2d3d    sldthk    sldstf',
            '',
            '$#    igap    ignore    dprfac    dtstif     edgek              flangl   cid_rcf',
            ''
        ]);
    });

    it('does not shrink CONTACT F to C when removed option cards contain user data', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            '',
            '',
            '',
            'user data in optional D',
            '',
            '',
        ], 0);
        let warning = '';
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'A-C');
        };
        vscodeMock.window.showWarningMessage = async (value) => {
            warning = value;
            return undefined;
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.match(warning, /non-?empty/i);
        assert.equal(editor.lines.length, 10);
        assert.equal(editor.lines[7], 'user data in optional D');
    });

    it('shrinks CONTACT F to C only after explicit confirmation', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            'optional A',
            'optional B',
            'optional C',
            'user data in optional D',
            'user data in optional E',
            'user data in optional F',
        ], 0);
        let warningArgs;
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'A-C');
        };
        vscodeMock.window.showWarningMessage = async (...args) => {
            warningArgs = args;
            return i18n.get('removeLines');
        };

        await chooseKeywordOptionsForEditor(editor);

        assert.match(warningArgs[0], /non-?empty/i);
        assert.deepEqual(warningArgs[1], { modal: true });
        assert.equal(warningArgs[2], i18n.get('removeLines'));
        assert.deepEqual(editor.lines, [
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            'optional A',
            'optional B',
            'optional C',
        ]);
    });

    it('does not shrink CONTACT after the active editor changes during confirmation', async () => {
        const editor = makeEditableEditor([
            '*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE',
            'base 1',
            'base 2',
            'base 3',
            'optional A',
            'optional B',
            'optional C',
            'user data in optional D',
            'user data in optional E',
            'user data in optional F',
        ], 0);
        const original = editor.lines.slice();
        const otherEditor = makeEditableEditor(['*NODE', '       2'], 0);
        const originalActiveTextEditor = vscodeMock.window.activeTextEditor;
        vscodeMock.window.activeTextEditor = editor;
        vscodeMock.window.showQuickPick = async (items, options) => {
            if (options && options.canPickMany) return [];
            return items.find(item => item.label === 'A-C');
        };
        vscodeMock.window.showWarningMessage = async () => {
            vscodeMock.window.activeTextEditor = otherEditor;
            return i18n.get('removeLines');
        };

        try {
            await chooseKeywordOptionsForEditor(editor);
        } finally {
            vscodeMock.window.activeTextEditor = originalActiveTextEditor;
        }

        assert.deepEqual(editor.lines, original);
        assert.deepEqual(otherEditor.lines, ['*NODE', '       2']);
    });

    it('localizes keyword option CodeLens and picker messages', async () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => {
                if (key === 'language') return 'zh-cn';
                if (key === 'codeLens.showOnAllKeywords') return true;
                return defaultValue;
            },
        });
        i18n.updateLanguage();

        try {
            const provider = new LsdynaKeywordOptionsCodeLensProvider();
            const lenses = provider.provideCodeLenses(fakeDoc('*CONTACT_AUTOMATIC_SURFACE_TO_SURFACE\n'));
            const optionsLens = lenses.find(lens => lens.command.command === 'extension.lsdynaChooseKeywordOptions');
            assert.ok(optionsLens.command.title.includes('关键字管理器'));

            const editor = makeEditableEditor(['*NODE'], 0);
            let message = '';
            vscodeMock.window.showInformationMessage = (value) => {
                message = value;
            };
            await chooseKeywordOptionsForEditor(editor);

            assert.ok(message.includes('没有可用的 LS-DYNA 关键字选项'));
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('supports auto language mode by following VS Code language', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        const originalEnv = vscodeMock.env;
        vscodeMock.env = { ...(vscodeMock.env || {}), language: 'en' };
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key) => key === 'language' ? 'auto' : undefined
        });

        try {
            i18n.updateLanguage();
            assert.equal(i18n.getLanguage(), 'en');

            vscodeMock.env.language = 'zh-cn';
            i18n.updateLanguage();
            assert.equal(i18n.getLanguage(), 'zh-cn');
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            vscodeMock.env = originalEnv;
            i18n.updateLanguage();
        }
    });

    it('refreshes auto language UI when VS Code display language changes at runtime', async () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        const originalEnv = vscodeMock.env;
        const originalOnDidChangeConfiguration = vscodeMock.workspace.onDidChangeConfiguration;
        const originalCreateTreeView = vscodeMock.window.createTreeView;
        const configCallbacks = [];
        const treeViews = new Map();

        vscodeMock.env = { ...(vscodeMock.env || {}), language: 'en' };
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'auto' : defaultValue
        });
        vscodeMock.workspace.onDidChangeConfiguration = (callback) => {
            configCallbacks.push(callback);
            return { dispose() {} };
        };
        vscodeMock.window.createTreeView = (id) => {
            const view = { title: '', dispose() {} };
            treeViews.set(id, view);
            return view;
        };

        try {
            i18n.updateLanguage();
            await extensionModule.activate({
                subscriptions: [],
                globalState: {
                    get: () => undefined,
                    update: () => Promise.resolve(),
                },
            });

            assert.equal(i18n.getLanguage(), 'en');
            assert.equal(treeViews.get('lsdynaIncludeTree').title, 'Include Tree');

            vscodeMock.env.language = 'zh-cn';
            for (const callback of configCallbacks) {
                callback({ affectsConfiguration: key => key === 'locale' });
            }

            assert.equal(i18n.getLanguage(), 'zh-cn');
            assert.equal(treeViews.get('lsdynaIncludeTree').title, '引用文件树');
            assert.equal(treeViews.get('lsdynaKeywordIndex').title, '关键字索引');
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            vscodeMock.env = originalEnv;
            vscodeMock.workspace.onDidChangeConfiguration = originalOnDidChangeConfiguration;
            vscodeMock.window.createTreeView = originalCreateTreeView;
            i18n.updateLanguage();
        }
    });

    it('declares auto as the default extension language option', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../../package.json"), 'utf8'));
        const languageConfig = Object.assign({}, ...[pkg.contributes.configuration].flat().map(group => group.properties))['lsdyna.language'];

        assert.equal(languageConfig.default, 'auto');
        assert.deepEqual(languageConfig.enum, ['auto', 'zh-cn', 'en']);
    });

    it('keeps runtime i18n keys complete for both supported languages', () => {
        function collectSourceFiles(dir, result = []) {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const entryPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    collectSourceFiles(entryPath, result);
                } else if (entry.name.endsWith('.ts')) {
                    result.push(entryPath);
                }
            }
            return result;
        }

        function collectUsedI18nKeys(srcDir) {
            const keys = new Set();
            for (const filePath of collectSourceFiles(srcDir)) {
                const source = fs.readFileSync(filePath, 'utf8');
                for (const match of source.matchAll(/i18n\.get\('([^']+)'/g)) {
                    keys.add(match[1]);
                }
            }
            return keys;
        }

        const repoRoot = path.join(__dirname, "../..");
        const directory = path.join(repoRoot, 'src/core/i18n');
        const usedKeys = collectUsedI18nKeys(path.join(repoRoot, 'src'));
        const zhKeys = new Set(), enKeys = new Set();
        for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.ts'))) {
            const domain = path.basename(file, '.ts');
            const messages = require(path.join(directory, domain))[domain];
            for (const key of Object.keys(messages['zh-cn'])) zhKeys.add(key);
            for (const key of Object.keys(messages.en)) enKeys.add(key);
        }

        for (const key of usedKeys) {
            assert.ok(zhKeys.has(key), `${key} should exist in zh-cn runtime locale`);
            assert.ok(enKeys.has(key), `${key} should exist in en runtime locale`);
        }
    });

    it('keeps runtime Chinese copy natural and free of mixed-language setup terms', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'zh-cn' : defaultValue
        });
        i18n.updateLanguage();

        try {
            assert.equal(
                i18n.get('openFileFirst'),
                '请先打开一个 LS-DYNA 文件。'
            );
            assert.equal(i18n.get('configureFolder'), '设置手册目录');
            assert.equal(i18n.get('howToConfigureManual'), '查看 PDF 手册配置说明');
            assert.equal(i18n.get('manualDirSetTo', 'D:\\manuals'), 'LS-DYNA 手册目录已设置为：D:\\manuals');
            assert.equal(i18n.get('loadingFieldData'), '正在加载关键字字段定义…');
            assert.equal(i18n.get('fieldCompletionLabel', 'LCSS', 21, 30), 'LCSS（第 21-30 列）');
            assert.equal(i18n.get('chooseConsecutiveOptionalCards'), '选择连续出现的可选卡片');
            assert.equal(i18n.get('removeNonEmptyOptionLinesWarning'), '更改 LS-DYNA 关键字选项会删除非空的可选卡片行。');
            assert.equal(i18n.get('moreDefinitionsOmitted', 2), '悬停提示中已省略 2 个定义。');
            assert.equal(i18n.get('circularIncludeDependency', 'main.k -> child.k -> main.k'), '检测到循环引用依赖：main.k -> child.k -> main.k');
            assert.equal(i18n.get('keywordOptionsCodeLensWithSummary', 'A-C'), '$(gear) 关键字管理器：A-C');
            assert.equal(i18n.get('parameterCompletionValue', 2), '有效值：2');
            assert.equal(i18n.get('manualSidebarSearchModeKeyword'), '关键字与标题');
            assert.equal(i18n.get('statusDashboardShowHealthLabel'), '$(checklist) 环境与手册状态');
            assert.equal(i18n.get('statusDashboardHealthIssuesDescription', 2), '待配置：2');
            assert.equal(i18n.get('healthNoticeMessage', 2), 'DynaSense 待配置项：2。');
            assert.equal(i18n.get('health_manualsDir_warning_description'), '需要配置手册目录');
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('keeps runtime English copy concise and idiomatic', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'en' : defaultValue
        });
        i18n.updateLanguage();

        try {
            assert.equal(i18n.get('filesFound', 3), 'Files found: 3');
            assert.equal(i18n.get('rowTemplateLabel', 4), 'Insert full row template for data card 4');
            assert.equal(i18n.get('loadingFieldData'), 'Loading keyword field definitions…');
            assert.equal(i18n.get('chooseConsecutiveOptionalCards'), 'Choose consecutive optional cards');
            assert.equal(i18n.get('btnDownloadPack'), 'Download ready-to-use pack');
            assert.equal(i18n.get('notOnAnyKeyword'), 'The cursor is not inside a keyword block.');
            assert.equal(i18n.get('noFileToJumpTo'), 'No include file is available at the current cursor.');
            assert.equal(i18n.get('noMoreKeywordsFound'), 'No next keyword found.');
            assert.equal(i18n.get('noPreviousKeywordsFound'), 'No previous keyword found.');
            assert.equal(i18n.get('parameterFindReferences'), 'Find references');
            assert.equal(i18n.get('parameterCompletionValue', 2), 'Effective value: 2');
            assert.equal(i18n.get('manualSidebarSearchModeFulltext'), 'Excerpts');
            assert.equal(i18n.get('statusDashboardShowHealthLabel'), '$(checklist) Environment and manuals');
            assert.equal(i18n.get('statusDashboardHealthIssuesDescription', 2), 'Setup required: 2');
            assert.equal(i18n.get('healthNoticeMessage', 2), 'DynaSense found 2 items that need setup.');
            assert.equal(i18n.get('health_manualsDir_warning_description'), 'Manual folder needs setup');
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('localizes line length diagnostics in Chinese', () => {
        const originalGetConfiguration = vscodeMock.workspace.getConfiguration;
        vscodeMock.workspace.getConfiguration = () => ({
            get: (key, defaultValue) => key === 'language' ? 'zh-cn' : defaultValue
        });
        i18n.updateLanguage();

        try {
            const doc = fakeDoc('*NODE\n' + '1'.repeat(81) + '\n', '/project/main.k');
            doc.languageId = 'lsdyna';
            const diagnostics = collectLineLengthDiagnostics(doc);

            assert.equal(diagnostics.length, 1);
            assert.equal(diagnostics[0].message, i18n.get('lineExceeds80Characters', 81));
        } finally {
            vscodeMock.workspace.getConfiguration = originalGetConfiguration;
            i18n.updateLanguage();
        }
    });

    it('registers the first-run health status command', async () => {
        const context = {
            subscriptions: [],
            globalState: {
                get: () => undefined,
                update: () => Promise.resolve(),
            },
        };
        const disposable = { dispose() {} };
        const registeredCommands = [];
        const originalRegisterCommand = vscodeMock.commands.registerCommand;
        const originalRegisterTreeDataProvider = vscodeMock.window.registerTreeDataProvider;
        const originalOnDidChangeActiveTextEditor = vscodeMock.window.onDidChangeActiveTextEditor;
        const originalOnDidChangeTextEditorSelection = vscodeMock.window.onDidChangeTextEditorSelection;
        const originalCreateTextEditorDecorationType = vscodeMock.window.createTextEditorDecorationType;
        const originalRegisterHoverProvider = vscodeMock.languages.registerHoverProvider;
        const originalRegisterCodeLensProvider = vscodeMock.languages.registerCodeLensProvider;

        vscodeMock.commands.registerCommand = (id, callback) => {
            registeredCommands.push(id);
            return disposable;
        };
        vscodeMock.window.registerTreeDataProvider = () => disposable;
        vscodeMock.window.onDidChangeActiveTextEditor = () => disposable;
        vscodeMock.window.onDidChangeTextEditorSelection = () => disposable;
        vscodeMock.window.createTextEditorDecorationType = () => disposable;
        vscodeMock.languages.registerHoverProvider = () => disposable;
        vscodeMock.languages.registerCodeLensProvider = () => disposable;

        try {
            await extensionModule.activate(context);

            assert.ok(registeredCommands.includes('extension.showHealthStatus'));
            assert.ok(registeredCommands.includes('extension.lsdynaStatusDashboard'));
        } finally {
            vscodeMock.commands.registerCommand = originalRegisterCommand;
            vscodeMock.window.registerTreeDataProvider = originalRegisterTreeDataProvider;
            vscodeMock.window.onDidChangeActiveTextEditor = originalOnDidChangeActiveTextEditor;
            vscodeMock.window.onDidChangeTextEditorSelection = originalOnDidChangeTextEditorSelection;
            vscodeMock.window.createTextEditorDecorationType = originalCreateTextEditorDecorationType;
            vscodeMock.languages.registerHoverProvider = originalRegisterHoverProvider;
            vscodeMock.languages.registerCodeLensProvider = originalRegisterCodeLensProvider;
        }
    });
});
