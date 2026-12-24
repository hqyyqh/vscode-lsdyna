import * as vscode from 'vscode';
import * as path from 'node:path';
const i18n = require('../../core/i18n');

const styles = [
    { slug: 'impact-mesh', legacyId: 'dynasense-07', name: 'iconStyleImpact', detail: 'iconStyleImpactDetail' },
    { slug: 'solid-mesh', legacyId: 'dynasense-01', name: 'iconStyleSolid', detail: 'iconStyleSolidDetail' },
    { slug: 'deformed-mesh', legacyId: 'dynasense-02', name: 'iconStyleDeform', detail: 'iconStyleDeformDetail' },
    { slug: 'core-cube', legacyId: 'dynasense-08', name: 'iconStyleCore', detail: 'iconStyleCoreDetail' },
].map(style => ({ ...style, id: 'dynasense-' + style.slug }));

function findStyle(id: string | null) {
    return styles.find(style => style.id === id || style.legacyId === id);
}

function fileIcon(slug: string) {
    const uri = (suffix: string) => vscode.Uri.file(path.resolve(__dirname, '../../../images/icons', slug + suffix + '.svg'));
    return slug === 'solid-mesh' || slug === 'deformed-mesh' ? { light: uri('-light'), dark: uri('-dark') } : uri('');
}

function fileIconThemeLabel(id: string) {
    for (const ext of vscode.extensions?.all ?? []) {
        const theme = ext.packageJSON?.contributes?.iconThemes?.find((item: { id?: string; label?: string }) => item.id === id);
        if (typeof theme?.label === 'string' && theme.label.trim()) return theme.label.trim();
    }
    return id;
}

export function includeFileIcon() {
    const current = vscode.workspace.getConfiguration('workbench').iconTheme;
    return fileIcon((findStyle(current) ?? styles[0]).slug);
}

export async function selectIconStyle() {
    const config = vscode.workspace.getConfiguration('workbench');
    const file = config.get<string | null>('iconTheme');
    const product = config.get<string>('productIconTheme', 'Default');
    const keepProduct = product !== 'Default' && !findStyle(product);
    const current = findStyle(file);
    const picked = await vscode.window.showQuickPick(styles.map(style => ({
        id: style.id,
        label: i18n.get(style.name),
        detail: i18n.get(style.detail),
        iconPath: fileIcon(style.slug),
        description: [
            style === current ? i18n.get('iconStyleCurrent') : '',
            style === styles[0] ? i18n.get('iconStyleDefault') : '',
        ].filter(Boolean).join(' · '),
    })), {
        title: i18n.get('iconStyleTitle'),
        placeHolder: i18n.get(keepProduct ? 'iconStyleFiles' : 'iconStyleBoth'),
    });
    if (!picked) return;

    if (file !== 'vs-seti' && !current) {
        const hasTheme = typeof file === 'string' && file.trim().length > 0;
        const message = hasTheme
            ? i18n.get('iconStyleReplace', fileIconThemeLabel(file))
            : i18n.get('iconStyleEnable');
        const apply = i18n.get(hasTheme ? 'iconStyleApply' : 'iconStyleEnableApply');
        if (await vscode.window.showWarningMessage(message, { modal: true }, apply) !== apply) return;
    }
    // Respect existing workspace overrides. Never set either theme during activation.
    const workspace = ['iconTheme', 'productIconTheme'].some(key => config.inspect(key)?.workspaceValue !== undefined);
    const target = workspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    if (file !== picked.id) await config.update('iconTheme', picked.id, target);
    if (!keepProduct && product !== picked.id && !(product === 'Default' && picked.id === styles[0].id)) {
        await config.update('productIconTheme', picked.id, target);
    }
}
