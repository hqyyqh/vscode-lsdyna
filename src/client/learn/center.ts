import * as v from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { createCopy, idPattern, inspect, lastPractice, Progress, saveProgress } from './practice';
import {
    checkFile, contents, curves, evaluateStation, findCurveCardLine, freshHistory, History,
    isCurveQueried, loads, main, managerCueState, motionLineIndex, Practice, resolveAnchor, stationTargets, stepHint, transform,
} from './check';
import { page, PageMode } from './page';
import { InlineGuide } from './inlineGuide';
import { setHoverObserver } from '../runtime/hover/fieldHover';
import course = require('./course');
const i18n = require('../../core/i18n');

export class LearningCenter {
    constructor(
        private context: v.ExtensionContext,
        private tree: any,
        private references: any,
        private manager: any,
        private includeTreeView?: v.TreeView<any>,
        private referencesView?: any,
        private kwIndex?: any,
        private hasManualPack: () => boolean = () => false,
    ) {}

    private storage = path.join(this.context.globalStorageUri.fsPath, 'learn-v2');
    private local = !v.env.remoteName && ['file', 'vscode-userdata'].includes(this.context.globalStorageUri.scheme);
    private zh = () => i18n.getLanguage() === 'zh-cn';
    private t = (cn: string, en: string) => this.zh() ? cn : en;
    private rootOf = (id: string) => path.join(this.storage, id);
    private activeRoot = () => (this.local && this.current) ? this.rootOf(this.current.id) : undefined;
    private unsafe = () => this.t('无法确认练习副本，已保留原有文件。可以重新开始一份新副本。', 'Could not verify the practice copy. Your files were not modified; start a fresh copy to continue.');
    private manualReady = () => { try { return Boolean(this.hasManualPack()); } catch { return false; } };
    private stations = () => course.activeStations(this.manualReady());

    private inline = new InlineGuide(this.includeTreeView);
    private panel?: v.WebviewPanel;
    private mode: PageMode = 'home';
    private current?: Progress;
    private resume?: Progress;
    private revision = 0;
    private busy?: Promise<void>;
    private editor?: v.TextEditor;
    private listeners?: v.Disposable;
    private syncTimer?: ReturnType<typeof setTimeout>;
    private syncing?: Promise<void>;
    private history: History = freshHistory();
    private feedback = '';

    private active = () => Boolean(this.activeRoot());
    private inSpatialTour = () => this.active() && this.mode === 'tour' && Boolean(this.current && this.current.station < this.stations().length);
    private target = () => this.current && this.current.station < stationTargets.length ? stationTargets[this.current.station] : undefined;

    private clearCues() {
        this.referencesView?.setGuideCue?.(null);
        this.manager?.setGuideCue?.(null);
    }

    private syncCues(copy: Practice, idx: number, done: ReadonlySet<string>) {
        if (idx === 1 && isCurveQueried(copy, this.references) && !done.has('split')) {
            this.referencesView?.setGuideCue?.({
                target: 'split',
                text: this.t('点右上角高亮的侧开图标，把 curves.k 并排打开。', 'Click the highlighted side-open icon above right to open curves.k beside this file.'),
            });
        } else {
            this.referencesView?.setGuideCue?.(null);
        }

        if (idx === 3 && done.has('open') && !done.has('apply')) {
            const ms = managerCueState(copy, this.manager);
            if (!ms.idOn) {
                this.manager?.setGuideCue?.({
                    target: 'option-id',
                    text: this.t('点这里的 ID，把关键字切为 _ID，会自动补上编号和标题卡。', 'Select ID above to switch to _ID and add the heading card.'),
                });
            } else if (!ms.sfDraft) {
                this.manager?.setGuideCue?.({
                    target: 'field-SF',
                    text: this.t('把 SF 改成 1.2，点到框外看下面的修改预览。', 'Change SF to 1.2 and click outside to inspect the preview below.'),
                });
            } else {
                this.manager?.setGuideCue?.({
                    target: 'apply',
                    text: this.t('确认预览没问题后，点「应用」写回 loads.k。', 'Once the preview looks right, click Apply to write to loads.k.'),
                });
            }
        } else {
            this.manager?.setGuideCue?.(null);
        }
    }

