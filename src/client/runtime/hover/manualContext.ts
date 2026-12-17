import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    getExtensionPath, workspaceState,
} from '../workspace';
const { resolveManualsRoot } = require('../../../manual/manualsDirResolve');
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const manualIndexer = require('../../../core/manualIndexer');
const { ManualIndexRepository } = require('../../../manual/ManualIndexRepository');

/**
 * Resolves the manual pack root directory from configuration.
 * Relative `lsdyna.manualsDir` prefers the VS Code install root (Code.exe
 * directory) so portable distributions with `lsdyna_manual_pack` next to the
 * binary win over a same-named folder in the workspace.
 *
 * @param {import('vscode').ExtensionContext} [context] - Optional extension context for last-resort path.
 * @returns {string} Absolute (or best-effort) pack root path.
 */
function resolveManualPackRoot(context?: import('vscode').ExtensionContext) {
    const manualsDir = getLsdynaConfigurationValue('manualsDir', 'lsdyna_manual_pack') || 'lsdyna_manual_pack';
    return resolveManualsRoot({
        manualsDir,
        workspaceFolders: vscode.workspace.workspaceFolders || [],
        cwd: process.cwd(),
        execPath: process.execPath,
        appRoot: vscode.env && vscode.env.appRoot ? vscode.env.appRoot : null,
        extensionPath: context ? getExtensionPath(context) : null,
        pathModule: path,
        fs,
    });
}

/**
 * Whether a bilingual manual pack (runtime schema) is available at the pack root.
 * Cheap existence check only — never loads the (large) index files.
 *
 * @returns {boolean}
 */
function hasManualReaderPack() {
    try {
        return fs.existsSync(path.join(resolveManualPackRoot(), 'indexes'));
    } catch {
        return false;
    }
}

/**
 * Resolve authoritative keyword chapters from the runtime manual pack.
 * Returns null when no usable structured mapping exists so legacy PDF-only
 * directories can continue through the bookmark indexer.
 */
function getStructuredManualContext(kwName) {
    const keyword = manualIndexer.cleanKeyword(typeof kwName === 'string' ? kwName : '');
    if (!keyword || !hasManualReaderPack()) return null;
    try {
        const packRoot = resolveManualPackRoot();
        const repository = workspaceState.manualPackManagerRef
            ? workspaceState.manualPackManagerRef.getRepository(packRoot)
            : new ManualIndexRepository(packRoot);
        const locations = repository.resolveKeywordLocations(keyword);
        return locations.length > 0 ? { keyword, repository, locations } : null;
    } catch {
        return null;
    }
}

/**
 * Complete chapter metadata for hover labels and Quick Pick items.
 */
function getManualChapterPresentation(repository, location) {
    const section = repository.getSection(location.manualId, location.sectionId);
    const document = repository.listDocuments()
        .find(item => item.manualId === location.manualId);
    const manualTitle = document?.title || location.manualId;
    const compactMatch = manualTitle.match(/\bVol(?:ume)?\s+([IVXLCDM]+|\d+)\b/i);
    const manualLabel = compactMatch ? `Vol ${compactMatch[1].toUpperCase()}` : manualTitle;
    const rawPage = location.pdfPage ?? section?.pdfPage;
    const pdfPage = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : null;
    return {
        titleEn: section?.titleEn || location.title || location.sectionId,
        titleZh: section?.titleZh || '',
        manualTitle,
        manualLabel,
        pdfPage,
    };
}

export {
    getManualChapterPresentation, getStructuredManualContext, hasManualReaderPack, resolveManualPackRoot,
};
