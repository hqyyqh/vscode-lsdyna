'use strict';

/**
 * @fileoverview VS Code TreeDataProvider for scanning and visualizing the project Include Tree.
 * @module client/providers/includeTreeProvider
 * 
 * This module builds the hierarchy of include files (*INCLUDE) to display in the side bar.
 * It reads from active project snapshots, formats file sizes, tracks circular inclusion paths
 * and missing file warnings, and adds file decoration tooltip overlays.
 * 
 * Role in System: Client-side VS Code Tree View UI provider.
 */

import { conflictAt, matchHover } from '../services/includeConflicts';
import { directoryHints } from '../../shared/displayPathLabels';
import { isLsdynaUri } from '../services/deckFiles';
import { includeFileIcon } from '../services/iconStyle';
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const warningIcon = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
const includeScanner = require('../../core/parser/includeScanner');
const i18n = require('../../core/i18n');
const {
    localDeclaredSearchPaths,
    mergeEffectiveSearchPaths,
    inheritedPathsForChild,
} = require('../../core/project/includeSearchPathResolve');

type IncludeTreeProviderOptions = {
    workspaceState?: any;
    loadProjectStructure?: (rootFile: string, options?: any, onProgress?: any, token?: any) => Promise<any>;
    resolveActiveUri?: () => any;
    onSelectProject?: (rootFile: string) => void;
    searchFileFromPaths?: (fileName: string, searchPaths: string[]) => string;
    loadProjectSnapshot?: (rootFile: string, options?: object, onProgress?: (snapshot: any) => void, cancellationToken?: any) => Promise<any>;
    invalidateProjectSnapshot?: (rootFile: string) => Promise<void>;
};

/**
 * Formats a size in bytes into a human-readable size string (e.g. "1.2 MB").
 * 
 * @param {number} bytes - Byte count.
 * @returns {string} Formatted size string.
 */
function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < sizes.length - 1) {
        val /= 1024;
        i++;
    }
    return `${val.toFixed(1)} ${sizes[i]}`;
}

/**
 * Formats a size in bytes into a short size suffix representation (e.g. "1.2M" as "1M" or similar short strings).
 * Used inside small badges.
 * 
 * @param {number} bytes - Byte count.
 * @returns {string} Formatted short string.
 */
function formatShortBytes(bytes) {
    if (bytes <= 0) return '0';
    if (bytes < 1024) {
        return '1k';
    }
    const kb = bytes / 1024;
    if (kb < 10) {
        return `${Math.round(kb)}k`;
    }
    if (kb < 1024) {
        return 'K';
    }
    const mb = kb / 1024;
    if (mb < 10) {
        return `${Math.round(mb)}M`;
    }
    if (mb < 1024) {
        return 'M';
    }
    const gb = mb / 1024;
    if (gb < 10) {
        return `${Math.round(gb)}G`;
    }
    return 'G';
}

/**
 * Formats a size in bytes into a detailed description string using standard units.
 * 
 * @param {number} bytes - Byte count.
 * @returns {string} Visual description string (e.g. "12.3 MB").
 */
function formatVividBytes(bytes) {
    if (bytes === 0) return '0 B';
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < sizes.length - 1) {
        val /= 1024;
        i++;
    }
    return `${val.toFixed(1)} ${sizes[i]}`;
}

/**
 * Modifies a TreeItem description, applying file size visualization badges or status text.
 * 
 * @param {IncludeItem} item - Target tree node.
 * @param {string} relDir - Relative folder directory to record.
 */
function applyVividDescription(item, relDir, showSize = true) {
    let statusText = '';
    const desc = item.description;
    if (desc === 'not found' || desc === i18n.get('notFound')) {
        statusText = i18n.get('notFound');
    } else if (desc === 'missing' || desc === i18n.get('missing')) {
        statusText = i18n.get('missing');
    } else if (desc === 'circular' || desc === i18n.get('circular')) {
        statusText = i18n.get('circular');
    } else if (desc === 'scan failed' || desc === i18n.get('scanFailed')) {
        statusText = i18n.get('scanFailed');
    } else if (item.scanFailed) {
        statusText = i18n.get('scanFailed');
    } else if (item.fileSizeVal !== undefined && showSize) {
        statusText = '· ' + formatVividBytes(item.fileSizeVal);
    } else if (showSize && !item.hasProjectMetadata) {
        statusText = i18n.get('includeSizeUnknown');
    }

    item.relDir = relDir || '';
    item.description = statusText;
}

function withDirectory(description: string, folder: string) {
    return description?.startsWith('· ') ? folder + ' ' + description
        : [description, folder].filter(Boolean).join(' · ');
}

function matchForItem(element) {
    const match = conflictAt(element?.matchLocation);
    return match && element?.filePath && normalizePathKey(match.filePath) === normalizePathKey(element.filePath)
        ? match : undefined;
}

/**
 * Normalizes file paths for map lookups. Handles Windows casing.
 * 
 * @param {string} filePath - Input path.
 * @returns {string} Normalized path.
 */