    private stop() {
        if (this.syncTimer) { clearTimeout(this.syncTimer); this.syncTimer = undefined; }
        this.listeners?.dispose();
        this.listeners = undefined;
        this.editor = undefined;
        setHoverObserver(undefined);
    }

    private curveRow(): string {
        const root = this.activeRoot();
        if (!root) return '';
        const doc = v.workspace.textDocuments.find(d => d.fileName === path.join(root, curves));
        return doc ? findCurveCardLine(doc.getText()).text : '';
    }

    private scheduleSync() {
        if (this.syncTimer) clearTimeout(this.syncTimer);
        this.syncTimer = setTimeout(() => { this.syncTimer = undefined; void this.syncLive(); }, 45);
    }

    private async syncLive(reveal = false) {
        if (!this.inSpatialTour() || !this.current) return;
        if (this.syncing) { this.scheduleSync(); return; }
        const task = this.runSyncLive(reveal).finally(() => { if (this.syncing === task) this.syncing = undefined; });
        this.syncing = task;
        await task;
    }

    private async runSyncLive(reveal = false) {
        if (!this.inSpatialTour() || !this.current) return;
        const idx = this.current.station;
        const record = this.current;
        try {
            const copy = await this.load();
            if (!this.inSpatialTour() || this.current !== record || this.current.station !== idx) return;
            const st = this.stations()[idx];
            const found = await evaluateStation(
                copy, idx, this.editor || v.window.activeTextEditor,
                this.tree, this.kwIndex, this.references, this.manager, this.history,
            );
            if (!this.inSpatialTour() || this.current !== record || this.current.station !== idx) return;
            const existing = new Set(record.completed[st.id] || []);
            let changed = false;
            for (const id of found) {
                if (!existing.has(id)) { existing.add(id); changed = true; }
            }
            if (changed) {
                record.completed[st.id] = [...existing];
                await saveProgress(this.storage, record);
            }
            const [file, line, column] = resolveAnchor(copy, idx, existing, this.editor);
            this.syncCues(copy, idx, existing);
            this.inline.render({
                zh: this.zh(),
                hasManual: this.manualReady(),
                record,
                root: copy.root,
                file,
                line,
                column,
                doneTasks: [...existing],
                curveRow: this.curveRow(),
                feedback: stepHint(copy, idx, existing, this.zh()) || this.feedback,
                reveal,
                editors: v.window.visibleTextEditors,
            });
        } catch { /* Practice state changed mid-sync; ignore stale tick. */ }
    }

    private recordHover(root: string, info: { filePath: string; line: number; character: number }) {
        if (path.normalize(path.dirname(info.filePath)).toLowerCase() !== path.normalize(root).toLowerCase()) return;
        const name = path.basename(info.filePath).toLowerCase();
        if (name === main && info.line === 10) this.history.hoverInclude = true;
        if (name === main && info.line === 6) this.history.hoverManual = true;
        if ((name === loads && info.line === 4 && info.character >= 30 && info.character <= 40)
            || (name === curves && info.line === 3)) this.history.hoverCurve = true;
        if (name === loads && info.line === 4 && info.character >= 20 && info.character < 30) this.history.enumChecked = true;
        if ((name === transform && info.line === 6 && info.character >= 10 && info.character <= 22)
            || (name === main && info.line === 8 && info.character <= 10)) this.history.hoverParam = true;
        this.scheduleSync();
    }

