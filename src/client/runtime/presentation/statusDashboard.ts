import { findEnclosingKeywordLine } from '../hover/fieldContext';
import { pathAction } from '../../services/pathQuickPick';
import {
    isKeywordLineText,
} from '../workspace';
import {
    getCardFieldsForLine,
} from '../hover/completion';
const i18n = require('../../../core/i18n');
const vscode = require('vscode');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../../core/parser/keywordLine');
import { activeCellAtCaret } from '../../services/cardCellEditSession';
const cardCellModel = require('../../../core/edit/cardCellModel');

function getStatusDashboardLabels() {
    return {
        groupChecks: i18n.get('statusDashboardGroupChecks'),
        groupModel: i18n.get('statusDashboardGroupModel'),
        groupEditing: i18n.get('statusDashboardGroupEditing'),
        groupOther: i18n.get('statusDashboardGroupOther'),
        dashboardTooltip: i18n.get('statusDashboardTooltip'),
        placeHolder: i18n.get('statusDashboardPlaceHolder'),
        showHealthLabel: i18n.get('statusDashboardShowHealthLabel'),
        healthReadyDescription: i18n.get('statusDashboardHealthReadyDescription'),
        healthIssuesDescription: i18n.get('statusDashboardHealthIssuesDescription'),
        showHealthDetail: i18n.get('statusDashboardShowHealthDetail'),
        scanIncludesLabel: i18n.get('statusDashboardScanIncludesLabel'),
        scanIncludesDescription: i18n.get('statusDashboardScanIncludesDescription'),
        scanIncludesDetail: i18n.get('statusDashboardScanIncludesDetail'),
        scanKeywordIndexLabel: i18n.get('statusDashboardScanKeywordIndexLabel'),
        scanKeywordIndexDescription: i18n.get('statusDashboardScanKeywordIndexDescription'),
        scanKeywordIndexDetail: i18n.get('statusDashboardScanKeywordIndexDetail'),
        configureManualsLabel: i18n.get('statusDashboardConfigureManualsLabel'),
        manualReadyDescription: i18n.get('statusDashboardManualReadyDescription'),
        manualSetupDescription: i18n.get('statusDashboardManualSetupDescription'),
        configureManualsDetail: i18n.get('statusDashboardConfigureManualsDetail'),
        showOutputLabel: i18n.get('statusDashboardShowOutputLabel'),
        showOutputDescription: i18n.get('statusDashboardShowOutputDescription'),
        showOutputDetail: i18n.get('statusDashboardShowOutputDetail'),
        showDiagnosticsLabel: i18n.get('statusDashboardShowDiagnosticsLabel'),
        diagnosticsNoneDescription: i18n.get('statusDashboardDiagnosticsNoneDescription'),
        diagnosticsErrorsDescription: i18n.get('statusDashboardDiagnosticsErrorsDescription'),
        diagnosticsWarningsDescription: i18n.get('statusDashboardDiagnosticsWarningsDescription'),
        diagnosticsMixedDescription: i18n.get('statusDashboardDiagnosticsMixedDescription'),
        showDiagnosticsDetail: i18n.get('statusDashboardShowDiagnosticsDetail'),
        toggleTabNavigationLabel: i18n.get('statusDashboardToggleTabNavigationLabel'),
        tabNavigationOnDescription: i18n.get('statusDashboardTabNavigationOnDescription'),
        tabNavigationOffDescription: i18n.get('statusDashboardTabNavigationOffDescription'),
        toggleTabNavigationDetail: i18n.get('statusDashboardToggleTabNavigationDetail'),
        toggleFieldHoverLabel: i18n.get('statusDashboardToggleFieldHoverLabel'),
        fieldHoverOnDescription: i18n.get('statusDashboardFieldHoverOnDescription'),
        fieldHoverOffSessionDescription: i18n.get('statusDashboardFieldHoverOffSessionDescription'),
        fieldHoverOffDescription: i18n.get('statusDashboardFieldHoverOffDescription'),
        toggleFieldHoverDetail: i18n.get('statusDashboardToggleFieldHoverDetail'),
        manageCustomValidKeywordsLabel: i18n.get('statusDashboardManageCustomValidKeywordsLabel'),
        manageCustomValidKeywordsDescription: i18n.get('statusDashboardManageCustomValidKeywordsDescription'),
        manageCustomValidKeywordsDetail: i18n.get('statusDashboardManageCustomValidKeywordsDetail'),
        mainDeckContextLabel: i18n.get('statusDashboardMainDeckContextLabel'),
        mainDeckContextSelectedDescription: i18n.get('statusDashboardMainDeckContextSelectedDescription'),
        mainDeckContextAmbiguousDescription: i18n.get('statusDashboardMainDeckContextAmbiguousDescription'),
        mainDeckContextDetail: i18n.get('statusDashboardMainDeckContextDetail'),
        barManualSetup: i18n.get('statusDashboardBarManualSetup'),
        tooltipCurrentFile: i18n.get('statusDashboardTooltipCurrentFile'),
        tooltipNoProblems: i18n.get('statusDashboardTooltipNoProblems'),
        tooltipErrors: i18n.get('statusDashboardTooltipErrors'),
        tooltipWarnings: i18n.get('statusDashboardTooltipWarnings'),
        tooltipKeyword: i18n.get('statusDashboardTooltipKeyword'),
        tooltipField: i18n.get('statusDashboardTooltipField'),
        tooltipScan: i18n.get('statusDashboardTooltipScan'),
        tooltipNotScanned: i18n.get('statusDashboardTooltipNotScanned'),
        tooltipMainDeck: i18n.get('statusDashboardTooltipMainDeck'),
        tooltipMainDeckAmbiguous: i18n.get('statusDashboardTooltipMainDeckAmbiguous'),
        tooltipClick: i18n.get('statusDashboardTooltipClick'),
    };
}

