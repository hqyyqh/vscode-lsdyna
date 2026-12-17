'use strict';

/**
 * Webview-backed manual table of contents and search sidebar.
 * Reads only the runtime ManualIndexRepository so it refreshes cleanly when
 * the active manual pack or UI language changes.
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
    keywordSkeleton,
    ManualDocument,
    ManualIndexRepository,
    ManualLocation,
    ManualSearchMode,
    ManualSearchResult,
    ManualSearchScope,
    SectionRecord,
} from './ManualIndexRepository';
import {
    buildCenteredExcerpt,
    buildChapterGroups,
    ChapterGroup,
    chapterKeyFromPath,
    extractCopyableKeyword,
    formatSectionDisplayTitle,
    formatShortVolumeTitle,
    compactVolumeLabels,
    sectionIndentLevel,
} from './manualSidebarTree';
import {
    escapeBreakableHtml,
    escapeHtml,
    LazySectionItem,
    renderManualSidebarPage,
    SerializedRecentItem,
} from './manualSidebarPage';
const i18n = require('../core/i18n');

export type ManualLocationOpener = (location: ManualLocation) => void;

export interface ManualSidebarCurrentKeyword {
    keyword: string;
    locations: ManualLocation[];
}

export interface ManualSidebarOptions {
    openPdf?: (manualId: string, pdfPage: number) => void;
    openCurrentKeyword?: (keyword: string) => void;
    onDidChangeVisibility?: (visible: boolean) => void;
}

function uiLocale(): 'en' | 'zh' {
    return i18n.getLanguage() === 'zh-cn' ? 'zh' : 'en';
}

const SIDEBAR_LABEL_KEYS: ReadonlyArray<readonly [string, string]> = [
    ['empty', 'manualSidebarSearchNoResults'],
    ['emptyExcerpts', 'manualSidebarSearchNoResultsExcerpts'],
    ['expandExcerpts', 'manualSidebarSearchExpandExcerpts'],
    ['singular', 'manualSidebarSearchResultSingular'],
    ['plural', 'manualSidebarSearchResultPlural'],
    ['loading', 'manualSidebarSearchLoading'],
    ['failed', 'manualSidebarSearchFailed'],
    ['truncated', 'manualSidebarSearchTruncated'],
    ['exact', 'manualSidebarExactMatch'],
    ['related', 'manualSidebarRelated'],
    ['titles', 'manualSidebarSearchModeKeyword'],
    ['excerpts', 'manualSidebarExcerpts'],
    ['recent', 'manualSidebarRecent'],
    ['currentKeyword', 'manualSidebarCurrentKeyword'],
    ['searchKeywordAction', 'manualSidebarSearchKeywordAction'],
    ['overview', 'manualSidebarOverview'],
    ['open', 'manualSidebarOpenResult'],
    ['openPdf', 'manualSidebarOpenPdf'],
    ['copy', 'manualSidebarCopyKeyword'],
    ['copied', 'manualSidebarCopied'],
    ['copyFailed', 'manualSidebarCopyFailed'],
    ['keywordToggle', 'manualSidebarSearchToggleKeyword'],
    ['fulltextToggle', 'manualSidebarSearchToggleFulltext'],
    ['keywordHint', 'manualSidebarSearchModeKeywordTitle'],
    ['fulltextHint', 'manualSidebarSearchModeFulltextTitle'],
];

/**
 * Renders the manual hierarchy, search, recent chapters, and editor keyword
 * shortcut in an Activity Bar webview view.
 */
export class ManualSidebarProvider implements vscode.WebviewViewProvider {
    private view: vscode.WebviewView | undefined;
    private repo: ManualIndexRepository | undefined;
    private currentLocation: ManualLocation | undefined;
    private recentLocations: ManualLocation[] = [];
    private currentKeyword: ManualSidebarCurrentKeyword | null = null;
    private pendingSearchQuery: string | null = null;
    private emptyMessage: string;
    private usesDefaultEmptyMessage: boolean;
    private loadFailed = false;
    private pageRevision = 0;
    /** True after a full HTML paint that includes the pack TOC (not the empty state). */
    private tocLive = false;
    private volumeLabels = new Map<string, string>();
    private volumeTitleCache = new Map<string, string>();
    private volumeHasPdfCache = new Map<string, boolean>();
    private chapterLabelCache = new Map<string, Map<string, string>>();

