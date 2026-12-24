'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { vscodeMock: vscode } = require('../../support/helpers');
const { selectIconStyle } = require('../../../src/client/services/iconStyle');
const { LsdynaIncludeTreeProvider } = require('../../../src/client/providers/includeTreeProvider');
const { contributes } = require('../../../package.json');

describe('DynaSense icon picker', () => {
    const { getConfiguration } = vscode.workspace;
    const { showQuickPick, showWarningMessage } = vscode.window;
    let values, writes, choice;
    beforeEach(() => {
        choice = 'dynasense-solid-mesh';
        writes = [];
        values = { iconTheme: 'vs-seti', productIconTheme: 'Default' };
        vscode.workspace.getConfiguration = section => section !== 'workbench' ? getConfiguration(section) : {
            ...values, get: key => values[key], inspect: () => ({}),
            update(key, value, target) { writes.push([key, value, target]); values[key] = value; },
        };
        vscode.window.showQuickPick = async items => items.find(item => item.id === choice);
    });
    afterEach(() => {
        vscode.workspace.getConfiguration = getConfiguration;
        Object.assign(vscode.window, { showQuickPick, showWarningMessage });
    });

    it('defaults to impact-mesh, updates ordinary files without mutating the scan and preserves status icons', async () => {
        const tree = new LsdynaIncludeTreeProvider();
        const file = { contextValue: 'file' };
        assert.equal(path.basename(tree.getTreeItem(file).iconPath.fsPath), 'impact-mesh.svg');
        assert.deepEqual(writes, []);
        await selectIconStyle();
        tree.refreshIcons();
        assert.equal(path.basename(tree.getTreeItem(file).iconPath.dark.fsPath), 'solid-mesh-dark.svg');
        assert.equal(file.iconPath, undefined);
        const warning = { ...file, iconPath: new vscode.ThemeIcon('warning') };
        assert.equal(tree.getTreeItem(warning), warning);
        assert.equal(values.productIconTheme, choice);
    });

    it('recognizes preview IDs and writes semantic IDs only on confirmation', async () => {
        values = { iconTheme: 'dynasense-01', productIconTheme: 'dynasense-01' };
        const tree = new LsdynaIncludeTreeProvider();
        const icon = tree.getTreeItem({ contextValue: 'file' }).iconPath;
        assert.equal(path.basename(icon.dark.fsPath), 'solid-mesh-dark.svg');
        assert.deepEqual(writes, []);
        await selectIconStyle();
        assert.deepEqual(values, { iconTheme: choice, productIconTheme: choice });
    });

    it('clears the spinner on a reused scan node, including in the flat list', () => {
        const tree = new LsdynaIncludeTreeProvider();
        const filePath = path.resolve('main.key');
        const scan = scanState => tree.applyStructurePage({
            snapshot: { describe: () => ({ filePath, scanState, size: 10 }), childrenOf: () => [] },
            changedPaths: new Set([filePath]),
        }, filePath);
        scan('scanning');
        const root = tree.root;
        assert.deepEqual(tree.getTreeItem(root).iconPath, new vscode.ThemeIcon('loading~spin'));
        scan('complete');
        assert.equal(tree.root, root);
        for (const mode of ['tree', 'flat-name', 'flat-size']) {
            tree.setSortMode(mode);
            const icon = tree.getTreeItem(tree.getChildren()[0]).iconPath;
            assert.equal(path.basename(icon.fsPath), 'impact-mesh.svg');
        }
    });

    it('matches the four built file and product themes and keeps key associations out of both Seti variants', async () => {
        assert.deepEqual(contributes.iconThemes.map(t => t.id), ['dynasense-impact-mesh', 'dynasense-solid-mesh', 'dynasense-deformed-mesh', 'dynasense-core-cube']);
        assert.equal(contributes.configurationDefaults['workbench.iconTheme'], contributes.iconThemes[0].id);
        const glyphs = ['\\e107', '\\e101', '\\e102', '\\e108'];
        for (const [index, theme] of contributes.iconThemes.entries()) {
            choice = theme.id;
            await selectIconStyle();
            assert.equal(values.iconTheme, choice);
            const file = require(path.resolve(theme.path));
            const product = require(path.resolve(contributes.productIconThemes.find(t => t.id === choice).path));
            assert.equal(product.iconDefinitions['dynasense-project'].fontCharacter, glyphs[index]);
            for (const variant of [file, file.light]) {
                assert.equal(variant.fileExtensions.key, undefined);
                const svg = file.iconDefinitions[variant.languageIds.lsdyna].iconPath;
                assert.ok(path.basename(svg).startsWith(choice.slice('dynasense-'.length)));
            }
        }
    });

    it('leaves cancellation and third-party product themes alone and respects workspace settings', async () => {
        values.iconTheme = 'custom';
        values.productIconTheme = 'custom';
        vscode.window.showWarningMessage = async () => undefined;
        await selectIconStyle();
        assert.deepEqual(writes, []);
        vscode.window.showWarningMessage = async (_message, _options, apply) => apply;
        const config = vscode.workspace.getConfiguration('workbench');
        vscode.workspace.getConfiguration = () => ({ ...config, inspect: () => ({ workspaceValue: 'custom' }) });
        await selectIconStyle();
        assert.deepEqual(writes, [['iconTheme', choice, vscode.ConfigurationTarget.Workspace]]);
        choice = undefined;
        await selectIconStyle();
        assert.equal(writes.length, 1);
    });
});

