'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
    extractReadmeSettings,
    validateManifestLocalization,
    validateParallelMessages,
    validateProjectContracts,
    validateTrackedPaths,
    debugStorageErrors,
} = require("../../../scripts/maintenance/validate-project-contracts.cjs");

describe('project contracts', () => {
    it('rejects unmanaged new runners and does not accept a manager mentioned only in comments', () => {
        const check = source => debugStorageErrors([{ file: 'scripts/host/new-host.cjs', source }]);
        assert.equal(check("// createTempRun() require('./temp-runs.cjs')\nspawn(code, [`--user-data-dir=${profile}`]);").length, 1);
        assert.equal(check("const {createTempRun}=require('./temp-runs.cjs'); const root=createTempRun('dynasense-new-'); spawn(code, [`--user-data-dir=${root}`]);").length, 0);
        assert.equal(check("const {createTempRun}=require('./temp-runs.cjs'); createTempRun('dynasense-new-'); fs['mkdtempSync']('profile-');").length, 1);
        assert.equal(debugStorageErrors([{ file: 'scripts/host/run-editor-safety-large-file-host-worker.cjs',
            source: "spawn(code, [`--user-data-dir=${process.env.INHERITED_PROFILE}`]);" }]).length, 0);
    });
    it('reads exact settings and defaults from tables and bilingual lists', () => {
        const text = [
            '| `lsdyna.language` | `"auto"` | Language |',
            '- `lsdyna.enableFieldHover`', '', '  **Default:** `true`',
            '- `lsdyna.customValidKeywords`', '', '  **默认值：** `["*END","*TITLE"]`',
            'Ordinary prose mentioning `lsdyna.notASetting` is not an entry.',
        ].join('\r\n');
        assert.deepEqual([...extractReadmeSettings(text)], [
            ['lsdyna.language', '"auto"'],
            ['lsdyna.enableFieldHover', 'true'],
            ['lsdyna.customValidKeywords', '["*END","*TITLE"]'],
        ]);
    });
    it('keeps manifest, documentation, localization, activation, and UTF-8 contracts valid', function () {
        this.timeout(30_000);
        const errors = validateProjectContracts(path.resolve(__dirname, "../../.."), { publicSource: true });
        assert.deepEqual(errors, []);
    });

    it('keeps static NLS copy polished for supported locales', () => {
        const repoRoot = path.resolve(__dirname, "../../..");
        const en = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.nls.json'), 'utf8'));
        const zh = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.nls.zh-cn.json'), 'utf8'));

        assert.equal(en['commands.scanKeywordIndex.title'], 'Scan Keyword Index');
        assert.equal(en['commands.keywordIndexSetLocal.title'], 'Use Current File Scope');
        assert.equal(en['commands.keywordIndexSetRecursive.title'], 'Use Main Deck and Include Files Scope');
        assert.equal(en['commands.configureManualsDir.title'], 'Set LS-DYNA Manuals Directory');
        assert.equal(en['commands.openManualReader.title'], 'Open Manual Reader');
        assert.equal(en['commands.openCurrentKeywordManual.title'], 'Open Manual for Current Keyword');
        assert.equal(zh['commands.scanKeywordIndex.title'], '扫描关键字索引');
        assert.equal(zh['commands.keywordIndexSetLocal.title'], '使用当前文件范围');
        assert.equal(zh['commands.keywordIndexSetRecursive.title'], '使用主文件及其引用文件范围');
        assert.equal(zh['commands.configureManualsDir.title'], '设置 LS-DYNA 手册目录');
        assert.equal(zh['commands.openManualReader.title'], '打开手册阅读器');
        assert.equal(zh['commands.openCurrentKeywordManual.title'], '打开当前关键字的手册');
        assert.match(en['viewsWelcome.lsdynaIncludeTree.contents'], /^Open an LS-DYNA file/);
        assert.match(zh['viewsWelcome.lsdynaIncludeTree.contents'], /^打开 LS-DYNA 文件/);

        const zhText = JSON.stringify(zh);
        for (const phrase of ['(Hover)', '(Configure Folder)', '(Setup Guide)', 'optional cards', 'field data', '扫描全树']) {
            assert.ok(!zhText.includes(phrase), `zh-cn NLS copy should not contain "${phrase}"`);
        }

        const enText = JSON.stringify(en);
        for (const phrase of ['file(s)', 'Full Tree', 'Plug-and-Play', 'Column-Aligned', 'optional cards']) {
            assert.ok(!enText.includes(phrase), `en NLS copy should not contain "${phrase}"`);
        }
    });

    it('rejects locale placeholder drift', () => {
        const errors = [];
        validateParallelMessages(
            new Map([['message', 'Value {0} at {1}']]),
            new Map([['message', '值 {0}']]),
            'en',
            'zh',
            errors
        );
        assert.deepEqual(errors, ['en.message placeholders (0,1) differ from zh (0)']);
    });

    it('checks named placeholders without depending on translation word order', () => {
        const en = new Map([['count', 'Expected {expected}; found {actual}']]);
        const errors = [];
        validateParallelMessages(en, new Map([['count', '实际 {actual}，应有 {expected}']]), 'en', 'zh', errors);
        assert.deepEqual(errors, []);
        validateParallelMessages(en, new Map([['count', '实际 {actual}，应有 {expect}']]), 'en', 'zh', errors);
        assert.equal(errors.length, 1);
        assert.match(errors[0], /placeholders/);
    });

    it('rejects hard-coded manifest command copy', () => {
        const errors = [];
        validateManifestLocalization({
            description: '%extension.description%',
            contributes: {
                commands: [{ title: 'Hard-coded command' }],
                viewsContainers: { activitybar: [] },
                views: {},
                viewsWelcome: [],
                configuration: { properties: {} },
                colors: {},
            },
        }, errors);
        assert.deepEqual(errors, ['manifest user-facing text is not localized: contributes.commands[0].title']);
    });

    it('rejects tracked process artifacts while allowing stable maintenance docs', () => {
        const errors = [];
        validateTrackedPaths([
            'docs/field-data-zh-translation-guide.md',
            'docs/reports/field-data-zh/final.json',
            '.github/analysis/2026-05-18-include-tree-analysis.md',
            '.github/release-appendix.md',
            '.github/release-draft.md',
            '.github/workflows/ci.yml',
            '.github/workflows/ci-node.yml',
            'keywords/field_data_translation_review.py',
        ], errors);
        assert.deepEqual(errors, [
            'process artifact must not be tracked: docs/reports/field-data-zh/final.json',
            'process artifact must not be tracked: .github/analysis/2026-05-18-include-tree-analysis.md',
            'process artifact must not be tracked: .github/release-draft.md',
            'process artifact must not be tracked: keywords/field_data_translation_review.py',
        ]);
    });
});

