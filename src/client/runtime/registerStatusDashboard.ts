import { pickFileLocation } from '../services/pathQuickPick';
import { lineFormattingState } from './editing/lineFormatting';
import { getActiveUri } from './presentation/documentLinks';
import { hoverActionsState, isLsdynaFile } from './workspace';
import {
    getFieldHoverMenuState, handleDisableFieldHover, handleMuteFieldHoverSession, handleToggleFieldHover,
    isFieldHoverEffective,
} from './hover/hoverActions';
import { getLsdynaConfigurationValue } from './configuration';
import { semanticEvidenceLocationPresentation } from './diagnostics/structureAnalysis';
import { planPreparedOfficialFieldChoices } from './editing/cardMaintenance';
import { documentUriIdentity } from './navigation/parameterContext';
import { getMainDeckContextForDocumentPath, handleSelectMainDeckContextCommand } from './project/projectIndexes';
import {
    buildHealthQuickPickItems, buildStatusDashboardDiagnosticItems, countDiagnosticsBySeverity,
    formatStatusDashboardDiagnostics, getDiagnosticsForUri, getStatusDashboardCursorContext,
    getStatusDashboardLabels,
} from './presentation/statusDashboard';
const vscode = require('vscode');
const i18n = require('../../core/i18n');
const manualIndexer = require('../../core/manualIndexer');
const { shouldShowHealthNotice } = require('../services/healthService');
const path = require('path');
const { LsdynaStatusBarDashboard } = require('../statusBar/dashboard');
const { createActiveFieldChoiceController } = require('../services/activeFieldChoiceController');
const { semanticEvidenceTargetLabel } = require('../../core/semantics/semanticEvidencePresentation');

