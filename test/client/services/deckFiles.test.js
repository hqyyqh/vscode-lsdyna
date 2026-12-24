'use strict';
const assert = require('node:assert/strict');
const { vscodeMock: vscode } = require('../../support/helpers');
const { deckExtensions } = require('../../../src/core/project/deckFiles');
const { isLsdynaUri, applyLegacyLanguage, workspaceDeckPatterns } = require('../../../src/client/services/deckFiles');
const { manageFileAssociations } = require('../../../src/client/services/fileAssociationsUi');

describe('LS-DYNA file associations', () => {
    const { workspace, window } = vscode;
    const { getConfiguration, workspaceFolders } = workspace;
    const { showQuickPick, showInputBox } = window;
    let files, legacy, writes;
    beforeEach(() => {
        files = { globalValue: { '*.inc': 'cpp' }, workspaceValue: { '*.xyz': 'plaintext' } };
        legacy = { workspaceValue: ['.key', 'INC', '.deck', '.DECK', '../bad'] };
        writes = [];
        workspace.workspaceFolders = [{}];
        workspace.getConfiguration = section => {
            const rules = section === 'files' ? files : legacy;
            return {
                inspect: () => rules,
                get: () => section === 'files' ? { ...files.globalValue, ...files.workspaceValue } : legacy.workspaceValue,
                update(key, value, target) {
                    writes.push([section, key, target]);
                    rules[target === 2 ? 'workspaceValue' : 'globalValue'] = value;
                },
            };
        };
        window.showQuickPick = async items => items[0];
        window.showInputBox = async () => '.inc';
    });
    afterEach(() => {
        Object.assign(workspace, { getConfiguration, workspaceFolders });
        Object.assign(window, { showQuickPick, showInputBox });
    });

    it('keeps native paths scoped, with the longest matching rule taking priority', () => {
        assert.deepEqual(deckExtensions, require('../../../package.json').contributes.languages[0].extensions);
        Object.assign(files.workspaceValue, {
            '**/models/**/*.dat': 'lsdyna', '**/models/results/*.dat': 'plaintext', '*.deck': 'cpp',
        });
        const matches = fsPath => isLsdynaUri({ fsPath });
        assert.ok(matches('C:\\Case\\MODELS\\body.DAT'));
        assert.ok(matches('/case/models/parts/body.dat'));
        assert.ok(!matches('/case/models/results/body.dat'));
        assert.ok(!matches('/case/body.dat'));
        assert.ok(!matches('/case/body.deck'));
        assert.deepEqual(workspaceDeckPatterns(), {
            include: ['**/*.k', '**/*.key', '**/*.dyna', '**/*.asc', '**/*.dyn', '**/*.dynain', '**/dynain', '**/models/**/*.dat'],
            exclude: ['**/models/results/*.dat'],
        });
    });

    it('restores only languages set by the legacy list and respects explicit mappings', () => {
        const legacyDoc = { uri: { fsPath: 'body.deck' }, languageId: 'plaintext' };
        const manual = { uri: { fsPath: 'body.deck' }, languageId: 'lsdyna' };
        const cpp = { uri: { fsPath: 'test.inc' }, languageId: 'cpp' };
        const refresh = () => [legacyDoc, manual, cpp].forEach(applyLegacyLanguage);
        refresh();
        assert.equal(legacyDoc.languageId, 'lsdyna');
        assert.equal(cpp.languageId, 'cpp');
        legacy.workspaceValue = [];
        refresh();
        assert.equal(legacyDoc.languageId, 'plaintext');
        assert.equal(manual.languageId, 'lsdyna');
        assert.deepEqual(writes, []);
    });

    it('cancels a conflicting change without writing either scope', async () => {
        await manageFileAssociations();
        assert.deepEqual(writes, []);
    });

    it('keeps a concurrent edit made during confirmation', async () => {
        window.showQuickPick = async items => {
            if (typeof items[0] !== 'string') return items[0];
            files = { ...files, workspaceValue: { '*.inc': 'php' } };
            return items[1];
        };
        await manageFileAssociations();
        assert.deepEqual(writes, []);
        assert.equal(files.workspaceValue['*.inc'], 'php');
    });

    it('moves only valid custom extensions after confirmation and preserves inherited settings', async () => {
        window.showQuickPick = async (items, options) => {
            if (typeof items[0] !== 'string') return items.find(item => item.extensions?.length);
            assert.match(options.title, /inc.*cpp.*(用户设置|User settings)/);
            return items[1];
        };
        await manageFileAssociations();
        assert.deepEqual(writes, [['files', 'associations', 2], ['lsdyna', 'additionalExtensions', 2]]);
        assert.deepEqual(files.workspaceValue, { '*.xyz': 'plaintext', '*.inc': 'lsdyna', '*.deck': 'lsdyna' });
        assert.deepEqual(files.globalValue, { '*.inc': 'cpp' });
        assert.deepEqual(legacy.workspaceValue, ['.key', '../bad']);
    });

    it('offers user settings without an open workspace and accepts a suffix without the dot', async () => {
        workspace.workspaceFolders = [];
        window.showInputBox = async options => {
            assert.ok(options.validateInput('*.k,*.txt'));
            return 'KINC';
        };
        await manageFileAssociations();
        assert.deepEqual(files.globalValue, { '*.inc': 'cpp', '*.kinc': 'lsdyna' });
    });
});

describe('built-in deck types and settings', () => {
    const { contributes } = require('../../../package.json');
    it('uses the same deck types for recognition, scanning and the large file editor', () => {
        const { extensions, filenames } = contributes.languages.find(language => language.id === 'lsdyna');
        const selectors = [...extensions.map(ext => '*' + ext), ...filenames];
        assert.deepEqual(contributes.customEditors[0].selector.map(item => item.filenamePattern).sort(), selectors.sort());
        for (const name of ['start.DYN', 'panel.dynain', 'DYNAIN']) assert.ok(isLsdynaUri({ fsPath: '/case/' + name }));
        for (const name of ['mydynain', 'file.dat', 'model.inp', 'results.lsda']) assert.ok(!isLsdynaUri({ fsPath: name }));
    });
    it('links both commands from settings and keeps them out of the include tree', () => {
        const files = contributes.configuration.find(group => group.id === 'lsdyna.filesAndIcons');
        assert.deepEqual(files.properties['lsdyna.additionalExtensions'].default, []);
        for (const command of ['extension.manageFileAssociations', 'extension.selectIconStyle']) {
            assert.ok(!contributes.menus['view/title'].some(item => item.command === command));
            for (const file of ['package.nls.json', 'package.nls.zh-cn.json'])
                assert.ok(require('../../../' + file)['config.additionalExtensions.description'].includes('(command:' + command + ')'));
        }
    });
});
