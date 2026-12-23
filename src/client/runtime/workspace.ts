import {
    getLsdynaConfigurationValue,
} from './configuration';
const path = require('path');
const { classifyKeywordLine, isKeywordCommentLine } = require('../../core/parser/keywordLine');
const i18n = require('../../core/i18n');
const keywordSchema = require('../../core/keywordSchema');
const documentEditGuard = require('../services/documentEditGuard');
const vscode = require('vscode');
const { entityIndexBudget } = require('../../core/cache/entityIndexBudget');
const { LanguageClient, TransportKind } = require('vscode-languageclient/node');
const {
    createEffectiveSearchPathCache,
} = require('../../core/project/effectiveSearchPathLookup');
const {
    createMainDeckContextSelector,
    projectRootFile,
} = require('../../core/project/mainDeckContextSelection');

/**
 * Checks if a file URI represents an LS-DYNA file extension.
 *
 * @param {import('vscode').Uri|null} uri - URI to inspect.
 * @returns {boolean} True if lsdyna extension.
 */
function isLsdynaUri(uri) {
    if (!uri) return false;
    const ext = path.extname(uri.fsPath).toLowerCase();
    const configExtensions = getLsdynaConfigurationValue('additionalExtensions', ['.k', '.key', '.dyna']) || ['.k', '.key', '.dyna'];
    const normalizedExtensions = configExtensions.map(e => {
        const trimmed = e.trim().toLowerCase();
        return trimmed.startsWith('.') ? trimmed : '.' + trimmed;
    });
    return normalizedExtensions.includes(ext);
}

/**
 * Checks if a TextDocument represents an LS-DYNA file.
 *
 * @param {import('vscode').TextDocument|null} document - Document.
 * @returns {boolean} True if lsdyna file.
 */
function isLsdynaFile(document) {
    if (!document || !document.uri) return false;
    return isLsdynaUri(document.uri) || document.languageId === 'lsdyna';
}

const hoverActionsState = {
    statusDashboardRef: null,
    projectDiagnosticStoreRef: null,
};

function isKeywordLineText(text) {
    return classifyKeywordLine(String(text || '')).isKeyword;
}

function findKeywordLineForLine(document, lineNum) {
    for (let index = Math.min(lineNum, document.lineCount - 1); index >= 0; index--) {
        if (isKeywordLineText(document.lineAt(index).text)) return index;
    }
    return null;
}

const keywordHelpState = {
    _fieldData: null,
    _fieldDataLanguage: null,
};

/**
 * Loads keyword card field descriptors dictionary (field_data.json) from folder lazily.
 * Reloads when UI language changes so zh-cn merge vs English schema stay in sync.
 *
 * @returns {Object} Keyword fields schema data.
 */
function getFieldData() {
    const language = i18n.getLanguage();
    if (!keywordHelpState._fieldData || keywordHelpState._fieldDataLanguage !== language) {
        keywordHelpState._fieldData = keywordSchema.loadKeywordSchema(() => language);
        if (!keywordHelpState._fieldData) keywordHelpState._fieldData = {};
        keywordHelpState._fieldDataLanguage = language;
    }
    return keywordHelpState._fieldData;
}

function normalizeOptionName(name) {
    return String(name || '').trim().toUpperCase();
}

function parseKeywordOptionOrder(option) {
    const [position, rawIndex] = String(option && option.co || '').split('/');
    const index = Number.parseInt(rawIndex, 10);
    return {
        position,
        index: Number.isFinite(index) ? index : 0,
    };
}

function keywordLineNameFromText(text) {
    const classification = classifyKeywordLine(String(text || ''));
    return classification.isKeyword ? classification.normalizedKeyword.slice(1) : '';
}

async function isDocumentReadonlyForAutomaticEdit(document) {
    return documentEditGuard.isDocumentReadonlyForAutomaticEdit(document, vscode);
}

async function canApplyDocumentEdit(document, isCurrent) {
    if (!isCurrent()) return false;
    const readonly = await isDocumentReadonlyForAutomaticEdit(document);
    if (!isCurrent()) return false;
    if (readonly) {
        vscode.window.setStatusBarMessage(i18n.get('editReadonly'), 5000);
        return false;
    }
    return true;
}

const CACHE_MEBIBYTE = 1024 * 1024;

const CACHE_DAY_MS = 24 * 60 * 60 * 1000;

const entityBudget = entityIndexBudget(getLsdynaConfigurationValue('cache.entityIndexMemoryMaxMiB', 'auto'),
    getLsdynaConfigurationValue('cache.entityIndexDiskMaxMiB', 4096));

function clampedFiniteNumber(value, fallback, minimum, maximum) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(maximum, Math.max(minimum, numeric));
}