function createCursorContext(context) {
    const decoration = vscode.window.createTextEditorDecorationType({
        backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
        border: '1px solid',
        borderColor: new vscode.ThemeColor('editor.rangeHighlightBorder'),
    });
    context.subscriptions.push(decoration);
    let previous;
    return editor => {
        const document = editor?.document;
        const { activeCell, ...cursor } = getStatusDashboardCursorContext(editor,
            isLsdynaFile(document) && !lineFormattingState.vimOwnsEditorInput &&
            getLsdynaConfigurationValue('enableCellEditProtect', true, document.uri) !== false);
        if (previous && (previous !== editor || !activeCell)) {
            if (!previous.document.isClosed) previous.setDecorations(decoration, []);
            previous = undefined;
        }
        if (activeCell && editor.setDecorations) {
            const line = editor.selection.active.line;
            const length = document.lineAt(line).text.length;
            const start = Math.min(length, activeCell.p);
            const end = Math.min(length, activeCell.p + activeCell.w);
            const range = new vscode.Range(line, start, line, end);
            editor.setDecorations(decoration, [start < end ? { range } : {
                range, renderOptions: { after: { contentText: ' '.repeat(activeCell.w),
                    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground') } },
            }]);
            previous = editor;
        }
        return cursor;
    };
}

export async function registerStatusDashboard({
    context,
    healthService,
    debugChannel,
    logDebug,
    includeTreeProvider,
    keywordIndexProvider,
    selectProject,
}) {
    let maybeShowHealthNoticeForEditor;
    let statusDashboard;

    const HEALTH_NOTICE_SIGNATURE_KEY = 'lsdyna.health.lastPromptedIssueSignature';
    const HEALTH_NOTICE_DISMISSED_KEY = 'lsdyna.health.noticeDismissed';

    function getHealthReportForEditor(editor = vscode.window.activeTextEditor) {
        const document = editor && editor.document ? editor.document : null;
        return healthService.getReport({
            isLsdyna: isLsdynaFile(document),
            document,
            workspaceFolders: vscode.workspace.workspaceFolders || [],
        });
    }

    async function executeHealthAction(actionId) {
        if (actionId === 'configureManuals') {
            await vscode.commands.executeCommand('extension.configureManualsDir');
        } else if (actionId === 'showOutput') {
            if (debugChannel && typeof debugChannel.show === 'function') {
                debugChannel.show(true);
            }
        } else if (actionId === 'scanIncludes') {
            await vscode.commands.executeCommand('extension.scanIncludeTree');
        } else if (actionId === 'scanKeywordIndex') {
            await vscode.commands.executeCommand('extension.scanKeywordIndex');
        }
    }

    async function showHealthStatus() {
        const report = getHealthReportForEditor();
        const items = buildHealthQuickPickItems(report);
        const picked = await pickFileLocation(items, {
            placeHolder: report.issueCount > 0
                ? i18n.get('healthStatusNeedsSetup', report.issueCount)
                : i18n.get('healthStatusReady'),
            matchOnDescription: true,
            matchOnDetail: true,
        });
        if (!picked || !picked.actionId) return;
        await executeHealthAction(picked.actionId);
    }

    async function showStatusDashboardDiagnostics() {
        const editor = vscode.window.activeTextEditor;
        const diagnosticsList = editor && editor.document
            ? getDiagnosticsForUri(editor.document.uri)
            : [];
        if (diagnosticsList.length === 0) {
            vscode.window.showInformationMessage(i18n.get('statusDashboardNoDiagnostics'));
            return;
        }

        const dashboardContext = getStatusDashboardContext();
        const items = buildStatusDashboardDiagnosticItems(editor, diagnosticsList, dashboardContext);
        const picked = await pickFileLocation(items, {
            placeHolder: i18n.get('statusDashboardDiagnosticsPlaceHolder'),
            matchOnDescription: true,
            matchOnDetail: true,
        });
        if (!picked) return;

        if (picked.id === 'openProblems') {
            await vscode.commands.executeCommand('workbench.actions.view.problems');
            return;
        }

        if (picked.id === 'copyDiagnostics') {
            const text = formatStatusDashboardDiagnostics(editor, diagnosticsList, dashboardContext);
            if (vscode.env && vscode.env.clipboard && typeof vscode.env.clipboard.writeText === 'function') {
                await vscode.env.clipboard.writeText(text);
            }
            vscode.window.setStatusBarMessage(i18n.get('statusDashboardDiagnosticsCopied', diagnosticsList.length), 2500);
            return;
        }

        if (picked.id === 'diagnostic' && editor && picked.diagnostic && picked.diagnostic.range) {
            const start = picked.diagnostic.range.start;
            editor.selection = new vscode.Selection(start, start);
            if (typeof editor.revealRange === 'function') {
                editor.revealRange(picked.diagnostic.range);
            }
        }
    }

    maybeShowHealthNoticeForEditor = function maybeShowHealthNotice(editor = vscode.window.activeTextEditor) {
        const document = editor && editor.document ? editor.document : null;
        if (!isLsdynaFile(document)) return;
        const resource = document && document.uri ? document.uri : undefined;
        const showFirstRunNotice = getLsdynaConfigurationValue('health.showFirstRunNotice', true, resource) !== false && !context.globalState?.get(HEALTH_NOTICE_DISMISSED_KEY, false);
        const healthReport = getHealthReportForEditor(editor);
        const issues = healthReport.items.filter(item => item.state === 'warning'
            && !['manualsDir', 'pdfFiles', 'manualIndex', 'sumatra'].includes(item.id));
        const report = { ...healthReport, issueCount: issues.length, issueSignature: issues.map(item => item.id).sort().join('|') };
        const lastPromptedIssueSignature = context.globalState && typeof context.globalState.get === 'function'
            ? context.globalState.get(HEALTH_NOTICE_SIGNATURE_KEY, '')
            : '';
        if (!shouldShowHealthNotice({
            showFirstRunNotice,
            isLsdyna: true,
            report,
            lastPromptedIssueSignature,
        })) {
            return;
        }

        if (context.globalState && typeof context.globalState.update === 'function') {
            Promise.resolve(context.globalState.update(HEALTH_NOTICE_SIGNATURE_KEY, report.issueSignature)).then(undefined, () => {});
        }

        const btnView = i18n.get('healthNoticeViewStatus');
        const btnLater = i18n.get('healthNoticeLater');
        const btnDismiss = i18n.get('healthNoticeDoNotRemind');
        Promise.resolve(vscode.window.showInformationMessage(
            i18n.get('healthNoticeMessage', report.issueCount),
            btnView,
            btnLater,
            btnDismiss
        )).then(choice => {
            if (choice === btnView) {
                return vscode.commands.executeCommand('extension.showHealthStatus');
            }
            if (choice === btnDismiss) {
                return context.globalState?.update(HEALTH_NOTICE_DISMISSED_KEY, true);
            }
        }).catch(error => logDebug(`Health status action failed: ${error?.message || error}`));
    };
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.showHealthStatus', () => showHealthStatus())
    );

    const cursorContext = createCursorContext(context);
    let fieldChoicePresentation: { text: string; tooltip: string; command: any } | undefined;
    function getStatusDashboardContext() {
        const editor = vscode.window.activeTextEditor;
        const document = editor?.document || null;
        const tabInput: any = !document ? vscode.window.tabGroups?.activeTabGroup?.activeTab?.input : null;
        const customUri = tabInput?.viewType === 'lsdyna.largeFileViewer' ? tabInput.uri : undefined;
        const resource = document?.uri || customUri;
        const mainDeckContext = resource?.fsPath ? getMainDeckContextForDocumentPath(resource.fsPath) : { state: 'unavailable', rootFile: null };
        const diagnosticsList = resource ? getDiagnosticsForUri(resource) : [];
        const { errorCount, warningCount } = countDiagnosticsBySeverity(diagnosticsList);
        const healthReport = getHealthReportForEditor(editor);
        const scanRootName = includeTreeProvider?.getLastScanRootName?.() ?? null;
        return {
            isLsdyna: isLsdynaFile(document) || Boolean(customUri),
            level: getLsdynaConfigurationValue('statusBar.level', 'simple', resource),
            ...cursorContext(editor),
            manualReady: manualIndexer.getManualFilesCount() > 0 || Boolean(require('./hover/manualContext').hasManualReaderPack?.()),
            errorCount,
            warningCount,
            healthIssueCount: healthReport.issueCount,
            tabNavigationEnabled: lineFormattingState.vimOwnsEditorInput ? null : getLsdynaConfigurationValue('enableTabNavigation', true, resource) !== false,
            fieldHoverMenuState: getFieldHoverMenuState(resource),
            fieldHoverEnabled: isFieldHoverEffective(resource),
            scanRootName,
            mainDeckRootName: mainDeckContext.rootFile
                ? path.basename(mainDeckContext.rootFile)
                : null,
            mainDeckContextState: mainDeckContext.state,
            labels: getStatusDashboardLabels(),
            fieldChoice: fieldChoicePresentation,
            columnGuides: { enabled: getLsdynaConfigurationValue('columnGuides.enabled', true, resource),
                label: i18n.getLanguage() === 'zh-cn' ? '$(split-horizontal) 切换列辅助线' : '$(split-horizontal) Toggle column guides',
                state: getLsdynaConfigurationValue('columnGuides.enabled', true, resource)
                    ? (i18n.getLanguage() === 'zh-cn' ? '已开启' : 'On') : (i18n.getLanguage() === 'zh-cn' ? '已关闭' : 'Off') },
        };
    }

    await new Promise(resolve => setTimeout(resolve, 0));
    const statusBarAlignment = vscode.StatusBarAlignment && vscode.StatusBarAlignment.Left !== undefined
        ? vscode.StatusBarAlignment.Left
        : undefined;
    const statusBarItem = vscode.window.createStatusBarItem(statusBarAlignment, 50);
    statusDashboard = new LsdynaStatusBarDashboard({
        statusBarItem,
        getContext: getStatusDashboardContext,
        actions: {
            showHealth: () => vscode.commands.executeCommand('extension.showHealthStatus'),
            scanIncludes: () => vscode.commands.executeCommand('extension.scanIncludeTree'),
            scanKeywordIndex: () => vscode.commands.executeCommand('extension.scanKeywordIndex'),
            configureManuals: () => vscode.commands.executeCommand('extension.configureManualsDir'),
            showOutput: () => {
                if (debugChannel && typeof debugChannel.show === 'function') {
                    debugChannel.show(true);
                }
            },
            showDiagnostics: () => showStatusDashboardDiagnostics(),
            toggleTabNavigation: async () => {
                if (lineFormattingState.vimOwnsEditorInput) return;
                const editor = vscode.window.activeTextEditor;
                const resource = editor && editor.document ? editor.document.uri : undefined;
                const config = vscode.workspace.getConfiguration('lsdyna', resource);
                const nextValue = !getLsdynaConfigurationValue('enableTabNavigation', true, resource);
                const setting = config.inspect?.('enableTabNavigation');
                const target = setting?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
                    : setting?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
                await config.update('enableTabNavigation', nextValue, target);
                vscode.window.setStatusBarMessage(
                    i18n.get(nextValue ? 'statusDashboardTabNavigationEnabled' : 'statusDashboardTabNavigationDisabled'), 2500
                );
                statusDashboard.scheduleRefresh();
            },
            pickFieldValue: () => fieldChoicePresentation && vscode.commands.executeCommand(fieldChoicePresentation.command.command, ...fieldChoicePresentation.command.arguments),
            toggleColumnGuides: async () => {
                const resource = vscode.window.activeTextEditor?.document.uri;
                const config = vscode.workspace.getConfiguration('lsdyna', resource);
                const setting = config.inspect('columnGuides.enabled');
                const target = setting?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
                    : setting?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
                await config.update('columnGuides.enabled', !config.get('columnGuides.enabled', true), target);
                statusDashboard.scheduleRefresh();
            },
            toggleFieldHover: () => vscode.commands.executeCommand('extension.toggleFieldHover'),
            manageCustomValidKeywords: () => vscode.commands.executeCommand('extension.manageCustomValidKeywords'),
            selectMainDeckContext: () => vscode.commands.executeCommand('extension.selectMainDeckContext'),
        },
    });
    hoverActionsState.statusDashboardRef = statusDashboard;
    context.subscriptions.push(statusDashboard);
    const activeFieldChoiceController = createActiveFieldChoiceController({
        onPresentationChanged: value => { fieldChoicePresentation = value; statusDashboard.scheduleRefresh(); },
        getActiveEditor: () => vscode.window.activeTextEditor,
        isLsdynaDocument: isLsdynaFile,
        documentIdentity: documentUriIdentity,
        getStatusBarLevel: document => getLsdynaConfigurationValue(
            'statusBar.level',
            'simple',
            document?.uri,
        ),
        plan: (document, position, planOptions) =>
            planPreparedOfficialFieldChoices(document, position, planOptions),
        translate: (key, ...args) => i18n.get(key, ...args),
        getLanguage: () => i18n.getLanguage(),
        presentEvidence: (evidence, plan) => {
            const target = semanticEvidenceLocationPresentation(evidence, plan?.ruleId);
            return target ? semanticEvidenceTargetLabel(target) : null;
        },
        setContext: (key, value) => vscode.commands.executeCommand('setContext', key, value),
    });
    context.subscriptions.push(activeFieldChoiceController);
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event?.document === vscode.window.activeTextEditor?.document) {
                activeFieldChoiceController.scheduleRefresh();
            }
        })
    );
    if (keywordIndexProvider && typeof keywordIndexProvider.onDidChangeTreeData === 'function') {
        context.subscriptions.push(
            keywordIndexProvider.onDidChangeTreeData(() =>
                activeFieldChoiceController.scheduleRefresh()
            )
        );
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.lsdynaStatusDashboard', () => statusDashboard.showMenu())
    );
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'extension.selectMainDeckContext',
            async arg => {
                const filePath = typeof arg === 'string' ? arg : arg?.documentPath || getActiveUri()?.fsPath;
                const changed = await handleSelectMainDeckContextCommand(filePath ? { documentPath: filePath } : arg);
                const rootFile = changed && getMainDeckContextForDocumentPath(filePath)?.rootFile;
                if (rootFile) selectProject(rootFile);
                return changed;
            }
        )
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.muteFieldHoverSession', () => handleMuteFieldHoverSession())
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.disableFieldHover', () => handleDisableFieldHover())
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('extension.toggleFieldHover', () => handleToggleFieldHover())
    );
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            statusDashboard.scheduleRefresh();
            activeFieldChoiceController.scheduleRefresh();
            maybeShowHealthNoticeForEditor(editor);
        })
    );
    context.subscriptions.push(
        vscode.window.onDidChangeTextEditorSelection(() => {
            statusDashboard.scheduleRefresh();
            activeFieldChoiceController.scheduleRefresh();
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(e => {
            if (
                !e
                || typeof e.affectsConfiguration !== 'function'
                || e.affectsConfiguration('lsdyna.health.showFirstRunNotice')
                || e.affectsConfiguration('lsdyna.statusBar.level')
                || e.affectsConfiguration('lsdyna.enableTabNavigation')
                || e.affectsConfiguration('lsdyna.enableFieldHover')
                || e.affectsConfiguration('lsdyna.columnGuides.enabled')
                || e.affectsConfiguration('lsdyna.manualsDir')
                || e.affectsConfiguration('lsdyna.language')
            ) {
                healthService.invalidate();
                statusDashboard.scheduleRefresh();
                activeFieldChoiceController.scheduleRefresh();
                maybeShowHealthNoticeForEditor(vscode.window.activeTextEditor);
            }
        })
    );
    if (vscode.languages && typeof vscode.languages.onDidChangeDiagnostics === 'function') {
        context.subscriptions.push(
            vscode.languages.onDidChangeDiagnostics(() => statusDashboard.scheduleRefresh())
        );
    }
    statusDashboard.refresh();
    activeFieldChoiceController.refreshNow();
    maybeShowHealthNoticeForEditor(vscode.window.activeTextEditor);
    return { maybeShowHealthNoticeForEditor, statusDashboard };
}
