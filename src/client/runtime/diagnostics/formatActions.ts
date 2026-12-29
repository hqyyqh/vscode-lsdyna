import * as vscode from 'vscode';
import { basename } from 'path';
import { isDocumentStillOpenInTextTab } from '../editing/cellNavigation';
import { isBuiltInKeywordName } from '../../../core/keywordRecognition';
import { activeReviews, hideGroup, reviewFor, sameKind, setReview, type Finding, type Hidden } from '../../services/formatReview';
import { scanDocumentFormats } from './includeDiagnostics';

const { get: t } = require('../../../core/i18n');
const action = 'dynasense.formatAction';
const kinds = {
    'format-split-number': 'reviewSplit', 'format-field-overflow': 'reviewOverflow',
    'format-tab': 'reviewTab', 'format-comment-indent': 'reviewComment',
    'format-keyword-leading-space': 'reviewIndent', 'format-leading-nbsp': 'reviewSpace',
    'format-solid-blank-continuation': 'reviewBlank', 'format-utf8-bom': 'reviewBom',
};

function label({ issue }: Finding) {
    return [issue.field, t(kinds[issue.code])].filter(Boolean).join(' · ');
}

export function reportData(target: Finding, version: string, encoding: string) {
    const { issue, keyword, mode } = target;
    return {
        extension: 'DynaSense', version, vscode: vscode.version, encoding, format: mode,
        rule: issue.code, keyword: keyword && isBuiltInKeywordName(keyword) ? '*' + keyword : undefined,
        line: issue.line + 1, field: issue.field,
        columns: [issue.colStart ?? issue.startChar + 1, issue.colEnd ?? issue.endChar],
    };
}

async function feedback(doc, target: Finding, version: string, current: () => boolean) {
    const report = reportData(target, version, doc.encoding);
    let input: string, note: string;
    const row = doc.lineAt(target.issue.line).text;
    while (current()) {
        const summary = [report.keyword, label(target), t('reviewLine', report.line), t('reviewRange', ...report.columns)].filter(Boolean).join(' · ');
        const options = [
            { label: '$(copy) ' + t('reviewCopy'), id: 'copy', detail: input === undefined ? t('reviewPrivate') : input },
            { label: '$(save) ' + t('reviewSave'), id: 'save' },
            { label: '$(edit) ' + t('reviewNote'), id: 'note', detail: note },
        ];
        if (row.length && row.length <= 4096) options.push({
            label: t(input === undefined ? 'reviewAdd' : 'reviewRemove'), id: 'input',
        });
        const pick = await vscode.window.showQuickPick(options, { title: t('reviewOffline'), placeHolder: summary });
        if (!pick || !current()) return;
        if (pick.id === 'note') {
            note = await vscode.window.showInputBox({ prompt: t('reviewWhy'), value: note }) ?? note;
        } else if (pick.id === 'input') {
            input = input === undefined ? await vscode.window.showInputBox({ prompt: t('reviewEdit'), value: row }) : undefined;
        } else {
            const text = JSON.stringify({ ...report, input, note }, null, 2);
            if (pick.id === 'copy') await vscode.env.clipboard.writeText(text);
            else {
                const file = await vscode.window.showSaveDialog({ filters: { JSON: ['json'] }, defaultUri:
                    vscode.Uri.joinPath(vscode.Uri.file(require('os').homedir()), 'DynaSense-report.json') });
                if (!file || !current() || !file.path.toLowerCase().endsWith('.json')) return;
                await vscode.workspace.fs.writeFile(file, Buffer.from(text + '\n'));
            }
            vscode.window.setStatusBarMessage(t(pick.id === 'copy' ? 'reviewCopied' : 'reviewSaved'), 3000);
            return;
        }
    }
}

export function provideFormatActions(document, range, context) {
    const diag = context.diagnostics.find(d => d.source === 'lsdyna' && Object.prototype.hasOwnProperty.call(kinds, d.code) &&
        d.range.intersection(range));
    if (!diag) return [];
    const { line, character } = diag.range.start;
    const actions = diag.code === 'format-utf8-bom' ? ['reviewOne', 'reviewFeedback']
        : ['reviewOne', 'reviewBatch', 'reviewFeedback'];
    return actions.map(id => {
        const item = new vscode.CodeAction(t(id), vscode.CodeActionKind.QuickFix);
        item.diagnostics = [diag];
        item.command = { title: item.title, command: action, arguments: [
            document.uri, document.version, id, diag.code, line, character,
        ] };
        return item;
    });
}

function inspect(...args: Parameters<typeof scanDocumentFormats>) {
    const scan = () => scanDocumentFormats(...args);
    return args[0].lineCount < 100000 ? scan() :
        vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: t('reviewChecking') }, scan);
}

