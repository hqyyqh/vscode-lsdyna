import * as vscode from 'vscode';
import { scoreFuzzyText } from '../../core/search/lsdynaTextMatch';
const i18n = require('../../core/i18n');

export function pathAction(filePath: string, includeTarget?: string, copyValue = false) {
    const tooltip = includeTarget ? i18n.get('pickerCopySource', filePath, includeTarget)
        : i18n.get(copyValue ? 'pickerCopyValue' : 'pickerCopyPath', filePath);
    return {
        filePath,
        buttons: [{ iconPath: new vscode.ThemeIcon('copy'), tooltip }],
    };
}

export function enablePathActions(pick: vscode.QuickPick<vscode.QuickPickItem & { filePath?: string }>) {
    pick.onDidTriggerItemButton?.(async ({ item }) => {
        if (!item.filePath) return;
        try {
            await vscode.env.clipboard.writeText(item.filePath);
        } catch {
            void vscode.window.showErrorMessage(i18n.get('pickerCopyPathFailed'));
        }
    });
}

// Let VS Code filter visible text. Also keep matches in hidden source paths and titles.
export function matchHiddenPaths(items, query: string) {
    if (!query) return items;
    return items.map(item => ({
        ...item,
        alwaysShow: [item.filePath, item.searchText].some(text => text && scoreFuzzyText(query, text) > 0),
    }));
}

export async function pickFileLocation(items, options) {
    if (!vscode.window.createQuickPick) return vscode.window.showQuickPick(items, options);
    const pick = vscode.window.createQuickPick();
    pick.title = options.title;
    pick.placeholder = options.placeHolder;
    pick.ignoreFocusOut = !!options.ignoreFocusOut;
    pick.matchOnDescription = pick.matchOnDetail = true;
    pick.items = items;
    enablePathActions(pick);
    pick.onDidChangeValue(value => { pick.items = matchHiddenPaths(items, value); });
    try {
        return await new Promise<any>(resolve => {
            pick.onDidAccept(() => resolve(pick.selectedItems[0]));
            pick.onDidHide(() => resolve(undefined));
            pick.show();
        });
    } finally {
        pick.dispose();
    }
}
