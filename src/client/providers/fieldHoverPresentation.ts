const vscode = require('vscode');
const i18n = require('../../core/i18n');
import { fieldTypeLabel } from '../../shared/fieldDisplayType';

export function compactFieldGrid(cards, activeName = '') {
    const fields = cards.flat();
    if (!fields.length) return '';
    // One table shares column widths across cards; physical boundaries also support wide fields.
    const boundaries = [...new Set<number>(fields.flatMap(field => [field.p, field.p + field.w]))].sort((a, b) => a - b);
    const starts = boundaries.slice(0, -1);
    const rows = cards.filter(card => card.length).map(card => starts.map(start => {
        const field = card.find(candidate => candidate.p === start);
        if (!field) return card.some(candidate => candidate.p < start && candidate.p + candidate.w > start) ? '<sub>→</sub>' : '';
        const label = new vscode.MarkdownString().appendText(field.n).value;
        return `<sub>${field.n === activeName ? `<span style="color:var(--vscode-textLink-foreground);">${label}</span>` : label}</sub>`;
    }));
    return [`| ${starts.map((start, index) => `<sub>${start + 1}&#8209;${boundaries[index + 1]}</sub>`).join(' | ')} |`,
        `| ${starts.map(() => '---').join(' | ')} |`,
        ...rows.map(row => `| ${row.join(' | ')} |`)].join('\n');
}

export function hoverTypeSuffix(field) {
    const label = fieldTypeLabel(field.displayType, i18n.getLanguage() === 'zh-cn');
    return label ? ` *(${label})*` : '';
}

export function sharedFieldDetails(matchingFields, text, trust, fieldHelp) {
    const md = new vscode.MarkdownString(i18n.getLanguage() === 'zh-cn'
        ? '这些字段共享同一列区间，各自保留独立的字段含义与类型。'
        : 'These fields share the same column range while keeping distinct meanings and types.');
    md.isTrusted = trust;
    md.supportHtml = true;
    md.supportThemeIcons = true;
    for (const candidate of matchingFields) {
        md.appendMarkdown(`\n\n### **${candidate.n}**${hoverTypeSuffix(candidate)}\n\n`);
        md.appendCodeblock(candidate.rawValue ?? text.slice(candidate.p, candidate.p + candidate.w));
        const help = fieldHelp(candidate);
        if (help) md.appendMarkdown(`\n\n${help}`);
    }
    return md;
}
