import * as path from 'node:path';
import * as v from 'vscode';
import course = require('./course');
import type { Progress } from './practice';

export type InlineGuideState = {
    zh: boolean;
    hasManual: boolean;
    record: Progress;
    root: string;
    file: string;
    line: number;
    column: number;
    doneTasks: string[];
    curveRow: string;
    feedback?: string;
    reveal?: boolean;
    editors: readonly v.TextEditor[];
};

function mdText(raw: string): string {
    return raw.replace(/\[\[([^\]]+)\]\]/g, '`$1`');
}

function cmdUri(action: string): string {
    return `command:extension.dynasenseLearn?${encodeURIComponent(JSON.stringify([action]))}`;
}

function curveRulerLine(row: string, zh: boolean): string {
    if (row.length < 50 || row.includes(',')) return '';
    const cells = [0, 10, 20, 30, 40].map(offset => row.slice(offset, offset + 10).trim());
    const sfo = cells[3] || (zh ? '10 格空格' : '10 spaces');
    return `${zh ? '当前行：' : 'Row: '}\`LCID ${cells[0] || '∅'}\` | \`SIDR ${cells[1] || '∅'}\` | \`SFA ${cells[2] || '∅'}\` | **\`SFO ${sfo}\`** | \`OFFA ${cells[4] || '∅'}\``;
}

export function buildInlineMarkdown(state: {
    zh: boolean;
    hasManual: boolean;
    record: Progress;
    doneTasks: string[];
    curveRow: string;
    feedback?: string;
}): string {
    const lang = state.zh ? 'zh' : 'en';
    const list = course.activeStations(state.hasManual);
    const idx = Math.min(state.record.station, list.length - 1);
    const st = list[idx];
    const copy = st[lang];
    const doneSet = new Set(state.doneTasks);
    const allDone = st.tasks.every((tk: any) => doneSet.has(tk.id));
    const last = idx === list.length - 1;

    const lines: string[] = st.tasks.map((tk: any) =>
        `${doneSet.has(tk.id) ? '$(check)' : '$(circle-large-outline)'} ${mdText(tk[lang][0])}  `,
    );

    if (st.id === 'edit') {
        const ruler = curveRulerLine(state.curveRow, state.zh);
        if (ruler) lines.push('', ruler);
    }

    if (allDone) {
        lines.push('', mdText(copy.doneNote));
    } else if (state.feedback) {
        lines.push('', state.feedback);
    }

    const nextText = last
        ? (state.zh ? '完成练习' : 'Finish')
        : allDone
            ? (state.zh ? '下一步' : 'Next')
            : (state.zh ? '跳过' : 'Skip');
    const actions: string[] = [];
    if (!allDone) {
        actions.push(`**[${copy.action}](${cmdUri('act:' + st.action)})**`);
        if (st.altAction && copy.altAction) actions.push(`[${copy.altAction}](${cmdUri('act:' + st.altAction)})`);
    }
    actions.push(allDone ? `**[${nextText}](${cmdUri('next')})**` : `[${nextText}](${cmdUri('next')})`);
    if (idx > 0) actions.push(`[${state.zh ? '上一步' : 'Back'}](${cmdUri('prev')})`);
    actions.push(`[${state.zh ? '目录 / 退出' : 'Menu / Exit'}](${cmdUri('pick')})`);

    lines.push('', actions.join(' · '));
    return lines.join('\n');
}

export class InlineGuide implements v.Disposable {
    private controller?: v.CommentController;
    private thread?: v.CommentThread;
    private threadUri = '';
    private threadLine = -1;
    private statusBar?: v.StatusBarItem;
    private cellDeco?: v.TextEditorDecorationType;

    constructor(private readonly includeTreeView?: v.TreeView<any>) {}

