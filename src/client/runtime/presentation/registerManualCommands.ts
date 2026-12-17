import { pickManualChapter } from '../hover/hoverActions';
import { getManualChapterPresentation, resolveManualPackRoot } from '../hover/manualContext';
import { resolveEditorKeywordAtCursor } from './manualSidebarLifecycle';
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const manualIndexer = require('../../../core/manualIndexer');

function registerManualSidebarCommands({ context, manualPackManager, refreshManualSidebar, manualSidebarProvider }) {
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.sidebar.revealCurrent', async () => {
            if (!manualSidebarProvider) return;
            await vscode.commands.executeCommand('lsdynaManuals.focus');
            if (manualSidebarProvider.revealCurrent()) return;
            try {
                const packRoot = resolveManualPackRoot();
                if (!manualPackManager.hasPack(packRoot)) return;
                const repo = manualPackManager.getRepository(packRoot);
                const restored = manualPackManager.restoreState(packRoot, repo);
                if (restored?.location) {
                    refreshManualSidebar(restored.location);
                    manualSidebarProvider.revealCurrent();
                }
            } catch { /* sidebar already displays pack load error */ }
        }),
        vscode.commands.registerCommand('extension.manual.sidebar.collapseAll', () => {
            manualSidebarProvider?.collapseAll();
        }),
        vscode.commands.registerCommand('extension.manual.sidebar.refresh', () => {
            manualPackManager.invalidate();
            refreshManualSidebar(undefined, { preserveLocation: true });
        }),
    );
}

function showApproximateManualMatch(location, keyword) {
    if (location.matchKind !== 'approximate') return;
    vscode.window.setStatusBarMessage(
        i18n.get(
            'manualReaderApproximateMatch',
            location.requestedKeyword || keyword,
            location.matchedKeyword || location.title || '',
        ), 6000,
    );
}

export function registerManualCommands({
    context,
    manualPackManager,
    openManualReader,
    refreshManualSidebar,
    manualSidebarProvider,
    healthService,
    getStatusDashboard,
    getMaybeShowHealthNoticeForEditor,
    getLargeFileActiveKeyword,
}) {

    const openPackChapter = async (kwArg, manualIdArg, sectionIdArg, targetArg = 'reader') => {
        try {
            const keyword = manualIndexer.cleanKeyword(typeof kwArg === 'string' ? kwArg : '');
            const repository = manualPackManager.getRepository(resolveManualPackRoot());
            const locations = keyword ? repository.resolveKeywordLocations(keyword) : [];
            const location = locations.find(candidate =>
                candidate.manualId === manualIdArg && candidate.sectionId === sectionIdArg
            );
            if (!location) {
                vscode.window.showInformationMessage(
                    i18n.get('manualChapterNotFound', keyword || kwArg || '')
                );
                return;
            }
            if (targetArg !== 'pdf') {
                openManualReader(location);
                return;
            }

            showApproximateManualMatch(location, keyword);
            const chapter = getManualChapterPresentation(repository, location);
            if (!chapter.pdfPage) {
                vscode.window.showInformationMessage(
                    i18n.get('manualChapterPdfPageMissing', chapter.titleEn)
                );
                return;
            }
            const pdfPath = repository.resolveDocumentPdfPath(location.manualId);
            if (!pdfPath) {
                vscode.window.showInformationMessage(i18n.get('manualReaderPdfNotFound'));
                return;
            }
            await vscode.commands.executeCommand(
                'extension.openManual',
                pdfPath,
                chapter.pdfPage,
            );
        } catch (e) {
            console.warn('[DynaSense] Manual chapter failed:', e);
            await vscode.commands.executeCommand('extension.configureManualsDir', true);
        }
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.openPackChapter', openPackChapter)
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.pickPackChapter', async (kwArg, targetArg = 'reader') => {
            try {
                const keyword = manualIndexer.cleanKeyword(typeof kwArg === 'string' ? kwArg : '');
                const repository = manualPackManager.getRepository(resolveManualPackRoot());
                const locations = keyword ? repository.resolveKeywordLocations(keyword) : [];
                if (locations.length === 0) {
                    vscode.window.showInformationMessage(
                        i18n.get('manualChapterNotFound', keyword || kwArg || '')
                    );
                    return;
                }
                const location = await pickManualChapter(repository, locations);
                if (!location) return;
                await openPackChapter(
                    keyword,
                    location.manualId,
                    location.sectionId,
                    targetArg,
                );
            } catch (e) {
                console.warn('[DynaSense] Manual chapter lookup failed:', e);
                await vscode.commands.executeCommand('extension.configureManualsDir', true);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.openReader', async () => {
            try {
                if (!manualPackManager.hasPack(resolveManualPackRoot())) {
                    await vscode.commands.executeCommand('extension.configureManualsDir');
                    return;
                }
                openManualReader(undefined, true);
            } catch (e) {
                console.warn('[DynaSense] Manual reader failed:', e);
                await vscode.commands.executeCommand('extension.configureManualsDir', true);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.manual.openCurrentKeyword', async (kwArg) => {
            try {
                if (!manualPackManager.hasPack(resolveManualPackRoot())) {
                    await vscode.commands.executeCommand('extension.configureManualsDir');
                    return;
                }
                let kw = typeof kwArg === 'string' ? kwArg : '';
                if (!kw) {
                    const ed = vscode.window.activeTextEditor;
                    if (ed) {
                        const range = ed.document.getWordRangeAtPosition(ed.selection.active, /[*][A-Za-z0-9_]+/);
                        kw = range ? ed.document.getText(range) : resolveEditorKeywordAtCursor(ed);
                    } else if (typeof getLargeFileActiveKeyword === 'function') {
                        kw = getLargeFileActiveKeyword();
                    }
                }
                if (!kw) {
                    vscode.window.showInformationMessage(i18n.get('manualReaderNoKeywordAtCursor'));
                    return;
                }
                const repo = manualPackManager.getRepository(resolveManualPackRoot());
                const locations = repo.resolveKeywordLocations(kw);
                if (locations.length === 0) {
                    refreshManualSidebar(undefined, { preserveLocation: true });
                    manualSidebarProvider?.searchFor(kw);
                    await vscode.commands.executeCommand('lsdynaManuals.focus');
                    return;
                }
                const loc = await pickManualChapter(repo, locations);
                if (!loc) return;
                openManualReader(loc);
            } catch (e) {
                console.warn('[DynaSense] Manual lookup failed:', e);
                await vscode.commands.executeCommand('extension.configureManualsDir', true);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('extension.configureManualsDir', async (unavailable = false) => {
            const selectedPath = await require('../../../manual/manualSetup').chooseManualDirectory(unavailable === true);
            if (selectedPath) {
                const config = vscode.workspace.getConfiguration('lsdyna');
                try {
                    await config.update('manualsDir', selectedPath, vscode.ConfigurationTarget.Global);
                    vscode.window.showInformationMessage(i18n.get('manualDirSetTo', selectedPath));
                } catch (err) {
                    vscode.window.showErrorMessage(i18n.get('failedToSaveGlobalConfig', err.message));
                    return;
                }

                manualPackManager.invalidate();
                refreshManualSidebar();
                await manualIndexer.initialize(context);
                if (healthService) healthService.invalidate();
                if (getStatusDashboard()) getStatusDashboard().scheduleRefresh();
                getMaybeShowHealthNoticeForEditor()(vscode.window.activeTextEditor);
            }
        })
    );

    registerManualSidebarCommands({ context, manualPackManager, refreshManualSidebar, manualSidebarProvider });
}
