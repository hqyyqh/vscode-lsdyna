const path = require('path');
const vscode = require('vscode');
const { normalizeKeyword } = require('../../core/keywordDisplayIdentity');
const { resolveKeywordCategory } = require('../../core/keywordCategory');
const i18n = require('../../core/i18n');

type KeywordIndexLayout = 'order' | 'alphabetical' | 'category';

type KeywordUsage = {
    filePath: string;
    lineIndex: number;
    endLine?: number;
    displayName?: string;
    keyword?: string;
    category?: string;
    dataLineCount?: number;
    fileOrder?: number;
};

type KeywordOccurrence = {
    key: string;
    keyword: string;
    rawKeyword: string;
    canonicalKeyword: string;
    filePath: string;
    fileKey: string;
    fileOrder: number;
    occurrenceOrder: number;
    startLine: number;
    endLine: number;
    startOffset?: number;
    endOffset?: number;
    dataLineCount: number;
    displayIdentity?: any;
    category: string;
    categoryAliases: string[];
    categoryConfidence: string;
};

const KEYWORD_FOLDING_THRESHOLD = 100;
const FILE_FOLDING_THRESHOLD = 50;
const OCCURRENCE_PAGE_SIZE = 200;

function normalizeFileKey(filePath) {
    const resolved = path.resolve(String(filePath || ''));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function documentIndexKey(document) {
    const rendered = document?.uri?.toString?.();
    if (rendered && rendered !== '[object Object]') return rendered;
    return normalizeFileKey(document?.uri?.fsPath || '');
}

function makeOccurrenceKey(filePath, startLine, keyword) {
    return `${normalizeFileKey(filePath)}\0${Math.max(0, Number(startLine) || 0)}\0${normalizeKeyword(keyword)}`;
}

function makeTreeId(...parts) {
    return `lsdyna-keyword-index:${parts.map(part => encodeURIComponent(String(part ?? ''))).join(':')}`;
}

function markdownCode(value) {
    return String(value == null ? '' : value).replace(/`/g, '\\`');
}

function shorten(value, maxLength = 72) {
    const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    if (text.length <= maxLength) return text;
    return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function layoutLabel(layout: KeywordIndexLayout) {
    if (layout === 'order') return i18n.get('keywordIndexLayoutOrder');
    if (layout === 'category') return i18n.get('keywordIndexLayoutCategory');
    return i18n.get('keywordIndexLayoutAlphabetical');
}

function scopeLabel(mode) {
    return mode === 'recursive'
        ? i18n.get('keywordIndexScopeProject')
        : i18n.get('keywordIndexScopeCurrentFile');
}

function identityText(identity) {
    if (!identity) return '';
    if (identity.title) return shorten(identity.title);
    if (identity.identity) return `${identity.identity.field} ${shorten(identity.identity.value, 48)}`;
    if (Array.isArray(identity.signature) && identity.signature.length > 0) {
        return identity.signature.map(item => `${item.field} ${shorten(item.value, 32)}`).join(' ↔ ');
    }
    return '';
}

type LocationHints = { directory?: string; target?: string; project?: boolean };

function occurrencePresentation(occurrence: KeywordOccurrence, layout: KeywordIndexLayout, hints: LocationHints) {
    const identity = occurrence.displayIdentity;
    const fileName = path.basename(occurrence.filePath);
    const line = occurrence.startLine + 1;
    const semantic = identity?.path
        ? shorten(path.win32.basename(identity.path) || identity.path)
        : identityText(identity);
    const auxiliary: string[] = [];
    let label = semantic;
    if (layout === 'order') {
        label = semantic ? `*${occurrence.keyword} — ${semantic}` : `*${occurrence.keyword}`;
    } else if (!semantic && identity?.collection) {
        label = `${occurrence.keyword} ${i18n.get('keywordIndexBlock')}`;
    }
    if (identity?.title && identity?.identity) {
        auxiliary.push(`${identity.identity.field} ${shorten(identity.identity.value, 36)}`);
    }
    if (identity?.collection?.count > 0) {
        auxiliary.push(i18n.get('keywordIndexDataLines', identity.collection.count));
    }
    // Source order already groups project occurrences under their file.
    auxiliary.push(!hints.project || !label || layout === 'order'
        ? i18n.get('keywordIndexLineShort', line) : `${fileName}:${line}`);
    if (hints.target) auxiliary.push(hints.target);
    if (hints.directory && layout !== 'order') auxiliary.push(hints.directory);
    return { label: label || fileName, description: auxiliary.join(' · ') };
}

function occurrenceTooltip(occurrence: KeywordOccurrence, rootDir: string) {
    const tooltip = new vscode.MarkdownString();
    const relativePath = path.relative(rootDir || path.dirname(occurrence.filePath), occurrence.filePath) || path.basename(occurrence.filePath);
    tooltip.appendMarkdown(`### *${occurrence.keyword}\n\n`);
    if (occurrence.displayIdentity?.title) {
        tooltip.appendMarkdown(`- **${i18n.get('keywordIndexName')}**: ${markdownCode(occurrence.displayIdentity.title)}\n`);
    }
    if (occurrence.displayIdentity?.identity) {
        const identity = occurrence.displayIdentity.identity;
        tooltip.appendMarkdown(`- **${markdownCode(identity.field)}**: \`${markdownCode(identity.value)}\`\n`);
    }
    if (Array.isArray(occurrence.displayIdentity?.signature)) {
        for (const item of occurrence.displayIdentity.signature) {
            tooltip.appendMarkdown(`- **${markdownCode(item.field)}**: \`${markdownCode(item.value)}\`\n`);
        }
    }
    if (occurrence.displayIdentity?.collection) {
        tooltip.appendMarkdown(`- **${i18n.get('keywordIndexDataLineLabel')}**: ${occurrence.displayIdentity.collection.count}\n`);
    }
    tooltip.appendMarkdown(`- **${i18n.get('keywordIndexCategory')}**: ${occurrence.category}\n`);
    if (occurrence.categoryAliases.length > 0) {
        tooltip.appendMarkdown(`- **${i18n.get('keywordIndexCategoryAliases')}**: ${occurrence.categoryAliases.join(', ')}\n`);
    }
    tooltip.appendMarkdown(`- **${i18n.get('file')}**: \`${markdownCode(relativePath)}\`\n`);
    tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${markdownCode(occurrence.filePath)}\`\n`);
    tooltip.appendMarkdown(`- **${i18n.get('line')}**: ${occurrence.startLine + 1}`);
    if (occurrence.endLine > occurrence.startLine) {
        tooltip.appendMarkdown(`–${occurrence.endLine + 1}`);
    }
    tooltip.appendMarkdown('\n');
    return tooltip;
}

function makeOccurrence(block, filePath, fileOrder, occurrenceOrder): KeywordOccurrence {
    const rawKeyword = String(block?.rawKeyword || block?.keyword || '').trim();
    const keyword = normalizeKeyword(rawKeyword);
    const startLine = Math.max(0, Number(block?.startLine ?? block?.lineIndex ?? block?.line) || 0);
    const endLine = Math.max(startLine, Number(block?.endLine ?? startLine) || startLine);
    const category = resolveKeywordCategory(keyword);
    const identity = block?.displayIdentity;
    return {
        key: makeOccurrenceKey(filePath, startLine, keyword),
        keyword,
        rawKeyword,
        canonicalKeyword: identity?.canonicalKeyword || keyword,
        filePath,
        fileKey: normalizeFileKey(filePath),
        fileOrder,
        occurrenceOrder,
        startLine,
        endLine,
        ...(Number.isFinite(block?.startOffset) ? { startOffset: Number(block.startOffset) } : {}),
        ...(Number.isFinite(block?.endOffset) ? { endOffset: Number(block.endOffset) } : {}),
        dataLineCount: Math.max(0, Number(block?.dataLineCount ?? identity?.dataLineCount) || 0),
        displayIdentity: identity,
        category: category.primaryCategory,
        categoryAliases: category.aliases || [],
        categoryConfidence: category.confidence,
    };
}

function occurrencesFromKeywordMap(keywordMap, fileOrderByKey = new Map()): KeywordOccurrence[] {
    const occurrences: KeywordOccurrence[] = [];
    let occurrenceOrder = 0;
    for (const [keyword, usages] of keywordMap || []) {
        for (const usage of usages || []) {
            const filePath = usage.filePath;
            const fileKey = normalizeFileKey(filePath);
            occurrences.push(makeOccurrence({
                keyword,
                startLine: usage.lineIndex,
                endLine: usage.endLine ?? usage.lineIndex,
                displayIdentity: usage.displayIdentity,
            }, filePath, fileOrderByKey.get(fileKey) ?? fileOrderByKey.size, occurrenceOrder++));
        }
    }
    return occurrences;
}

function snapshotFileIndexes(snapshot) {
    if (snapshot?.fileIndexes instanceof Map) return snapshot.fileIndexes;
    if (Array.isArray(snapshot?.fileIndexes)) return new Map(snapshot.fileIndexes);
    return null;
}

function occurrencesFromSnapshot(snapshot): KeywordOccurrence[] {
    const indexes = snapshotFileIndexes(snapshot);
    const files = Array.isArray(snapshot?.files) ? snapshot.files.slice() : indexes ? [...indexes.keys()] : [];
    const fileOrderByKey = new Map(files.map((filePath, index) => [normalizeFileKey(filePath), index]));
    if (!indexes) return occurrencesFromKeywordMap(snapshot?.keywordMap || new Map(), fileOrderByKey);

    const occurrences: KeywordOccurrence[] = [];
    let occurrenceOrder = 0;
    for (const [filePath, fileIndex] of indexes.entries()) {
        const blocks = Array.isArray(fileIndex?.keywordBlocks) ? fileIndex.keywordBlocks : [];
        const fileOrder = fileOrderByKey.get(normalizeFileKey(filePath)) ?? fileOrderByKey.size;
        for (const block of blocks) {
            occurrences.push(makeOccurrence(block, filePath, fileOrder, occurrenceOrder++));
        }
    }
    return occurrences;
}

class IndexTreeItem extends vscode.TreeItem {
    kind: string;
    parent: any;
    _children: any[] | null;
    _childFactory: (() => any[]) | null;

    constructor(label, collapsibleState, kind, parent = null) {
        super(label, collapsibleState);
        this.kind = kind;
        this.parent = parent;
        this._children = [];
        this._childFactory = null;
    }

    get children() {
        return this.getIndexChildren();
    }

    set children(value) {
        this._children = Array.isArray(value) ? value : [];
        this._childFactory = null;
    }

    setChildFactory(factory) {
        this._children = null;
        this._childFactory = factory;
    }

    getIndexChildren() {
        if (this._children === null) {
            this._children = typeof this._childFactory === 'function' ? this._childFactory() : [];
        }
        return this._children;
    }
}

class KeywordUsageItem extends IndexTreeItem {
    occurrence: KeywordOccurrence;
    resourceUri: any;
    command: any;

    constructor(filePathOrOccurrence, lineIndexOrRootDir, rootDirOrLayout?, layoutOrParent?, hints: LocationHints = {}) {
        const legacy = typeof filePathOrOccurrence === 'string';
        const occurrence: KeywordOccurrence = legacy
            ? makeOccurrence({ keyword: '', startLine: lineIndexOrRootDir, endLine: lineIndexOrRootDir }, filePathOrOccurrence, 0, 0)
            : filePathOrOccurrence;
        const rootDir = legacy ? String(rootDirOrLayout || '') : String(lineIndexOrRootDir || '');
        const layout: KeywordIndexLayout = legacy ? 'alphabetical' : (rootDirOrLayout || 'alphabetical');
        const parent = legacy ? null : (layoutOrParent || null);
        const presentation = legacy
            ? { label: path.basename(occurrence.filePath), description: [i18n.get('linePrefix', occurrence.startLine + 1), hints.directory].filter(Boolean).join(' · ') }
            : occurrencePresentation(occurrence, layout, hints);
        super(presentation.label, vscode.TreeItemCollapsibleState.None, 'occurrence', parent);
        this.occurrence = occurrence;
        this.resourceUri = vscode.Uri.file(occurrence.filePath);
        this.description = presentation.description;
        this.contextValue = 'file';
        if (parent?.kind !== 'keyword') this.iconPath = new vscode.ThemeIcon('symbol-keyword');
        this.id = makeTreeId('occurrence', occurrence.key);
        this.tooltip = occurrenceTooltip(occurrence, rootDir);
        this.command = {
            command: 'extension.goToKeywordUsage',
            title: i18n.get('goToKeyword'),
            arguments: [occurrence.filePath, occurrence.startLine],
        };
    }
}

class AggregatedKeywordUsageItem extends IndexTreeItem {
    resourceUri: any;
    command: any;

    constructor(filePath, count, firstLineIndex, rootDir, directory?: string) {
        super(path.basename(filePath), vscode.TreeItemCollapsibleState.None, 'legacy-aggregate');
        this.resourceUri = vscode.Uri.file(filePath);
        this.description = count === 1 ? i18n.get('usageSingular') : i18n.get('usagesPlural', count);
        if (directory) this.description += ' · ' + directory;
        this.contextValue = 'keywordAggregate';
        const rel = path.relative(rootDir, filePath);
        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`### ${i18n.get('aggregatedUsages')}\n\n`);
        tooltip.appendMarkdown(`- **${i18n.get('file')}**: \`${markdownCode(rel)}\`\n`);
        tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${markdownCode(filePath)}\`\n`);
        tooltip.appendMarkdown(`- **${i18n.get('totalUsages')}**: ${count}\n`);
        tooltip.appendMarkdown(`- **${i18n.get('firstOccurrence')}**: ${i18n.get('lineLabel', firstLineIndex + 1)}\n`);
        this.tooltip = tooltip;
        this.command = {
            command: 'extension.goToKeywordUsage',
            title: i18n.get('goToKeyword'),
            arguments: [filePath, firstLineIndex],
        };
    }
}

