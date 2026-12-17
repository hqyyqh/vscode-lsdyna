import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    getExtensionPath,
} from '../workspace';
const { resolveManualsRoot } = require('../../../manual/manualsDirResolve');
const vscode = require('vscode');
const i18n = require('../../../core/i18n');
const { openPdfWithSumatra } = require('../../../platform/externalProcess');

let sumatraPathCacheKey = '';

let sumatraPathCacheValue = undefined;

function clearSumatraPathCache() {
    sumatraPathCacheKey = '';
    sumatraPathCacheValue = undefined;
}

/**
 * Resolves SumatraPDF.exe from either a legacy manuals root or a packaged
 * `pdf/` subdirectory. Root remains first to preserve existing installations.
 * Uses the same exe-first manuals root as the reader/indexer (portable layout).
 * Result is cached per selected root for the session so hover/reader PDF open stays snappy.
 *
 * @param {import('vscode').ExtensionContext} context - Context.
 * @returns {string|null} Resolved path, or null.
 */
function resolveSumatraPath(context) {
    const fs = require('fs');
    const path = require('path');
    const { resolveManualSumatraPath } = require('../../../manual/manualsDirResolve');
    const manualsDir = getLsdynaConfigurationValue('manualsDir', 'lsdyna_manual_pack') || 'lsdyna_manual_pack';
    const manualRoot = resolveManualsRoot({
        manualsDir,
        workspaceFolders: vscode.workspace.workspaceFolders || [],
        cwd: process.cwd(),
        execPath: process.execPath,
        appRoot: vscode.env && vscode.env.appRoot ? vscode.env.appRoot : null,
        extensionPath: getExtensionPath(context),
        pathModule: path,
    });
    const cacheKey = manualRoot;
    if (sumatraPathCacheKey === cacheKey && sumatraPathCacheValue !== undefined) {
        return sumatraPathCacheValue;
    }
    const resolved = resolveManualSumatraPath(manualRoot, fs, path);
    sumatraPathCacheKey = cacheKey;
    sumatraPathCacheValue = resolved;
    return resolved;
}

/**
 * Opens a PDF through the platform default application without invoking a command shell.
 *
 * @param {string} pdfPath - File path.
 * @param {number} [pageNum] - Page number.
 */
async function openManualExternal(pdfPath, pageNum) {
    try {
        const uri = vscode.Uri.file(pdfPath);
        const target = pageNum && typeof uri.with === 'function'
            ? uri.with({ fragment: `page=${pageNum}` })
            : uri;
        if (await vscode.env.openExternal(target)) return;
    } catch (_error) {
        // The system opener can reject as well as return false.
    }
    void vscode.window.showWarningMessage(i18n.get('manualPdfNotOpened'));
}

/**
 * Shared open path for hover cards and Manual Reader PDF button.
 * Spawns Sumatra immediately when available; never blocks the command on external apps.
 */
function openManualPdf(context, pdfPath, pageNum) {
    if (process.platform === 'win32') {
        try {
            const exePath = resolveSumatraPath(context);
            if (exePath) {
                openPdfWithSumatra(exePath, pdfPath, pageNum, () => openManualExternal(pdfPath, pageNum));
                return;
            }
        } catch (_e) {
            // fall through to default handler
        }
    }
    openManualExternal(pdfPath, pageNum);
}

export {
    clearSumatraPathCache, openManualPdf,
};
