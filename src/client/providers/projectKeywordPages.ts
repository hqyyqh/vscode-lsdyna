import * as path from 'node:path';
import { keywordPickLocation } from '../services/keywordPickLocation';
import { enablePathActions } from '../services/pathQuickPick';
import { indexJsonBytes } from '../../shared/indexPages';
const vscode = require('vscode');
const i18n = require('../../core/i18n');

/** Lazy project projection. Local document BlockIndex ownership stays in the existing provider. */
export class ProjectKeywordPages {
    private cache = new Map<string, { items: any[]; bytes: number; revision: number; complete: boolean }>();
    private disposed = false;
    private released?: Promise<void>;
    private complete = false;
    private searchPicker?: any;
    private expiredCursors = new WeakSet<object>();
    private revision = -1;
    private reopened = false;
    constructor(private request: (request: any, token?: any) => Promise<any>, public handle: any,
        private rootFile: string, private makeItem: (row: any, parent: any, layout: string) => any,
        private refreshGroup?: (group?: any) => void) {}

    async status(token?: any) {
        let status = await this.request({ action: 'status', ...this.handle }, token);
        if (status.state === 'stale' && !status.error && !this.released && !token?.isCancellationRequested) {
            if (status.generation !== undefined && status.generation !== this.handle.generation) {
                this.handle.generation = status.generation;
            } else {
                if (this.reopened) return status;
                this.reopened = true;
                const previous = this.handle;
                const next = await this.request({ action: 'open', rootFile: this.rootFile, options: { keywordView: true } });
                if (this.released || token?.isCancellationRequested) {
                    await this.request({ action: 'release', lease: next.lease });
                    return status;
                }
                this.handle = next;
                await this.request({ action: 'release', lease: previous.lease });
            }
            this.searchPicker?.hide();
            this.revision = -1; this.cache.clear();
            status = await this.request({ action: 'status', ...this.handle }, token);
        }
        this.revision = status.sequence;
        this.complete = status.state === 'complete';
        return status;
    }

    async children(layout: string, parent?: any) {
        if (this.disposed) return [];
        if (parent && !parent.projectPage) return [];
        const query = parent?.projectPage || { groupBy: layout === 'order' ? 'filePath'
            : layout === 'category' ? 'category' : 'keyword' };
        const key = JSON.stringify([layout, query]);
        const cached = this.cache.get(key);
        if (this.released || cached && cached.revision === this.revision && cached.complete === this.complete)
            return cached?.items || [];
        const generation = this.handle.generation, revision = this.revision;
        const page = await this.request({ action: 'keywords', ...this.handle, ...query });
        if (this.disposed || generation !== this.handle.generation) return [];
        if (this.released || this.revision !== revision || (this.cache.get(key)?.revision ?? -1) > page.revision)
            return this.cache.get(key)?.items || [];
        if (page.state === 'stale') {
            if (page.reason === 'revision' && query.offset) {
                if (!this.expiredCursors.has(parent)) {
                    this.expiredCursors.add(parent);
                    let group = parent.parent;
                    while (group?.projectPage?.offset) group = group.parent;
                    this.refreshGroup?.(group);
                }
                return [];
            }
            const updating = page.reason === 'revision' || (!page.reason && !this.complete);
            if (updating && cached) return cached.items;
            const message = updating ? 'indexingKeywordsProgress'
                : page.reason === 'storage' ? 'projectKeywordReadFailed' : 'scanStructureIncomplete';
            const item = new vscode.TreeItem(i18n.get(message), vscode.TreeItemCollapsibleState.None);
            item.parent = parent; return [item];
        }
        const items = page.rows.map(row => {
            if (row.type !== 'group') return this.makeItem(row, parent, layout);
            const item = new vscode.TreeItem(query.groupBy === 'filePath' ? path.basename(row.key) : row.key,
                vscode.TreeItemCollapsibleState.Collapsed);
            item.id = `project-keywords:${this.rootFile}:${layout}:${query.category || ''}:${query.groupBy}:${row.key}`;
            item.parent = parent; item.kind = query.groupBy === 'keyword' ? 'keyword' : query.groupBy;
            item.keyword = query.groupBy === 'keyword' ? row.key : undefined;
            item.iconPath = new vscode.ThemeIcon(query.groupBy === 'filePath' ? 'file-code'
                : query.groupBy === 'category' ? 'symbol-namespace' : 'symbol-keyword');
            item.description = page.complete ? String(row.count) : i18n.get('projectItemsDiscovered', row.count);
            if (row.locationHints?.directory) item.description = [row.locationHints.directory, item.description].join(' · ');
            item.tooltip = query.groupBy === 'filePath' ? row.key : item.label;
            item.projectPage = query.groupBy === 'category' ? { category: row.key, groupBy: 'keyword' }
                : { ...(query.category ? { category: query.category } : {}), [query.groupBy]: row.key };
            return item;
        });
        if (page.next !== undefined) {
            const item = new vscode.TreeItem(i18n.get('projectNextPage'), vscode.TreeItemCollapsibleState.Collapsed);
            item.id = `project-keywords:page:${key}:${page.next}`;
            item.parent = parent;
            item.projectPage = { ...query, offset: page.next, revision: page.revision };
            items.push(item);
        }
        // Retain only recently requested pages; never prefetch all occurrence pages.
        this.cache.set(key, { items, bytes: indexJsonBytes(page) * 4, revision: page.revision, complete: page.complete });
        while (this.cache.size > 32 || [...this.cache.values()].reduce((sum, page) => sum + page.bytes, 0) > 8 * 1024 * 1024)
            this.cache.delete(this.cache.keys().next().value);
        return items;
    }

