'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { deckColors, themeRules } = require('../../out/client/largeFileTheme');

describe('large file syntax colors', () => {
    it('uses the most specific relevant scope and breaks ties in favor of user settings', () => {
        const rule = (scope, foreground) => ({ scope, settings: { foreground } });
        const rules = [rule(['keyword.control', 'storage'], '#123456'), rule('keyword', '#abcdef'),
            rule('source.cpp keyword.control.lsdyna', '#fff'), rule('string, comment', '#008000')];
        assert.deepEqual(deckColors(rules, { comments: '#888', textMateRules: [
            rule('source.lsdyna variable.parameter', '#909'), rule('constant.numeric', 'red; color: blue'),
        ] }), { keyword: '#123456', comment: '#888', path: '#008000', parameter: '#909' });
    });
    it('loads inherited JSONC in order, including cycles and missing parents', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-theme-'));
        const write = (name, parent, color) => fs.writeFileSync(path.join(root, name),
            `{ // child wins
              "include":"${parent}", "tokenColors":[{"scope":"keyword", "settings":{"foreground":"${color}"}},],}`);
        try {
            write('a.json', 'b.json', '#123');
            write('b.json', 'a.json', '#456');
            const rules = await themeRules(root, 'a.json');
            assert.equal(rules.length, 2);
            assert.equal(deckColors(rules).keyword, '#123');
            assert.deepEqual(await themeRules(root, '../a.json'), []);
            assert.deepEqual(await themeRules(root, 'missing.json'), []);
        } finally { fs.rmSync(root, { recursive: true }); }
    });
});
