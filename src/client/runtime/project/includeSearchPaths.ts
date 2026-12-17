import {
    getIncludeDirectiveData,
} from './includeDirectives';
import {
    getMainDeckContextForDocumentPath,
} from './projectIndexes';
import {
    activeEffectiveSearchPathCache,
} from '../workspace';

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

export {
    getEffectiveSearchPaths, getSearchPath,
};