    async find(filePath: string, line: number, layout: string) {
        if (this.released) return null;
        const generation = this.handle.generation;
        const query = { action: 'keywords', ...this.handle, filePath, atLine: line };
        let page = await this.request(query);
        if (page.reason === 'revision' && !this.released && generation === this.handle.generation) page = await this.request(query);
        if (this.released || generation !== this.handle.generation || page.state === 'stale') return null;
        const row = page.rows[0];
        if (!row) return null;
        const findGroup = async (matches: (item: any) => boolean, parent?: any) => {
            while (!this.disposed) {
                const items = await this.children(layout, parent);
                const found = items.find(matches);
                if (found) return found;
                parent = items.find(item => item.projectPage?.offset !== undefined);
                if (!parent) return null;
            }
            return null;
        };
        let parent = await findGroup(item => item.projectPage && (layout === 'order'
            ? item.projectPage.filePath === filePath : layout === 'category'
                ? item.projectPage.category === row.category : item.projectPage.keyword === row.keyword));
        if (layout === 'category' && parent) parent = await findGroup(item => item.projectPage?.keyword === row.keyword, parent);
        return parent || null;
    }

    async search(onAccept: (row: any) => Promise<void>) {
        if (this.released) {
            await vscode.window.showInformationMessage(i18n.get('projectKeywordSearchNeedsScan'));
            return;
        }
        this.searchPicker?.hide();
        const picker = vscode.window.createQuickPick();
        this.searchPicker = picker;
        enablePathActions(picker);
        picker.title = i18n.get('treeSearchKeywordTitle');
        picker.placeholder = i18n.get('treeSearchKeywordPlaceholder');
        picker.ignoreFocusOut = true;
        let generation = 0;
        let retry: ReturnType<typeof setTimeout>;
        let lastText: string;
        const update = async (text: string, offset = 0, revision?: number) => {
            clearTimeout(retry);
            if (this.released) return;
            if (text !== lastText) { picker.items = []; lastText = text; }
            const own = ++generation; picker.busy = true;
            try {
                const page = await this.request({ action: 'keywords', ...this.handle, search: text, offset, revision });
                if (own !== generation || this.released) return;
                if (page.state === 'stale') {
                    if (page.reason === 'revision' || (!page.reason && !this.complete)) {
                        retry = setTimeout(() => { void update(text); }, 200);
                    } else picker.items = [{ label: i18n.get(page.reason === 'storage' ? 'projectKeywordReadFailed' : 'scanStructureIncomplete'), alwaysShow: true }];
                    return;
                }
                picker.items = (page.rows || []).map(row => ({
                    ...keywordPickLocation(row, false, row.locationHints?.directory, row.locationHints?.target),
                    row, alwaysShow: true,
                }));
                if (page.next !== undefined) picker.items = [...picker.items,
                    { label: i18n.get('projectNextPage'), next: page.next, revision: page.revision, alwaysShow: true }];
            } catch (error) {
                if (own === generation && !this.disposed)
                    picker.items = [{ label: i18n.get('scanStructureIncomplete'), alwaysShow: true }];
            } finally { if (own === generation) picker.busy = false; }
        };
        const changed = picker.onDidChangeValue(text => { void update(text).catch(() => { picker.busy = false; }); });
        const accepted = picker.onDidAccept(() => {
            const item = picker.selectedItems[0];
            if (item?.next !== undefined) { void update(picker.value, item.next, item.revision); return; }
            if (item?.row) { picker.hide(); void onAccept(item.row); }
        });
        const hidden = picker.onDidHide(() => {
            generation++; clearTimeout(retry); changed.dispose(); accepted.dispose(); hidden.dispose(); picker.dispose();
            if (this.searchPicker === picker) this.searchPicker = undefined;
        });
        picker.show(); await update('');
    }

    stop() {
        if (!this.released) {
            this.released = this.request({ action: 'release', lease: this.handle.lease }).then(() => {}, () => {});
            this.searchPicker?.hide();
        }
        return this.released;
    }

    dispose() {
        this.disposed = true; this.cache.clear();
        void this.stop();
    }
}