async function chooseScope(doc, target: Finding, current: () => boolean): Promise<Hidden | undefined> {
    let block = 0, file = 0;
    const previous = reviewFor(doc);
    let visibleBlock = 0, visibleFile = 0;
    const found = await inspect(doc, current, (issue, name, start, mode) => {
        if (sameKind(target, issue, name, mode)) {
            file++;
            if (start === target.block) block++;
            if (!previous || previous.filter(issue, name, start, mode)) {
                visibleFile++;
                if (start === target.block) visibleBlock++;
            }
        }
        return false;
    });
    if (!found || !current()) return;
    const keyword = target.keyword ? '*' + target.keyword : t('reviewFileName');
    const rows: (vscode.QuickPickItem & Hidden)[] = [];
    if (visibleBlock > 1) rows.push({ label: t('reviewBlock', keyword, visibleBlock), target, scope: 'block', count: block });
    if (visibleFile > visibleBlock) rows.push({ label: t('reviewFile', keyword, visibleFile), target, scope: 'file', count: file });
    if (!rows.length) {
        vscode.window.setStatusBarMessage(t('reviewOnly'), 4000);
        return;
    }
    return vscode.window.showQuickPick(rows, { title: t('reviewScope', keyword, label(target)) });
}

export function registerFormatReview(context, refresh, rootFile: () => string) {
    const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
    bar.command = 'extension.reviewFormat';
    function updateBar() {
        const total = activeReviews().reduce((n, [, r]) => n + r.groups.reduce((m, g) => m + g.count, 0), 0);
        if (!total) return bar.hide();
        bar.text = '$(eye-closed) ' + t('reviewStatus', total);
        bar.tooltip = t('reviewTooltip');
        bar.show();
    }

    async function run(uri, version, id, code, line, character) {
        const doc = vscode.window.activeTextEditor?.document;
        if (!doc || doc.uri.toString() !== uri?.toString() || doc.version !== version) return;
        const prior = reviewFor(doc);
        const current = () => !doc.isClosed && doc.version === version && reviewFor(doc) === prior;
        let target: Finding;
        await inspect(doc, () => current() && !target, (issue, keyword, block, mode) => {
            if (issue.line === line && issue.code === code && issue.startChar === character &&
                (!prior || prior.filter(issue, keyword, block, mode))) target = { issue, keyword, block, mode };
            return false;
        });
        if (!current()) return;
        if (!target) return vscode.window.setStatusBarMessage(t('reviewStale'), 3500);
        if (id === 'reviewFeedback') return feedback(doc, target, context.extension.packageJSON.version, current);
        const choice: Hidden = id === 'reviewOne' ? { target, scope: 'one', count: 1 } : await chooseScope(doc, target, current);
        if (!choice || !current() || !isDocumentStillOpenInTextTab(doc)) return;
        hideGroup(doc, choice);
        updateBar();
        await refresh(doc);
    }

    function restore(doc) {
        if (!setReview(doc, [])) return;
        updateBar();
        if (!doc.isClosed) void refresh(doc);
    }

    async function manage() {
        const entries = activeReviews();
        if (!entries.length) return vscode.window.setStatusBarMessage(t('reviewEmpty'), 3000);
        const options: (vscode.QuickPickItem & { doc?: any; group?: Hidden; scan?: boolean })[] = [];
        const names = entries.map(([doc]) => basename(doc.uri.fsPath));
        for (const [doc, review] of entries) {
            const name = basename(doc.uri.fsPath);
            const detail = names.indexOf(name) === names.lastIndexOf(name) ? undefined : doc.uri.fsPath;
            for (const group of review.groups) {
                const { target, count } = group;
                options.push({ doc, group, label: name + ' · ' + t('reviewLine', target.issue.line + 1),
                    description: [target.keyword, label(target), '× ' + count].filter(Boolean).join(' · '), detail });
            }
        }
        options.push({ label: '$(discard) ' + t('reviewRestore') }, { label: '$(refresh) ' + t('reviewRescan'), scan: true });
        const selected = await vscode.window.showQuickPick(options, { placeHolder: t('reviewManage') });
        if (!selected) return;
        const { doc, group } = selected;
        for (const [file, review] of entries) {
            if ((doc && doc !== file) || reviewFor(file) !== review) continue;
            setReview(file, review.groups.filter(g => doc && g !== group));
            updateBar();
            await refresh(file);
            if (doc && !doc.isClosed && doc.version === review.version) {
                const { line, startChar, endChar } = group.target.issue;
                await vscode.window.showTextDocument(doc, { selection: new vscode.Range(line, startChar, line, endChar) });
            }
        }
        if (selected.scan) await vscode.commands.executeCommand('extension.scanIncludeTree', rootFile());
    }
    context.subscriptions.push(bar,
        vscode.languages.registerCodeActionsProvider({ language: 'lsdyna' }, { provideCodeActions: provideFormatActions },
            { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
        vscode.commands.registerCommand(action, run),
        vscode.commands.registerCommand('extension.reviewFormat', manage),
        vscode.window.tabGroups.onDidChangeTabs(event => {
            if (!event.closed.length) return;
            for (const [doc] of activeReviews()) {
                if (!isDocumentStillOpenInTextTab(doc)) restore(doc);
            }
        }),
        vscode.workspace.onDidCloseTextDocument(doc => { if (setReview(doc, [])) updateBar(); }),
        vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
            if (contentChanges.length) restore(document);
        }),
        { dispose() { for (const [doc] of activeReviews()) setReview(doc, []); } });
}