function countDiagnosticsBySeverity(diagnosticsList) {
    let errorCount = 0;
    let warningCount = 0;
    const ErrorSev = vscode.DiagnosticSeverity && vscode.DiagnosticSeverity.Error;
    const WarningSev = vscode.DiagnosticSeverity && vscode.DiagnosticSeverity.Warning;
    for (const d of diagnosticsList || []) {
        if (!d) continue;
        if (ErrorSev !== undefined && d.severity === ErrorSev) errorCount++;
        else if (WarningSev !== undefined && d.severity === WarningSev) warningCount++;
        else if (d.severity === 0) errorCount++; // VS Code Error = 0
        else if (d.severity === 1) warningCount++; // Warning = 1
    }
    return { errorCount, warningCount };
}

function healthStateIcon(state) {
    if (state === 'ready') return '$(check)';
    if (state === 'warning') return '$(warning)';
    return '$(info)';
}

function healthMetadataValue(item, key, fallback = '') {
    if (!item || !item.metadata) return fallback;
    const value = item.metadata[key];
    if (value === undefined || value === null || value === '') return fallback;
    return String(value);
}

function getHealthItemDescription(item) {
    if (!item) return '';
    switch (item.id) {
        case 'language':
            return item.state === 'ready'
                ? i18n.get('health_language_ready_description')
                : i18n.get('health_language_warning_description');
        case 'workspace':
            return item.state === 'ready'
                ? i18n.get('health_workspace_ready_description')
                : i18n.get('health_workspace_info_description');
        case 'manualsDir':
            return item.state === 'ready'
                ? i18n.get('health_manualsDir_ready_description')
                : i18n.get('health_manualsDir_warning_description');
        case 'pdfFiles':
            return item.state === 'ready'
                ? i18n.get('health_pdfFiles_ready_description', healthMetadataValue(item, 'pdfCount', '0'))
                : i18n.get('health_pdfFiles_warning_description');
        case 'manualIndex':
            return item.state === 'ready'
                ? i18n.get('health_manualIndex_ready_description', healthMetadataValue(item, 'indexedPdfCount', '0'))
                : i18n.get('health_manualIndex_warning_description');
        case 'sumatra':
            if (item.metadata && item.metadata.required === false) {
                return i18n.get('health_sumatra_info_description');
            }
            return item.state === 'ready'
                ? i18n.get('health_sumatra_ready_description')
                : i18n.get('health_sumatra_warning_description');
        case 'keywordDatabase':
            return item.state === 'ready'
                ? i18n.get('health_keywordDatabase_ready_description')
                : i18n.get('health_keywordDatabase_warning_description');
        case 'projectTools':
            return item.state === 'ready'
                ? i18n.get('health_projectTools_ready_description')
                : i18n.get('health_projectTools_warning_description');
        default:
            return item.state;
    }
}

