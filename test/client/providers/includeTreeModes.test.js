const assert = require('node:assert/strict');
const path = require('node:path');
require('../../support/helpers');
const { LsdynaIncludeTreeProvider } = require('../../../src/client/providers/includeTreeProvider');
describe('include tree layout preferences', () => {
    it('keeps structure, deduplicates flat files, sorts naturally and puts unknown sizes last', () => {
        const saved = new Map();
        const workspaceState = { get: k => saved.get(k), update: (k, v) => saved.set(k, v) };
        const provider = new LsdynaIncludeTreeProvider({ workspaceState });
        const node = (name, size) => ({ filePath: path.resolve(name), fileSizeVal: size, children: [], contextValue: 'file' });
        const root = node('root.k', undefined), two = node('sub/part2.k', 100), ten = node('sub/part10.k', 100);
        root.children = [ten, two, two]; provider.root = root;
        assert.deepEqual(provider.getChildren(root), [ten, two, two]);
        provider.setShowSize(false);
        provider.setShowSize(false);
        assert.equal(two.description, '');
        provider.setSortMode('flat-size');
        provider.setShowSize(false);
        assert.equal(provider.showSize, true);
        const flatSize = provider.getChildren();
        assert.deepEqual(flatSize.map(n => path.basename(n.filePath)), ['part2.k', 'part10.k', 'root.k']);
        assert.match(flatSize[0].description, /^· 100/);
        assert.equal(flatSize[0].relDir, 'sub');
        provider.setSortMode('flat-name');
        assert.deepEqual(provider.getChildren().map(n => path.basename(n.filePath)), ['part2.k', 'part10.k', 'root.k']);
        assert.equal(new LsdynaIncludeTreeProvider({ workspaceState }).sortMode, 'flat-name');
        provider.setSortMode('tree'); assert.equal(provider.getChildren()[0], root);
    });

    it('keeps status before the shortest distinguishing folders without changing the tree or search path', () => {
        const provider = new LsdynaIncludeTreeProvider();
        const files = ['Front', 'Rear'].map(side => ({
            filePath: path.resolve('Assembly', side, 'Left', 'Rail.k'),
            relDir: 'Assembly/' + side + '/Left', children: [], fileSizeVal: 120,
        }));
        files[0].description = 'missing';
        files[0].contextValue = 'file-missing';
        provider.root = { filePath: path.resolve('Main.k'), children: files };
        provider.setSortMode('flat-name');
        const rails = provider.getChildren().filter(item => item.label === 'Rail.k');
        assert.equal(rails[0].description, files[0].description + ' · Front/Left');
        assert.equal(rails[0].command, undefined);
        assert.match(rails[1].description, /^Rear\/Left · 120/);
        assert.equal(rails[1].relDir, 'Assembly/Rear/Left');
        provider.setSortMode('tree');
        const children = provider.getChildren(provider.root);
        assert.match(provider.getTreeItem(children[0]).description, / · Front\/Left$/);
        assert.doesNotMatch(children[0].description, /Front/);
        provider.root.children.pop();
        assert.equal(provider.getTreeItem(provider.getChildren(provider.root)[0]), files[0]);
    });
});