    private ensureResources(zh: boolean) {
        if (!this.controller) {
            this.controller = v.comments.createCommentController(
                'dynasense.learn',
                zh ? 'DynaSense 上手练习' : 'DynaSense Practice',
            );
        }
        if (!this.statusBar) {
            this.statusBar = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 95);
            this.statusBar.command = { command: 'extension.dynasenseLearn', title: 'DynaSense', arguments: ['pick'] };
        }
        if (!this.cellDeco) {
            this.cellDeco = v.window.createTextEditorDecorationType({
                borderRadius: '2px',
                backgroundColor: new v.ThemeColor('editor.rangeHighlightBackground'),
                border: '1px solid', borderColor: new v.ThemeColor('focusBorder'),
            });
        }
    }

    private updateBadge(idx: number, done: ReadonlySet<string>, zh: boolean) {
        if (!this.includeTreeView) return;
        try {
            this.includeTreeView.badge = idx === 0 && !done.has('repair')
                ? { value: 1, tooltip: zh ? '练习第 1 步：扫描并补全缺失引用' : 'Step 1: Scan and fix the missing include' }
                : undefined;
        } catch { /* Ignore unsupported TreeView stubs. */ }
    }

    private updateStatus(state: InlineGuideState, allDone: boolean) {
        if (!this.statusBar) return;
        const list = course.activeStations(state.hasManual);
        const idx = Math.min(state.record.station, list.length - 1);
        const short = list[idx][state.zh ? 'zh' : 'en'].short;
        this.statusBar.text = state.zh
            ? `${allDone ? '$(check) ' : ''}练习 ${idx + 1}/${list.length} · ${short}`
            : `${allDone ? '$(check) ' : ''}Practice ${idx + 1}/${list.length} · ${short}`;
        this.statusBar.tooltip = state.zh ? '点击显示引导卡片、切换步骤或退出练习' : 'Show guide card, switch steps, or exit practice';
        this.statusBar.show();
    }

    private updateThread(state: InlineGuideState, allDone: boolean) {
        if (!this.controller) return;
        const list = course.activeStations(state.hasManual);
        const idx = Math.min(state.record.station, list.length - 1);
        const st = list[idx];
        const uri = v.Uri.file(path.join(state.root, state.file));
        const uriStr = uri.toString();
        const range = new v.Range(state.line, 0, state.line, 0);
        const fileChanged = this.threadUri !== uriStr;
        const prevLine = this.threadLine;
        const lineChanged = !fileChanged && prevLine !== state.line;
        if (this.thread && fileChanged) {
            this.thread.dispose();
            this.thread = undefined;
        }
        if (!this.thread) {
            this.thread = this.controller.createCommentThread(uri, range, []);
            this.thread.collapsibleState = v.CommentThreadCollapsibleState.Expanded;
        } else {
            if (lineChanged) this.thread.range = range;
            if (state.reveal && this.thread.collapsibleState !== v.CommentThreadCollapsibleState.Expanded) {
                this.thread.collapsibleState = v.CommentThreadCollapsibleState.Expanded;
            }
        }
        this.threadUri = uriStr;
        this.threadLine = state.line;
        this.thread.canReply = false;
        this.thread.label = state.zh
            ? `第 ${idx + 1} / ${list.length} 步 · ${st.zh.title}`
            : `Step ${idx + 1} of ${list.length} · ${st.en.title}`;
        const md = new v.MarkdownString(buildInlineMarkdown(state), true);
        md.isTrusted = { enabledCommands: ['extension.dynasenseLearn'] };
        const badge = state.zh
            ? (allDone ? '已完成' : `${state.doneTasks.length}/${st.tasks.length}`)
            : (allDone ? 'Done' : `${state.doneTasks.length}/${st.tasks.length}`);
        this.thread.comments = [{
            body: md,
            mode: v.CommentMode.Preview,
            author: { name: state.zh ? '上手练习' : 'Practice' },
            label: badge,
        }];
        if (state.reveal || fileChanged || (lineChanged && Math.abs(state.line - prevLine) > 2)) {
            const targetPath = path.normalize(path.join(state.root, state.file)).toLowerCase();
            const ed = state.editors.find(e => !e.document.isClosed && path.normalize(e.document.fileName).toLowerCase() === targetPath);
            if (ed && ed.document.lineCount > state.line) ed.revealRange(range, v.TextEditorRevealType.InCenterIfOutsideViewport);
        }
    }

    private updateDecorations(state: InlineGuideState) {
        if (!this.cellDeco) return;
        const list = course.activeStations(state.hasManual);
        const idx = Math.min(state.record.station, list.length - 1);
        const st = list[idx];
        const targetPath = path.normalize(path.join(state.root, state.file)).toLowerCase();

        for (const ed of state.editors) {
            if (ed.document.isClosed) continue;
            const match = path.normalize(ed.document.fileName).toLowerCase() === targetPath && ed.document.lineCount > state.line;
            if (!match) {
                ed.setDecorations(this.cellDeco, []);
                continue;
            }
            const lineText = ed.document.lineAt(state.line).text;
            let cellRange: v.Range[] = [];
            if (st.id === 'curve' || st.id === 'edit') {
                const start = st.id === 'edit'
                    ? (state.file === 'loads.k' ? 20 : Math.min(30, Math.floor(ed.selection.start.character / 10) * 10))
                    : Math.floor(state.column / 10) * 10;
                if (lineText.length > start && !lineText.includes(',')) {
                    cellRange = [new v.Range(state.line, start, state.line, Math.min(start + 10, lineText.length))];
                }
            } else if (st.id === 'params' && lineText.includes('&shift')) {
                const pos = lineText.indexOf('&shift');
                cellRange = [new v.Range(state.line, pos, state.line, pos + 6)];
            } else if (lineText.trim().length > 0) {
                cellRange = [new v.Range(state.line, 0, state.line, lineText.length)];
            }
            ed.setDecorations(this.cellDeco, cellRange);
        }
    }

    render(state: InlineGuideState) {
        this.ensureResources(state.zh);
        const list = course.activeStations(state.hasManual);
        const idx = Math.min(state.record.station, list.length - 1);
        const st = list[idx];
        const doneSet = new Set(state.doneTasks);
        const allDone = st.tasks.every((tk: any) => doneSet.has(tk.id));
        this.updateBadge(idx, doneSet, state.zh);
        this.updateStatus(state, allDone);
        this.updateThread(state, allDone);
        this.updateDecorations(state);
    }

    clear(keepStatusBar = false) {
        this.thread?.dispose();
        this.thread = undefined;
        this.threadUri = '';
        this.threadLine = -1;
        if (this.cellDeco) {
            for (const ed of v.window.visibleTextEditors) {
                if (!ed.document.isClosed) ed.setDecorations(this.cellDeco, []);
            }
        }
        if (this.includeTreeView) {
            try { this.includeTreeView.badge = undefined; } catch { /* ignore */ }
        }
        if (!keepStatusBar) this.statusBar?.hide();
    }

    dispose() {
        this.clear(false);
        this.controller?.dispose();
        this.controller = undefined;
        this.statusBar?.dispose();
        this.statusBar = undefined;
        this.cellDeco?.dispose();
        this.cellDeco = undefined;
    }
}
