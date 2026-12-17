import {
    shouldSkipAutomaticDocumentScan,
} from '../presentation/documentPresentation';
import {
    getDocumentParameterSymbols,
} from '../project/projectCache';

// --- Parameter helpers ---

/**
 * Scans parameters (*PARAMETER...) defined in a document, cataloging their details.
 *
 * @param {import('vscode').TextDocument} document - Document to scan.
 * @returns {Map<string, Array<{ lineIndex: number, startChar: number, length: number, name: string, value: string }>>} Parameter definitions grouped by name.
 */
function findParameterDefinitions(document) {
    if (shouldSkipAutomaticDocumentScan(document)) return new Map();
    return getDocumentParameterSymbols(document).definitions;
}

export {
    findParameterDefinitions,
};