describe('icon theme manifest localization', () => {
    it('rejects hard-coded iconThemes and productIconThemes labels', () => {
        const errors = [];
        validateManifestLocalization({
            description: '%extension.description%',
            contributes: {
                iconThemes: [{ label: 'Hard-coded file icon theme' }],
                productIconThemes: [{ label: 'Hard-coded product icon theme' }],
            },
        }, errors);
        assert.deepEqual(errors, [
            'manifest user-facing text is not localized: contributes.iconThemes[0].label',
            'manifest user-facing text is not localized: contributes.productIconThemes[0].label',
        ]);
    });
});

describe('compiled extension dependencies', () => {
    it('keeps local runtime imports acyclic and core independent of the client', () => {
        const ts = require('typescript');
        const root = path.resolve(__dirname, '../../..');
        const out = path.join(root, 'out');
        const visited = new Set(), active = new Set();
        function visit(file) {
            assert.ok(!active.has(file), 'Runtime cycle: ' + [...active, file].join(' -> '));
            if (visited.has(file)) return;
            active.add(file);
            const source = fs.readFileSync(file, 'utf8');
            for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
                if (!fileName.startsWith('.')) continue;
                const target = require.resolve(path.resolve(path.dirname(file), fileName));
                const from = path.relative(out, file).split(path.sep);
                const to = path.relative(out, target).split(path.sep);
                if (from[0] === 'core') assert.ok(!['client', 'extension.js'].includes(to[0]), file + ' -> ' + target);
                if (target.endsWith('.js') && to[0] !== '..') visit(target);
            }
            active.delete(file);
            visited.add(file);
        }
        for (const name of fs.globSync('src/**/*.ts', { cwd: root })) {
            if (!name.endsWith('.d.ts')) visit(path.join(out, name.slice(4, -3) + '.js'));
        }
        assert.ok(visited.size > 0);
    });
});