describe('DynaSense icon picker copy and modal prompts', () => {
    const { getConfiguration } = vscode.workspace;
    const { showQuickPick, showWarningMessage } = vscode.window;
    const hasExtensionsAll = Object.prototype.hasOwnProperty.call(vscode.extensions, 'all');
    const originalExtensionsAll = vscode.extensions.all;
    let values, choice, lastItems, lastOptions, warnings;

    beforeEach(() => {
        choice = undefined;
        lastItems = [];
        lastOptions = undefined;
        warnings = [];
        values = { iconTheme: 'dynasense-impact-mesh', productIconTheme: 'Default' };
        vscode.workspace.getConfiguration = section => section !== 'workbench' ? getConfiguration(section) : {
            ...values, get: key => values[key], inspect: () => ({}), update() {},
        };
        vscode.window.showQuickPick = async (items, options) => {
            lastItems = items;
            lastOptions = options;
            return items.find(item => item.id === choice);
        };
        vscode.window.showWarningMessage = async (message, options, apply) => {
            warnings.push({ message, options, apply });
            return apply;
        };
    });
    afterEach(() => {
        vscode.workspace.getConfiguration = getConfiguration;
        Object.assign(vscode.window, { showQuickPick, showWarningMessage });
        if (hasExtensionsAll) vscode.extensions.all = originalExtensionsAll;
        else delete vscode.extensions.all;
    });

    it('uses plain labels with visual details and combined current/default tags', async () => {
        await selectIconStyle();
        assert.deepEqual(lastItems.map(item => item.label), ['Impact mesh', 'Solid mesh', 'Deformed mesh', 'Core cube']);
        for (const item of lastItems) assert.ok(item.detail && item.detail.trim().length > 0);
        assert.equal(lastItems[0].description, 'Current · Default');
        assert.match(lastOptions.placeHolder, /Activity Bar icon/);

        values.productIconTheme = 'custom-product';
        await selectIconStyle();
        assert.match(lastOptions.placeHolder, /File icons only/);
    });

    it('resolves theme labels and handles unset icon themes without quoting None', async () => {
        choice = 'dynasense-solid-mesh';
        values.iconTheme = 'material-icon-theme';
        vscode.extensions.all = [{
            packageJSON: { contributes: { iconThemes: [{ id: 'material-icon-theme', label: 'Material Icon Theme' }] } },
        }];
        await selectIconStyle();
        assert.match(warnings.at(-1).message, /"Material Icon Theme"/);
        assert.equal(warnings.at(-1).apply, 'Replace theme');

        values.iconTheme = 'unknown-theme-id';
        await selectIconStyle();
        assert.match(warnings.at(-1).message, /"unknown-theme-id"/);

        for (const empty of [null, '']) {
            values.iconTheme = empty;
            await selectIconStyle();
            assert.match(warnings.at(-1).message, /Enable DynaSense file icons/);
            assert.doesNotMatch(warnings.at(-1).message, /"None"|""/);
            assert.equal(warnings.at(-1).apply, 'Enable theme');
        }
    });
});