function cacheLimitBytes(key, fallbackMiB, minimumMiB, maximumMiB) {
    return Math.floor(clampedFiniteNumber(
        getLsdynaConfigurationValue(key, fallbackMiB),
        fallbackMiB,
        minimumMiB,
        maximumMiB,
    ) * CACHE_MEBIBYTE);
}

function cacheLimitMilliseconds(key, fallbackDays, minimumDays, maximumDays) {
    return Math.floor(clampedFiniteNumber(
        getLsdynaConfigurationValue(key, fallbackDays),
        fallbackDays,
        minimumDays,
        maximumDays,
    ) * CACHE_DAY_MS);
}

function normalizeSnapshotRootKey(rootFile) {
    return normalizeFileIndexKey(rootFile);
}

function createDocumentReadGuard(document, cancellationToken = null) {
    const version = document?.version;
    const uri = document?.uri;
    return () => !!document && !document.isClosed && document.uri === uri && document.version === version &&
        !cancellationToken?.isCancellationRequested;
}

const workspaceState = {
    keywordStructureDiagnosticsRef: undefined,
    referenceSnapshotLoader: null,
    referenceQueryClient: null,
    manualPackManagerRef: null,
};

const HOVER_TRUST = { enabledCommands: [
    'extension.parameterAction',
    'extension.pickOfficialFieldValue',
    'extension.addVerifiedConditionalCards',
    'extension.rebuildCardComments',
    'extension.updateKeywordCards',
    'extension.insertVerifiedMissingRecords',
    'extension.openSemanticEvidence',
    'extension.checkKeywordStructure',
    "extension.addCustomValidKeyword",
    "extension.configureManualsDir",
    "extension.manual.openCurrentKeyword",
    "extension.disableFieldHover",
    "extension.lsdynaChooseKeywordOptions",
    "extension.lsdynaFormatSelection",
    "extension.manual.openPackChapter",
    "extension.manual.pickPackChapter",
    "extension.manual.pickPdfLocation",
    "extension.muteFieldHoverSession",
    "extension.openIncludeFolder",
    "extension.openIncludeNewTab",
    "extension.openIncludeSplit",
    "extension.openLsdynaReferenceDefinition",
    "extension.openManual",
    "extension.pickSimilarKeywordHelp",
    "extension.revealInExplorer",
    "extension.searchLsdynaReferenceInWorkspace",
    "extension.selectKeyword",
    "extension.selectMainDeckContext",
    "extension.setLsdynaTablePreviewView",
    "extension.showFieldHelpEnglish",
    "extension.hoverMore",
    "extension.toggleHoverDetails",
    "extension.toggleCurveHover",
    "extension.toggleFieldHelp"
] };

/**
 * Starts a language client and registers one idempotent asynchronous disposer.
 *
 * @param {import('vscode-languageclient/node').LanguageClient} client - Client to start.
 * @param {import('vscode').ExtensionContext} context - Extension lifecycle owner.
 * @returns {Promise<import('vscode-languageclient/node').LanguageClient>} Started client.
 */
async function startLanguageClient(client, context) {
    let disposalPromise = null;
    const disposeOnce = () => {
        if (!disposalPromise) {
            disposalPromise = Promise.resolve()
                .then(() => client.dispose())
                .catch(error => {
                    console.error(
                        '[lsdyna] Failed to dispose the language client:',
                        error
                    );
                });
        }
        return disposalPromise;
    };

    context.subscriptions.push({
        dispose() {
            void disposeOnce();
        },
    });

    try {
        await client.start();
        return client;
    } catch (error) {
        await disposeOnce();
        throw error;
    }
}

/**
 * Launches the background language server as a separate node process via VS Code LanguageClient.
 *
 * @param {import('vscode').ExtensionContext} context - The extension context.
 * @returns {Promise<import('vscode-languageclient/node').LanguageClient>} Active LanguageClient instance.
 */
