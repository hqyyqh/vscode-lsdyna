import { isDeepStrictEqual } from 'node:util';
import * as vscode from 'vscode';
import { normalizeExtension } from '../../core/project/deckFiles';
import { customExtensions } from './deckFiles';
const i18n = require('../../core/i18n');

type Rules = Record<string, string>;
type Scope = 'workspaceValue' | 'globalValue';

function languageName(id: string) {
    for (const ext of vscode.extensions.all ?? []) {
        const languages = ext.packageJSON?.contributes?.languages;
        const name = languages?.find((language: { id: string }) => language.id === id)?.aliases?.[0];
        if (name) return name;
    }
    return id;
}

function scopeOptions(scope: Scope) {
    const scopeLabel = i18n.get(scope === 'workspaceValue' ? 'associationWorkspace' : 'associationUser');
    const legacy = vscode.workspace.getConfiguration('lsdyna').inspect<string[]>('additionalExtensions');
    const extensions = customExtensions(legacy?.[scope]);
    const options = [{ scope, scopeLabel, label: i18n.get('associationAdd'), extensions: [] as string[], detail: scopeLabel }];
    if (extensions.length) {
        options.push({ scope, scopeLabel, label: i18n.get('associationTransfer'), extensions,
            detail: scopeLabel + ' · ' + extensions.join(', ') });
    }
    return options;
}

async function showAssociationIssue(key: 'associationChanged' | 'associationFailed' | 'associationPartial', scope: Scope, scopeLabel: string) {
    const legacy = key === 'associationPartial';
    const open = i18n.get(legacy ? 'associationOpenLegacy' : 'associationSettings');
    const show = key === 'associationChanged' ? vscode.window.showWarningMessage : vscode.window.showErrorMessage;
    if (await show(i18n.get(key, scopeLabel), open) !== open) return;
    const command = scope === 'workspaceValue' ? 'workbench.action.openWorkspaceSettings' : 'workbench.action.openGlobalSettings';
    await vscode.commands.executeCommand(command, { query: legacy ? '@id:lsdyna.additionalExtensions' : '@id:files.associations' });
}

export async function manageFileAssociations() {
    const workspace = vscode.workspace.workspaceFile || vscode.workspace.workspaceFolders?.length;
    const items = [...(workspace ? scopeOptions('workspaceValue') : []), ...scopeOptions('globalValue'),
        { label: i18n.get('associationSettings') }];
    const picked = await vscode.window.showQuickPick(items, { title: i18n.get('associationTitle') });
    if (!picked) return;
    if (!('scope' in picked)) return vscode.commands.executeCommand('workbench.action.openSettings', '@id:files.associations');

    const { scope, scopeLabel, extensions } = picked;
    const local = scope === 'workspaceValue';
    const target = local ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    const migrate = extensions.length > 0;
    if (!migrate) {
        const input = await vscode.window.showInputBox({
            title: i18n.get('associationInput') + ' · ' + scopeLabel,
            placeHolder: '.kinc',
            validateInput: value => normalizeExtension(value) ? undefined : i18n.get('associationInvalid'),
        });
        if (!input) return;
        extensions.push(normalizeExtension(input));
    }

    const files = vscode.workspace.getConfiguration('files');
    const rules = files.inspect<Rules>('associations');
    const current = rules?.[scope] ?? {};
    const effective = local ? { ...rules?.globalValue, ...current } : current;
    const existingKeys = Object.keys(effective).reverse();
    const changes: Rules = {};
    const conflicts: string[] = [];
    for (const ext of extensions) {
        const key = existingKeys.find(k => k.toLowerCase() === '*' + ext) ?? '*' + ext;
        const language = effective[key];
        if (language && language !== 'lsdyna') {
            const source = local && !(key in current) ? ' · ' + i18n.get('associationUser') : '';
            conflicts.push(key + ' (' + languageName(language) + source + ')');
        }
        changes[key] = 'lsdyna';
    }
    if (conflicts.length) {
        const replace = i18n.get('associationReplace');
        const action = await vscode.window.showQuickPick([i18n.get('btnCancel'), replace], {
            title: i18n.get('associationConflict', scopeLabel) + ' ' + conflicts.join(', '),
        });
        if (action !== replace) return;
        const latest = vscode.workspace.getConfiguration('files').inspect<Rules>('associations');
        if (!isDeepStrictEqual(rules, latest)) {
            return showAssociationIssue('associationChanged', scope, scopeLabel);
        }
    }
    let saved = false;
    try {
        await files.update('associations', { ...current, ...changes }, target);
        saved = true;
        if (migrate) {
            const legacy = vscode.workspace.getConfiguration('lsdyna');
            const values = legacy.inspect<string[]>('additionalExtensions')?.[scope];
            if (values) await legacy.update('additionalExtensions',
                values.filter(value => !extensions.includes(normalizeExtension(value))), target);
        }
    } catch (error) {
        console.error('[lsdyna] File associations:', error);
        await showAssociationIssue(saved ? 'associationPartial' : 'associationFailed', scope, scopeLabel);
    }
}