function normalizePathKey(filePath) {
    if (!filePath) return '';
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

class IncludeItem extends vscode.TreeItem {
    constructor(filePath: string, exists: boolean, metadata?: { size?: number }) {
        super(path.basename(filePath), vscode.TreeItemCollapsibleState.Collapsed);
        /**
         * Absolute path to the file.
         * @type {string}
         */
        this.filePath = filePath;
        /**
         * Child include nodes.
         * @type {IncludeItem[]}
         */
        this.children = [];
        /**
         * Parent include node (for TreeView.reveal).
         * @type {IncludeItem|null}
         */
        this.parent = null;
        this.resourceUri = vscode.Uri.file(filePath);
        // Progressive scans reuse nodes via Object.assign. Clear a previous scan icon on completion.
        this.iconPath = undefined;
        /**
         * Formatted file size string.
         * @type {string}
         */
        this.fileSizeStr = '';
        /**
         * Size in bytes.
         * @type {number|undefined}
         */
        this.fileSizeVal = undefined;
        this.hasProjectMetadata = !!metadata;

        if (metadata && Number.isFinite(metadata.size)) {
            this.fileSizeVal = metadata.size;
            this.fileSizeStr = formatBytes(metadata.size);
        } else if (!metadata && exists) {
            try {
                const stats = fs.statSync(filePath);
                this.fileSizeStr = formatBytes(stats.size);
                this.fileSizeVal = stats.size;
            } catch (error) {
                if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
                exists = false;
            }
        }

        if (!exists) {
            this.description = 'not found';
            this.contextValue = 'file-missing';
            this.iconPath = warningIcon;
        } else {
            this.contextValue = 'file';
        }

        if (exists) {
            this.command = { command: 'extension.openLsdynaLocation', title: i18n.get('openFile'), arguments: [vscode.Uri.file(filePath)] };
        }
        applyVividDescription(this, '', true);
    }
}

/**
 * Whether an include tree item represents a missing/unresolved file.
 *
 * @param {IncludeItem} item
 * @returns {boolean}
 */
function isMissingIncludeItem(item) {
    if (!item) return false;
    if (item.contextValue === 'file-missing') return true;
    const desc = item.description;
    return desc === 'not found'
        || desc === 'missing'
        || desc === i18n.get('notFound')
        || desc === i18n.get('missing');
}

/**
 * Attaches parent pointers so TreeView.reveal can walk up the include hierarchy.
 *
 * @param {IncludeItem} item
 * @param {IncludeItem|null} parent
 */
function attachParentLinks(item, parent) {
    if (!item) return;
    item.parent = parent || null;
    for (const child of item.children || []) {
        attachParentLinks(child, item);
    }
}

/**
 * Resolves the URI of the currently active editor or tab.
 * 
 * @returns {import('vscode').Uri|null} Active file URI.
 */
function getActiveUri() {
    const editor = vscode.window.activeTextEditor;
    if (editor) return editor.document.uri;
    const activeTab = vscode.window.tabGroups?.activeTabGroup?.activeTab;
    if (activeTab && activeTab.input) {
        const input = activeTab.input;
        if (input.uri) return input.uri;
        if (input.resource) return input.resource;
        if (input.modified) return input.modified;
        if (input.original) return input.original;
    }
    return null;
}

/**
 * VS Code TreeDataProvider implementation for LS-DYNA Include Tree side bar.
 * @implements {vscode.TreeDataProvider<IncludeItem>}
 */
class LsdynaIncludeTreeProvider {
    private fileIcon?: ReturnType<typeof includeFileIcon>;
    resolveActiveUri: () => any;
    onSelectProject?: (rootFile: string) => void;
    showSize = true;
    sortMode = 'tree';
    private workspaceState: any;
    loadProjectStructure?: (rootFile: string, options?: any, onProgress?: any, token?: any) => Promise<any>;
    searchFileFromPaths?: (fileName: string, searchPaths: string[]) => string;
    loadProjectSnapshot?: (rootFile: string, options?: object, onProgress?: (snapshot: any) => void, cancellationToken?: any) => Promise<any>;
    invalidateProjectSnapshot?: (rootFile: string) => Promise<void>;
    _onDidChangeTreeData: any;
    onDidChangeTreeData: any;
    root: IncludeItem | null;
    resolvedPaths: Map<string, string>;
    missingPaths: Set<string>;
    _flatItemsByPath?: Map<string, any>;

    /**
     * Creates an instance of LsdynaIncludeTreeProvider.
     * 
     * @param {Object} [options={}] - Dependencies.
     * @param {function(string, string[]): string} [options.searchFileFromPaths] - Absolute path resolver helper.
     * @param {function(string): Promise<import('../../core/project/projectIndexer').ProjectIndexResult>} [options.loadProjectSnapshot] - Snapshot loader.
     * @param {function(string): Promise<void>} [options.invalidateProjectSnapshot] - Invalidate cache.
     */
    constructor({ workspaceState, searchFileFromPaths, loadProjectSnapshot, loadProjectStructure, invalidateProjectSnapshot, resolveActiveUri = getActiveUri, onSelectProject }: IncludeTreeProviderOptions = {}) {
        this.workspaceState = workspaceState;
        const stored = workspaceState?.get('lsdyna.includeTree.sortMode');
        this.sortMode = ['tree', 'flat-size', 'flat-name'].includes(stored) ? stored : 'tree';
        void vscode.commands.executeCommand('setContext', 'lsdyna.includeSortMode', this.sortMode);
        void vscode.commands.executeCommand('setContext', 'lsdyna.includeShowSize', this.showSize);
        this.resolveActiveUri = resolveActiveUri;
        this.onSelectProject = onSelectProject;
        this.searchFileFromPaths = searchFileFromPaths;
        this.loadProjectSnapshot = loadProjectSnapshot;
        this.loadProjectStructure = loadProjectStructure;
        this.invalidateProjectSnapshot = invalidateProjectSnapshot;
        this._onDidChangeTreeData = new vscode.EventEmitter();
        this.onDidChangeTreeData = this._onDidChangeTreeData.event;
        /**
         * Root include tree item.
         * @type {IncludeItem|null}
         */
        this.root = null;
        /**
         * Map matching resolved file paths to their short sizes.
         * @type {Map<string, string>}
         */
        this.resolvedPaths = new Map();
        /**
         * Set tracking missing dependency paths.
         * @type {Set<string>}
         */
        this.missingPaths = new Set();
    }

    private treeView: any;

    attachTreeView(treeView) {
        this.treeView = treeView;
        this.updateTreeDescription();
    }

    private updateTreeDescription() {
        if (!this.treeView) return;
        const status = this.scanPhase === 'structure' || this.scanPhase === 'references'
            ? this.progressMessage || i18n.get('sidebarScanning')
            : this.scanPhase === 'stopped' ? i18n.get('projectScanStopped')
            : this.scanPhase === 'incomplete' ? i18n.get('sidebarIncomplete')
            : !this.root ? ''
            : !this.root.children?.length ? i18n.get('sidebarNoIncludes') : '';
        this.treeView.message = status; // ponytail: YAGNI, viewsWelcome handles empty state and root node shows main file name
    }

    setShowSize(show: boolean) {
        if (this.sortMode === 'flat-size' || this.showSize === show) return;
        this.showSize = show;
        this.updateAllDescriptions();
        this.refresh();
        vscode.commands.executeCommand('setContext', 'lsdyna.includeShowSize', this.showSize);
    }

    setSortMode(mode) {
        if (mode === this.sortMode || !['tree', 'flat-size', 'flat-name'].includes(mode)) return;
        this.sortMode = mode;
        void this.workspaceState?.update('lsdyna.includeTree.sortMode', mode);
        if (mode === 'flat-size' && !this.showSize) {
            this.showSize = true;
            void vscode.commands.executeCommand('setContext', 'lsdyna.includeShowSize', true);
        }
        this.updateAllDescriptions();
        this.refresh();
        vscode.commands.executeCommand('setContext', 'lsdyna.includeSortMode', mode);
    }

    updateAllDescriptions() {
        if (!this.root) return;
        const walk = (node) => {
            if (!node.pending && !['waiting', 'scanning'].includes(node.scanState)) {
                applyVividDescription(node, node.relDir, this.showSize);
            }
            if (node.children) node.children.forEach(walk);
        };
        walk(this.root);
    }

    refresh() {
        this.updateTreeDescription();
        this._onDidChangeTreeData.fire(undefined);
    }

    clearProjectSnapshot() {
        this.scanGeneration++;
        this.scanPhase = "idle";
        this.root = null;
        this.resolvedPaths.clear();
        this.missingPaths.clear();
        this.refresh();
    }

    /**
     * Triggers a workspace scan starting from the active editor document to rebuild the tree.
     * 
     * @returns {Promise<void>}
     */
    scanGeneration = 0;
    scanPhase = 'idle';
    structureRoot: any = null;
    structureDescription: any = '';
    private progressMessage = '';

    markReferencesIncomplete(stopped = false) {
        this.scanPhase = stopped ? 'stopped' : 'incomplete';
        this.updateTreeDescription();
        if (this.root && this.root === this.structureRoot) {
            if (stopped) {
                const freeze = item => {
                    if (item.pending || ['waiting', 'scanning'].includes(item.scanState)) {
                        item.description = i18n.get('projectScanStopped');
                        item.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('descriptionForeground'));
                        item.tooltip = item.filePath;
                    }
                    item.children.forEach(freeze);
                };
                freeze(this.root);
                applyVividDescription(this.root, '', this.showSize);
                this.refresh(); return;
            }
            this.root.description = [this.structureDescription, i18n.get(this.loadProjectStructure ?
                'scanStructureIncomplete' : 'scanReferencesIncomplete')].filter(Boolean).join(' · ');
            this.refresh();
        }
    }

    _collectTreePaths(root) {
        const resolved = new Map();
        const missing = new Set<string>();
        let incomplete = false;
        const visit = (item) => {
            if (item.pending) return;
            if (item.scanFailed) incomplete = true;
            const key = normalizePathKey(item.filePath);
            if (isMissingIncludeItem(item)) missing.add(key);
            else resolved.set(key, item.fileSizeVal === undefined ? '' : formatShortBytes(item.fileSizeVal));
            for (const child of item.children || []) visit(child);
        };
        visit(root);
        return { resolved, missing, incomplete };
    }

    acceptStructure(snapshot, rootFile, complete = false) {
        const root = this._buildRootFromSnapshot(snapshot, rootFile);
        if (!root) return;
        const { resolved, missing } = this._collectTreePaths(root);
        root.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
        this.structureDescription = root.description || '';
        if (!complete) root.description = `${this.structureDescription} · ${i18n.get(snapshot.structureOnly ? 'scanStructureProgress' : 'scanReferencesPending')}`;
        const changed = new Set<any>();
        const reconcile = (previous, next) => {
            if (!previous || previous.id !== next.id) return next;
            const oldChildren = new Map(previous.children.map(child => [child.id, child]));
            const children = next.children.map(child => reconcile(oldChildren.get(child.id), child));
            const before = JSON.stringify([previous.label, previous.description, previous.contextValue,
                previous.children.map(child => child.id)]);
            const after = JSON.stringify([next.label, next.description, next.contextValue, children.map(child => child.id)]);
            Object.assign(previous, next, { children });
            if (before !== after) changed.add(previous);
            return previous;
        };
        const previous = this.root;
        this.root = reconcile(previous, root);
        attachParentLinks(this.root, null);
        this.structureRoot = this.root;
        this.resolvedPaths = resolved;
        this.missingPaths = missing;
        this.updateTreeDescription();
        if (previous !== this.root) this._onDidChangeTreeData.fire(undefined);
        else for (const item of changed) this._onDidChangeTreeData.fire(item);
    }

    updateProjectStructure(snapshot) {
        if (['structure', 'references', 'stopped'].includes(this.scanPhase) || !this.loadProjectStructure ||
            !this.root || normalizePathKey(this.root.filePath) !== normalizePathKey(snapshot.rootFile)) return;
        this.scanPhase = 'complete'; this.acceptStructure(snapshot, snapshot.rootFile, true);
    }

    private applyStructurePage(event, rootFile) {
        const { snapshot, changedPaths, reset } = event;
        if (reset) { this.root = null; this.resolvedPaths.clear(); this.missingPaths.clear(); }
        const refreshed = new Set();
        const visit = (node, parentId, previous, ancestry) => {
            if (previous && !changedPaths.has(node.filePath) && previous.rowSequence === node.sequence) return previous;
            const cycle = node.cycle || ancestry.has(node.filePath);
            const leaf = node.pending || node.missing || cycle;
            const children = [];
            if (!leaf) {
                const id = previous?.id || (parentId ? parentId + '/' + node.occurrenceId : 'include:' + rootFile);
                const existing = new Map(previous?.children.map(item => [item.occurrenceId, item]));
                ancestry.add(node.filePath);
                for (const child of snapshot.childrenOf(node.filePath)) {
                    children.push(visit(child, id, existing.get(child.occurrenceId), ancestry));
                }
                ancestry.delete(node.filePath);
            }
            const item = this._buildItemFromTreeNode({ ...node, cycle }, rootFile, parentId, children);
            const target = previous ? Object.assign(previous, item) : item;
            target.occurrenceId = node.occurrenceId; target.rowSequence = node.sequence;
            target.pending = !!node.pending; target.scanFailed = node.scanState === 'failed';
            for (const child of children) child.parent = target;
            if (!node.pending) {
                const key = normalizePathKey(node.filePath);
                if (node.missing) this.missingPaths.add(key);
                else this.resolvedPaths.set(key, item.fileSizeVal === undefined ? '' : formatShortBytes(item.fileSizeVal));
            }
            refreshed.add(target);
            return target;
        };
        const previous = this.root;
        this.root = visit(snapshot.describe(rootFile), null, previous, new Set());
        this.structureRoot = this.root;
        this.structureDescription = this.root.description;
        this.root.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
        if (!previous || this.sortMode !== 'tree') this._onDidChangeTreeData.fire(undefined);
        else for (const item of refreshed) this._onDidChangeTreeData.fire(item);
    }

    async scan(rootFile?: string) {
        const uri = rootFile ? vscode.Uri.file(rootFile) : this.resolveActiveUri();
        if (!uri || !isLsdynaUri(uri)) {

            vscode.window.showWarningMessage(i18n.get('openFileFirst'));
            return;
        }
        this.onSelectProject?.(uri.fsPath);
        const generation = ++this.scanGeneration;
        if (this.loadProjectStructure && this.root && normalizePathKey(this.root.filePath) !== normalizePathKey(uri.fsPath)) {
            this.root = this.structureRoot = null;
            this.resolvedPaths.clear(); this.missingPaths.clear(); this.refresh();
        }
        const document = [vscode.window.activeTextEditor?.document, ...(vscode.workspace.textDocuments || [])]
            .find(candidate => candidate && !candidate.isClosed && normalizePathKey(candidate.uri.fsPath) === normalizePathKey(uri.fsPath));
        const version = document?.version;
        const wasDirty = document?.isDirty;
        const isCurrent = () => generation === this.scanGeneration &&
            (!document || (document.version === version && (!wasDirty || !document.isClosed)));
        this.scanPhase = 'structure';
        this.progressMessage = '';
        this.updateTreeDescription();
        let activeCancellationToken: any = null;
        let completedSnapshot = null;
        let lastProgress = Date.now(), waitingFile = uri.fsPath, countsMessage = '', tooltipFile;
        let waitTimer;
        try {
            await require('../services/viewScanProgress').withViewScanProgress(
                'lsdynaIncludeTree', i18n.get('scanningIncludes'),
                async (progress, cancellationToken) => {
                    const scanToken = {
                        get isCancellationRequested() { return !isCurrent() || cancellationToken?.isCancellationRequested; },
                        onCancellationRequested(listener) {
                            const timer = setInterval(() => {
                                if (scanToken.isCancellationRequested) { clearInterval(timer); listener(); }
                            }, 25);
                            timer.unref?.();
                            return { dispose: () => clearInterval(timer) };
                        },
                    };
                    activeCancellationToken = scanToken;
                    waitTimer = setInterval(() => {
                        if (!isCurrent() || scanToken.isCancellationRequested) return;
                        const seconds = Math.floor((Date.now() - lastProgress) / 1000);
                        if (seconds < 10) return;
                        const wait = waitingFile ? i18n.get('projectScanWaitFile', seconds, path.basename(waitingFile))
                            : i18n.get('projectScanWait', seconds);
                        this.progressMessage = [countsMessage, wait].filter(Boolean).join(' · ');
                        progress.report({ message: this.progressMessage }); this.updateTreeDescription();
                        if (waitingFile && tooltipFile !== waitingFile && this.root?.tooltip?.appendText) {
                            tooltipFile = waitingFile;
                            this.root.tooltip.appendText('\n' + waitingFile);
                            this._onDidChangeTreeData.fire(this.root);
                        }
                    }, 1000);

                    let nextRoot = null;
                    if (this.loadProjectStructure || this.loadProjectSnapshot) {
                        const snapshot = await (this.loadProjectStructure || this.loadProjectSnapshot)(uri.fsPath, this.loadProjectStructure ? { includeGraphOnly: true } : {}, (event) => {
                            if (!isCurrent() || cancellationToken?.isCancellationRequested) return;
                            if (event?.type === 'structureProgress') {
                                if (event.counts) {
                                    lastProgress = Date.now(); waitingFile = event.waitingFile; tooltipFile = undefined;
                                    const counts = event.counts;
                                    countsMessage = i18n.get('projectScanCounts', counts.discovered, counts.completed);
                                    if (counts.failed || counts.missing) countsMessage += ' · ' + i18n.get('projectScanIssues', counts.failed, counts.missing);
                                    this.progressMessage = countsMessage;
                                    this.applyStructurePage(event, uri.fsPath);
                                    this.updateTreeDescription();
                                } else this.acceptStructure(event.snapshot, uri.fsPath);
                                progress.report({ message: countsMessage || i18n.get('scannedFilesProgress', event.snapshot.files.length) });
                            } else if (event?.type === 'structureReady') {
                                this.acceptStructure(event.snapshot, uri.fsPath);
                                this.scanPhase = 'references';
                                progress.report({ message: i18n.get('scanReferencesProgress') });
                            } else if (event?.type === 'progress') {
                                if (event.phase === 'restarting') {
                                    this.root = null;
                                    this.resolvedPaths.clear(); this.missingPaths.clear();
                                    this.refresh();
                                }
                                progress.report({ message: event.phase === 'references'
                                    ? i18n.get('scanReferencesProgress') + (event.filePath ? ' ' + path.basename(event.filePath) : '')
                                    : i18n.get('scannedFilesProgress', event.processedFiles || 0) });
                            } else {
                                progress.report({ message: i18n.get('scannedFilesProgress', event?.files?.length || 0) });
                            }
                        }, scanToken);
                        if (!isCurrent()) return;
                        if (cancellationToken?.isCancellationRequested) return;
                        completedSnapshot = snapshot;
                        nextRoot = snapshot.childrenOf && this.root ? this.root : this._buildRootFromSnapshot(snapshot, uri.fsPath);
                    } else {
                        nextRoot = await this._buildItem(uri.fsPath, new Set(), progress, uri.fsPath);
                        if (cancellationToken?.isCancellationRequested) return;
                    }

                    if (!nextRoot || !isCurrent() || cancellationToken?.isCancellationRequested) return;
                    const { resolved, missing, incomplete } = this._collectTreePaths(nextRoot);
                    this.scanPhase = incomplete ? 'incomplete' : 'complete';
                    nextRoot.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
                    this.root = nextRoot;
                    this.resolvedPaths = resolved;
                    this.missingPaths = missing;
                    this.refresh();
                }, uri.fsPath,
            );
        } catch (error) {
            if (generation === this.scanGeneration) {
                this.markReferencesIncomplete(activeCancellationToken?.isCancellationRequested && isCurrent());
                if (!isCurrent() || error?.name === 'ScanChangedError') {
                    this.root = null; this.resolvedPaths.clear(); this.missingPaths.clear();
                    this.refresh();
                }
            }
            if (activeCancellationToken?.isCancellationRequested || error?.name === 'CancellationError') return;
            throw error;
        } finally { clearInterval(waitTimer); }
        if (generation === this.scanGeneration && !isCurrent()) {
            this.clearProjectSnapshot();
            return null;
        }
        if (isCurrent() && activeCancellationToken?.isCancellationRequested) this.markReferencesIncomplete(true);
        if (!isCurrent() || this.scanPhase !== 'complete' || !this.root || (this.loadProjectSnapshot && !completedSnapshot)) return null;
        return {
            rootFile: this.root.filePath,
            snapshot: completedSnapshot,
        };
    }

    /**
     * Converts a ProjectGraph node representation recursively into TreeItem structures.
     * 
     * @private
     * @param {import('../../core/project/projectGraph').GraphTreeNode} node - Graph node.
     * @param {string} rootPath - Ancestor file path.
     * @returns {IncludeItem} Assembled tree item.
     */
    _buildItemFromTreeNode(node, rootPath, parentId = '', preparedChildren?) {
        const item = new IncludeItem(node.filePath, !node.missing && !node.pending, preparedChildren || node.scanState ? { size: node.size } : undefined);
        item.matchLocation = node.fromFile && { root: rootPath, file: node.fromFile, line: node.lineIndex };
        item.scanState = node.scanState;
        item.id = parentId ? `${parentId}/${node.occurrenceId || `${node.fromFile}:${node.lineIndex}`}` : `include:${node.filePath}`;
        if (node.pending) {
            item.pending = true;
            item.label = node.fileName;
            item.description = i18n.get('projectIncludePending');
            item.iconPath = new vscode.ThemeIcon('loading~spin');
            item.command = undefined; item.resourceUri = undefined;
            item.contextValue = 'includePending';
            item.collapsibleState = vscode.TreeItemCollapsibleState.None;
            item.tooltip = i18n.get('projectIncludePending');
            return item;
        } else if (node.cycle) {
            item.description = 'circular';
            item.iconPath = warningIcon;
            item.collapsibleState = vscode.TreeItemCollapsibleState.None;
        } else if (node.missing) {
            item.description = 'missing';
            item.collapsibleState = vscode.TreeItemCollapsibleState.None;
        } else {
            item.children = preparedChildren || (node.children || []).map(childNode => this._buildItemFromTreeNode(childNode, rootPath || node.filePath, item.id));
            item.collapsibleState = item.children.length > 0
                ? vscode.TreeItemCollapsibleState.Collapsed
                : vscode.TreeItemCollapsibleState.None;
        }

        let dirStr = '';
        if (rootPath && rootPath !== node.filePath) {
            const dir = path.dirname(rootPath);
            const rel = path.relative(dir, node.filePath);
            const relDir = path.dirname(rel);
            dirStr = relDir === '.' ? '' : relDir;
        }
        applyVividDescription(item, dirStr, this.showSize ?? true);
        if (!node.cycle && !node.missing && ['waiting', 'scanning'].includes(node.scanState)) {
            item.description = [item.description, i18n.get(node.scanState === 'waiting' ? 'projectFileWaiting' : 'projectFileScanning')].filter(Boolean).join(' · ');
            item.iconPath = new vscode.ThemeIcon(node.scanState === 'waiting' ? 'clock' : 'loading~spin');
        }
        if (node.scanState === 'failed') {
            item.scanFailed = true;
            item.description = i18n.get('scanFailed');
            item.iconPath = warningIcon;
        }

        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`### ${i18n.get('includeFile')}: **${path.basename(node.filePath)}**\n\n`);
        tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${node.filePath}\`\n`);
        if (node.cycle) {
            tooltip.supportThemeIcons = true;
            tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('circularDependency')}\n`);
        } else if (node.scanState === 'failed') {
            tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('scanStructureIncomplete')}\n`);
        } else if (node.missing) {
            tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('notFound')}\n`);
        } else if (item.children.length > 0) {
            tooltip.appendMarkdown(`- **${i18n.get('subIncludes')}**: ${item.children.length}\n`);
        }
        item.tooltip = tooltip;

        return item;
    }

    /**
     * Generates include tree from a resolved project snapshot.
     * 
     * @private
     * @param {import('../../core/project/projectIndexer').ProjectIndexResult} snapshot - Project index snapshot.
     * @param {string} rootFile - Absolute path of the root file.
     * @returns {IncludeItem} Assembled tree.
     */
    _buildRootFromSnapshot(snapshot, rootFile) {
        const root = this._buildItemFromTreeNode(snapshot.graph.toTree(rootFile), rootFile);
        attachParentLinks(root, null);
        return root;
    }

    /**
     * Recursively parses and builds a TreeItem list for files without using global LSP snapshots.
     * (Deprecated fallback path for non-LSP mode).
     * 
     * @private
     * @param {string} filePath - Absolute path to scan.
     * @param {Set<string>} visited - Tracks visited paths.
     * @param {import('vscode').Progress<{message: string}>} progress - Progress dialog handle.
     * @param {string} rootPath - Ancestor file path.
     * @returns {Promise<IncludeItem>} Assembled tree item.
     */
    async _buildItem(filePath, visited, progress, rootPath, inheritedPaths = []) {
        const item = new IncludeItem(filePath, true);
        const exists = !isMissingIncludeItem(item);
        const actualRootPath = rootPath || filePath;

        let dirStr = '';
        if (actualRootPath !== filePath) {
            const dir = path.dirname(actualRootPath);
            const rel = path.relative(dir, filePath);
            const relDir = path.dirname(rel);
            dirStr = relDir === '.' ? '' : relDir;
        }

        if (!exists || visited.has(filePath)) {
            if (visited.has(filePath)) {
                item.description = 'circular';
                item.iconPath = warningIcon;
            }
            item.collapsibleState = vscode.TreeItemCollapsibleState.None;
            applyVividDescription(item, dirStr, this.showSize ?? true);

            const tooltip = new vscode.MarkdownString();
            tooltip.appendMarkdown(`### ${i18n.get('includeFile')}: **${path.basename(filePath)}**\n\n`);
            tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${filePath}\`\n`);
            if (visited.has(filePath)) {
                tooltip.supportThemeIcons = true;
                tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('circularDependency')}\n`);
            }
            item.tooltip = tooltip;

            return item;
        }

        visited.add(filePath);
        progress.report({ message: path.basename(filePath) });

        let includeEntries;
        let searchPaths;
        let pathEntries = [];
        try {
            ({ includeEntries, searchPaths, pathEntries = [] } =
                await includeScanner.collectIncludeDirectivesFromFile(filePath));
        } catch (error) {
            item.scanFailed = true;
            item.iconPath = warningIcon;
            applyVividDescription(item, dirStr, this.showSize ?? true);

            const tooltip = new vscode.MarkdownString();
            tooltip.supportThemeIcons = true;
            tooltip.appendMarkdown(`### ${i18n.get('includeFile')}: **${path.basename(filePath)}**\n\n`);
            tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${filePath}\`\n`);
            tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('scanFailedStatus')}\n`);
            tooltip.appendMarkdown(`- **${i18n.get('error')}**: ${error.message}\n`);
            item.tooltip = tooltip;

            item.collapsibleState = vscode.TreeItemCollapsibleState.None;
            return item;
        }

        const fileDir = path.dirname(filePath);
        const localDeclared = localDeclaredSearchPaths({
            fileDir,
            searchPaths,
            pathEntries,
        });
        const effectivePaths = mergeEffectiveSearchPaths({
            fileDir,
            localDeclaredPaths: localDeclared,
            inheritedPaths,
        });
        const childInherited = inheritedPathsForChild({
            localDeclaredPaths: localDeclared,
            inheritedPaths,
        });

        for (const { fileName } of includeEntries) {
            let childPath;
            try {
                childPath = this.searchFileFromPaths === undefined
                    ? path.resolve(fileDir, fileName)
                    : this.searchFileFromPaths(fileName, effectivePaths);
            } catch (e) {
                if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') throw e;
                childPath = path.resolve(path.dirname(filePath), fileName);
            }
            const child = await this._buildItem(
                childPath,
                new Set(visited),
                progress,
                actualRootPath,
                childInherited
            );
            child.parent = item;
            item.children.push(child);
        }

        item.collapsibleState = item.children.length > 0
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None;

        applyVividDescription(item, dirStr, this.showSize ?? true);

        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`### ${i18n.get('includeFile')}: **${path.basename(filePath)}**\n\n`);
        tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${filePath}\`\n`);
        if (item.children.length > 0) {
            tooltip.appendMarkdown(`- **${i18n.get('subIncludes')}**: ${item.children.length}\n`);
        }
        item.tooltip = tooltip;

        await new Promise(r => setImmediate(r));
        return item;
    }

    /**
     * Resolves metadata details when a user hovers over/selects a tree node.
     * Generates clickable command links for commands inside tooltips.
     * 
     * @param {IncludeItem} item - Target tree item.
     * @param {IncludeItem} element - Parent element.
     * @param {import('vscode').CancellationToken} token - Cancellation token.
     * @returns {Promise<IncludeItem>} Resolved tree item.
     */
    async resolveTreeItem(item, element, token) {
        if (item.contextValue === 'fileConflict' || !item.filePath || !fs.existsSync(item.filePath)) {
            return item;
        }
        try {
            const tooltip = new vscode.MarkdownString();
            tooltip.appendMarkdown(`### ${i18n.get('includeFile')}: **${path.basename(item.filePath)}**\n\n`);
            if (item.relDir) {
                tooltip.appendMarkdown(`- **${i18n.get('folder')}**: \`${item.relDir}\`\n`);
            }
            tooltip.appendMarkdown(`- **${i18n.get('path')}**: \`${item.filePath}\`\n`);
            if (item.fileSizeStr) {
                tooltip.appendMarkdown(`- **${i18n.get('size')}**: \`${item.fileSizeStr}\`\n`);
            }
            if (item.scanFailed) {
                tooltip.appendMarkdown(`- **${i18n.get('status')}**: ${i18n.get('scanStructureIncomplete')}\n`);
            }
            
            if (item.contextValue !== 'file-missing') {
                if (item.children && item.children.length > 0) {
                    tooltip.appendMarkdown(`- **${i18n.get('subIncludes')}**: ${item.children.length}\n`);
                }
            }
            
            tooltip.appendMarkdown(`\n---\n`);
            tooltip.appendMarkdown(`[${i18n.get('openFile')}](command:extension.openLsdynaLocation?${encodeURIComponent(JSON.stringify(item.filePath))}) | `);
            tooltip.appendMarkdown(`[${i18n.get('openToSide')}](command:extension.openToSide?${encodeURIComponent(JSON.stringify({ resourceUri: vscode.Uri.file(item.filePath) }))}) | `);
            tooltip.appendMarkdown(`[${i18n.get('revealInExplorer')}](command:extension.revealInExplorer?${encodeURIComponent(JSON.stringify({ resourceUri: vscode.Uri.file(item.filePath) }))})`);
            tooltip.isTrusted = true;
            tooltip.supportThemeIcons = true;
            
            item.tooltip = tooltip;
        } catch (e) {
            // Fallback to basic tooltip
        }
        return item;
    }

    refreshIcons() {
        this.fileIcon = undefined;
        this._onDidChangeTreeData.fire(undefined);
    }

    getTreeItem(element) {
        const showFileIcon = element.contextValue === 'file' && !element.iconPath;
        const match = matchForItem(element);
        if (match) {
            const count = (match.identical ? '' : '⚠ ') + i18n.get('matchCount', match.alternatives.length + 1);
            return { ...element, contextValue: 'fileConflict', iconPath: element.iconPath || (this.fileIcon ??= includeFileIcon()),
                description: [element.rootLabel, element.directoryHint || element.flatDirectoryHint, count, this.showSize && element.fileSizeStr].filter(Boolean).join(' · '),
                tooltip: matchHover(element.matchLocation, match) };
        }
        if (!showFileIcon && !element.directoryHint) return element;
        const item = { ...element };
        if (showFileIcon) item.iconPath = this.fileIcon ??= includeFileIcon();
        if (element.directoryHint) item.description = withDirectory(element.description, element.directoryHint);
        return item;
    }

    getParent(element) {
        return element?.parent || null;
    }

    getChildren(element) {
        if (!this.root) return [];
        if (this.sortMode === 'tree') {
            if (!element) return [this.root];
            const hints = directoryHints(element.children.map(child => child.filePath));
            for (const child of element.children) child.directoryHint = hints.get(child.filePath);
            return element.children;
        }
        if (element) return [];

        // Flatten
        const flatMap = new Map();
        const walk = (node) => {
            const existing = flatMap.get(node.filePath);
            if (!existing) {
                // clone node to avoid mutating tree state
                const clone = new IncludeItem(node.filePath, !isMissingIncludeItem(node), { size: node.fileSizeVal });
                clone.contextValue = node.contextValue;
                clone.iconPath = node.iconPath;
                clone.description = node.description;
                clone.matchLocation = node.matchLocation;
                clone.tooltip = node.tooltip;
                clone.fileSizeVal = node.fileSizeVal;
                clone.relDir = node.relDir || (this.root?.filePath && node !== this.root ? path.dirname(path.relative(path.dirname(this.root.filePath), node.filePath)).replace(/^\.$/, '') : '');
                clone.collapsibleState = vscode.TreeItemCollapsibleState.None;
                if (!clone.description) applyVividDescription(clone, clone.relDir, this.showSize);
                if (node === this.root) {
                    const main = i18n.getLanguage() === 'zh-cn' ? '主文件' : 'Main deck';
                    clone.rootLabel = main;
                    clone.description = [main, clone.description.replace(/^· /, '')].filter(Boolean).join(' · ');
                }
                flatMap.set(node.filePath, clone);
            } else if (!matchForItem(existing) && matchForItem(node)) {
                existing.matchLocation = node.matchLocation;
            }
            if (node.children) node.children.forEach(walk);
        };
        walk(this.root);

        const hints = directoryHints([...flatMap.keys()]);
        for (const [file, folder] of hints) {
            const item = flatMap.get(file);
            item.flatDirectoryHint = folder;
            item.description = withDirectory(item.description, folder);
        }
        const arr = Array.from(flatMap.values());
        this._flatItemsByPath = flatMap;
        const collator = new Intl.Collator('zh-Hans-u-co-pinyin', { numeric: true, sensitivity: 'base' });
        const byPath = (a, b) => collator.compare(a.filePath, b.filePath) ||
            (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0);
        if (this.sortMode === 'flat-name') {
            return arr.sort((a, b) => collator.compare(path.basename(a.filePath), path.basename(b.filePath)) || byPath(a, b));
        } else if (this.sortMode === 'flat-size') {
            return arr.sort((a, b) => (b.fileSizeVal ?? -1) - (a.fileSizeVal ?? -1) || byPath(a, b));
        }
        return arr;
    }

    /**
     * Flatten unique include nodes for title-bar QuickPick search.
     * Returns an empty array when the tree has not been scanned.
     *
     * @returns {Array<{filePath: string, label: string, description: string, missing: boolean, treeItem: IncludeItem}>}
     */
    listSearchEntries() {
        if (!this.root) {
            return [];
        }
        const seen = new Set();
        const entries = [];
        const walk = (item) => {
            if (!item || !item.filePath) {
                return;
            }
            const key = normalizePathKey(item.filePath);
            if (!seen.has(key)) {
                seen.add(key);
                entries.push({
                    filePath: item.filePath,
                    label: path.basename(item.filePath),
                    description: item.relDir || '',
                    main: item === this.root,
                    missing: isMissingIncludeItem(item),
                    treeItem: this.sortMode !== 'tree' && this._flatItemsByPath?.get(item.filePath) || item,
                });
            }
            for (const child of item.children || []) {
                walk(child);
            }
        };
        walk(this.root);
        return entries;
    }

    /**
     * Basename of the last successful Include Tree scan root (main deck),
     * or null when the tree has not been scanned this session.
     * Used by the status bar detail HUD / tooltip — honest, not a job manager.
     *
     * @returns {string|null}
     */
    getLastScanRootName() {
        if (!this.root || !this.root.filePath) {
            return null;
        }
        const base = path.basename(String(this.root.filePath));
        return base || null;
    }
}

module.exports = {
    LsdynaIncludeTreeProvider,
    formatBytes,
    formatShortBytes,
    formatVividBytes,
    applyVividDescription,
    normalizePathKey,
    isMissingIncludeItem,
};

export {};