async function startLanguageServer(context) {
    const scanAcceleration = () => {
        const internal = context.extensionMode != null && (context.extensionMode === vscode.ExtensionMode?.Development ||
            context.extensionMode === vscode.ExtensionMode?.Test);
        if (internal && process.env.LSDYNA_SCAN_PARALLEL_PARSING === '1') return 'adaptiveParsing';
        const mode = getLsdynaConfigurationValue('scan.acceleration', 'basic');
        return mode === 'adaptiveParsing' && !internal ? 'adaptiveFiles' : mode;
    };
    const serverModule = path.resolve(__dirname, '../../server/server.js');
    const debugOptions = { execArgv: ['--nolazy', '--inspect=0'] };

    const serverOptions = {
        run: { module: serverModule, transport: TransportKind.ipc },
        debug: { module: serverModule, transport: TransportKind.ipc, options: debugOptions },
    };

    const clientOptions = {
        documentSelector: [{ scheme: 'file', language: 'lsdyna' }],
        initializationOptions: {
            scanAcceleration: scanAcceleration(),
            entityMemoryBytes: entityBudget.workerBytes,
            entityDiskBytes: entityBudget.diskBytes,
            globalStoragePath: context.globalStorageUri ? path.join(context.globalStorageUri.fsPath, 'project-snapshots') : null,
            // Honor existing cache limits; new profiles use internal defaults.
            maxMemoryCacheBytes: cacheLimitBytes('cache.memoryMaxMiB', 48, 16, 64),
            maxProjectSnapshotCacheBytes: cacheLimitBytes('cache.projectSnapshotDiskMaxMiB', 256, 32, 256),
            maxFileScanCacheBytes: cacheLimitBytes('cache.fileScanDiskMaxMiB', 256, 32, 256),
            maxFileScanMemoryCacheBytes: cacheLimitBytes('cache.fileScanMemoryMaxMiB', 16, 4, 16),
            maxCacheAgeMs: cacheLimitMilliseconds('cache.maxAgeDays', 30, 1, 30),
        },
    };

    const client = new LanguageClient(
        'lsdynaLanguageServer',
        'LS-DYNA Language Server',
        serverOptions,
        clientOptions
    );

    await startLanguageClient(client, context);
    if (client.initializeResult?.capabilities?.experimental?.projectIndexProtocol !==
        require('../../shared/indexPages').INDEX_PROTOCOL_VERSION) {
        await client.stop();
        throw new Error(i18n.get('projectProtocolMismatch'));
    }
    const updateScanMode = () => client.sendNotification(require('../../shared/protocol').SCAN_ACCELERATION_NOTIFICATION,
        { mode: scanAcceleration() }).catch(error => console.error('[lsdyna] Scan configuration update failed', error));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('lsdyna.scan.acceleration')) void updateScanMode();
    }));
    if (scanAcceleration() !== clientOptions.initializationOptions.scanAcceleration) void updateScanMode();
    return client;
}

const LARGE_DOCUMENT_LINE_THRESHOLD = 100000;

const STREAM_SCAN_YIELD_INTERVAL = 50000;

const includeDirectiveCache = new WeakMap();

const documentPresentationCache = new WeakMap();

const activeFileIndexCache = new Map();

const activeProjectReferenceIndexCache = new Map();

/** Client-side cache of ancestor-aware search paths filled when a project snapshot loads. */
const activeEffectiveSearchPathCache = createEffectiveSearchPathCache();

/** Session-only, per-document main-deck choices for shared include files. */
const activeMainDeckContextSelector = createMainDeckContextSelector();

function getExtensionPath(context) {
    if (!context) return path.resolve(__dirname, '../..');
    if (context.extensionPath) return context.extensionPath;
    if (context.extensionUri && context.extensionUri.fsPath) return context.extensionUri.fsPath;
    if (typeof context.asAbsolutePath === 'function') {
        return path.resolve(context.asAbsolutePath('.'));
    }
    return path.resolve(__dirname, '../..');
}

function logDebug(message) {
    console.log(`[lsdyna] ${message}`);
}

function normalizeFileIndexKey(filePath) {
    const resolvedPath = path.resolve(filePath);
    return process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
}

function getFileIndexForDocument(document) {
    if (!document || !document.uri || !document.uri.fsPath) return null;
    return activeFileIndexCache.get(normalizeFileIndexKey(document.uri.fsPath)) || null;
}

function setFileIndexForTesting(filePath, fileIndex) {
    const key = normalizeFileIndexKey(filePath);
    if (!fileIndex) {
        activeFileIndexCache.delete(key);
        return;
    }
    activeFileIndexCache.set(key, fileIndex);
}

export {
    CACHE_MEBIBYTE, HOVER_TRUST, LARGE_DOCUMENT_LINE_THRESHOLD, activeEffectiveSearchPathCache,
    activeFileIndexCache, activeMainDeckContextSelector, activeProjectReferenceIndexCache, cacheLimitBytes,
    cacheLimitMilliseconds, canApplyDocumentEdit, createDocumentReadGuard, documentPresentationCache,
    entityBudget, findKeywordLineForLine, getExtensionPath, getFieldData, getFileIndexForDocument,
    hoverActionsState, includeDirectiveCache, isDocumentReadonlyForAutomaticEdit, isKeywordLineText,
    isLsdynaFile, isLsdynaUri, keywordHelpState, keywordLineNameFromText, logDebug, normalizeFileIndexKey,
    normalizeOptionName, normalizeSnapshotRootKey, parseKeywordOptionOrder, setFileIndexForTesting,
    startLanguageClient, startLanguageServer, workspaceState,
};