describe('sidebar commands', () => {
    it('uses one scope picker per view and hides direct scope commands', () => {
        const menus = require('../../../package.json').contributes.menus;
        for (const [command, view, key, value] of [
            ['extension.keywordIndexChooseScope', 'lsdynaKeywordIndex', 'lsdyna.keywordIndexMode', 'recursive'],
            ['extension.entityReferences.chooseScope', 'lsdynaEntityReferences', 'lsdynaEntityReferences.scope', 'project'],
        ]) {
            const project = command.replace('Scope', 'ProjectScope');
            const toolbar = menus['view/title'].filter(item => [command, project].includes(item.command));
            assert.deepEqual(toolbar.map(item => item.when), [
                'view == ' + view + ' && ' + key + ' != ' + value,
                'view == ' + view + ' && ' + key + ' == ' + value,
            ]);
            const icons = toolbar.map(entry => require('../../../package.json').contributes.commands.find(c => c.command === entry.command).icon);
            assert.deepEqual(icons, ['$(file)', '$(files)']);
            assert(toolbar.every(item => item.group === 'navigation@3'));
        }
        for (const command of ['extension.keywordIndexSetLocal', 'extension.keywordIndexSetRecursive',
            'extension.entityReferences.setScopeFile', 'extension.entityReferences.setScopeProject']) {
            assert.ok(!menus['view/title'].some(item => item.command === command), command);
            assert.equal(menus.commandPalette.find(item => item.command === command)?.when, 'false', command);
        }
    });

    it('keeps refresh and stop in the same slot for each scanner', () => {
        const menu = require('../../../package.json').contributes.menus['view/title'];
        for (const view of ['lsdynaIncludeTree', 'lsdynaKeywordIndex', 'lsdynaEntityReferences']) {
            const slot = menu.filter(x => x.group === 'navigation@2' && x.when.startsWith('view == ' + view));
            assert.equal(slot.filter(x => x.when.includes('!' + view + '.scanRunning')).length, 1);
            assert.equal(slot.filter(x => x.when.includes(' && ' + view + '.scanRunning')).length, view === 'lsdynaKeywordIndex' ? 2 : 1);
        }
    });
});

describe('tracked help source paths', () => {
    it('allows help drafts and site config while rejecting generated site outputs', () => {
        const errors = [];
        validateTrackedPaths([
            'docs/user-guide/zh/index.md',
            'docs/user-guide/assets/shared/scope.svg',
            'docs/site/package.json',
            'docs/site/.vitepress/config.mts',
            'docs/site/.vitepress/cache/deps.json',
            'docs/site/.vitepress/dist/index.html',
            'docs/site/node_modules/vitepress/index.js',
            'docs/plans/dynasense-help-plan.md',
            'docs/notes.md',
        ], errors);
        assert.deepEqual(errors, [
            'process artifact must not be tracked: docs/site/.vitepress/cache/deps.json',
            'process artifact must not be tracked: docs/site/.vitepress/dist/index.html',
            'process artifact must not be tracked: docs/site/node_modules/vitepress/index.js',
            'process artifact must not be tracked: docs/plans/dynasense-help-plan.md',
            'process artifact must not be tracked: docs/notes.md',
        ]);
    });
});
