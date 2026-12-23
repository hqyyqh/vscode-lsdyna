import { knownInputFormat, readyLocation } from '../presentation/fieldEvidence';
import { matchesFieldLocation, noteOrdinal } from '../presentation/fieldLocation';
import {
    getMainDeckContextForDocumentPath,
} from '../project/projectIndexes';
import {
    getFileIndexForDocument, normalizeFileIndexKey, normalizeSnapshotRootKey, workspaceState,
} from '../workspace';
import {
    hasIncludeControlBlock, lookupNormalizedFileIndex,
} from '../project/liveReferenceFiles';
import {
    getReadyKeywordBlocksForDocument,
} from '../presentation/documentPresentation';
const fs = require('fs');
const vscode = require('vscode');
const {
    buildProjectReferenceIndex,
    analyzeReference,
    analyzeParameterReferenceAtLocation,
    attachResolvedTableChildren,
} = require('../../../core/references/projectReferenceIndex');
const { keywordLineName } = require('../../../core/keywordSchemaCatalog');
const { nativeFieldsNeedOnlyOrdinal, hasNativeFileReader } = require('../../../core/semantics/nativeFieldResolution');
const keywordSchema = require('../../../core/keywordSchema');
const {
    DEFAULT_STRUCTURE_SOURCE_PROFILE_EN,
    KeywordStructureCatalog,
    analyzeKeywordStructureLines,
} = require('../../../core/structure');

function documentUriIdentity(document) {
    const uri = document?.uri;
    if (!uri) return '';
    try {
        // Command URIs decode their JSON query before dispatch. Keep the nested
        // document URI unescaped so Windows drive separators, spaces, and other
        // path characters have one stable representation on both sides of that
        // boundary (for example file:///c:/..., not file:///c%3A/...). The full
        // JSON payload is still encoded by each command-link builder.
        const serialized = uri.toString?.(true);
        if (serialized && serialized !== '[object Object]') return String(serialized);
    } catch (_error) {
        // Fall back to fsPath for the small test/document shims that do not expose Uri#toString.
    }
    return typeof uri.fsPath === 'string' ? uri.fsPath : '';
}

const nativeParameterContexts = new WeakMap<object, { version: number; source: object; reason: string; context: any }>();

const nativeParameterDiskChecks = new WeakMap<object, { version: number; index: object; matches: boolean }>();

const nativeParameterSourceIdentities = new WeakMap<object, object>();

const nativeParameterRootVersions = new Map<string, object>();

function nativeParameterSourceIdentity(source) {
    if (!source) return null;
    let identity = nativeParameterSourceIdentities.get(source);
    if (!identity) nativeParameterSourceIdentities.set(source, identity = {});
    return identity;
}

function nativeParameterContextForDocument(document) {
    const path = document?.uri?.fsPath;
    const main = getMainDeckContextForDocumentPath(path);
    if (workspaceState.referenceQueryClient && path && Number.isInteger(document.version) && main.state !== 'ambiguous') {
        const rootFile = main.project ? main.rootFile : path;
        const key = normalizeSnapshotRootKey(rootFile), client = workspaceState.referenceQueryClient, version = document.version;
        let source = nativeParameterRootVersions.get(key);
        if (!source) {
            nativeParameterRootVersions.set(key, source = {});
            while (nativeParameterRootVersions.size > 32) nativeParameterRootVersions.delete(nativeParameterRootVersions.keys().next().value);
        }
        const previous = nativeParameterContexts.get(document);
        if (previous?.version === version && previous.source === source && previous.reason === rootFile) return previous.context;
        const current = () => {
            const next = getMainDeckContextForDocumentPath(path);
            return !document.isClosed && document.version === version && workspaceState.referenceQueryClient === client &&
                nativeParameterRootVersions.get(key) === source && next.state !== 'ambiguous' &&
                (next.project ? next.rootFile : path) === rootFile;
        };
        const context = require('../../services/remoteParameterContext').createRemoteParameterContext(version,
            (fields, token) => client.sourceAnalysis({ rootFile, scope: main.project ? 'project' : 'single-file',
                filePath: path, line: 0, mode: 'parameters', fields }, token), current);
        nativeParameterContexts.set(document, { version, source, reason: rootFile, context });
        return context;
    }
    const project = main.project;
    const local = project ? null : getFileIndexForDocument(document);
    const source = project?.referenceIndex || local;
    const sourceIdentity = nativeParameterSourceIdentity(source);
    let reason = main.state === 'ambiguous' ? 'parameter-main-file-ambiguous' : '';
    if (!Number.isInteger(document.version)) reason ||= 'parameter-document-version-unavailable';
    if (!source) reason ||= 'parameter-context-unavailable';
    const current = (open, index) => {
        if (!index) return false;
        if (Number.isInteger(index.documentVersion)) return index.documentVersion === open.version;
        if (open.isDirty !== false) return false;
        const checked = nativeParameterDiskChecks.get(open);
        const indexIdentity = nativeParameterSourceIdentity(index);
        if (checked?.version === open.version && checked.index === indexIdentity) return checked.matches;
        let matches = false;
        try {
            const stat = fs.statSync(open.uri.fsPath);
            matches = stat.size === index.size && stat.mtimeMs === index.mtimeMs;
        } catch { /* No current disk identity: keep the parameter unknown. */ }
        nativeParameterDiskChecks.set(open, { version: open.version, index: indexIdentity, matches });
        return matches;
    };
    if (project) {
        const files = new Set((project.snapshot?.files || []).map(normalizeFileIndexKey));
        const documents = new Set([document, ...(vscode.workspace.textDocuments || [])
            .filter(open => files.has(normalizeFileIndexKey(open.uri?.fsPath || '')))]);
        for (const open of documents) {
            if (!current(open, lookupNormalizedFileIndex(project.snapshot?.fileIndexes, open.uri?.fsPath))) reason ||= 'parameter-context-stale';
        }
        if (project.referenceIndex?.completenessReasons?.length) reason ||= 'parameter-project-context-incomplete';
    } else if (local && (!current(document, local) || !Array.isArray(local.parameterEvents))) {
        reason ||= 'parameter-context-stale';
    } else if (local && hasIncludeControlBlock(local)) {
        reason ||= 'parameter-project-context-unavailable';
    }
    const previous = nativeParameterContexts.get(document);
    if (previous && previous.version === document.version && previous.source === sourceIdentity && previous.reason === reason) return previous.context;
    const index = reason ? null : project?.referenceIndex || buildProjectReferenceIndex({
        rootFile: path, files: [path], graph: { includeOccurrences: [] }, fileIndexes: new Map([[path, local]]),
    });
    const context = require('../../../core/semantics/nativeParameterContext').createNativeParameterContext(index, path, document.version, reason || undefined);
    nativeParameterContexts.set(document, { version: document.version, source: sourceIdentity, reason, context });
    return context;
}