class OccurrenceGroupItem extends IndexTreeItem {
    provider: any;
    occurrences: KeywordOccurrence[];
    rootDir: string;
    layout: KeywordIndexLayout;
    allowPaging: boolean;
    _pages: OccurrencePageItem[] | null;
    _leafCache: Map<number, KeywordUsageItem>;

    constructor(label, kind, provider, occurrences, rootDir, layout, parent = null, allowPaging = true) {
        super(label, vscode.TreeItemCollapsibleState.Collapsed, kind, parent);
        this.provider = provider;
        this.occurrences = occurrences;
        this.rootDir = rootDir;
        this.layout = layout;
        this.allowPaging = allowPaging;
        this._pages = null;
        this._leafCache = new Map();
        this.setChildFactory(() => this.buildChildren());
    }

    buildChildren() {
        if (this.allowPaging && this.occurrences.length > OCCURRENCE_PAGE_SIZE) {
            if (!this._pages) {
                this._pages = [];
                for (let start = 0; start < this.occurrences.length; start += OCCURRENCE_PAGE_SIZE) {
                    const slice = this.occurrences.slice(start, start + OCCURRENCE_PAGE_SIZE);
                    const end = start + slice.length;
                    const page = new OccurrencePageItem(
                        `${start + 1}–${end}`,
                        this.provider,
                        slice,
                        this.rootDir,
                        this.layout,
                        this,
                        start,
                    );
                    this._pages.push(page);
                }
            }
            return this._pages;
        }
        return this.occurrences.map((_occurrence, index) => this.materializeOccurrence(index));
    }