    constructor(
        private readonly openLocation: ManualLocationOpener,
        emptyMessage?: string,
        private readonly retryLoad?: () => void,
        private readonly options: ManualSidebarOptions = {},
    ) {
        this.usesDefaultEmptyMessage = emptyMessage === undefined;
        this.emptyMessage = emptyMessage || i18n.get('manualSidebarNoPack');
    }

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        this.tocLive = false;
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.file(path.resolve(__dirname, '../webview/manual-reader/icons'))],
        };
        view.webview.onDidReceiveMessage(message => this.onMessage(message));
        view.onDidChangeVisibility?.(() => {
            this.options.onDidChangeVisibility?.(Boolean(view.visible));
        });
        this.render();
        if (this.pendingSearchQuery !== null && this.tocLive) {
            const q = this.pendingSearchQuery;
            this.pendingSearchQuery = null;
            this.postSearchQuery(q);
        }
        this.options.onDidChangeVisibility?.(Boolean(view.visible));
    }

    isVisible(): boolean {
        return Boolean(this.view?.visible);
    }

    getCurrentLocation(): ManualLocation | undefined {
        return this.currentLocation;
    }

    refresh(
        repo: ManualIndexRepository | undefined,
        currentLocation?: ManualLocation,
        loadFailed = false,
        recentLocations?: ManualLocation[],
    ): void {
        const samePack = Boolean(repo && this.repo && repo === this.repo && this.tocLive && this.view);
        if (repo !== this.repo) {
            this.volumeTitleCache.clear();
            this.volumeLabels.clear();
            this.volumeHasPdfCache.clear();
            this.chapterLabelCache.clear();
        }
        this.repo = repo;
        this.currentLocation = currentLocation;
        this.loadFailed = loadFailed;
        if (recentLocations !== undefined) this.recentLocations = recentLocations;
        else if (!repo) this.recentLocations = [];
        if (samePack) {
            if (recentLocations !== undefined) this.postRecents();
            this.postActiveLocation();
            this.postCurrentKeyword();
            return;
        }
        this.render();
    }

    setCurrentKeywordContext(context: ManualSidebarCurrentKeyword | null): void {
        const prev = this.currentKeyword;
        const same = prev?.keyword === context?.keyword
            && (prev?.locations.length || 0) === (context?.locations.length || 0)
            && prev?.locations[0]?.manualId === context?.locations[0]?.manualId
            && prev?.locations[0]?.sectionId === context?.locations[0]?.sectionId;
        if (same) return;
        this.currentKeyword = context;
        if (this.tocLive && this.view) this.postCurrentKeyword();
    }

    revealCurrent(): boolean {
        if (!this.view || !this.tocLive || !this.currentLocation) return false;
        void this.view.webview.postMessage({
            type: 'revealCurrent',
            revision: this.pageRevision,
            manualId: this.currentLocation.manualId,
            sectionId: this.currentLocation.sectionId,
            chapterKey: this.chapterKeyForLocation(this.currentLocation),
        });
        return true;
    }

    collapseAll(): void {
        if (!this.view || !this.tocLive) return;
        void this.view.webview.postMessage({ type: 'collapseAll', revision: this.pageRevision });
    }

    searchFor(query: string): void {
        const trimmed = (query || '').trim();
        if (!trimmed) return;
        if (this.view && this.tocLive) this.postSearchQuery(trimmed);
        else this.pendingSearchQuery = trimmed;
    }

    setEmptyMessage(message: string): void {
        this.usesDefaultEmptyMessage = !message;
        this.emptyMessage = message || i18n.get('manualSidebarNoPack');
        if (!this.repo) this.render();
    }

    refreshUiLanguage(): void {
        if (this.usesDefaultEmptyMessage) this.emptyMessage = i18n.get('manualSidebarNoPack');
        this.chapterLabelCache.clear();
        this.render();
    }

    private chapterKeyForLocation(loc: ManualLocation): string | null {
        if (!this.repo) return null;
        try {
            const section = this.repo.getSection(loc.manualId, loc.sectionId);
            return section ? chapterKeyFromPath(section.pathEn) : null;
        } catch {
            return null;
        }
    }

    private postActiveLocation(): void {
        if (!this.view) return;
        const loc = this.currentLocation;
        void this.view.webview.postMessage({
            type: 'setActiveLocation',
            revision: this.pageRevision,
            manualId: loc?.manualId ?? null,
            sectionId: loc?.sectionId ?? null,
            chapterKey: loc ? this.chapterKeyForLocation(loc) : null,
        });
    }

    private postRecents(): void {
        void this.view?.webview.postMessage({ type: 'setRecents', revision: this.pageRevision, recents: this.serializeRecents() });
    }

    private postCurrentKeyword(): void {
        void this.view?.webview.postMessage({ type: 'setCurrentKeyword', revision: this.pageRevision, currentKeyword: this.serializeCurrentKeyword() });
    }

    private postSearchQuery(query: string): void {
        void this.view?.webview.postMessage({ type: 'setSearchQuery', revision: this.pageRevision, query });
    }

    private searchScope(): ManualSearchScope {
        return this.repo?.getCapabilities().features.searchZh ? 'both' : 'en';
    }

    private volumeTitle(manualId: string, fallback?: string): string {
        if (!this.volumeTitleCache.has(manualId) && this.repo) {
            try {
                const documents = this.repo.listDocuments();
                this.volumeLabels = compactVolumeLabels(documents);
                for (const doc of documents) {
                    this.volumeTitleCache.set(doc.manualId, formatShortVolumeTitle(doc.title));
                }
            } catch { /* fallback below */ }
        }
        return this.volumeTitleCache.get(manualId)
            || (fallback ? formatShortVolumeTitle(fallback) : i18n.get('manualSidebarUnknownVolume'));
    }

    private volumeHasPdf(manualId: string): boolean {
        if (!this.options.openPdf || !this.repo) return false;
        if (!this.volumeHasPdfCache.has(manualId)) {
            let available = false;
            try {
                available = typeof this.repo.resolveDocumentPdfPath === 'function'
                    && Boolean(this.repo.resolveDocumentPdfPath(manualId));
            } catch { available = false; }
            this.volumeHasPdfCache.set(manualId, available);
        }
        return this.volumeHasPdfCache.get(manualId) === true;
    }

    private chapterLabelFor(manualId: string, sectionId: string): string | undefined {
        if (!this.repo) return undefined;
        let labels = this.chapterLabelCache.get(manualId);
        if (!labels) {
            labels = new Map<string, string>();
            const locale = uiLocale();
            for (const group of buildChapterGroups(this.repo.listSections(manualId))) {
                const display = formatSectionDisplayTitle(group.label, group.labelZh, locale);
                for (const section of group.sections) labels.set(section.sectionId, display);
            }
            this.chapterLabelCache.set(manualId, labels);
        }
        return labels.get(sectionId);
    }

    private serializeRecents(): SerializedRecentItem[] {
        if (!this.repo || !this.recentLocations.length) return [];
        const locale = uiLocale();
        const items: SerializedRecentItem[] = [];
        for (const loc of this.recentLocations) {
            const section = this.repo.getSection(loc.manualId, loc.sectionId);
            if (!section) continue;
            items.push({
                manualId: section.manualId,
                sectionId: section.sectionId,
                title: formatSectionDisplayTitle(section.titleEn, section.titleZh, locale),
                volumeTitle: this.volumeTitle(section.manualId),
                volumeLabel: this.volumeLabels.get(section.manualId),
                pdfPage: section.pdfPage && section.pdfPage > 0 && this.volumeHasPdf(section.manualId) ? section.pdfPage : null,
            });
        }
        return items;
    }

    private serializeCurrentKeyword(): { keyword: string; volumeLabel?: string; volumeTitle: string; hasMatch: boolean; matchCount?: number } | null {
        const ctx = this.currentKeyword;
        if (!ctx?.keyword || !this.repo) return null;
        if (
            this.currentLocation
            && ctx.locations.length === 1
            && ctx.locations[0].manualId === this.currentLocation.manualId
            && ctx.locations[0].sectionId === this.currentLocation.sectionId
        ) return null;
        const first = ctx.locations[0];
        return {
            keyword: ctx.keyword,
            volumeTitle: first ? this.volumeTitle(first.manualId) : '',
            volumeLabel: first ? this.volumeLabels.get(first.manualId) : undefined,
            hasMatch: ctx.locations.length > 0,
            matchCount: ctx.locations.length,
        };
    }

    private onMessage(message: unknown): void {
        if (!message || typeof message !== 'object') return;
        const data = message as Record<string, unknown>;
        if (data.revision !== this.pageRevision) return;
        if (data.type === 'configurePack') { void vscode.commands.executeCommand('extension.configureManualsDir'); return; }
        if (data.type === 'retryLoad') { this.retryLoad?.(); return; }
        if (data.type === 'openCurrentKeyword') { this.handleOpenCurrentKeyword(); return; }
        if (data.type === 'search' && typeof data.query === 'string') {
            this.replySearch(data.query, typeof data.requestId === 'number' ? data.requestId : 0, data.mode === 'fulltext' ? 'fulltext' : 'keyword');
            return;
        }
        if (!['openLocation', 'copyKeyword', 'openPdf'].includes(String(data.type)) || typeof data.manualId !== 'string' || typeof data.sectionId !== 'string') return;
        const section = this.repo?.getSection(data.manualId, data.sectionId);
        if (!section) return;
        if (data.type === 'copyKeyword') {
            const keyword = extractCopyableKeyword(section.titleEn);
            if (!keyword) return;
            const revision = this.pageRevision;
            void Promise.resolve().then(() => vscode.env.clipboard.writeText(keyword)).then(
                () => this.copyStatus(revision, true, section.manualId, section.sectionId),
                () => this.copyStatus(revision, false, section.manualId, section.sectionId),
            );
            return;
        }
        if (data.type === 'openPdf') {
            if (section.pdfPage && section.pdfPage > 0) this.options.openPdf?.(section.manualId, section.pdfPage);
            return;
        }
        const anchorId = typeof data.anchorId === 'string' && section.anchors.includes(data.anchorId) ? data.anchorId : null;
        this.openLocation({ manualId: section.manualId, sectionId: section.sectionId, anchorId, title: section.titleEn, pdfPage: section.pdfPage || null });
    }

    private handleOpenCurrentKeyword(): void {
        const kw = this.currentKeyword?.keyword;
        if (!kw) return;
        if (this.currentKeyword && this.currentKeyword.locations.length > 0) {
            if (this.options.openCurrentKeyword) this.options.openCurrentKeyword(kw);
            else this.openLocation(this.currentKeyword.locations[0]);
        } else {
            this.postSearchQuery(kw);
        }
    }

    private replySearch(query: string, requestId: number, mode: ManualSearchMode = 'keyword'): void {
        if (!this.view) return;
        try {
            // ponytail: display at most 100 results; add paging only when users need broader browsing.
            const found = this.repo ? this.repo.search(query, this.searchScope(), 101, mode) : [];
            const results = found.slice(0, 100).map(result => this.serializeResult(result, query, mode));
            void this.view.webview.postMessage({
                type: 'searchResults', revision: this.pageRevision, requestId, query, mode, results, truncated: found.length > 100,
            });
        } catch {
            void this.view.webview.postMessage({
                type: 'searchResults', revision: this.pageRevision, requestId, query, mode, results: [], failed: true,
            });
        }
    }

    private copyStatus(revision: number, copied: boolean, manualId?: string, sectionId?: string): void {
        if (revision !== this.pageRevision) return;
        void this.view?.webview.postMessage({ type: 'copyStatus', revision, copied, manualId, sectionId });
    }

    private serializeResult(result: ManualSearchResult, query: string, mode: ManualSearchMode) {
        const manualId = result.location.manualId;
        const title = formatSectionDisplayTitle(result.titleEn, result.titleZh, uiLocale()) || result.location.sectionId;
        const keyword = extractCopyableKeyword(result.titleEn);
        const matched = result.matchedKeyword || result.location.matchedKeyword;
        const chapterTitle = mode === 'fulltext' ? this.chapterLabelFor(manualId, result.location.sectionId) : undefined;
        return {
            manualId,
            sectionId: result.location.sectionId,
            title,
            match: matched && !title.toLowerCase().includes(matched.toLowerCase())
                ? matched
                : undefined,
            preview: mode === 'fulltext' && result.matchKind === 'excerpt' ? buildCenteredExcerpt(result.preview || '', query, 140, [result.titleEn, result.titleZh || '']) : '',
            volumeTitle: this.volumeTitle(manualId, result.volumeTitle),
            volumeLabel: this.volumeLabels.get(manualId),
            chapterTitle: chapterTitle && chapterTitle.trim().toLowerCase() !== title.trim().toLowerCase() ? chapterTitle : undefined,
            keyword,
            pdfPage: result.location.pdfPage && result.location.pdfPage > 0 && this.volumeHasPdf(manualId) ? result.location.pdfPage : null,
            matchKind: result.matchKind,
            exact: result.matchKind === 'exact' && !!keyword && keywordSkeleton(keyword) === keywordSkeleton(query),
        };
    }

    private render(): void {
        if (!this.view) return;
        this.pageRevision += 1;
        const painted = this.html();
        this.view.title = i18n.get('manualSidebarTitle');
        this.view.description = undefined;
        this.view.webview.html = painted.html;
        this.tocLive = painted.tocLive;
        void Promise.resolve(vscode.commands.executeCommand?.('setContext', 'lsdynaManuals.ready', this.tocLive)).catch(() => {});
    }

    private html(): { html: string; tocLive: boolean } {
        if (!this.repo) {
            if (this.loadFailed) return this.loadError();
            const configure = this.usesDefaultEmptyMessage ? `<button type="button" class="configure-pack">${escapeHtml(i18n.get('configureFolder'))}</button>` : '';
            return { html: this.buildPage(`<p class="empty">${escapeHtml(this.emptyMessage)}</p>${configure}`, false, {}, ''), tocLive: false };
        }
        try {
            const documents = this.repo.listDocuments();
            const lazyChapters: Record<string, LazySectionItem[]> = {};
            const content = documents.map(document => this.renderDocument(document, lazyChapters)).join('');
            if (!content) return { html: this.buildPage(`<p class="empty">${escapeHtml(i18n.get('manualSidebarEmpty'))}</p>`, false, {}, ''), tocLive: false };
            const packIdentity = typeof this.repo.getManifestIdentity === 'function'
                ? this.repo.getManifestIdentity()
                : documents.map(doc => doc.manualId).join(',');
            return { html: this.buildPage(content, true, lazyChapters, packIdentity), tocLive: true };
        } catch {
            return this.loadError();
        }
    }

    private loadError(): { html: string; tocLive: boolean } {
        const retry = this.retryLoad ? `<button type="button" class="retry-load">${escapeHtml(i18n.get('manualSidebarRetry'))}</button>` : '';
        const configure = `<button type="button" class="configure-pack">${escapeHtml(i18n.get('configureFolder'))}</button>`;
        return { html: this.buildPage(`<p class="empty load-error" role="status">${escapeHtml(i18n.get('manualSidebarLoadFailed'))}</p>${retry}${configure}`, false, {}, ''), tocLive: false };
    }

    private renderDocument(document: ManualDocument, lazyChapters: Record<string, LazySectionItem[]>): string {
        const groups = buildChapterGroups(this.repo!.listSections(document.manualId));
        const volumeOpen = Boolean(this.currentLocation && this.currentLocation.manualId === document.manualId);
        const activeChapterKey = volumeOpen ? this.chapterKeyForLocation(this.currentLocation!) : null;
        const hasPdf = this.volumeHasPdf(document.manualId);
        const chaptersHtml = groups.map(group => this.renderChapter(document.manualId, group, activeChapterKey, hasPdf, lazyChapters)).join('');
        return `<details class="volume" data-manual-id="${escapeHtml(document.manualId)}"${volumeOpen ? ' open' : ''}>
<summary class="volume__summary" title="${escapeHtml(document.title)}"><span class="summary-text">${escapeHtml(formatShortVolumeTitle(document.title))}</span></summary>
<div class="volume__body">${chaptersHtml}</div>
</details>`;
    }

    private renderChapter(
        manualId: string,
        group: ChapterGroup<SectionRecord>,
        activeChapterKey: string | null,
        hasPdf: boolean,
        lazyChapters: Record<string, LazySectionItem[]>,
    ): string {
        if (group.sections.length === 1) return this.renderSection(group.sections[0], 0, false, true, hasPdf);
        const locale = uiLocale();
        const isOpen = activeChapterKey === group.key;
        const chapterTitle = formatSectionDisplayTitle(group.label, group.labelZh, locale);
        const baseLevel = Math.min(...group.sections.map(s => (typeof s.level === 'number' ? s.level : 2)));
        lazyChapters[`${encodeURIComponent(manualId)}/${encodeURIComponent(group.key)}`] = group.sections.map(section => ({
            id: section.sectionId,
            title: formatSectionDisplayTitle(section.titleEn, section.titleZh, locale),
            pdfPage: hasPdf && section.pdfPage && section.pdfPage > 0 ? section.pdfPage : null,
            indent: sectionIndentLevel(section, baseLevel),
            overview: group.overviewSectionId === section.sectionId || undefined,
        }));
        const sectionsHtml = isOpen
            ? group.sections.map(section => this.renderSection(section, sectionIndentLevel(section, baseLevel), group.overviewSectionId === section.sectionId, false, hasPdf)).join('')
            : '';
        return `<details class="chapter" data-manual-id="${escapeHtml(manualId)}" data-chapter-key="${escapeHtml(group.key)}"${isOpen ? ' open' : ''}>
<summary class="chapter__summary" title="${escapeHtml(`${chapterTitle} (${group.sections.length})`)}"><span class="summary-text">${escapeBreakableHtml(chapterTitle)}</span><span class="chapter__count" aria-hidden="true">${group.sections.length}</span></summary>
<nav class="chapter__sections" aria-label="${escapeHtml(chapterTitle)}"${isOpen ? '' : ' data-lazy="1"'}>${sectionsHtml}</nav>
</details>`;
    }

    private renderSection(section: SectionRecord, indent: number, isOverview: boolean, isSingleLeaf: boolean, hasPdf: boolean): string {
        const active = Boolean(this.currentLocation && this.currentLocation.manualId === section.manualId && this.currentLocation.sectionId === section.sectionId);
        const title = formatSectionDisplayTitle(section.titleEn, section.titleZh, uiLocale());
        const badge = isOverview ? `<span class="section__badge">${escapeHtml(i18n.get('manualSidebarOverview'))}</span>` : '';
        const pdfPage = hasPdf && section.pdfPage && section.pdfPage > 0 ? section.pdfPage : null;
        const pdfBtn = pdfPage
            ? `<span class="row-actions"><button type="button" class="row-action row-pdf" data-manual-id="${escapeHtml(section.manualId)}" data-section-id="${escapeHtml(section.sectionId)}" title="${escapeHtml(i18n.get('manualSidebarOpenPdf', pdfPage))}" aria-label="${escapeHtml(i18n.get('manualSidebarOpenPdf', pdfPage))}"><span class="sidebar-icon pdf-icon" aria-hidden="true"></span></button></span>`
            : '';
        const indentAttr = indent > 0 ? ` data-indent="${indent}"` : '';
        return `<div class="section-row${active ? ' active' : ''}${isSingleLeaf ? ' section-row--single' : ''}" data-manual-id="${escapeHtml(section.manualId)}" data-section-id="${escapeHtml(section.sectionId)}"><button type="button" class="section${active ? ' active' : ''}${isSingleLeaf ? ' section--single' : ''}"${indentAttr} data-manual-id="${escapeHtml(section.manualId)}" data-section-id="${escapeHtml(section.sectionId)}" title="${escapeHtml(title)}"${active ? ' aria-current="true"' : ''}><span class="section__text">${escapeBreakableHtml(title)}</span>${badge}</button>${pdfBtn}</div>`;
    }

    private buildPage(content: string, enableSearch: boolean, lazyChapters: Record<string, LazySectionItem[]>, packIdentity: string): string {
        return renderManualSidebarPage({
            locale: uiLocale(),
            nonce: crypto.randomBytes(16).toString('base64'),
            cspSource: this.view!.webview.cspSource,
            pageRevision: this.pageRevision,
            packIdentity,
            enableSearch,
            content,
            shortcutHint: `↑↓ ${i18n.get('manualSidebarNavigate')} · Enter ${i18n.get('manualSidebarOpen')} · Esc ${i18n.get('manualSidebarClear')}`,
            labels: Object.fromEntries(SIDEBAR_LABEL_KEYS.map(([key, localeKey]) => [key, i18n.get(localeKey)])),
            lazyChapters,
            initialRecents: enableSearch ? this.serializeRecents() : [],
            initialCurrentKeyword: enableSearch ? this.serializeCurrentKeyword() : null,
            iconUri: name => escapeHtml(String(this.view!.webview.asWebviewUri(
                vscode.Uri.file(path.resolve(__dirname, '../webview/manual-reader/icons', `${name}.svg`))))),
            text: {
                searchLabel: i18n.get('manualReaderSearch'),
                searchPlaceholder: i18n.get('manualSidebarSearchModeKeywordTitle'),
                searchClear: i18n.get('manualSidebarSearchClear'),
                searchToggle: i18n.get('manualSidebarSearchToggleKeyword'),
                searchModeLabel: i18n.get('manualSidebarSearchModeFulltext'),
                searchRetry: i18n.get('manualSidebarSearchRetry'),
                searchExpandExcerpts: i18n.get('manualSidebarSearchExpandExcerpts'),
            },
        });
    }
}
