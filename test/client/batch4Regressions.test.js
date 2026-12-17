'use strict';

const assert = require('node:assert/strict');
const vscode = require('vscode');
const pkg = require('../../package.json');
const { stashFieldHelpEnglish, getFieldHelpEnglish, clearFieldHelpEnglishStore, fieldHelpEnglishStoreSize, FIELD_HELP_ENGLISH_STORE_MAX } = require('../../out/core/hover/fieldHelpEnglishStore');
const { resolveUnknownKeywordSeverity } = require('../../out/core/parser/keywordValidator');
const { entityIndexBudget } = require('../../out/core/cache/entityIndexBudget');
const i18n = require('../../out/core/i18n');

describe('Batch 4 regressions (B4-1 ~ B4-7)', () => {
    it('B4-2: fieldHelpEnglishStore deduplicates repeated help text and increases capacity to 128', () => {
        clearFieldHelpEnglishStore();
        assert.equal(FIELD_HELP_ENGLISH_STORE_MAX, 128);
        const first = stashFieldHelpEnglish('Same field description');
        const second = stashFieldHelpEnglish('Same field description');
        assert.equal(first, second);
        assert.equal(fieldHelpEnglishStoreSize(), 1);
        assert.equal(getFieldHelpEnglish(first), 'Same field description');
    });

    it('B4-3: D2 unknownKeywordSeverity defaults to warning in manifest and validator', () => {
        const props = Object.assign({}, ...pkg.contributes.configuration.map(g => g.properties));
        assert.equal(props['lsdyna.unknownKeywordSeverity'].default, 'warning');
        assert.equal(resolveUnknownKeywordSeverity(undefined), vscode.DiagnosticSeverity.Warning);
    });

    it('B4-4: i18n.updateLanguage validates unknown configured language values gracefully', () => {
        const origGetConfig = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = () => ({ get: () => 'invalid-locale-xyz' });
        try {
            i18n.updateLanguage();
            assert.ok(['en', 'zh-cn'].includes(i18n.getLanguage()));
        } finally {
            vscode.workspace.getConfiguration = origGetConfig;
            i18n.updateLanguage();
        }
    });

    it('B4-5: user-facing keyword structure and shared field copy omit internal LSPP jargon', () => {
        const zhOrig = vscode.workspace.getConfiguration;
        vscode.workspace.getConfiguration = () => ({ get: () => 'zh-cn' });
        try {
            i18n.updateLanguage();
            assert.ok(!i18n.get('keywordStructureCheckNativeValid', 2).includes('LSPP'));
        } finally {
            vscode.workspace.getConfiguration = zhOrig;
            i18n.updateLanguage();
        }
    });

    it('B4-7: package.json editor/title puts Previous before Next, editable memory setting, and gated keybindings', () => {
        const editorTitle = pkg.contributes.menus['editor/title'];
        assert.equal(editorTitle[0].command, 'extension.jumpToPreviousKeyword');
        assert.equal(editorTitle[1].command, 'extension.jumpToNextKeyword');
        assert.ok(pkg.contributes.menus['lsdyna.compare'].some(item => item.command === 'extension.changeMarks.resetOrigin'));

        const jumpNext = pkg.contributes.keybindings.find(k => k.command === 'extension.jumpToNextKeyword');
        assert.equal(jumpNext.mac, 'cmd+alt+down');
        assert.match(jumpNext.when, /editorTextFocus/);

        const changeNext = pkg.contributes.keybindings.find(k => k.command === 'extension.changeMarks.next');
        assert.match(changeNext.when, /config\.lsdyna\.changeMarks\.enabled/);

        const budget = entityIndexBudget('512');
        assert.equal(budget.mode, 'manual');
        assert.equal(budget.memoryBytes, 512 * 1024 * 1024);
    });
});