    materializeOccurrence(index) {
        if (this.allowPaging && this.occurrences.length > OCCURRENCE_PAGE_SIZE) {
            this.getIndexChildren();
            const pageIndex = Math.floor(index / OCCURRENCE_PAGE_SIZE);
            const localIndex = index % OCCURRENCE_PAGE_SIZE;
            return this._pages?.[pageIndex]?.materializeOccurrence(localIndex) || null;
        }
        if (!this._leafCache.has(index)) {
            const occurrence = this.occurrences[index];
            if (!occurrence) return null;
            this._leafCache.set(index, new KeywordUsageItem(occurrence, this.rootDir, this.layout, this, {
                project: !!this.provider.fileHints,
                directory: this.provider.fileHints?.get(occurrence.filePath),
                target: this.provider.targetHints?.get(occurrence.displayIdentity?.path),
            }));
        }
        return this._leafCache.get(index);
    }
}

class OccurrencePageItem extends OccurrenceGroupItem {
    startIndex: number;

    constructor(label, provider, occurrences, rootDir, layout, parent, startIndex) {
        super(label, 'page', provider, occurrences, rootDir, layout, parent, false);
        this.startIndex = startIndex;
        this.description = i18n.get('keywordIndexEntries', occurrences.length);
        this.iconPath = new vscode.ThemeIcon('list-ordered');
        this.id = makeTreeId(parent?.id || parent?.label || 'root', 'page', startIndex);
    }
}

