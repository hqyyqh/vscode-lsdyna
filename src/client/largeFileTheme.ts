import * as vscode from 'vscode';
import * as path from 'node:path';
import { readFile } from 'node:fs/promises';

type Rule = { scope?: string | string[]; settings?: { foreground?: string } };
type Overrides = Record<string, unknown> & { textMateRules?: Rule[] };

// The viewer only renders these TextMate scopes. A more specific selector wins,
// with later rules breaking ties, including those from the user's settings.
const scopes = {
    keyword: ['keyword.control.lsdyna', 'keywords'],
    comment: ['comment.line.dollar.lsdyna', 'comments'],
    number: ['constant.numeric.float.decimal.lsdyna', 'numbers'],
    parameter: ['variable.parameter.lsdyna', 'variables'],
    path: ['string.unquoted.path.lsdyna', 'strings'],
};

export function deckColors(rules: Rule[], overrides: Overrides = {}) {
    const colors: Record<string, string> = {};
    const all = [...rules];
    for (const [scope, group] of Object.values(scopes)) {
        const value = overrides[group];
        const prefix = group === 'numbers' ? 'constant.numeric' : scope.split('.')[0];
        if (typeof value === 'string') all.push({ scope: prefix, settings: { foreground: value } });
    }
    if (Array.isArray(overrides.textMateRules)) all.push(...overrides.textMateRules);
    for (const [key, [scope]] of Object.entries(scopes)) {
        let best = 0;
        for (const rule of all) {
            const color = rule?.settings?.foreground;
            if (!color || !/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(color)) continue;
            for (const selector of String(rule.scope ?? '').split(',')) {
                const [leaf, parent, extra] = selector.trim().split(/\s+/).reverse();
                if (extra || (parent && parent !== 'source.lsdyna' && parent !== 'source')) continue;
                if (!leaf || !(scope === leaf || scope.startsWith(leaf + '.'))) continue;
                const score = leaf.length * 2 + (parent ? 1 : 0);
                if (score >= best) { colors[key] = color; best = score; }
            }
        }
    }
    return colors;
}

// Only follow local includes in the contributing theme extension.
export async function themeRules(root: string, entry: string) {
    const seen = new Set<string>();
    const rules: Rule[] = [];
    let file = path.resolve(root, entry);
    while (file.startsWith(root + path.sep) && !seen.has(file)) {
        seen.add(file);
        try {
            const source = await readFile(file, 'utf8');
            // Theme JSON permits comments and trailing commas. Preserve quoted strings.
            const json = source.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
                token => token.startsWith('"') ? token : ' ').replace(/,(?=\s*[}\]])/g, '');
            const theme = JSON.parse(json);
            if (Array.isArray(theme.tokenColors)) rules.unshift(...theme.tokenColors);
            if (typeof theme.include !== 'string') break;
            file = path.resolve(path.dirname(file), theme.include);
        } catch { break; }
    }
    return rules;
}

export async function viewerColors(themeId: string) {
    const config = vscode.workspace.getConfiguration();
    const id = themeId || config.get<string>('workbench.colorTheme', '');
    const custom = config.get<Overrides>('editor.tokenColorCustomizations', {});
    const local = custom[`[${id}]`] as Overrides | undefined;
    const overrides = { ...custom, ...local };
    if (Array.isArray(local?.textMateRules) && Array.isArray(custom.textMateRules))
        overrides.textMateRules = [...custom.textMateRules, ...local.textMateRules];
    for (const extension of vscode.extensions.all) {
        const themes = extension.packageJSON.contributes?.themes;
        if (!Array.isArray(themes)) continue;
        const theme = themes.find(t => (t.id || t.label) === id);
        if (typeof theme?.path === 'string') return deckColors(await themeRules(extension.extensionPath, theme.path), overrides);
    }
    return deckColors([], overrides);
}