// Static repeated schemas without option/prefix controls need only the true
// data ordinal. Keep native and conditional readers on their original paths.
function staticRepeat(keywordText: string, schema) {
    const name = keywordLineName(keywordText);
    if (hasNativeFileReader(name)) return false;
    const lookup = keywordSchema.lookupKeywordSchema(name, schema);
    return !!lookup?.entry.r && !lookup.activeOptions.length && !lookup.entry.tc?.length &&
        keywordSchema.getVerifiedPrefixLayout(lookup).status === 'none';
}

function fieldContextForLine(document, lineNum, schema, options: any = {}) {
    const location = matchesFieldLocation(options.location, document, lineNum) ? options.location : readyLocation(document, lineNum);
    const block = location ? null : findReadyFieldBlock(document, lineNum);
    const keywordLine = location?.keywordLine ?? (Number.isInteger(options.keywordLine) ? options.keywordLine : block?.startLine);
    const readOptions = {
        globalInputFormat: location ? knownInputFormat(document) : undefined,
        keywordLine, keywordBlockEnd: location?.keywordBlockEnd ?? (block && block.startLine === keywordLine ? block.endLine : undefined),
        includeCommentHeaders: options.includeCommentHeaders === true,
        cancellationToken: options.cancellationToken,
    };
    const repeat = location && lineNum >= 255 && staticRepeat(location.keywordText, schema);
    const ordinal = location?.ordinal;
    if (ordinal && (repeat || nativeFieldsNeedOnlyOrdinal(keywordLineName(location.keywordText)))) {
        Object.assign(readOptions, { dataLineOrdinal: ordinal.dataLineOrdinal, globalInputFormat: ordinal.globalInputFormat });
    }
    const result = repeat
        ? keywordSchema.readFieldContext(document, lineNum, schema, {
            ...readOptions, recordOrdinalOnly: text => text === location.keywordText,
        })
        : keywordSchema.readCardContext(document, lineNum, schema, readOptions);
    if (location && result.status === 'resolved') {
        if ('dataLineOrdinal' in readOptions) result.context.recordOrdinalOnly = true;
        noteOrdinal(location, result.context);
    }
    if (result.status === 'resolved' && (/[&<]/.test(result.context.currentText) || result.context.observedDataLines.some(text => /[&<]/.test(text)))) {
        result.context.parameterContext = nativeParameterContextForDocument(document);
    }
    return result;
}

function findReadyFieldBlock(document, lineNum) {
    const blocks = getReadyKeywordBlocksForDocument(document, { allowDiskSnapshot: false });
    if (!blocks) return null;
    let low = 0, high = blocks.length - 1;
    let candidate = null;
    while (low <= high) {
        const middle = (low + high) >>> 1;
        if (blocks[middle].startLine < lineNum) { candidate = blocks[middle]; low = middle + 1; }
        else high = middle - 1;
    }
    return candidate && lineNum <= candidate.endLine ? candidate : null;
}

const keywordStructureCatalog = new KeywordStructureCatalog();

export {
    documentUriIdentity, fieldContextForLine, keywordStructureCatalog, nativeParameterContextForDocument,
    nativeParameterRootVersions,
};
