import {
    getLsdynaConfigurationValue,
} from '../configuration';
import {
    getIncludeDirectiveData,
} from './includeDirectives';
import {
    getMainDeckContextForDocumentPath,
} from './projectIndexes';
import {
    activeEffectiveSearchPathCache,
} from '../workspace';
const i18n = require('../../../core/i18n');

/**
 * Fetches search path directories for resolving *INCLUDE* names in this document.
 *
 * When a project snapshot was loaded from a main job and this file is in that tree,
 * returns the ancestor-aware effective paths (local dir + local PATH + inherited PATH).
 * Otherwise returns file-local paths only (document directory + PATH cards in this file).
 *
 * @param {import('vscode').TextDocument} document - Active document.
 * @returns {string[]} Search paths list.
 */
function getSearchPath(document) {
    return getEffectiveSearchPaths(document);
}

/**
 * Ancestor-aware search roots when a project snapshot is cached; else file-local.
 *
 * @param {import('vscode').TextDocument} document
 * @returns {string[]}
 */
function getEffectiveSearchPaths(document) {
    const localPaths = getIncludeDirectiveData(document).searchPaths || [];
    if (!document || !document.uri || !document.uri.fsPath) {
        return localPaths;
    }
    const mainDeckContext = getMainDeckContextForDocumentPath(document.uri.fsPath);
    if (mainDeckContext.rootFile) {
        const fromSelectedRoot = activeEffectiveSearchPathCache.lookupForRoot(
            document.uri.fsPath,
            mainDeckContext.rootFile
        );
        return Array.isArray(fromSelectedRoot) && fromSelectedRoot.length > 0
            ? fromSelectedRoot
            : localPaths;
    }
    const fromSnapshot = activeEffectiveSearchPathCache.lookup(document.uri.fsPath);
    if (Array.isArray(fromSnapshot) && fromSnapshot.length > 0) {
        return fromSnapshot;
    }
    return localPaths;
}

/** Resolve an include path honoring `lsdyna.include.pathCaseCheck === 'strict'`. */
async function resolveIncludeForNavigation(name: string, paths: string[], resource?: any): Promise<{
    ok: boolean;
    fullPath?: string;
    reason?: 'case-mismatch' | 'skipped' | 'missing';
    message?: string;
}> {
    const { resolveIncludeWithCaseCheck, resolveIncludeOsPath, isIncludeResolveAccepted } = require('../../../core/fs/pathCaseFidelity');
    const strict = getLsdynaConfigurationValue('include.pathCaseCheck', 'crossPlatform', resource) === 'strict';
    if (!strict) {
        const fullPath = await resolveIncludeOsPath(name, paths);
        return fullPath
            ? { ok: true, fullPath }
            : { ok: false, reason: 'missing', message: i18n.get('fileNotFound', name) };
    }
    const result = await resolveIncludeWithCaseCheck(name, paths);
    if (isIncludeResolveAccepted(result, 'strict')) {
        return { ok: true, fullPath: result.resolvedPath };
    }
    if (result?.status === 'case-mismatch') {
        return { ok: false, reason: 'case-mismatch', message: i18n.get('includePathCaseMismatch', result.deckRelative, result.diskRelative) };
    }
    if (result?.status === 'skipped') {
        return { ok: false, reason: 'skipped', message: i18n.get('includeStrictCheckSkipped', name) };
    }
    return { ok: false, reason: 'missing', message: i18n.get('fileNotFound', name) };
}

export {
    getEffectiveSearchPaths, getSearchPath, resolveIncludeForNavigation,
};
