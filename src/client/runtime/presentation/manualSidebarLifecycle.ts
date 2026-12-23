'use strict';

import { resolveFieldLocation } from './fieldLocation';
import { shouldSkipAutomaticDocumentScan } from './documentPresentation';
import { findEnclosingKeywordLine } from '../hover/fieldContext';
import { resolveManualPackRoot } from '../hover/manualContext';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { classifyKeywordLine } = require('../../../core/parser/keywordLine');
const { ManualReaderPanel } = require('../../../manual/ManualReaderPanel');
const { ManualSidebarProvider } = require('../../../manual/ManualSidebarProvider');

const IGNORED_SIDEBAR_KEYWORDS = new Set(['*KEYWORD', '*END', '*TITLE', '*COMMENT']);

export function resolveEditorKeywordAtCursor(editor): string {
    if (!editor?.document || editor.document.languageId !== 'lsdyna') return '';
    const lineNum = editor.selection.active.line;
    if (lineNum < 0 || lineNum >= editor.document.lineCount) return '';
    const direct = classifyKeywordLine(editor.document.lineAt(lineNum).text);
    if (direct.isKeyword) return direct.normalizedKeyword;
    const kwLine = findEnclosingKeywordLine(editor.document, lineNum);
    if (typeof kwLine !== 'number') return '';
    const enclosing = classifyKeywordLine(editor.document.lineAt(kwLine).text);
    return enclosing.isKeyword ? enclosing.normalizedKeyword : '';
}

function openSidebarPdf(manualPackManager, manualId: string, pdfPage: number): void {
    try {
        const pdfPath = manualPackManager.getRepository(resolveManualPackRoot()).resolveDocumentPdfPath(manualId);
        if (!pdfPath) { void vscode.window.showInformationMessage(i18n.get('manualReaderPdfNotFound')); return; }
        void vscode.commands.executeCommand('extension.openManual', pdfPath, pdfPage);
    } catch {
        void vscode.window.showInformationMessage(i18n.get('manualReaderPdfNotFound'));
    }
}

export function createManualSidebarLifecycle({ context, manualPackManager }) {
    let manualSidebarProvider, sidebarKeywordTimer;

    const syncEditorKeyword = async (editor = vscode.window.activeTextEditor) => {
        if (!manualSidebarProvider?.isVisible() || editor !== vscode.window.activeTextEditor) return;
        let kw = resolveEditorKeywordAtCursor(editor);
        const position = editor?.selection?.active;
        if (!kw && position && editor.document.languageId === 'lsdyna' && !shouldSkipAutomaticDocumentScan(editor.document)) {
            const current = () => manualSidebarProvider?.isVisible() && editor === vscode.window.activeTextEditor &&
                editor.selection.active.line === position.line;
            const location = await resolveFieldLocation(editor.document, position, { get isCancellationRequested() { return !current(); } });
            if (!current() || location.status === 'cancelled') return;
            if (location.status === 'resolved') kw = classifyKeywordLine(location.keywordText).normalizedKeyword;
        }
        if (!kw || IGNORED_SIDEBAR_KEYWORDS.has(kw)) { manualSidebarProvider.setCurrentKeywordContext(null); return; }
        try {
            const packRoot = resolveManualPackRoot();
            if (!manualPackManager.hasPack(packRoot)) { manualSidebarProvider.setCurrentKeywordContext(null); return; }
            const repo = manualPackManager.getRepository(packRoot);
            manualSidebarProvider.setCurrentKeywordContext({ keyword: kw, locations: repo.resolveKeywordLocations(kw) });
        } catch { manualSidebarProvider.setCurrentKeywordContext(null); }
    };

    const scheduleEditorKeyword = (editor = vscode.window.activeTextEditor) => {
        if (sidebarKeywordTimer) clearTimeout(sidebarKeywordTimer);
        sidebarKeywordTimer = setTimeout(() => { sidebarKeywordTimer = undefined; syncEditorKeyword(editor); }, 180);
    };

    const refreshManualSidebar = (location = undefined, { preserveLocation = false, recordRecent = false } = {}) => {
        if (!manualSidebarProvider) return;
        try {
            const packRoot = resolveManualPackRoot();
            if (!manualPackManager.hasPack(packRoot)) {
                manualSidebarProvider.refresh(undefined, undefined, false, []);
                return;
            }
            const repository = manualPackManager.getRepository(packRoot);
            let effectiveLocation = location;
            if (!effectiveLocation && preserveLocation) {
                const current = manualSidebarProvider.getCurrentLocation();
                if (current && repository.getSection(current.manualId, current.sectionId)) effectiveLocation = current;
            }
            if (!effectiveLocation) {
                effectiveLocation = manualPackManager.restoreState(packRoot, repository)?.location;
            }
            const recents = location && recordRecent
                ? manualPackManager.recordRecentLocation(packRoot, repository, location)
                : manualPackManager.getRecentLocations(packRoot, repository);
            manualSidebarProvider.refresh(repository, effectiveLocation, false, recents);
            syncEditorKeyword();
        } catch {
            manualSidebarProvider.refresh(undefined, undefined, true, []);
        }
    };

    const openManualReader = (requestedLocation = undefined, restoreWhenPossible = false) => {
        const packRoot = resolveManualPackRoot();
        const repository = manualPackManager.getRepository(packRoot);
        const restored = manualPackManager.restoreState(packRoot, repository);
        const location = requestedLocation
            || (restoreWhenPossible ? restored?.location : undefined)
            || manualPackManager.firstLocation(repository);
        if (!location) {
            void vscode.commands.executeCommand('extension.configureManualsDir', true);
            return;
        }
        let syncedFromPanel = false;
        // An explicit search/link target keeps the language preference but owns its destination.
        const state = requestedLocation && restored ? { ...restored, location: undefined } : restored;
        ManualReaderPanel.show(packRoot, repository, manualPackManager, location, state, current => {
            syncedFromPanel = true;
            refreshManualSidebar(current, { recordRecent: true });
        });
        if (!syncedFromPanel) refreshManualSidebar(location, { recordRecent: true });
    };

    if (vscode.window && typeof vscode.window.registerWebviewViewProvider === 'function') {
        manualSidebarProvider = new ManualSidebarProvider(
            location => openManualReader(location),
            undefined,
            () => { manualPackManager.invalidate(); refreshManualSidebar(); },
            {
                openPdf: (manualId, pdfPage) => openSidebarPdf(manualPackManager, manualId, pdfPage),
                openCurrentKeyword: keyword => { void vscode.commands.executeCommand('extension.manual.openCurrentKeyword', keyword); },
                onDidChangeVisibility: visible => { if (visible) syncEditorKeyword(); },
            },
        );
        context.subscriptions.push(vscode.window.registerWebviewViewProvider('lsdynaManuals', manualSidebarProvider));
        if (typeof vscode.window.onDidChangeTextEditorSelection === 'function') {
            context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(e => { if (manualSidebarProvider?.isVisible()) scheduleEditorKeyword(e.textEditor); }));
        }
        if (typeof vscode.window.onDidChangeActiveTextEditor === 'function') {
            context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(ed => { if (manualSidebarProvider?.isVisible()) scheduleEditorKeyword(ed); }));
        }
        context.subscriptions.push({ dispose: () => { if (sidebarKeywordTimer) clearTimeout(sidebarKeywordTimer); } });
        refreshManualSidebar();
    }

    return { manualSidebarProvider, refreshManualSidebar, openManualReader };
}