class KeywordItem extends OccurrenceGroupItem {
    keyword: string;
    usages: KeywordUsage[];

    constructor(keyword, options: any = {}) {
        const occurrences = options.occurrences || [];
        super(
            keyword,
            'keyword',
            options.provider || null,
            occurrences,
            options.rootDir || '',
            options.layout || 'alphabetical',
            options.parent || null,
            true,
        );
        this.keyword = keyword;
        this.usages = occurrences.map(occurrence => ({
            filePath: occurrence.filePath,
            lineIndex: occurrence.startLine,
            endLine: occurrence.endLine,
            displayName: identityText(occurrence.displayIdentity),
            keyword: occurrence.keyword,
            category: occurrence.category,
        }));
        this.description = occurrences.length === 1
            ? i18n.get('usageSingular')
            : i18n.get('usagesPlural', occurrences.length);
        this.iconPath = new vscode.ThemeIcon('symbol-keyword');
        this.id = makeTreeId(options.layout || 'alphabetical', 'keyword', options.parent?.label || '', keyword);
        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`### ${i18n.get('keywordLabel')}: **${keyword}**\n\n`);
        tooltip.appendMarkdown(`- **${i18n.get('totalUsages')}**: ${occurrences.length}\n`);
        this.tooltip = tooltip;
    }
}