function getHealthItemDetail(item) {
    if (!item) return '';
    switch (item.id) {
        case 'language':
            return item.state === 'ready'
                ? i18n.get('health_language_ready_detail')
                : i18n.get('health_language_warning_detail', healthMetadataValue(item, 'languageId', 'unknown'));
        case 'workspace':
            return item.state === 'ready'
                ? i18n.get('health_workspace_ready_detail', healthMetadataValue(item, 'workspaceRoot', ''))
                : i18n.get('health_workspace_info_detail');
        case 'manualsDir':
            return item.state === 'ready'
                ? i18n.get('health_manualsDir_ready_detail', healthMetadataValue(item, 'resolvedDir', ''))
                : i18n.get('health_manualsDir_warning_detail', healthMetadataValue(item, 'manualsDir', ''));
        case 'pdfFiles':
            return item.state === 'ready'
                ? i18n.get('health_pdfFiles_ready_detail', healthMetadataValue(item, 'resolvedDir', ''))
                : i18n.get('health_pdfFiles_warning_detail');
        case 'manualIndex':
            return item.state === 'ready'
                ? i18n.get('health_manualIndex_ready_detail')
                : i18n.get('health_manualIndex_warning_detail');
        case 'sumatra':
            if (item.metadata && item.metadata.required === false) {
                return i18n.get('health_sumatra_info_detail');
            }
            return item.state === 'ready'
                ? i18n.get('health_sumatra_ready_detail', healthMetadataValue(item, 'sumatraPath', ''))
                : i18n.get('health_sumatra_warning_detail');
        case 'keywordDatabase':
            return item.state === 'ready'
                ? i18n.get('health_keywordDatabase_ready_detail')
                : i18n.get('health_keywordDatabase_warning_detail');
        case 'projectTools':
            return item.state === 'ready'
                ? i18n.get('health_projectTools_ready_detail')
                : i18n.get('health_projectTools_warning_detail');
        default:
            return '';
    }
}

function buildHealthQuickPickItems(report) {
    if (!report || !Array.isArray(report.items)) return [];
    const rank = item => item.state === 'warning' ? 0 : item.state === 'ready' ? 2 : 1;
    return [...report.items].sort((a, b) => rank(a) - rank(b)).map(item => {
        const key = { workspace: 'workspaceRoot', manualsDir: item.state === 'ready' ? 'resolvedDir' : 'manualsDir',
            pdfFiles: 'resolvedDir', sumatra: 'sumatraPath' }[item.id];
        const filePath = key && healthMetadataValue(item, key);
        const detail = getHealthItemDetail(item);
        return {
            id: item.id,
            actionId: item.actionId,
            label: `${healthStateIcon(item.state)} ${i18n.get(item.labelKey)}`,
            description: getHealthItemDescription(item),
            detail: item.state === 'ready' ? undefined : detail,
            searchText: detail,
            ...(filePath ? pathAction(filePath) : {}),
            healthItem: item,
        };
    });
}

function getDiagnosticSeverityName(severity) {
    if (severity === 0) return 'error';
    if (severity === 1) return 'warning';
    if (severity === 2) return 'information';
    if (severity === 3) return 'hint';
    return 'diagnostic';
}

function getDiagnosticSeverityIcon(severity) {
    if (severity === 0) return '$(error)';
    if (severity === 1) return '$(warning)';
    if (severity === 2) return '$(info)';
    if (severity === 3) return '$(lightbulb)';
    return '$(pulse)';
}

function getDiagnosticsForUri(uri) {
    if (!uri || !vscode.languages || typeof vscode.languages.getDiagnostics !== 'function') {
        return [];
    }
    return vscode.languages.getDiagnostics(uri) || [];
}