    private observe() {
        const previous = this.editor;
        this.stop();
        const root = this.activeRoot();
        if (!this.inSpatialTour() || !this.target() || !root) return;
        const track = (e?: v.TextEditor) => {
            if (!e || !this.inSpatialTour()) return;
            this.editor = e;
            this.scheduleSync();
        };
        setHoverObserver(info => this.recordHover(root, info));
        this.manager.onInteraction = (state: any, action: string) => {
            if (state?.instanceContext?.filePath && path.normalize(state.instanceContext.filePath).toLowerCase() !== path.normalize(path.join(root, loads)).toLowerCase()) return;
            if (action === 'apply') this.history.applied = true;
            this.scheduleSync();
        };
        const subs: v.Disposable[] = [
            v.window.onDidChangeActiveTextEditor(track),
            v.window.onDidChangeVisibleTextEditors(() => this.scheduleSync()),
            v.window.onDidChangeTextEditorSelection(e => { if (e.textEditor === v.window.activeTextEditor) track(e.textEditor); }),
            v.workspace.onDidChangeTextDocument(e => { if (path.dirname(e.document.fileName) === root) this.scheduleSync(); }),
            v.workspace.onDidSaveTextDocument(d => { if (path.dirname(d.fileName) === root) this.scheduleSync(); }),
            v.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('lsdyna.language') || e.affectsConfiguration('lsdyna.manualsDir')) this.scheduleSync(); }),
            { dispose: () => { this.manager.onInteraction = undefined; setHoverObserver(undefined); } },
        ];
        if (v.window.tabGroups?.onDidChangeTabs) subs.push(v.window.tabGroups.onDidChangeTabs(() => this.scheduleSync()));
        if (this.tree?.onDidChangeTreeData) subs.push(this.tree.onDidChangeTreeData(() => this.scheduleSync()));
        if (this.kwIndex?.onDidChangeTreeData) subs.push(this.kwIndex.onDidChangeTreeData(() => this.scheduleSync()));
        if (this.references?.onDidChangeTreeData) subs.push(this.references.onDidChangeTreeData(() => this.scheduleSync()));
        this.listeners = v.Disposable.from(...subs);
        track(v.window.activeTextEditor || (previous && v.window.visibleTextEditors.includes(previous) ? previous : undefined)
            || v.window.visibleTextEditors.find(e => e.document.fileName === path.join(root, this.target()![0])));
    }

    private renderPanel(message = '') {
        if (!this.panel) return;
        this.panel.title = this.t('DynaSense 上手练习', 'DynaSense Practice');
        this.panel.webview.html = page(this.zh(), ++this.revision, this.mode, this.current, this.resume, message, this.manualReady());
    }

    private async drainSync() {
        if (this.syncTimer) { clearTimeout(this.syncTimer); this.syncTimer = undefined; }
        if (this.syncing) await this.syncing;
    }

    private showPanel() {
        if (this.panel) { this.panel.reveal(this.panel.viewColumn ?? v.ViewColumn.Active); return; }
        this.panel = v.window.createWebviewPanel(
            'dynasense.learn',
            this.t('DynaSense 上手练习', 'DynaSense Practice'),
            v.ViewColumn.Active,
            { enableScripts: true, localResourceRoots: [] },
        );
        const language = v.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('lsdyna.language') || e.affectsConfiguration('lsdyna.manualsDir')) this.renderPanel();
        });
        this.panel.onDidDispose(() => {
            language.dispose();
            this.panel = undefined;
            this.revision++;
        });
        this.panel.webview.onDidReceiveMessage(async msg => {
            if (this.busy || !this.panel?.visible || msg?.revision !== this.revision || typeof msg.action !== 'string') return;
            const run = (async () => {
                try { await this.drainSync(); await this.handle(msg.action); }
                catch { this.renderPanel(this.unsafe()); }
                finally { if (this.busy === run) this.busy = undefined; }
            })();
            this.busy = run;
            await run;
        });
    }

    private closePanel() {
        const panel = this.panel;
        this.panel = undefined;
        panel?.dispose();
    }

    private async load(): Promise<Practice> {
        if (!this.active() || !this.current) throw Error('Outside practice');
        const copy = await inspect(this.storage, this.current.id);
        if (!this.active() || copy.record.id !== this.current.id) throw Error('Practice changed');
        return copy;
    }

    private async locate(copy: Practice, name: string, line = 0, col = 0) {
        const uri = v.Uri.file(path.join(copy.root, name));
        const doc = await v.workspace.openTextDocument(uri);
        if (!this.active() || doc.uri.toString() !== uri.toString()) throw Error('Practice changed');
        const position = doc.validatePosition(new v.Position(line, col));
        const existing = v.window.visibleTextEditors.find(e => e.document.uri.toString() === uri.toString());
        return v.window.showTextDocument(doc, { viewColumn: existing?.viewColumn ?? v.ViewColumn.One, preview: false, selection: new v.Range(position, position) });
    }

    private async openStationFile(copy: Practice, index: number) {
        const target = stationTargets[index];
        if (!target) return;
        const [file, line, col] = target;
        const actualLine = index === 2 ? findCurveCardLine(contents(copy)[curves] || '').line
            : index === 1 ? motionLineIndex(contents(copy)[loads]) : line;
        if (actualLine < 0) return;
        await this.locate(copy, file, actualLine, col);
    }

    private async ensureDeckReady(copy: Practice, idx: number) {
        if (idx < 1) return;
        const mainPath = path.join(copy.root, main);
        if (copy.disk[main]?.includes('missing-curves.k')) {
            const fixed = copy.disk[main].replace('missing-curves.k', curves);
            const openDoc = v.workspace.textDocuments.find(d => d.uri.scheme === 'file' && path.normalize(d.fileName).toLowerCase() === path.normalize(mainPath).toLowerCase());
            if (openDoc) {
                const pos = openDoc.getText().indexOf('missing-curves.k');
                if (pos >= 0) {
                    const edit = new v.WorkspaceEdit();
                    edit.replace(openDoc.uri, new v.Range(openDoc.positionAt(pos), openDoc.positionAt(pos + 'missing-curves.k'.length)), curves);
                    await v.workspace.applyEdit(edit);
                    await openDoc.save();
                }
            } else {
                await fs.writeFile(mainPath, fixed);
            }
        }
        const treeMatches = this.tree?.scanPhase === 'complete'
            && this.tree.root?.filePath
            && path.normalize(this.tree.root.filePath).toLowerCase() === path.normalize(mainPath).toLowerCase()
            && this.tree.missingPaths?.size === 0;
        if (!treeMatches) {
            await v.commands.executeCommand('extension.scanIncludeTree', mainPath);
        }
    }

    private async enter(record: Progress, openFile = true) {
        this.current = record;
        this.mode = 'tour';
        this.feedback = '';
        this.history = freshHistory();
        const copy = await this.load();
        if (record.paused) { record.paused = false; await saveProgress(this.storage, record); }
        if (record.station >= this.stations().length) {
            this.stop();
            this.inline.clear(false);
            this.clearCues();
            this.showPanel();
            this.renderPanel();
            return;
        }
        this.closePanel();
        if (record.station <= 1) {
            try { await v.commands.executeCommand('workbench.view.extension.lsdyna-includes'); } catch { /* ignore */ }
        }
        await this.ensureDeckReady(copy, record.station);
        if (record.station === 4) {
            try { await v.commands.executeCommand('lsdynaParameters.focus'); } catch { /* ignore */ }
        }
        if (openFile) await this.openStationFile(copy, record.station);
        this.observe();
        await this.syncLive(true);
    }

    private async home() {
        this.stop();
        this.inline.clear(Boolean(this.current && this.active()));
        this.clearCues();
        this.mode = 'home';
        this.resume = undefined;
        if (this.local) {
            try {
                const candidate = this.current?.id || (await lastPractice(this.storage));
                const { record } = await inspect(this.storage, candidate);
                if (record.station < this.stations().length) this.resume = record;
            } catch { /* No verified session to offer. */ }
        }
        this.showPanel();
        this.renderPanel();
    }

    private async start(stationIndex: number, forceFresh = false) {
        if (!this.local) { this.showPanel(); return this.renderPanel(this.unsafe()); }
        const clamped = Math.min(stationIndex, this.stations().length - 1);
        if (!forceFresh) {
            const existingId = this.current?.id || this.resume?.id;
            if (existingId) {
                try {
                    const { record } = await inspect(this.storage, existingId);
                    record.station = clamped;
                    await saveProgress(this.storage, record);
                    return this.enter(record);
                } catch { /* Fall through to create a fresh copy. */ }
            }
        }
        const record = await createCopy(this.storage, clamped);
        await inspect(this.storage, record.id);
        const temp = path.join(this.storage, record.id + '.last');
        await fs.writeFile(temp, record.id, { flag: 'wx' });
        await fs.rename(temp, path.join(this.storage, 'last'));
        await this.enter(record);
    }

    private async pick() {
        if (!this.current || !this.active()) return this.home();
        const lang = this.zh() ? 'zh' : 'en';
        const list = this.stations();
        type Item = v.QuickPickItem & { action?: string };
        const items: Item[] = [
            { label: this.t('$(comment-discussion) 显示 / 定位当前引导卡片', '$(comment-discussion) Show / focus guide card'), action: 'reveal' },
            { label: '', kind: v.QuickPickItemKind.Separator },
            ...list.map((st: any, i: number) => {
                const done = (this.current!.completed[st.id] || []).length >= st.tasks.length;
                const prefix = done ? '✓ ' : `${i + 1}. `;
                return {
                    label: `${prefix}${st[lang].title}`,
                    description: st[lang].summary,
                    action: 'jump:' + i,
                };
            }),
        ];
        items.push(
            { label: '', kind: v.QuickPickItemKind.Separator },
            { label: this.t('返回练习目录', 'Back to overview'), action: 'home' },
            { label: this.t('常用快捷键', 'Shortcuts'), action: 'shortcuts' },
            { label: this.t('新建一份空白练习副本', 'Start a fresh practice copy'), action: 'fresh' },
            { label: this.t('在资源管理器中查看练习目录', 'Reveal practice folder'), action: 'folder' },
            { label: this.t('退出练习', 'Exit practice'), action: 'exit' },
        );
        const chosen = await v.window.showQuickPick(items, {
            title: this.t('DynaSense 上手练习', 'DynaSense Practice'),
            placeHolder: this.t('选择步骤跳转，或打开目录 / 退出', 'Jump to a step, open overview, or exit'),
        });
        if (chosen?.action) await this.handle(chosen.action);
    }

    private async runStationAction(copy: Practice, kind: string) {
        this.feedback = '';
        if (kind === 'scan') {
            try { await v.commands.executeCommand('workbench.view.extension.lsdyna-includes'); } catch { /* ignore */ }
            const result = await v.commands.executeCommand('extension.scanIncludeTree', path.join(copy.root, main));
            this.feedback = !result
                ? this.t('扫描未完成，可以重试一次。', 'Scan did not finish. Try again.')
                : this.tree?.missingPaths?.size
                    ? this.t('已扫描完成，缺失文件已在左侧「引用文件树」标黄提示 $(warning)。', 'Scan finished. Missing files show a warning in Include Tree.')
                    : '';
            await this.syncLive(true);
            return;
        }
        if (kind === 'hover-inc') {
            await this.locate(copy, main, 10, 3);
            await v.commands.executeCommand('editor.action.showHover');
            return;
        }
        const motion = motionLineIndex(contents(copy)[loads]);
        if (motion < 0 && ['hover-curve', 'query', 'enum'].includes(kind)) return;
        if (kind === 'hover-curve') {
            if (this.tree?.scanPhase !== 'complete') await v.commands.executeCommand('extension.scanIncludeTree', path.join(copy.root, main));
            await this.locate(copy, loads, motion, 37);
            await v.commands.executeCommand('editor.action.showHover');
            return;
        }
        if (kind === 'query') {
            if (this.tree?.scanPhase !== 'complete') await v.commands.executeCommand('extension.scanIncludeTree', path.join(copy.root, main));
            if (this.kwIndex?._mode !== 'recursive') await v.commands.executeCommand('extension.keywordIndexSetRecursive');
            const ed = await this.locate(copy, loads, motion, 37);
            if (v.window.activeTextEditor !== ed || !this.active()) return;
            await v.commands.executeCommand('extension.queryLsdynaEntityId');
            return;
        }
        if (kind === 'focus') {
            const line = findCurveCardLine(contents(copy)[curves] || '').line;
            const ed = await this.locate(copy, curves, line, 28);
            if (v.window.activeTextEditor === ed) await v.commands.executeCommand('extension.lsdynaTab');
            await this.syncLive(true);
            return;
        }
        if (kind === 'enum') {
            const ed = await this.locate(copy, loads, motion, 29);
            if (v.window.activeTextEditor !== ed || !this.active()) return;
            this.history.enumChecked = true;
            await this.syncLive(true);
            await v.commands.executeCommand('extension.pickOfficialFieldValue');
            return;
        }
        if (kind === 'manager') {
            const ed = await this.locate(copy, loads, 2, 0);
            if (v.window.activeTextEditor !== ed || !this.active()) return;
            await v.commands.executeCommand('extension.lsdynaChooseKeywordOptions', 2);
            return;
        }
        if (kind === 'hover-param') {
            await this.locate(copy, transform, 6, 16);
            await v.commands.executeCommand('editor.action.showHover');
            return;
        }
        if (kind === 'trap') {
            await this.locate(copy, checkFile, 4, 0);
            await this.syncLive(true);
            return;
        }
        if (kind === 'hover-manual') {
            await this.locate(copy, main, 6, 5);
            await v.commands.executeCommand('editor.action.showHover');
            return;
        }
        if (kind === 'manual-open') {
            const ed = await this.locate(copy, main, 6, 5);
            if (v.window.activeTextEditor !== ed || !this.active()) return;
            await v.commands.executeCommand('extension.manual.openCurrentKeyword');
            this.scheduleSync();
        }
    }

    private async handle(action: string) {
        const list = this.stations();
        if (action === 'pick') return this.pick();
        if (action === 'home') return this.home();
        if (action === 'shortcuts') {
            this.stop();
            this.inline.clear(Boolean(this.current && this.active()));
            this.clearCues();
            this.mode = 'shortcuts';
            this.showPanel();
            return this.renderPanel();
        }
        if (action === 'backToTour' && this.current) return this.enter(this.current);
        if (action === 'resume' && this.resume) return this.enter((await inspect(this.storage, this.resume.id)).record);
        if (action === 'fresh') return this.start(0, true);
        if (/^start:[0-5]$/.test(action)) return this.start(Number(action.slice(6)));
        if (!this.current) return;
        const copy = await this.load();
        if (action === 'exit') {
            this.current.paused = true;
            await saveProgress(this.storage, this.current);
            this.stop();
            this.inline.clear(false);
            this.clearCues();
            this.closePanel();
            this.current = undefined;
            return;
        }
        if (action === 'reveal') {
            await this.openStationFile(copy, this.current.station);
            await this.syncLive(true);
            return;
        }
        if (action === 'folder') return v.commands.executeCommand('revealFileInOS', v.Uri.file(copy.root));
        if (action.startsWith('act:')) return this.runStationAction(copy, action.slice(4));
        if (/^jump:[0-5]$/.test(action)) {
            this.current.station = Math.min(Number(action.slice(5)), list.length - 1);
            await saveProgress(this.storage, this.current);
            return this.enter(this.current);
        }
        if (action === 'prev' && this.current.station > 0) {
            this.current.station--;
            await saveProgress(this.storage, this.current);
            return this.enter(this.current);
        }
        if (action === 'next' && this.current.station < list.length) {
            const st = list[this.current.station];
            const done = (this.current.completed[st.id] || []).length >= st.tasks.length;
            if (!done && !this.current.skipped.includes(this.current.station)) this.current.skipped.push(this.current.station);
            this.current.station++;
            await saveProgress(this.storage, this.current);
            return this.enter(this.current);
        }
    }

    async open(restore: boolean, action?: string) {
        if (action) {
            while (this.busy) await this.busy;
            const run = (async () => {
                try { await this.drainSync(); await this.handle(action); }
                catch { v.window.showWarningMessage(this.unsafe()); }
                finally { if (this.busy === run) this.busy = undefined; }
            })();
            this.busy = run;
            await run;
            return;
        }
        if (this.inSpatialTour()) { await this.pick(); return; }
        if (this.panel) { this.panel.reveal(this.panel.viewColumn); return; }
        const wsFolder = v.workspace.workspaceFolders?.length === 1 ? v.workspace.workspaceFolders[0].uri : undefined;
        const id = wsFolder?.scheme === 'file' ? path.basename(wsFolder.fsPath) : '';
        if (this.local && id && idPattern.test(id) && wsFolder!.fsPath === this.rootOf(id)) {
            try {
                const { record } = await inspect(this.storage, id);
                if (!record.paused || !restore) return await this.enter(record);
            } catch { if (!restore) v.window.showWarningMessage(this.unsafe()); }
        }
        if (!restore) await this.home();
    }

    dispose() {
        this.stop();
        this.inline.dispose();
        this.clearCues();
        this.closePanel();
    }
}