class CategoryItem extends IndexTreeItem {
    category: string;

    constructor(category, keywordGroups, provider, rootDir) {
        super(category, vscode.TreeItemCollapsibleState.Collapsed, 'category');
        this.category = category;
        const occurrenceCount = keywordGroups.reduce((sum, group) => sum + group.occurrences.length, 0);
        this.description = i18n.get('keywordIndexCategoryCounts', keywordGroups.length, occurrenceCount);
        this.tooltip = `${category} · ${i18n.get('keywordIndexCategorySummary', keywordGroups.length, occurrenceCount)}`;
        this.accessibilityInformation = { label: this.tooltip };
        this.iconPath = new vscode.ThemeIcon('symbol-namespace');
        this.id = makeTreeId('category', category);
        this.children = keywordGroups.map(group => new KeywordItem(group.keyword, {
            provider,
            occurrences: group.occurrences,
            rootDir,
            layout: 'category',
            parent: this,
        }));
    }
}

class FileGroupItem extends OccurrenceGroupItem {
    filePath: string;
    resourceUri: any;

    constructor(filePath, occurrences, provider, rootDir) {
        const directory = provider.fileHints?.get(filePath);
        super(path.basename(filePath), 'file-group', provider, occurrences, rootDir, 'order', null, true);
        this.filePath = filePath;
        this.resourceUri = vscode.Uri.file(filePath);
        this.description = [directory, i18n.get('keywordIndexEntries', occurrences.length)].filter(Boolean).join(' · ');
        this.tooltip = filePath;
        this.iconPath = new vscode.ThemeIcon('file-code');
        this.id = makeTreeId('order', 'file', normalizeFileKey(filePath));
    }
}

export {
    KeywordIndexLayout,
    KeywordOccurrence,
    KEYWORD_FOLDING_THRESHOLD,
    FILE_FOLDING_THRESHOLD,
    OCCURRENCE_PAGE_SIZE,
    normalizeFileKey,
    documentIndexKey,
    makeTreeId,
    scopeLabel,
    identityText,
    occurrenceTooltip,
    makeOccurrence,
    snapshotFileIndexes,
    occurrencesFromSnapshot,
    KeywordUsageItem,
    AggregatedKeywordUsageItem,
    OccurrencePageItem,
    KeywordItem,
    CategoryItem,
    FileGroupItem,
};