function getStatusDashboardCursorContext(editor, editable = true) {
    if (!editor || !editor.document || !editor.selection || !editor.selection.active) {
        return { keyword: '', fieldIndex: null, fieldCount: 0 };
    }

    const document = editor.document;
    const lineNum = Math.max(0, Math.min(editor.selection.active.line, document.lineCount - 1));
    const text = document.lineAt(lineNum).text;
    const line = isKeywordLineText(text) ? lineNum : findEnclosingKeywordLine(document, lineNum);
    const classification = line === null ? null : classifyKeywordLine(document.lineAt(line).text);
    const keyword = classification?.normalizedKeyword || classification?.rawKeyword || '';
    const trimmed = text.trimStart();
    const isCardLine = !isKeywordLineText(text) && !trimmed.startsWith('$');
    if (!isCardLine) {
        return { keyword, fieldIndex: null, fieldCount: 0 };
    }

    const cardFields = getCardFieldsForLine(document, lineNum);
    const isWideField = cardFields && cardFields.length === 1 && cardFields[0].w >= 40;
    if (!cardFields || cardFields.length === 0 || isWideField) {
        return { keyword, fieldIndex: null, fieldCount: 0 };
    }

    const activeIndex = editable ? activeCellAtCaret(editor, editor.selection.active, cardFields) : null;
    const fieldIndex = activeIndex ?? cardCellModel.fieldIndexAt(text, cardFields,
        editor.selection.start?.character ?? editor.selection.active.character);

    return {
        keyword,
        fieldIndex: fieldIndex + 1,
        fieldCount: cardFields.length,
        activeCell: activeIndex === null ? undefined : cardFields[fieldIndex],
    };
}

function formatStatusDashboardDiagnostics(editor, diagnosticsList, dashboardContext) {
    const filePath = editor && editor.document && editor.document.uri
        ? editor.document.uri.fsPath
        : 'No active LS-DYNA file';
    const lines = [
        'DynaSense diagnostics',
        `File: ${filePath}`,
        `Keyword: ${dashboardContext.keyword || 'none'}`,
        `Diagnostics: ${diagnosticsList.length}`,
    ];

    if (diagnosticsList.length === 0) {
        lines.push(i18n.get('statusDashboardNoDiagnostics'));
        return lines.join('\n');
    }

    diagnosticsList.forEach((diagnostic, index) => {
        const range = diagnostic.range;
        const line = range && range.start ? range.start.line + 1 : '?';
        const character = range && range.start ? range.start.character + 1 : '?';
        const severity = getDiagnosticSeverityName(diagnostic.severity);
        lines.push(`${index + 1}. [${severity}] ${line}:${character} ${diagnostic.message}`);
    });

    return lines.join('\n');
}

function buildStatusDashboardDiagnosticItems(editor, diagnosticsList, dashboardContext) {
    const diagnosticsDescription = diagnosticsList.length === 1
        ? i18n.get('statusDashboardDiagnosticsSingularDescription')
        : i18n.get('statusDashboardDiagnosticsPluralDescription', diagnosticsList.length);
    const items: any[] = [
        {
            id: 'openProblems',
            label: i18n.get('statusDashboardOpenProblemsLabel'),
            searchText: [i18n.get('statusDashboardOpenProblemsDescription'), i18n.get('statusDashboardOpenProblemsDetail')].join(' '),
        },
        {
            id: 'copyDiagnostics',
            label: i18n.get('statusDashboardCopyFullDiagnosticsLabel'),
            description: diagnosticsDescription,
            searchText: i18n.get('statusDashboardCopyFullDiagnosticsDetail'),
        },
    ];

    for (const diagnostic of diagnosticsList) {
        const range = diagnostic.range;
        const line = range && range.start ? range.start.line + 1 : '?';
        const character = range && range.start ? range.start.character + 1 : '?';
        const severity = getDiagnosticSeverityName(diagnostic.severity);
        const severityKey = ['error', 'diagnosticWarning', 'diagnosticInformation', 'diagnosticHint'][diagnostic.severity];
        const message = String(diagnostic.message);
        const long = message.length > 55 || message.includes('\n');
        items.push({
            id: 'diagnostic',
            label: [getDiagnosticSeverityIcon(diagnostic.severity), `${line}:${character}`,
                severityKey ? i18n.get(severityKey) : severity, !long && message].filter(Boolean).join(' '),
            detail: long ? message : undefined,
            searchText: severity,
            diagnostic,
            dashboardContext,
            editor,
        });
    }

    return items;
}

export {
    buildHealthQuickPickItems, buildStatusDashboardDiagnosticItems, countDiagnosticsBySeverity,
    formatStatusDashboardDiagnostics, getDiagnosticsForUri, getStatusDashboardCursorContext,
    getStatusDashboardLabels,
};
